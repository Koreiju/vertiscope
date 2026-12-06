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
const { selectChecks } = await import(pathToFileURL(out).href);

const make = (extra = {}) => makeChecks({ evaluate: async () => null, SIDECAR: "", ...extra });

test("every check has a family, and the families are a handful", () => {
  const { CHECKS, FAMILY_ORDER } = make();
  const fams = new Set(CHECKS.map((c) => c.family));
  for (const f of fams) assert.ok(FAMILY_ORDER.includes(f), f);
  assert.ok(fams.size <= 10 && fams.size >= 5, String(fams.size));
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

test("family:<name> runs one family, without the legacy tier", () => {
  const { CHECKS } = make();
  const got = selectChecks(CHECKS, ["family:web:duckduckgo"], false);
  assert.ok(got.length >= 2);
  assert.ok(got.every((c) => c.family === "web:duckduckgo" && c.tier !== "legacy"));
  assert.ok(got.some((c) => c.id === "G-158") && got.some((c) => c.id === "G-176"));
  // A plain id list is unchanged by the new prefix.
  assert.deepEqual(selectChecks(CHECKS, ["G-158"], false).map((c) => c.id), ["G-158"]);
});
