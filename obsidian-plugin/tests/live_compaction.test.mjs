// PLUGIN_GOAL 250, docs/SUITE_COMPACTION.md: the live suite as a handful of
// families, shared recordings charged to every reader, and a planted arm not
// run after its clean arm has already failed. Offline: the check module is
// built with a stub `evaluate`, so nothing here touches the app.
import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { makeChecks } from "../checks/live.mjs";

const out = join(mkdtempSync(join(tmpdir(), "verify-")), "verify.mjs");
await build({ entryPoints: ["src/verify.ts"], bundle: true, format: "esm", platform: "node", outfile: out, logLevel: "silent", external: ["obsidian", "electron"] });
const { selectChecks, probeNode } = await import(pathToFileURL(out).href);

const make = (extra = {}) => makeChecks({ evaluate: async () => null, SIDECAR: "", ...extra });

test("every check has a family, and the families are a handful", () => {
  const { CHECKS, FAMILY_ORDER } = make();
  const fams = new Set(CHECKS.map((c) => c.family));
  for (const f of fams) assert.ok(FAMILY_ORDER.includes(f), f);
  // 253: scenarios join the code families while they replace them (16 at 2026-12-07).
  assert.ok(fams.size <= 18 && fams.size >= 5, String(fams.size));
});

test("a run takes its checks family by family, stable within one", () => {
  const { CHECKS, FAMILY_ORDER } = make();
  const ranks = CHECKS.map((c) => FAMILY_ORDER.indexOf(c.family));
  for (let i = 1; i < ranks.length; i++) assert.ok(ranks[i] >= ranks[i - 1], `${CHECKS[i].id} out of family order`);
  // Non-vacuity: as written, the families are interleaved.
  const raw = make({ keepOrder: true }).CHECKS.map((c) => FAMILY_ORDER.indexOf(c.family));
  assert.ok(raw.some((r, i) => i && r < raw[i - 1]));
});

test("both DuckDuckGo checks read one shared recording", () => {
  const { CHECKS } = make({ noGates: true });
  for (const id of ["G-158", "G-176"]) {
    const c = CHECKS.find((x) => x.id === id);
    assert.equal(c.family, "web:duckduckgo");
    assert.match(c.src, /ddgSearch\(\)/);
  }
});

test("a recording is made once; its maker and its readers are named", async () => {
  let now = "A";
  const { share, recordingsReadBy } = make({ currentCheck: () => now });
  let made = 0;
  const fn = async () => { made++; return { v: 1 }; };
  assert.deepEqual(await share("k", fn), { v: 1 });
  now = "B";
  assert.deepEqual(await share("k", fn), { v: 1 });
  assert.equal(made, 1);
  assert.deepEqual(recordingsReadBy("B"), [{ key: "k", maker: "A" }]);
  assert.deepEqual(recordingsReadBy("A"), []);
});

test("a planted arm is not run after its clean arm failed; planted: it is", async () => {
  const calls = [];
  const arm = async (p) => { calls.push(p); return p ? { planted: true } : { error: "no placeable chunk" }; };
  const { arms, armStats } = make();
  const [clean, planted] = await arms(arm);
  assert.deepEqual(calls, [false]);
  assert.equal(clean.error, "no placeable chunk");
  assert.match(planted.skipped, /clean arm failed/);
  assert.equal(armStats.skipped, 1);
  // A clean arm that measured runs its twin.
  calls.length = 0;
  await arms(async (p) => { calls.push(p); return {}; });
  assert.deepEqual(calls, [false, true]);
  // Planted: both arms always run.
  calls.length = 0;
  await make({ plantArmsAlways: true }).arms(arm);
  assert.deepEqual(calls, [false, true]);
});

test("a check cannot pass with its planted arm skipped", async () => {
  const { CHECKS } = make({ noGates: true });
  const c = CHECKS.find((x) => x.id === "G-158");
  // Its clean recording fails (the stub evaluate answers nothing usable).
  const r = await c.run().catch((e) => ({ pass: false, evidence: { threw: String(e) } }));
  assert.equal(r.pass, false);
});

// Run 3 (2026-12-06) began with a Julia check filed under "app": the production
// build minifies a local's name at every call site, and inference read names.
// The same module bundled AS the plugin bundles it must infer the same.
test("the minified bundle infers the same families and gates as the source", async () => {
  const outM = join(mkdtempSync(join(tmpdir(), "livemin-")), "live.mjs");
  await build({ entryPoints: ["checks/live.mjs"], bundle: true, format: "esm", platform: "node", outfile: outM,
                logLevel: "silent", minify: true, keepNames: true });
  const min = (await import(pathToFileURL(outM).href)).makeChecks({ evaluate: async () => null, SIDECAR: "", serveFixtures: async () => null });
  const src = make({ serveFixtures: async () => null });
  const famOf = (r) => new Map(r.CHECKS.map((c) => [c.id, c.family]));
  const needsOf = (r) => new Map(r.CHECKS.map((c) => [c.id, (c.needs || []).join(",")]));
  const a = famOf(src), b = famOf(min);
  const famDiff = [...a].filter(([id, f]) => b.get(id) !== f).map(([id, f]) => `${id}: ${f} vs ${b.get(id)}`);
  assert.deepEqual(famDiff, []);
  const na = needsOf(src), nb = needsOf(min);
  const needDiff = [...na].filter(([id, n]) => nb.get(id) !== n).map(([id, n]) => `${id}: ${n} vs ${nb.get(id)}`);
  assert.deepEqual(needDiff, []);
  // Non-vacuity: the helpers the rules read really are minified away as locals.
  const { readFileSync } = await import("node:fs");
  assert.ok(!/[^.\w]streamLife\(/.test(readFileSync(outM, "utf8")));
});

test("the default run is 20-40 compacted units, each one family, at most 16 checks", () => {
  const { CHECKS } = make();
  const units = new Map();
  for (const c of CHECKS) if (!c.tier) { const u = units.get(c.unit) || []; u.push(c); units.set(c.unit, u); }
  assert.ok(units.size >= 20 && units.size <= 40, String(units.size));
  for (const [u, cs] of units) {
    assert.ok(cs.length <= 16, u);
    assert.equal(new Set(cs.map((c) => c.family)).size, 1, u);
  }
  // Consecutive in run order: a unit is one session.
  const order = CHECKS.filter((c) => !c.tier).map((c) => c.unit);
  const seen = new Set();
  for (let i = 0; i < order.length; i++) { if (i && order[i] !== order[i - 1]) { assert.ok(!seen.has(order[i]), order[i] + " split"); } seen.add(order[i]); }
  const one = selectChecks(CHECKS, ["unit:plane#1"], false);
  assert.ok(one.length > 0 && one.every((c) => c.unit === "plane#1"));
});

test("a compacted check names real checks it replaces, reports each by name, and they leave the default run", () => {
  const { CHECKS } = make();
  const ids = new Set(CHECKS.map((c) => c.id));
  const compacted = CHECKS.filter((c) => (c.replaces || []).length);
  assert.ok(compacted.length >= 1);
  for (const c of compacted) {
    // A compacted check may itself be superseded later (SLATE-TEXT by PLUGIN_GOAL 252); then it is legacy, never silently dropped.
    assert.ok(!c.tier || c.tier === "unit-member" || (c.tier === "legacy" && /^\[superseded/.test(c.asks)), c.id + " must run by default (alone or in its unit), or be marked superseded");
    for (const r of c.replaces) {
      assert.ok(ids.has(r), r + " does not exist");
      assert.equal(CHECKS.find((x) => x.id === r).tier, "replaced", r);
      assert.match(c.src, new RegExp('"' + r + '":'), c.id + " has no verdict named " + r);
    }
  }
});

test("family:<name> runs that family's compacted unit(s), whose members include its checks", () => {
  const { CHECKS } = make();
  const got = selectChecks(CHECKS, ["family:web:duckduckgo"], false);
  assert.ok(got.length >= 1);
  assert.ok(got.every((c) => c.family === "web:duckduckgo" && c.compound));
  const members = got.flatMap((c) => c.members);
  assert.ok(members.includes("G-158") && members.includes("G-176"));
  // A member's id comes back as its unit, running only that member.
  const one = selectChecks(CHECKS, ["G-158"], false);
  assert.equal(one.length, 1); assert.ok(one[0].compound); assert.deepEqual(one[0].members, ["G-158"]);
});

test("per-family coarseness: the default run is 20-40 units, covering every runnable check once, verdicts by id", async () => {
  const { CHECKS } = make({ noGates: true });
  const def = selectChecks(CHECKS, undefined, false);
  assert.ok(def.length >= 20 && def.length <= 40, String(def.length));
  assert.ok(def.every((c) => c.compound));
  const covered = def.flatMap((c) => c.members);
  assert.equal(new Set(covered).size, covered.length, "a check in two units");
  for (const id of covered) assert.equal(CHECKS.find((c) => c.id === id).tier, "unit-member", id);
  // Non-vacuity: a unit with one failing member fails, and names that member.
  const u = def.find((c) => c.members.length >= 2);
  const m = CHECKS.filter((c) => u.members.includes(c.id));
  const saved = m.map((c) => c.run);
  m.forEach((c, i) => { c.run = async () => ({ pass: i !== 1, evidence: { i } }); });
  try {
    const r = await u.run();
    assert.equal(r.pass, false);
    assert.deepEqual(r.evidence.failed, [m[1].id]);
    assert.equal(r.evidence.members[m[0].id].pass, true);
  } finally { m.forEach((c, i) => { c.run = saved[i]; }); }
});

test("a hung member fails at its own ceiling, and its unit goes on to the next member", async () => {
  const { CHECKS } = make({ noGates: true });
  const u = selectChecks(CHECKS, undefined, false).find((c) => c.members.length >= 2);
  const m = CHECKS.filter((c) => u.members.includes(c.id));
  const saved = m.map((c) => [c.run, c.ceilingMs]);
  m.forEach((c, i) => { c.ceilingMs = 50; c.run = i === 0 ? () => new Promise(() => {}) : async () => ({ pass: true }); });
  try {
    const t0 = Date.now(), r = await u.run();
    // A member that never settles and ignores the stop flag costs its ceiling plus the
    // 10 s unwind wait, then the unit goes on; unwound_ms null says it never unwound.
    assert.ok(Date.now() - t0 < 12000);
    assert.match(r.evidence.members[m[0].id].evidence.threw, /member ceiling/);
    assert.equal(r.evidence.members[m[0].id].evidence.unwound_ms, null);
    assert.equal(r.evidence.members[m[1].id].pass, true);
  } finally { m.forEach((c, i) => { [c.run, c.ceilingMs] = saved[i]; }); }
});

test("a unit audits each member: one member's jitter fails that member by id, not its siblings", async () => {
  const audited = [];
  const auditMember = async (id, fn) => { audited.push(id); const result = await fn();
    return { result, erratic: id === "__JITTER__" ? [{ what: "card 0", flickers: 9 }] : [], lag: { p50: 4 }, leaked: null, recording_motion: [] }; };
  const { CHECKS } = make({ noGates: true, auditMember });
  const u = selectChecks(CHECKS, undefined, false).find((c) => c.members.length >= 2);
  const m = CHECKS.filter((c) => u.members.includes(c.id));
  const saved = m.map((c) => [c.run, c.id]);
  m.forEach((c) => { c.run = async () => ({ pass: true }); });
  const jitterId = m[1].id;
  const realAudit = auditMember;
  try {
    // Planted: the second member jitters.
    const env2 = make({ noGates: true, auditMember: async (id, fn) => { const a = await realAudit(id, fn); if (id === jitterId) a.erratic = [{ what: "card 0" }]; return a; } });
    const u2 = selectChecks(env2.CHECKS, undefined, false).find((c) => c.unit === u.unit);
    env2.CHECKS.filter((c) => u2.members.includes(c.id)).forEach((c) => { c.run = async () => ({ pass: true }); });
    const r = await u2.run();
    assert.deepEqual(r.evidence.failed, [jitterId]);
    assert.ok(r.evidence.members[jitterId].evidence.erratic_motion);
    assert.equal(r.evidence.members[m[0].id].pass, true);
    // Clean: nobody jitters, every member audited once.
    audited.length = 0;
    const clean = await u.run();
    assert.equal(clean.pass, true);
    assert.deepEqual(audited, u.members);
  } finally { m.forEach((c, i) => { c.run = saved[i][0]; }); }
});

// The compaction sweep put the outer `arms()` helper INSIDE code sent to the app,
// where it does not exist: G-270, B-231 and G-7 threw "arms is not defined" before
// measuring (run 3, 2026-12-06). Every check's in-app code is captured from a fake
// app and must not call it. Comments are stripped first (G-398 names it in one).
const inAppCallsArms = (code) => /(^|[^.\w])arms\(/m.test(String(code).replace(/\/\/[^\n]*/g, ""));
const appBodies = async (c) => {
  const bodies = [];
  const { CHECKS } = makeChecks({ evaluate: async (code) => { bodies.push(code); return null; }, SIDECAR: "", noCompounds: true, noGates: true, serveFixtures: async () => null });
  const k = CHECKS.find((x) => x.id === c.id) || c;
  try { await Promise.race([k.run(), new Promise((r) => setTimeout(r, 300))]); } catch { /* the fake app answers null */ }
  return bodies;
};

test("no check calls the outer arms() helper from inside the app", async () => {
  const { CHECKS } = make({ noCompounds: true });
  const bad = [];
  for (const c of CHECKS) if ((await appBodies(c)).some(inAppCallsArms)) bad.push(c.id);
  assert.deepEqual(bad, []);
});

test("planted: a body that calls arms() in the app is caught", () => {
  assert.equal(inAppCallsArms("(async () => { const [a, b] = await arms(arm); })()"), true);
  assert.equal(inAppCallsArms("(async () => { x(); // arms() then skips\n })()"), false);
});

// A member cut at its ceiling kept running under the next one, its cleanup never reached
// (run 3: G-366's card left on the plane). The cut now raises the stop flag the checks'
// sleeps honour and waits for the member to unwind before the next starts.
const unwindRun = async (plantNoUnwind) => {
  const { CHECKS } = make({ noGates: true });
  const u = selectChecks(CHECKS, undefined, false).find((c) => c.members.length >= 2);
  const m = CHECKS.filter((c) => u.members.includes(c.id));
  const saved = m.map((c) => [c.run, c.ceilingMs]);
  const order = [];
  const sleep = (ms) => new Promise((r, j) => (globalThis.__domvecRunStopped ? j(new Error("run stopped")) : setTimeout(r, ms)));
  m.forEach((c, i) => {
    c.ceilingMs = 60;
    c.run = i === 0
      ? async () => { try { for (;;) await sleep(20); } finally { order.push("cleanup"); } }
      : async () => { order.push("next:" + i); return { pass: true }; };
  });
  globalThis.__domvecPlantNoMemberUnwind = plantNoUnwind;
  try { const r = await u.run(); return { r, order: order.slice(), first: m[0].id }; }
  finally {
    // A planted run leaves the cut member looping: stop it, so the test process can end.
    globalThis.__domvecRunStopped = true; await new Promise((r2) => setTimeout(r2, 80));
    globalThis.__domvecPlantNoMemberUnwind = false; globalThis.__domvecRunStopped = false;
    m.forEach((c, i) => { [c.run, c.ceilingMs] = saved[i]; });
  }
};

test("a member cut at its ceiling unwinds (its finally runs) before the next member starts", async () => {
  const { r, order, first } = await unwindRun(false);
  assert.equal(order[0], "cleanup", JSON.stringify(order));
  assert.equal(typeof r.evidence.members[first].evidence.unwound_ms, "number");
});

test("planted: without the unwind the cut member is still running when the next starts", async () => {
  const { order } = await unwindRun(true);
  assert.notEqual(order[0], "cleanup", JSON.stringify(order));
});


// The motion audit's "world nodes returning" counted the checks' own scratch notes, local
// fixtures and tagged probe pages (run 3: B-235b failed on its own g415 slate note).
test("probe nodes are the checks' own: scratch notes, fixtures, tagged probe pages", () => {
  const own = (u) => /domvec-checks\//.test(u);
  for (const u of ["vault://test/domvec-checks/g415 slate.md", "http://127.0.0.1:41492/busy_feed.html?every=120",
                   "https://discourse.julialang.org/latest?life=scatter1796", "https://discourse.julialang.org/latest?d35=p1796",
                   "http://localhost:8000/x.html", "https://en.wikipedia.org/wiki/B-tree?b253=c1796"]) assert.equal(probeNode(u, own), true, u);
});

test("planted: real pages are NOT probe nodes, so a real return still fails a check", () => {
  const own = (u) => /domvec-checks\//.test(u);
  for (const u of ["https://en.wikipedia.org/wiki/Radix_tree", "https://discourse.julialang.org/latest",
                   "vault://test/domvec/ego.md", "https://duckduckgo.com/?q=notebook+b240&ia=web",
                   "https://www.youtube.com/watch?v=abc"]) assert.equal(probeNode(u, own), false, u);
});

// A rerun by member id ran each member as its own check (run 4: 172 checks for 172 failed
// members). Members asked for by id now come back inside their units, only those members run.
test("rerunning members by id groups them into their units, running only those members", async () => {
  const { CHECKS } = make({ noGates: true });
  const units = selectChecks(CHECKS, undefined, false).filter((c) => c.members.length >= 3).slice(0, 2);
  const pick = [units[0].members[0], units[0].members[2], units[1].members[1]];
  const sel = selectChecks(CHECKS, pick, false);
  assert.deepEqual(sel.map((c) => c.id).sort(), units.map((u) => u.id).sort());
  const ran = [];
  const m = CHECKS.filter((c) => pick.includes(c.id) || units.some((u) => u.members.includes(c.id)));
  const saved = m.map((c) => c.run);
  m.forEach((c) => { c.run = async () => { ran.push(c.id); return { pass: true }; }; });
  try { for (const u of sel) await u.run(); } finally { m.forEach((c, i) => { c.run = saved[i]; }); }
  assert.deepEqual(ran.sort(), pick.slice().sort());
  // Planted: the full unit runs every member, not only the picked ones.
  ran.length = 0;
  m.forEach((c) => { c.run = async () => { ran.push(c.id); return { pass: true }; }; });
  try { await units[0].run(); } finally { m.forEach((c, i) => { c.run = saved[i]; }); }
  assert.ok(ran.length > 2);
});

test("a unit rerun for some members passes when those members pass (unpicked members are not counted)", async () => {
  const { CHECKS } = make({ noGates: true });
  const unit = selectChecks(CHECKS, undefined, false).find((c) => c.members.length >= 3);
  const pick = [unit.members[1]];
  const [sel] = selectChecks(CHECKS, pick, false);
  const m = CHECKS.filter((c) => unit.members.includes(c.id));
  const saved = m.map((c) => c.run);
  try {
    m.forEach((c) => { c.run = async () => ({ pass: true }); });
    assert.equal((await sel.run()).pass, true);
    // Planted: the picked member fails, so the unit fails.
    m.forEach((c) => { c.run = async () => ({ pass: false }); });
    assert.equal((await sel.run()).pass, false);
  } finally { m.forEach((c, i) => { c.run = saved[i]; }); }
});
