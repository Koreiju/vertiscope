/**
 * Chained interactions (PLUGIN_GOAL 300; docs/INTERACTION_HARNESS.md): the 13 named gestures of `harness.ts`, one after
 * another in a THROWAWAY workspace, with `integrity()` asked after every step.
 *
 *   node chains.mjs --pairs                 every ordered pair of gestures (169), as one closed walk
 *   node chains.mjs --random 5 --steps 40   seeded chains; a failure prints its seed and step
 *   node chains.mjs --chain navigate,scan   these gestures, in this order (a repro)
 *   node chains.mjs --plants                each planted fault, over a short chain: is it caught?
 *   options: --seed N, --out FILE (default build_analytics/chains.json)
 *
 * The page it browses changes under the reader after EVERY gesture, in turn: a section comes in ABOVE the rest (every
 * address below shifts), a line goes, the section goes and the line returns. The workspace is made and left by `__domvec.session`, so the reader's store is never
 * opened. Integrity is asked 0.5 s after the change, then until it holds or 12 s pass: what the first ask
 * saw is reported with how long it lasted, what never healed is a LASTING fault.
 */
import http from "node:http";
import { writeFileSync } from "node:fs";
import { evaluate } from "./cdp.mjs";

const args = process.argv.slice(2);
const opt = (n, d) => (args.includes("--" + n) ? Number(args[args.indexOf("--" + n) + 1]) : d);
const OUT = args.includes("--out") ? args[args.indexOf("--out") + 1] : new URL("../build_analytics/chains.json", import.meta.url).pathname.replace(/^\/(\w:)/, "$1");

const WORDS = "loom shuttle warp weft selvage madder indigo weld spindle distaff heddle treadle bobbin fulling teasel carding".split(" ");
const page = (n) => {
  const para = (k) => WORDS.map((w, i) => `${w} ${WORDS[(i * k + n) % 16]}`).join(" ") + ` part ${k} of page ${n}.`;
  const sec = (k) => `<section><h2>Part ${k} of ${n}</h2><p>${para(k)}</p><ul><li>${para(k + 20)}</li><li>${para(k + 40)}</li><li>short line ${k}</li></ul><button>Press ${k}</button></section>`;
  return `<!doctype html><title>Chain page ${n}</title><main>${[1, 2, 3, 4, 5, 6].map(sec).join("")}</main><script>
    var put=null, gone=null, n=0, m=document.querySelector("main"), list=function(){ return m.querySelectorAll("section")[put ? 3 : 2].querySelector("ul"); };
    (function wait(){ fetch("/change").then(function(r){ return r.text(); }).then(function(k){ if (!k) return; n++;
      if (n%3===2) { gone=list().lastChild; gone.remove(); }
      else if (n%3===0) { list().appendChild(gone); put.remove(); put=null; }
      else { put=document.createElement("section"); put.innerHTML="<h2>New "+k+"</h2><p>${para(60)} change "+k+"</p>"; m.insertBefore(put, m.firstChild); }
    }).then(wait, function(){ setTimeout(wait, 500); }); })();</script>`;
};
const waiting = new Set();
/** The open page changes now, in turn: a section comes in above the rest, a line goes, the section goes again. */
let changes = 0, seen = 0;                     // `seen`: changes since the open page loaded
const change = () => { changes++; seen++; for (const r of waiting) r.end(String(changes)); waiting.clear(); };
const server = http.createServer((q, r) => {
  if (q.url === "/change") { waiting.add(r); r.on("close", () => waiting.delete(r)); return; }
  seen = 0; r.setHeader("content-type", "text/html"); r.end(page(Number(q.url.match(/\d+/)?.[0] || 1))); });
await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
const SITE = `http://127.0.0.1:${server.address().port}`;

const SETTLE = opt("settle", 500);
let turn = 0;
/** The 13 gestures, each with an argument that means something wherever the app stands. */
const ACTS = {
  open: () => `D.act("open", ${JSON.stringify(["graph", "browser"][turn % 2])})`,
  reveal: () => `D.act("reveal", ${JSON.stringify(["graph", "browser"][turn % 2])})`,
  scan: () => `D.act("scan", {})`,
  navigate: () => `D.act("navigate", ${JSON.stringify(`${SITE}/${1 + (turn % 3)}`)})`,
  unfold: () => `D.act("unfold")`,
  click: () => `(async () => { const n = (G()?.graph?.graphData().nodes || []).filter((x) => x.level === "chunk"); return n.length ? D.act("click", n[${turn} % n.length].id) : D.act("click", "none"); })()`,
  retrieve: () => `D.act("retrieve", ${JSON.stringify(WORDS[turn % 16])})`,
  reload: () => `D.act("reload")`,
  view: () => `D.act("view", ${JSON.stringify(["atlas", "map"][turn % 2])})`,
  checks: () => `(async () => { const r = await D.act("checks", { ids: ["G-516"] }); for (let i = 0; i < 120 && D.verify.state().running; i++) await sleep(500); return r; })()`,
  pipebox: () => `D.act("pipebox", "toggle")`,
  pin: () => `D.act("pin", ${JSON.stringify(`/html/body/main/section[${turn % 3 ? (seen % 3 ? 7 : 6) : 3}]/p`)})`,
  unpin: () => `D.act("unpin", "all")`,
};
const NAMES = Object.keys(ACTS);

/** One gesture, then integrity until it holds. The app may reload under us, so nothing is kept in the page. */
async function step(name) {
  turn++;
  const t0 = Date.now();
  let did;
  try {
    did = await evaluate(`(async () => { const D = window.__domvec, sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      const G = () => app.workspace.getLeavesOfType("domvec-graph-view")[0]?.view;
      const r = await ${ACTS[name]()}; return r?.result || r; })()`, { timeout: 120000 });
  } catch (e) { did = { threw: String(e).slice(0, 200) }; }
  change();
  await new Promise((r) => setTimeout(r, SETTLE));   // the change is part of the step; later than this a re-read hides a fault the reader saw
  let got = null, asked = 0, first = null, asking = Date.now();
  for (const end = Date.now() + 12000; ;) {
    asked++;
    try { got = await evaluate(`window.__domvec.integrity()`, { timeout: 30000 }); } catch (e) { got = { ok: false, problems: ["integrity did not answer: " + String(e).slice(0, 120)] }; }
    first ??= got.problems;
    if (got.ok || Date.now() > end) break;
    await new Promise((r) => setTimeout(r, 700));
  }
  // a chain over an empty store holds every invariant and tests none
  if (name === "scan" && got.ok && !(got.pages && got.chunks)) got.problems = ["the page was scanned and the store holds no chunk of it"];
  return { name, ms: Date.now() - t0, asked, first, healedMs: first.length && got.ok ? Date.now() - asking : 0, did: JSON.stringify(did || {}).slice(0, 160), problems: got.problems, pages: got.pages, chunks: got.chunks, drawn: got.drawn, mapped: got.mapped };
}

/** Every ordered pair once: a closed walk through the complete graph on 13 gestures, loops included (Hierholzer). */
function pairWalk() {
  const left = new Map(NAMES.map((a) => [a, NAMES.slice()])), stack = ["navigate"], walk = [];
  while (stack.length) {
    const next = left.get(stack.at(-1));
    if (next.length) stack.push(next.pop()); else walk.push(stack.pop());
  }
  return walk.reverse();
}
const rng = (seed) => () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };

const kind = (p) => p.replace(/\b[0-9a-f]{12,16}\b|https?:\S+|\d+/g, "").replace(/, e\.g.*|: .*/, "");   // a problem without its numbers and names
async function run(label, chain, stopAtFault = null) {
  const steps = [];
  for (const name of chain) {
    const s = await step(name);
    steps.push(s);
    if (s.problems.length) console.log(`  ${label} step ${steps.length} ${steps.at(-2)?.name || "-"} > ${name}: ${s.problems.slice(0, 3).join(" | ")}`);
    if (stopAtFault && stopAtFault(s)) break;
  }
  return { label, steps, faults: steps.filter((s) => s.problems.length).length, pairs: new Set(steps.slice(1).map((s, i) => steps[i].name + ">" + s.name)).size };
}
const pins = () => evaluate(`(app.workspace.getLeavesOfType("domvec-browser-view").map((l) => l.view).find((v) => v?.pinnedState)?.pinnedState() || []).length`);
if (await pins()) { console.log("the reader has pins open: unpin them first, a throwaway workspace would lose them"); process.exit(2); }
const READER = await evaluate(`(() => { try { return app.workspace.getLeavesOfType("domvec-browser-view")[0]?.view?.webview?.getURL() || ""; } catch { return ""; } })()`);
/** The reader's own store, by its pages: no page of this runner may ever be in it (8 were, from its first versions). */
const READER_STORE = await evaluate(`String(app.plugins.getPlugin("domvec-bridge").settings.sidecar).split("/").slice(0, 3).join("/")`);
const leaked = async () => (await (await fetch(READER_STORE + "/layout?dims=3&level=page")).json()).nodes.filter((n) => String(n.url).startsWith(SITE)).map((n) => n.url);
const fresh = async () => { await evaluate(`window.__domvec.act("unpin", "all")`); const s = await evaluate(`window.__domvec.session.empty()`, { timeout: 300000 }); if (s.kind !== "empty") throw new Error("no throwaway workspace: " + s.phase);
  // the three pages read, embedded and placed first: over a graph that can draw nothing, its half of integrity() tests nothing
  for (const n of [1, 2, 3]) { await evaluate(`window.__domvec.act("navigate", "${SITE}/${n}")`, { timeout: 60000 }); await evaluate(`window.__domvec.act("scan", {})`, { timeout: 60000 }); await new Promise((r) => setTimeout(r, 1500)); }
  const placed = `(async () => { const b = String(app.plugins.getPlugin("domvec-bridge").settings.sidecar).split("/").slice(0, 3).join("/"); const h = await (await fetch(b + "/health")).json(), l = await (await fetch(b + "/layout?dims=3&level=chunk")).json(); return { left: h.chunks_without_vector, placed: (l.nodes || []).length }; })()`;
  for (let i = 0; i < 60; i++) { const p = await evaluate(placed, { timeout: 30000 }).catch(() => ({})); if (p.left === 0 && p.placed >= 15) return; await new Promise((r) => setTimeout(r, 1000)); }
  console.log("  the graph was never placed: this run says nothing about it"); };

const flag = (on, js) => evaluate(`(${js})(${on})`, { timeout: 20000 });
const side = (name) => `async (on) => { const b = String(app.plugins.getPlugin("domvec-bridge").settings.sidecar).split("/").slice(0, 3).join("/"); await fetch(b + "/plant", { method: "POST", headers: { "Content-Type": "application/json", "X-Domvec-Client": "obsidian-plugin" }, body: JSON.stringify({ name: "${name}", on }) }); }`;
/** Five faults of the kinds that were real: each is planted in the layer that would make it. */
const PLANTS_ALL = {
  "a moved chunk is kept under both addresses (store)": side("keep-renamed"),
  "a removed line is not written (store)": side("loss-not-dirty"),
  "the page's map keeps a retired chunk (browser)": `(on) => { window.__domvecPlantMapKeepsRetired = on; }`,
  "the graph keeps a retired chunk's node (3D)": `(on) => { window.__domvecPlantNodeKeepsRetired = on; }`,
  "a pin is not moved with its chunk (browser)": `(on) => { window.__domvecPlantPinKeepsRetired = on; }`,
};
const only = args.includes("--only") ? args[args.indexOf("--only") + 1] : "";
const PLANTS = Object.fromEntries(Object.entries(PLANTS_ALL).filter(([k]) => k.includes(only)));
/** What each fault must be NAMED as: another problem in the same chain is not a catch. */
const NAMED = { "a moved": /stored twice/, "a removed": /other text/, "the page's map": /the page's map names/, "the graph": /drawn that the store does not hold/, "a pin": /^pin .* gone/ };
const SHORT = ["navigate", "scan", "unfold", "pin", "unpin", "pin", "scan", "scan", "scan"];   // on one page: its changes are what the faults need

const out = { at: new Date().toISOString(), gestures: NAMES.length, runs: [], plants: [] };
try {
  if (args.includes("--plants")) {
    await fresh(); const clean = await run("clean", SHORT); out.plants.push({ fault: "none", caught: clean.faults > 0, steps: clean.steps });
    const usual = new Set(clean.steps.flatMap((s) => s.first.map(kind)));
    for (const [fault, js] of Object.entries(PLANTS)) {
      await fresh(); await flag(true, js);
      const own = Object.entries(NAMED).find(([k]) => fault.startsWith(k))[1];
      // a write still under way also reads as "other text" for under a second: that fault counts only when it lasts
      const caughtBy = (s) => (fault.startsWith("a removed") ? s.problems : s.first).filter((p) => own.test(p) && !usual.has(kind(p)));
      const r = await run(fault, SHORT, (s) => caughtBy(s).length), seen = caughtBy(r.steps.at(-1)); await flag(false, js);
      // caught only by a KIND of problem the same chain never has without the fault
      out.plants.push({ fault, caught: seen.length > 0, by: seen.slice(0, 2), lastedMs: r.steps.at(-1).healedMs || "to the end", step: r.steps.length, steps: r.steps });
      console.log(seen.length ? "CAUGHT" : "MISSED", fault, seen[0] ? `at step ${r.steps.length}: ${seen[0]} (lasted ${r.steps.at(-1).healedMs || "over 12000"} ms)` : "");
    }
  }
  if (args.includes("--chain")) { await fresh(); const r = await run("chain", args[args.indexOf("--chain") + 1].split(",")); out.runs.push(r);
    for (const s of r.steps) console.log(`${s.name}: ${s.chunks} stored, ${s.drawn} drawn, ${s.mapped} mapped; ${s.did}`);
    // the store's own diffs: which capture named what retired, renamed or kept
    const ds = await evaluate(`fetch(String(app.plugins.getPlugin("domvec-bridge").settings.sidecar).split("/").slice(0, 3).join("/") + "/diffs").then((r) => r.json())`);
    for (const d of ds.diffs) console.log(JSON.stringify(d, (k, v) => (typeof v === "string" && /^[0-9a-f]{16}$/.test(v) ? v.slice(0, 6) : v))); }
  if (args.includes("--pairs")) { await fresh(); out.runs.push(await run("pairs", pairWalk())); }
  for (let i = 0; i < opt("random", 0); i++) {
    const seed = opt("seed", 1) + i, r = rng(seed); await fresh();
    out.runs.push({ seed, ...(await run("seed " + seed, ["navigate", ...Array.from({ length: opt("steps", 40) - 1 }, () => NAMES[Math.floor(r() * NAMES.length)])])) });
  }
} finally {
  await evaluate(`window.__domvec.act("unpin", "all")`).catch(() => 0);
  await evaluate(`window.__domvec.session.reader()`, { timeout: 120000 }).catch((e) => console.log("back to the reader's workspace FAILED: " + e));
  if (/^https?:/.test(READER) && !READER.startsWith("http://127.")) await evaluate(`window.__domvec.act("navigate", ${JSON.stringify(READER)})`).catch(() => 0);
  await new Promise((r) => setTimeout(r, 4000));   // a late capture lands before the count
  out.leaked = await leaked().catch((e) => ["not checked: " + e]);
  console.log(out.leaked.length ? "LEAKED into the reader's store: " + out.leaked.join(", ") : "the reader's store holds none of these pages");
  server.close(); server.closeAllConnections?.();
}
writeFileSync(OUT, JSON.stringify(out, null, 1));
for (const r of out.runs) console.log(`${r.label}: ${r.steps.length} steps, ${r.pairs} ordered pairs, ${r.faults} steps with a lasting fault, ${r.steps.filter((s) => s.healedMs).length} with one that healed (longest ${Math.max(0, ...r.steps.map((s) => s.healedMs))} ms), ${Math.round(r.steps.reduce((a, s) => a + s.ms, 0) / 1000)} s`);
if (out.plants.length) console.log(`planted: ${out.plants.filter((p) => p.fault !== "none" && p.caught).length} of ${out.plants.length - 1} caught; clean run ${out.plants[0].caught ? "NOT clean" : "clean"}`);
process.exit(0);
