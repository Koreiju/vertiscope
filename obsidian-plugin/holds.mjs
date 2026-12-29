/**
 * What keeps an object of the running app alive: the shortest chain of references from the heap's root to it.
 *
 *   node cdp.mjs --holds "window.__weak[0].deref()"     an old plugin's own object, kept by a WeakRef before the reload
 *   node cdp.mjs --holds                                 its own planted arm: a thing hung on a window property must be found under that name
 *   node cdp.mjs --leak                                  reloads the plugin twice: nothing of the old one may be left; planted, a kept one must be seen
 *
 * The heap snapshot arrives in pieces and is read as it comes: a grown window's is larger than one string can hold.
 */

import { readFileSync } from "node:fs";

/** Reads a heap snapshot piece by piece into number arrays and its strings. */
function reader() {
  let head = "", at = "head", now = null, n = 0, digits = -1, tail = [], out = {};
  const numbers = (text, i) => {
    for (; i < text.length; i++) {
      const c = text.charCodeAt(i);
      if (c >= 48 && c <= 57) digits = (digits < 0 ? 0 : digits) * 10 + c - 48;
      else { if (digits >= 0) { now[n++] = digits; digits = -1; } if (c === 93) return i + 1; }
    }
    return -1;
  };
  const feed = (text) => {
    let i = 0;
    while (i >= 0 && i < text.length) {
      if (at === "head" || at === "between") {
        head += text.slice(i);
        const key = at === "head" ? '"nodes":[' : '"edges":[', k = head.indexOf(key);
        if (k < 0) return;
        if (at === "head") out.meta = JSON.parse(head.slice(0, k).replace(/,\s*$/, "") + "}").snapshot;
        const m = out.meta, rest = head.slice(k + key.length);
        now = at === "head" ? (out.nodes = new Float64Array(m.node_count * m.meta.node_fields.length)) : (out.edges = new Float64Array(m.edge_count * m.meta.edge_fields.length));
        at = at === "head" ? "nodes" : "edges"; n = 0; head = ""; text = rest; i = 0;
      } else if (at === "nodes" || at === "edges") {
        i = numbers(text, i);
        if (i >= 0) at = at === "nodes" ? "between" : "tail";
      } else { tail.push(text.slice(i)); return; }
    }
  };
  return { feed, done: () => { const t = tail.join(""), k = t.indexOf('"strings":['); out.strings = JSON.parse(t.slice(k + 10, t.lastIndexOf("]") + 1));
    const l = t.indexOf('"locations":['); out.locations = l < 0 ? [] : JSON.parse(t.slice(l + 12, t.indexOf("]", l) + 1)); return out; } };
}

export async function holds(session, expression) {
  const s = await session({ emulate: false }), planted = !expression;
  try {
    if (planted) await s.send("Runtime.evaluate", { expression: "window.__domvecHeldHere = { box: [{ held: new Map([[1, 2]]) }] }, 0" });
    await s.send("HeapProfiler.enable"); await s.send("HeapProfiler.startTrackingHeapObjects", { trackAllocations: false });   // or no object has an id
    const got = (await s.send("Runtime.evaluate", { expression: expression || "window.__domvecHeldHere.box[0].held", awaitPromise: true })).result;
    if (!got.objectId) return `not an object (${got.type}${got.value === undefined ? "" : " " + got.value}): nothing holds it`;
    const id = Number((await s.send("HeapProfiler.getHeapObjectId", { objectId: got.objectId })).heapSnapshotObjectId);
    await s.send("Runtime.releaseObject", { objectId: got.objectId });          // or our own handle is what holds it
    const read = reader();
    const on = (e) => { if (e.data.startsWith('{"method":"HeapProfiler.addHeapSnapshotChunk"')) read.feed(JSON.parse(e.data).params.chunk); };
    s.ws.addEventListener("message", on);
    await s.send("HeapProfiler.stopTrackingHeapObjects", { reportProgress: false });   // answers with a snapshot
    s.ws.removeEventListener("message", on);
    const { meta, nodes, edges, strings, locations } = read.done(), F = meta.meta.node_fields, E = meta.meta.edge_fields, nf = F.length, ef = E.length;
    const kinds = meta.meta.edge_types[0], iId = F.indexOf("id"), iName = F.indexOf("name"), iCount = F.indexOf("edge_count"), eType = E.indexOf("type"), eName = E.indexOf("name_or_index"), eTo = E.indexOf("to_node");
    const count = meta.node_count, first = new Float64Array(count + 1), weak = kinds.indexOf("weak");
    let target = -1;
    for (let i = 0; i < count; i++) { first[i + 1] = first[i] + nodes[i * nf + iCount]; if (nodes[i * nf + iId] === id) target = i; }
    if (target < 0) return "it was collected while the snapshot was taken";
    const by = new Float64Array(count).fill(-1), from = new Float64Array(count).fill(-1), queue = new Float64Array(count);
    let q = 0, end = 1; by[0] = -2;
    while (q < end && by[target] === -1) {
      const i = queue[q++];
      for (let e = first[i]; e < first[i + 1]; e++) {
        if (edges[e * ef + eType] === weak) continue;
        const to = edges[e * ef + eTo] / nf;
        if (by[to] === -1) { by[to] = e; from[to] = i; queue[end++] = to; }
      }
    }
    if (by[target] === -1) return "only weak references are left: the next collection takes it";
    const at = new Map(); for (let i = 0; i < locations.length; i += 4) at.set(locations[i] / nf, locations.slice(i + 1, i + 4));   // node -> script, line, column
    // Obsidian evaluates `(function anonymous(require,module,exports){` + main.js: a function of ours is read there.
    const lines = readFileSync(new URL("./main.js", import.meta.url), "utf8").split("\n"), lead = "(function anonymous(require,module,exports){".length;
    const code = (i) => {
      const [, line, column] = at.get(i) || [], l = lines[line]; if (l === undefined) return "";
      const c = line ? column : column - lead;
      return "   `" + l.slice(Math.max(0, c - 60), c) + " >>> " + l.slice(c, c + 160) + "`";
    };
    const path = [];
    for (let i = target; i > 0; i = from[i]) {
      const e = by[i], kind = kinds[edges[e * ef + eType]], name = edges[e * ef + eName];
      path.unshift(`${kind === "element" || kind === "hidden" ? `[${name}]` : strings[name]} (${kind}) -> ${strings[nodes[i * nf + iName]].slice(0, 90)}${code(i)}`);
    }
    const said = path.join("\n");
    return planted ? (/__domvecHeldHere/.test(said) ? "PASS " : "FAIL ") + "the planted holder, by name\n" + said : said;
  } finally { if (planted) await s.send("Runtime.evaluate", { expression: "delete window.__domvecHeldHere" }); s.close(); }
}

/** Reload the plugin and collect: its view, graph and plugin object must be gone. A window of many reloads held 1.9 GB and
 *  stopped for 1.3 s at every collection (2026-12-28); each reload left 35 MB. */
export async function leak(session) {
  const s = await session({ emulate: false });
  const run = async (expression) => (await s.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true })).result.value;
  const again = `(async () => { const sleep = (ms) => new Promise((r) => setTimeout(r, ms)), view = () => app.workspace.getLeavesOfType("domvec-graph-view")[0]?.view;
    await app.plugins.disablePlugin("domvec-bridge"); await sleep(1500); await app.plugins.enablePlugin("domvec-bridge");
    for (let i = 0; i < 120 && !(view()?.graph?.graphData().nodes.length > 0); i++) await sleep(500); await sleep(25000); })()`;   // its boot note is written after 20 s
  const arm = async (planted) => {
    await run(`(() => { const p = app.plugins.getPlugin("domvec-bridge"), v = app.workspace.getLeavesOfType("domvec-graph-view")[0].view;
      window.__domvecOld = { plugin: new WeakRef(p), view: new WeakRef(v), graph: new WeakRef(v.graph) }; window.__domvecKept = ${planted} ? p : null; })()`);
    await run(again); await s.send("HeapProfiler.collectGarbage"); await s.send("HeapProfiler.collectGarbage");
    const mb = Math.round((await s.send("Runtime.getHeapUsage")).usedSize / 1e6);
    return { alive: await run(`Object.entries(window.__domvecOld).filter(([, r]) => r.deref()).map(([k]) => k)`), mb };
  };
  try {
    const clean = await arm(false), planted = await arm(true);
    return (clean.alive.length === 0 && planted.alive.includes("plugin") ? "PASS " : "FAIL ") + JSON.stringify({ clean, planted }) + (clean.alive.length ? `\nwhat holds it: node cdp.mjs --holds "window.__domvecOld.${clean.alive[0]}.deref()"` : "");
  } finally { await run("window.__domvecKept = null, 0"); s.close(); }
}
