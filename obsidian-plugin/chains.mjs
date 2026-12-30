/**
 * Chained interactions (PLUGIN_GOAL 300; docs/INTERACTION_HARNESS.md): the 13 named gestures of `harness.ts`, one after
 * another in a THROWAWAY workspace, with `integrity()` asked after every step.
 *
 *   node chains.mjs --pairs                 every ordered pair of gestures (169), as one closed walk
 *   node chains.mjs --random 5 --steps 40   seeded chains; a failure prints its seed and step
 *   node chains.mjs --chain navigate,scan   these gestures, in this order (a repro)
 *   node chains.mjs --plants                each planted fault, over a short chain: is it caught?
 *   node chains.mjs --lag [--busy]          every gesture three times over a COPY of the reader's store: how long each took and what
 *                                           the frames did; --busy: while pages grow and the model writes (327)
 *   node chains.mjs --twice --chain a,b     the chain run twice from the same start: the same states and places after each step?
 *   node chains.mjs --lag-plants            a slow preview, a gesture that moves what is not its own, a second run that differs
 * Every step is followed frame by frame (`src/track.ts`); a state element that a gesture may not change (`MAY`) and did is a fault.
 *   options: --pages URL,URL (these instead of the twelve), --copy (over a copy of the reader's store), --seed N, --out FILE (default build_analytics/chains.json)
 *
 * It browses REAL pages (`PAGES`), which change as they please. With `--shim`, and for planted faults, it browses its own: that one changes under the reader after EVERY gesture, in turn: a section comes in ABOVE the rest (every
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
  const para = (k) => WORDS.map((w, i) => `${w} ${WORDS[(i * k + n) % 16]}`).join(" ") + ` part ${k} of page ${n} at ${server.address().port}.`;
  const sec = (k) => `<section><h2>Part ${k} of ${n}</h2><p>${para(k)}</p><ul><li>${para(k + 20)}</li><li>${para(k + 40)}</li><li>short line ${k}</li></ul><button>Press ${k}</button></section>`;
  return `<!doctype html><title>Chain page ${n}</title><main>${[1, 2, 3, 4, 5, 6].map(sec).join("")}</main><script>
    var put=null, gone=null, n=0, m=document.querySelector("main"), list=function(){ return m.querySelectorAll("section")[put ? 3 : 2].querySelector("ul"); };
    (function wait(){ fetch("/change").then(function(r){ return r.text(); }).then(function(k){ if (!k) return; n++;
      if (n%3===2) { gone=list().lastChild; gone.remove(); }
      else if (n%3===0) { list().appendChild(gone); put.remove(); put=null; }
      else { put=document.createElement("section"); put.innerHTML="<h2>New "+k+"</h2><p>${para(60)} change "+k+"</p>"; m.insertBefore(put, m.firstChild); }
    }).then(wait, function(){ setTimeout(wait, 500); }); })();
    if (${BUSY}) { var grown=0, iv=setInterval(function(){ if (++grown>80) return clearInterval(iv); var s=document.createElement("section"); s.innerHTML="<h2>Grown "+grown+" of ${n}</h2><p>${para(70)} "+grown+"</p>"; m.appendChild(s); }, 300); }</script>`;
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
/** Real pages (327: "an assortment of *real* webpages, not test shims"): long prose, a list, tables, code, ads, a feed of pictures, prices that
 *  tick. The runner's own page only where a planted fault needs a change made on time (`--plants`, `--lag-plants`, `--shim`). */
const SHIM = ["--plants", "--lag-plants", "--shim"].some((x) => process.argv.includes(x));
const PAGES = SHIM ? [1, 2, 3].map((n) => `${SITE}/${n}`) : ["https://en.wikipedia.org/wiki/Radix_tree", "https://news.ycombinator.com/", "https://www.w3schools.com/html/html_tables.asp",
  "https://arxiv.org/list/cs.LG/recent", "https://daily.bandcamp.com/", "https://docs.python.org/3/library/asyncio-task.html", "https://developer.mozilla.org/en-US/docs/Web/API/ShadowRoot",
  "https://github.com/python/cpython", "https://www.npr.org/", "https://www.gutenberg.org/browse/scores/top", "https://huggingface.co/models", "https://coinmarketcap.com/"];
const WARM = PAGES.slice(0, 3);   // read, embedded and placed first
if (args.includes("--pages")) PAGES.splice(0, PAGES.length, ...args[args.indexOf("--pages") + 1].split(","));
let went = 0;

const BUSY = args.includes("--busy"), TWICE = args.includes("--twice") || args.includes("--lag-plants"), COPY = args.includes("--copy") || args.includes("--lag");
const SETTLE = opt("settle", 500);
let turn = 0;
/** The 13 gestures, each with an argument that means something wherever the app stands. */
const ACTS = {
  open: () => `D.act("open", ${JSON.stringify(["graph", "browser"][turn % 2])})`,
  reveal: () => `D.act("reveal", ${JSON.stringify(["graph", "browser"][turn % 2])})`,
  scan: () => `D.act("scan", {})`,
  // busy: the page is scanned while the next gestures run
  navigate: () => SHIM ? `D.act("navigate", ${JSON.stringify(PAGES[turn % 3])})` : `(async () => { const r = await D.act("navigate", ${JSON.stringify(PAGES[went++ % PAGES.length])}); ${BUSY ? "void D.act('scan', {});" : ""} return r; })()`,
  unfold: () => `D.act("unfold")`,
  click: () => `(async () => { const n = (G()?.graph?.graphData().nodes || []).filter((x) => x.level === "chunk" && /^https?:/.test(x.url)); return n.length ? D.act("click", n.map((x) => String(x.id)).sort()[${turn * 7919} % n.length]) : D.act("click", "none"); })()`,
  // 327: the 3D preview, the chunk view, a chunk fence in a note, each timed to the moment its words are there
  hover: () => `(async () => { const v = G(), ids = v.graph.graphData().nodes.filter((x) => !x.force && x.level === "chunk" && /^https?:/.test(x.url) && /^[0-9a-f]{16}$/.test(String(x.id))); if (!ids.length) return { none: true };
    const n = ids.sort((a, b) => (String(a.id) < String(b.id) ? -1 : 1))[${turn * 7919} % ids.length], t0 = performance.now(); ${"$"}{PLANT}
    v.previewNode(n); for (;;) { const e = v.hoverPopover?.hoverEl; if (e?.isConnected && e.offsetHeight > 20 && v.previewCid === n.id && (e.querySelector("iframe")?.contentDocument?.body?.innerText || e.querySelector("iframe")?.contentDocument?.images?.length || e.innerText.length > 24)) break; if (performance.now() - t0 > 5000) return { ms: 5000, empty: n.id }; await new Promise((r) => setTimeout(r, 4)); }
    return { ms: Math.round(performance.now() - t0), id: n.id }; })()`.replace("${PLANT}", planted === "slow" ? "const e = performance.now() + 150; while (performance.now() < e);" : planted === "leak" ? "v.searchField.input.value = 'left behind';" : ""),
  level: () => `(async () => { const v = G(), was = v.level, b = [...v.containerEl.querySelectorAll(".domvec-graph-bar button")].find((x) => /^(pages|chunks)$/.test(x.textContent.trim())), t0 = performance.now(); b.click();
    const n0 = v.graph.graphData().nodes.length, chunks = () => v.graph.graphData().nodes.filter((x) => x.level === "chunk" && !x.force).length; for (let i = 0; i < 400 && !(v.level !== was && (v.level === "chunk" ? chunks() > Math.max(20, n0 / 2) && v.graph.graphData().nodes.length !== n0 : v.graph.graphData().nodes.length !== n0)); i++) await sleep(25); return { ms: Math.round(performance.now() - t0), level: v.level, drawn: v.graph.graphData().nodes.length }; })()`,
  fence: () => `(async () => { const v = G(), all = v.graph.graphData().nodes.filter((x) => !x.force && /^[0-9a-f]{16}$/.test(String(x.id))).map((x) => x.id).sort(); const n = all[${turn * 7919} % all.length]; if (!n) return { none: true };
    const F = String.fromCharCode(96).repeat(3), path = "domvec-checks/track ${turn}.md", l = app.workspace.getLeaf("tab"), g = app.workspace.getLeavesOfType("domvec-graph-view")[0], f = await app.vault.create(path, ["# track", "", F + "chunk", "cid: " + n, F, "", "end", ""].join(String.fromCharCode(10)));
    try { const t0 = performance.now(); await l.openFile(f, { state: { mode: "source" } }); let el; for (let i = 0; i < 600 && !(el = l.view.containerEl.querySelector(".domvec-chunk-cell-dual"))?.dataset.form; i++) await sleep(10); return { ms: Math.round(performance.now() - t0), form: el?.dataset.form || "never drawn", id: n }; }
    finally { l.detach(); await app.workspace.revealLeaf(g); await app.vault.delete(f); } })()`,
  retrieve: () => `D.act("retrieve", ${JSON.stringify(WORDS[turn % 16])})`,
  reload: () => `D.act("reload")`,
  view: () => `D.act("view", ${JSON.stringify(["atlas", "map"][turn % 2])})`,
  checks: () => `(async () => { const r = await D.act("checks", { ids: ["G-516"] }); for (let i = 0; i < 120 && D.verify.state().running; i++) await sleep(500); return r; })()`,
  pipebox: () => `D.act("pipebox", "toggle")`,
  pin: () => !SHIM ? `D.act("pin", { x: ${200 + 40 * (turn % 9)}, y: ${200 + 30 * (turn % 7)} })` : `D.act("pin", ${JSON.stringify(`/html/body/main/section[${turn % 3 ? (seen % 3 ? 7 : 6) : 3}]/p`)})`,
  unpin: () => `D.act("unpin", "all")`,
};
const NAMES = Object.keys(ACTS);
let planted = "";
/** What each gesture may move; the rest must stand (persistence). The page changes under every step, so `preview` and `panels` of a chunk that went may close. */
const MAY = { open: "", reveal: "", scan: "", navigate: "page panels preview", unfold: "panels level", click: "panels page preview", retrieve: "search panels", reload: "preview menus", view: "view preview", checks: "*",
  pipebox: "", pin: "pins panels", unpin: "pins panels", hover: "preview", level: "level preview panels", fence: "fences" };

/** One gesture, then integrity until it holds. The app may reload under us, so nothing is kept in the page. */
async function step(name) {
  turn++;
  const t0 = Date.now(), before = await evaluate(`window.__domvec.track.state()`, { timeout: 20000 }).catch(() => null);
  let did, tr = null;
  await evaluate(`window.__domvec.track.start()`).catch(() => 0);
  try {
    did = await evaluate(`(async () => { const D = window.__domvec, sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      const G = () => app.workspace.getLeavesOfType("domvec-graph-view")[0]?.view;
      const r = await ${ACTS[name]()}; return r?.result || r; })()`, { timeout: 120000 });
  } catch (e) { did = { threw: String(e).slice(0, 200) }; }
  if (SHIM) change();
  await new Promise((r) => setTimeout(r, SETTLE));   // the change is part of the step; later than this a re-read hides a fault the reader saw
  tr = await evaluate(`(() => { const T = window.__domvec.track; try { return T.stop(${TWICE}); } catch { return { state: T.state(), moves: [], frames: [], nodes: {} }; } })()`, { timeout: 30000 }).catch(() => null);
  const may = MAY[name], stray = !tr || !before || may === "*" ? [] : [...new Set([...tr.moves.map((m) => m.key), ...Object.keys(before).filter((k) => k !== "camera" && before[k] !== tr.state[k])])].filter((k) => !may.split(" ").includes(k));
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
  const fr = (tr?.frames || []).slice(1).sort((a, b) => a - b), at = (x) => (fr.length ? Math.round(fr[Math.min(fr.length - 1, Math.floor(fr.length * x))]) : null);
  const strays = stray.map((k) => `${name} moved ${k}: ${JSON.stringify(before[k]).slice(0, 90)} to ${JSON.stringify(tr.state[k]).slice(0, 90)}`);
  return { name, took: did?.ms ?? null, frame: { n: fr.length, p50: at(0.5), p95: at(0.95), worst: at(1), over100: fr.filter((f) => f > 100).length }, moves: tr?.moves || [], nodes: tr?.nodes, state: tr?.state, places: tr?.places, long: tr?.long || [], jitters: tr?.jitters || [], strays, ms: Date.now() - t0, asked, first, healedMs: first.length && got.ok ? Date.now() - asking : 0, did: JSON.stringify(did || {}).slice(0, 160), problems: got.problems, pages: got.pages, chunks: got.chunks, drawn: got.drawn, mapped: got.mapped };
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
/** The hand on the mouse: this runner's own presses never move the machine's pointer. */
const HAND = `(() => { const { screen, getCurrentWindow } = require("@electron/remote"), p = screen.getCursorScreenPoint(), b = getCurrentWindow().getBounds();
  return getCurrentWindow().isFocused() && p.x >= b.x && p.y >= b.y && p.x < b.x + b.width && p.y < b.y + b.height ? p.x + "," + p.y : ""; })()`;
let hand = await evaluate(HAND);
/** The reader is using the app: the run waits until their pointer has rested for a minute, then goes on. */
async function handsOff() {
  let now = await evaluate(HAND);
  if (!now || now === hand) return;
  console.log("  waiting: the reader is using the window");
  for (let rest = 0; rest < 12;) { hand = now; await new Promise((r) => setTimeout(r, 5000)); now = await evaluate(HAND); rest = !now || now === hand ? rest + 1 : 0; }
  hand = now || hand;
}
async function run(label, chain, stopAtFault = null) {
  const steps = [];
  for (const name of chain) {
    await handsOff();
    const s = await step(name);
    steps.push(s);
    if (s.problems.length) console.log(`  ${label} step ${steps.length} ${steps.at(-2)?.name || "-"} > ${name}: ${s.problems.slice(0, 3).join(" | ")}`);
    // a node the store does not hold: which page, what the page's map and the store say of it, and which worker answered
    if (s.problems.some((p) => /does not hold/.test(p))) console.log("    " + JSON.stringify(await evaluate(`(async () => { const v = app.workspace.getLeavesOfType("domvec-graph-view")[0].view, b = app.workspace.getLeavesOfType("domvec-browser-view").map((l) => l.view).find((x) => x?.pinnedState);
      const base = String(app.plugins.getPlugin("domvec-bridge").settings.sidecar).split("/").slice(0, 3).join("/"), h = await (await fetch(base + "/health")).json(), url = b?.pipebox?.map?.url, short = (l) => l.map((c) => String(c).slice(0, 6));
      const nodes = v.graph.graphData().nodes.filter((n) => !n.force && n.level === "chunk"), held = new Set(await v.sidecar.pageDraws(url));
      return { url, pid: h.pid, up: h.uptime_s ?? h.launch?.started, map: short(b.pipebox.map.cids()), store: short([...held]), drawn: nodes.filter((n) => n.url === url).map((n) => [String(n.id).slice(0, 6), String(n.md || n.name || n.title || "").slice(0, 30)]) }; })()`, { timeout: 30000 }).catch(String)));
    for (const x of s.strays) console.log(`  ${label} step ${steps.length} STATE ${x}`);
    for (const x of s.nodes?.thrown || []) console.log(`  ${label} step ${steps.length} THROWN ${JSON.stringify(x)}`);
    for (const x of s.jitters) console.log(`  ${label} step ${steps.length} ${name} JITTER ${x.kind} ${x.key} at ${x.at} ms: ${x.what} (frame ${x.frame_ms} ms)`);
    for (const x of s.long) console.log(`  ${label} step ${steps.length} ${name} ${String(s.state?.page).slice(0, 60)} LONG ${x.ms} ms (render ${x.render_ms}): ${x.scripts.map((k) => `${k.ms} ${k.inv} ${k.src}${k.layout_ms ? " layout " + k.layout_ms : ""}`).join("; ") || "no script"}`);
    if (stopAtFault && stopAtFault(s)) break;
  }
  return { label, steps, faults: steps.filter((s) => s.problems.length).length, pairs: new Set(steps.slice(1).map((s, i) => steps[i].name + ">" + s.name)).size };
}
/** The server's own phases since the run began, each apart: what a slow place waits for (median / 95th / worst, ms). */
async function phases() {
  const p = await evaluate(`fetch(String(app.plugins.getPlugin("domvec-bridge").settings.sidecar).split("/").slice(0, 3).join("/") + "/profile").then((r) => r.json())`, { timeout: 30000 }), out = {};
  for (const ring of ["capture", "project", "embed_batch", "projector_batch"]) for (const row of Array.isArray(p[ring]) ? p[ring] : []) for (const [k, v] of Object.entries({ ...row, ...(row.phases || {}) }))
    if (typeof v === "number" && /^(ms|lock|encode|place|decode|absorb|render|diff|store|lock_wait|total|embed|place_ms|ms_\w+)$/.test(k)) ((out[ring] ??= {})[k] ??= []).push(v);
  for (const [ring, ks] of Object.entries(out)) for (const [k, l] of Object.entries(ks)) { l.sort((x, y) => x - y); ks[k] = [l.length, ...[0.5, 0.95, 1].map((f) => Math.round(l[Math.min(l.length - 1, Math.floor(l.length * f))]))]; }
  for (const [ring, ks] of Object.entries(out)) console.log(`${ring}: ` + Object.entries(ks).filter(([, v]) => v[3] >= 20).sort((x, y) => y[1][3] - x[1][3]).slice(0, 9).map(([k, v]) => `${k} ${v[1]}/${v[2]}/${v[3]}`).join(", ") + ` (${Math.max(...Object.values(ks).map((v) => v[0]))} calls)`);
  return out;
}
const pins = () => evaluate(`(app.workspace.getLeavesOfType("domvec-browser-view").map((l) => l.view).find((v) => v?.pinnedState)?.pinnedState() || []).length`);
if (await pins()) { console.log("the reader has pins open: unpin them first, a throwaway workspace would lose them"); process.exit(2); }
/** The browser cell blank, and its last page forgotten: a page of this run came back at every reload. */
const FORGET = `(async () => { await window.__domvec.act("navigate", "about:blank"); const KEY = "domvec-browser-tab-urls", m = JSON.parse(localStorage.getItem(KEY) || "{}");
  for (const l of app.workspace.getLeavesOfType("domvec-browser-view")) { l.view.ownUrl = ""; delete m[l.id]; } localStorage.setItem(KEY, JSON.stringify(m)); app.saveLocalStorage("domvec-browser-last", ""); app.workspace.requestSaveLayout(); return true; })()`;
/** What the reader's graph showed when the run began. */
const STOOD = await evaluate(`window.__domvec.track.state()`);
const READER = await evaluate(`(() => { try { return app.workspace.getLeavesOfType("domvec-browser-view")[0]?.view?.webview?.getURL() || ""; } catch { return ""; } })()`);
/** The reader's own store, by its pages: no page of this runner may ever be in it (8 were, from its first versions). */
const READER_STORE = await evaluate(`String(app.plugins.getPlugin("domvec-bridge").settings.sidecar).split("/").slice(0, 3).join("/")`);
const pagesOf = async () => (await (await fetch(READER_STORE + "/layout?dims=3&level=page")).json()).nodes.map((n) => String(n.url));
const HAD = new Set(await pagesOf()), leaked = async () => (await pagesOf()).filter((u) => !HAD.has(u) && PAGES.some((p) => u.startsWith(p)));
const fresh = async () => { await evaluate(`window.__domvec.act("unpin", "all")`); const s = await evaluate(`window.__domvec.session.empty(${COPY})`, { timeout: 300000 }); if (s.kind !== "empty") throw new Error("no throwaway workspace: " + s.phase);
  // the three pages read, embedded and placed first: over a graph that can draw nothing, its half of integrity() tests nothing
  went = args.includes("--pages") ? 0 : 2; for (const p of WARM) { await evaluate(`window.__domvec.act("navigate", "${p}")`, { timeout: 60000 }); await evaluate(`window.__domvec.act("scan", {})`, { timeout: 120000 }); await new Promise((r) => setTimeout(r, 1500)); }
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
  /** Two runs of one chain from the same start: which steps ended in other states, and how many of the shared nodes stand elsewhere (over 1% of the map). */
  const compare = (a, b) => a.steps.map((s, i) => { const t = b.steps[i], keys = Object.keys(s.state || {}).filter((k) => k !== "camera" && s.state[k] !== t?.state?.[k]);
    const ids = Object.keys(s.places || {}).filter((k) => t?.places?.[k]), xs = ids.map((k) => s.places[k][0]), size = Math.max(1, Math.max(...xs) - Math.min(...xs));
    const off = ids.filter((k) => Math.hypot(...s.places[k].map((x, j) => x - t.places[k][j])) > size / 100).length;
    return { step: i + 1, name: s.name, keys, shared: ids.length, only_one: Object.keys(s.places || {}).length + Object.keys(t?.places || {}).length - 2 * ids.length, elsewhere: off }; });
  const twice = async (chain, second = "") => { await fresh(); turn = 0; planted = ""; const a = await run("first", chain); await fresh(); turn = 0; planted = second; const b = await run("second", chain); planted = ""; const c = compare(a, b);
    for (const s of [...a.steps, ...b.steps]) delete s.places;
    for (const x of c) console.log(`${x.keys.length || x.elsewhere || x.only_one ? "DIFFERS" : "same"} step ${x.step} ${x.name}: ${x.keys.map((k) => `${k} ${a.steps[x.step - 1].state[k]} / ${b.steps[x.step - 1].state[k]}`).join("; ").slice(0, 200)} ${x.elsewhere} of ${x.shared} nodes elsewhere, ${x.only_one} in one run only`);
    return { a, b, c }; };
  const table = (steps) => { for (const n of NAMES) { const s = steps.filter((x) => x.name === n); if (!s.length) continue; const t = s.map((x) => x.took).filter((x) => x !== null).sort((x, y) => x - y);
    console.log(`${n.padEnd(9)} took ${t.length ? `${t[t.length >> 1]} (worst ${t.at(-1)})` : "-"} ms; frames p50 ${Math.max(...s.map((x) => x.frame.p50 ?? 0))} p95 ${Math.max(...s.map((x) => x.frame.p95 ?? 0))} worst ${Math.max(...s.map((x) => x.frame.worst ?? 0))} ms, ${s.reduce((k, x) => k + x.frame.over100, 0)} over 100; ${s.at(-1).nodes?.drawn ?? "?"} nodes drawn, ${s.at(-1).nodes?.most_moved ?? "?"} moved at once; ${[...new Set(s.flatMap((x) => x.moves.map((m) => m.key)))].join(" ") || "no state"} changed`); } };
  if (args.includes("--lag")) { await fresh();
    if (BUSY) await evaluate(`(() => { window.__domvecChainBusy = true; const p = app.plugins.plugins["domvec-bridge"], st = window.__domvecChainModel = { turns: 0, gaps: [] }; (async () => { while (window.__domvecChainBusy) { let l = 0; await p.sidecar.chatStream("Write twelve full sentences about how a patricia trie stores the addresses of a web page.", [], () => { const n = performance.now(); if (l) st.gaps.push(n - l); l = n; }, undefined, { history: [] }).catch(() => new Promise((r) => setTimeout(r, 1000))); st.turns++; } })(); })()`);
    const r = await run(BUSY ? "busy" : "lag", ["navigate", "scan", ...[1, 2, 3].flatMap((k) => ["hover", "click", "hover", "fence", "retrieve", "hover", ...["navigate", "scan", "hover", "navigate", "scan", "click", "navigate", "scan", "hover", "navigate", "scan", "hover"], "level", "level", "view", "view", "pin", "hover", "unpin", ...(k < 3 ? ["level"] : [])])]);
    if (BUSY) { r.model = await evaluate(`(() => { window.__domvecChainBusy = false; const m = window.__domvecChainModel, g = m.gaps.sort((a, b) => a - b); return { turns: m.turns, pieces: g.length, gap_p50: Math.round(g[g.length >> 1] || 0), gap_p95: Math.round(g[Math.floor(g.length * 0.95)] || 0) }; })()`); console.log("model", JSON.stringify(r.model)); }
    table(r.steps); out.runs.push(r); r.phases = await phases(); }
  if (args.includes("--lag-plants")) { const chain = ["navigate", "level", "hover", "hover", "hover"], hov = (r) => r.steps.filter((s) => s.name === "hover");
    const base = await twice(chain), leak = await twice(chain, "leak"); await fresh(); turn = 0; planted = "slow"; const slow = await run("slow", chain); planted = "";
    const med = (r) => hov(r).map((s) => s.took).sort((x, y) => x - y)[1];
    out.plants = [{ fault: "none", caught: base.a.steps.concat(base.b.steps).some((s) => s.strays.length) || base.c.some((x) => x.keys.length), steps: base.a.steps }, { fault: "a preview held 150 ms", caught: med(slow) > med(base.a) + 100 && hov(slow).some((s) => s.frame.worst > 100), steps: slow.steps },
      { fault: "a hover writes in the search field", caught: hov(leak.b).some((s) => s.strays.some((x) => /moved search/.test(x))), steps: leak.b.steps }, { fault: "the second run ends in another state", caught: leak.c.some((x) => x.keys.includes("search")), steps: leak.b.steps }];
    for (const p of out.plants) console.log(p.fault === "none" ? (p.caught ? "the clean pair is NOT clean" : "the clean pair is clean") : (p.caught ? "CAUGHT " : "MISSED ") + p.fault); }
  if (args.includes("--twice")) { const r = await twice(args[args.indexOf("--chain") + 1].split(",")); out.runs.push({ ...r.a, compared: r.c }); }
  else if (args.includes("--chain")) { await fresh(); const r = await run("chain", args[args.indexOf("--chain") + 1].split(",")); out.runs.push(r); table(r.steps); r.phases = await phases();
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
  await evaluate(`window.__domvecChainBusy = false; window.__domvec.act("unpin", "all")`).catch(() => 0);
  await evaluate(FORGET, { timeout: 30000 }).catch(() => 0);   // left open, the page would be stored again in the reader's own
  await evaluate(`window.__domvec.session.reader()`, { timeout: 120000 }).catch((e) => console.log("back to the reader's workspace FAILED: " + e));
  if (/^https?:/.test(READER) && !READER.startsWith("http://127.") && !PAGES.some((p) => READER.startsWith(p))) await evaluate(`window.__domvec.act("navigate", ${JSON.stringify(READER)})`).catch(() => 0);
  await evaluate(`(async () => { const v = app.workspace.getLeavesOfType("domvec-graph-view")[0].view, D = window.__domvec, sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    for (const [k, e] of [...v.billboards]) if (${JSON.stringify(PAGES)}.some((p) => String(e.node?.url || "").startsWith(p)) && !${JSON.stringify(STOOD.panels)}.includes(String(k).split("|")[0])) v.closeBillboard(k); v.hoverPopover?.hide?.(); v.hoverPopover = null; v.previewCid = "";
    if (v.searchField?.input) v.searchField.input.value = ""; })()`, { timeout: 60000 }).catch((e) => console.log("the reader's graph was not put back: " + e));
  await new Promise((r) => setTimeout(r, 4000));   // a late capture lands before the count
  out.leaked = await leaked().catch((e) => ["not checked: " + e]);
  console.log(out.leaked.length ? "LEAKED into the reader's store: " + out.leaked.join(", ") : "the reader's store holds none of these pages");
  server.close(); server.closeAllConnections?.();
}
writeFileSync(OUT, JSON.stringify(out, null, 1));
for (const r of out.runs) console.log(`${r.label}: ${r.steps.length} steps, ${r.pairs} ordered pairs, ${r.faults} steps with a lasting fault, ${r.steps.filter((s) => s.healedMs).length} with one that healed (longest ${Math.max(0, ...r.steps.map((s) => s.healedMs))} ms), ${Math.round(r.steps.reduce((a, s) => a + s.ms, 0) / 1000)} s`);
if (out.plants.length) console.log(`planted: ${out.plants.filter((p) => p.fault !== "none" && p.caught).length} of ${out.plants.length - 1} caught; clean run ${out.plants[0].caught ? "NOT clean" : "clean"}`);
process.exit(0);
