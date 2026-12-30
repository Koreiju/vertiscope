/**
 * Everything on screen, followed every frame while gestures run (PLUGIN_GOAL 327: "continuously track everything (i.e. 3D
 * positions, previews, each state-diagram element ...) determinism and persistence between UI elements"). `chains.mjs` starts
 * it before a gesture and reads it after:
 *   frames  how long each took;
 *   moves   each change of a state element, when, from what to what: the state diagram as it was walked;
 *   nodes   how many are drawn, came, went, and how many moved in the frame that moved most;
 *   state   where every element stands at the end, and where each node is;
 *   jitters what did not hold (330: "time profiling that detects unexpected jitters in state persistence"): see `jitters`.
 */
export interface Tracked {
  frames: number[]; ms: number;
  moves: { at: number; key: string; from: string; to: string }[];
  nodes: { drawn: number; came: number; went: number; most_moved: number; furthest: number; thrown: any[] };
  state: Record<string, string>;
  /** What ran in each frame over 150 ms (the lag recorder's long animation frames). */
  long?: any[];
  jitters: Jitter[];
  /** Every frame: when, how far the camera is, how strong the glow. */
  view?: number[][];
}

/** One frame: when, how long it took, whether a mouse button was down, where each thing stood on the screen (left, top, right, bottom), what each state element was. */
export interface Row { at: number; ms: number; down: boolean; places: Record<string, number[]>; state: Record<string, string>;
  /** Where the camera is, and the strength of the glow, which goes with what the camera sees. */
  eye?: number[]; glow?: number;
  /** How strong all links of a kind are together, and how many px the worst of their ends stands from what it is tied to. */
  links?: Record<string, number>; off?: Record<string, number>;
  /** How many links the world has between placed pieces: a page being read folds into itself as it is saved, and that is meant. */
  joined?: number;
  /** What the same orbs and links did since the frame before (the middle one of up to 200): px gone on the screen, times as large, times as strong. */
  shift?: number; grew?: number; lit?: number;
  /** How many picture cards became another size on the screen in one step, neither before nor after it on the way, and the px of the largest. */
  cards?: number; most?: number;
  /** The pointer moved, or is in a page (which tells nobody); the reader turned the wheel or pressed a key less than 0.3 s ago. */
  hand?: boolean; own?: boolean }
export interface Jitter { at: number; key: string; kind: "snap" | "flip" | "late" | "blink" | "loose" | "gone"; what: string; frame_ms: number }

/**
 * What did not hold still or did not last, with the frame it came in:
 *   snap  a thing (the corner of it that went less: one that grows keeps a corner) went over 8 px in one frame, and four times as fast as in the frames before and after it. 
 *         A glide, a drag and a slow frame are none. So for the page of a note, for the pieces of the world (the same ones: thrown elsewhere, or the view
 *         cut), for a glow or a size of the orbs that goes over a fifth in one frame, and for links that are half as strong again, or as weak, with the pointer at rest;
 *   flip  a state element left its value and was back within 0.6 s, or had a third one: seen as a flicker. For the pieces of the world that
 *         are drawn as pointed at, only with the pointer at rest (336: a page's picture card large for 80 ms, once a second);
 *   late  what goes with the view stood still while the view moved, and caught up in one frame (331: "zoom and glow are staggered");
 *   blink the links of one kind were a tenth stronger or weaker for less than 0.3 s and then as before (334: "link flickering between
 *         the 3D world and ego nodes"): one line for all of them, with how often;
 *   loose an end of a link stood more than 3 px from what it is tied to;
 *         Picture cards that step to another size (336: "flickering card billboard") are one line too;
 *   gone  three in four of the world's links, or all, went in one frame and links came back within 10 s: a page that loses its tree and gets it again.
 */
export function jitters(rows: Row[]): Jitter[] {
  const out: Jitter[] = [], went = (a: Row, b: Row, k: string) => {
    const p = a?.places[k], q = b?.places[k];
    return p && q ? Math.min(Math.hypot(q[0] - p[0], q[1] - p[1]), Math.hypot(q[2] - p[2], q[3] - p[3])) : 0;
  };
  for (let i = 1; i < rows.length; i++) {
    const r = rows[i];
    if (!r.down) for (const k in r.places) {
      const px = went(rows[i - 1], r, k), speed = (j: number) => went(rows[j - 1], rows[j], k) / Math.max(4, rows[j]?.ms || 16);
      if (px > 8 && px / Math.max(4, r.ms) > 4 * Math.max(speed(i - 1), i + 1 < rows.length ? speed(i + 1) : 0)) out.push({ at: r.at, key: k, kind: "snap", what: `${Math.round(px)} px in one frame`, frame_ms: Math.round(r.ms) });
    }
  }
  const last: Record<string, { at: number; from: string; to: string }> = {};
  for (let i = 1; i < rows.length; i++) for (const k in rows[i].state) {
    const from = rows[i - 1].state[k], to = rows[i].state[k];
    if (from === to || k === "camera" || k === "search" || (k === "pointed" && rows.slice(Math.max(0, i - 40), i + 1).some((r) => r.hand))) continue;
    const p = last[k];
    if (p && rows[i].at - p.at < 600 && p.from !== p.to) out.push({ at: rows[i].at, key: k, kind: "flip", what: `${p.from || "none"} to ${p.to || "none"} to ${to || "none"} in ${rows[i].at - p.at} ms`, frame_ms: Math.round(rows[i].ms) });
    last[k] = { at: rows[i].at, from, to };
  }
  for (const k of new Set(rows.flatMap((r) => Object.keys(r.links || {})))) {
    // against the middle value of the 15 frames on either side, so a flash that comes again and again is the flash
    const v = rows.map((r) => r.links?.[k] || 0), usual = v.map((_, i) => { const w = v.slice(Math.max(0, i - 15), i + 16).sort((a, b) => a - b); return w[w.length >> 1]; });
    const from = v.map((x, i) => (usual[i] > 0.05 ? x / usual[i] - 1 : x > 0.05 ? 9 : 0));    // 9: out of nothing
    let n = 0, first = 0, most = 0;
    for (let i = 1; i < v.length; i++) {
      if (Math.abs(from[i]) < 0.1 || Math.abs(from[i - 1]) >= 0.1) continue;
      let j = i; while (j < v.length && Math.abs(from[j]) >= 0.1) j++;
      if (j < v.length && rows[j].at - rows[i].at < 300 && Math.abs(v[j] - v[i - 1]) <= 0.05 * Math.max(v[j], v[i - 1])) {
        if (!n++) first = i;
        for (let m = i; m < j; m++) if (Math.abs(from[m]) > Math.abs(most)) most = from[m];
      }
      i = j;
    }
    if (n) out.push({ at: rows[first].at, key: k, kind: "blink", what: `${n} time${n > 1 ? "s" : ""} for a moment, ${most === 9 ? "out of nothing" : `up to ${most > 0 ? "+" : ""}${Math.round(100 * most)}% strong`}`, frame_ms: Math.round(rows[first].ms) });
  }
  const steps = rows.filter((r) => r.cards);
  if (steps.length) out.push({ at: steps[0].at, key: "picture cards", kind: "blink", what: `${steps.reduce((a, r) => a + r.cards!, 0)} times another size in one step, up to ${Math.round(Math.max(...steps.map((r) => r.most!)))} px`, frame_ms: Math.round(steps[0].ms) });
  for (const k of new Set(rows.flatMap((r) => Object.keys(r.off || {})))) {
    const bad = rows.filter((r) => (r.off?.[k] || 0) > 3);
    if (bad.length) out.push({ at: bad[0].at, key: k, kind: "loose", what: `an end up to ${Math.round(Math.max(...bad.map((r) => r.off![k])))} px off, in ${bad.length} frame${bad.length > 1 ? "s" : ""}`, frame_ms: Math.round(bad[0].ms) });
  }
  for (let i = 1; i < rows.length; i++) {
    const a = rows[i - 1].joined || 0, b = rows[i].joined || 0;
    if (a < 20 || b > a / 4 || rows[i].state.level !== rows[i - 1].state.level) continue;
    let j = i; while (j < rows.length && rows[j].at - rows[i].at < 10000 && (rows[j].joined || 0) < Math.max(20, 4 * b)) j++;
    if (j < rows.length && rows[j].at - rows[i].at < 10000) out.push({ at: rows[i].at, key: "links of the world", kind: "gone", what: `${a - b} of ${a} went in one frame, ${rows[j].joined} were there ${rows[j].at - rows[i].at} ms later`, frame_ms: Math.round(rows[i].ms) });
    i = j;
  }
  for (let i = 1; i < rows.length; i++) {
    const a = rows[i - 1], b = rows[i]; if (a.state.level !== b.state.level) continue;
    const c = rows[i + 1], by = (x?: number) => (x ? Math.abs(Math.log(x)) : 0), speed = (r?: Row) => (r ? (r.shift || 0) / Math.max(4, r.ms) : 0);
    const told = (key: string, what: string) => out.push({ at: b.at, key, kind: "snap", what: `${what} in one frame`, frame_ms: Math.round(b.ms) }), pct = (x: number) => `${Math.round(100 * (x - 1))}%`;
    if (!b.down && !b.own && (b.shift || 0) > 8 && speed(b) > 4 * Math.max(speed(a), speed(c))) told("pieces of the world", `${Math.round(b.shift!)} px`);
    if (by(b.grew) > 0.2 && by(b.grew) > 4 * Math.max(by(a.grew), by(c?.grew))) told("size of the orbs", pct(b.grew!));
    if (by(b.lit) > 0.4 && by(c?.lit) < 0.1 && !rows.slice(Math.max(0, i - 6), i + 1).some((r) => r.hand)) told("links of world", pct(b.lit!));
  }
  const far = (a?: number[], b?: number[]) => (a && b ? Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) / Math.hypot(...a) : 0);
  const step = (j: number) => (rows[j]?.glow && rows[j - 1]?.glow ? Math.abs(Math.log(rows[j].glow! / rows[j - 1].glow!)) : 0);
  for (let i = 1, held = 0, moved = -1e9, eye = rows[0]?.eye; i < rows.length; i++) {
    if (far(rows[i - 1].eye, rows[i].eye) > 1e-4) { held += rows[i].ms; moved = rows[i].at; }     // ms of moving since the glow last changed
    if (!step(i)) continue;
    const went = `${Math.round(100 * (Math.exp(step(i)) - 1))}% in one frame`, cut = far(rows[i - 1].eye, rows[i].eye) >= 0.1;   // the view itself cut to another place: the glow answered at once
    if (!cut && step(i) > 4 * step(i + 1)) {
      if (step(i) > 0.02 && held > 100 && rows[i].at - moved < 600 && far(eye, rows[i].eye) > 0.01)
        out.push({ at: rows[i].at, key: "glow", kind: "late", what: `stood ${Math.round(held)} ms while the view moved, then went ${went}`, frame_ms: Math.round(rows[i].ms) });
      else if (step(i) > 0.2 && step(i) > 4 * step(i - 1)) out.push({ at: rows[i].at, key: "glow", kind: "snap", what: went, frame_ms: Math.round(rows[i].ms) });
    }
    held = 0; eye = rows[i].eye;
  }
  return out;
}

/** Where each thing on the screen stands, by what it is: the preview, the cards, the panels, and the world as the camera sees it. */
function placesNow(app: any): Record<string, number[]> {
  const g: any = app.workspace.getLeavesOfType("domvec-graph-view")[0]?.view, out: Record<string, number[]> = {};
  const put = (key: string, el: HTMLElement | null | undefined) => { const r = el?.isConnected ? el.getBoundingClientRect() : null; if (r?.width) out[key] = [r.left, r.top, r.right, r.bottom]; };
  put(`preview ${g?.previewCid || ""}`, g?.hoverPopover?.hoverEl);
  document.querySelectorAll<HTMLElement>(".domvec-plane-card").forEach((c) => put(`card ${c.dataset.path || "?"}`, c));
  for (const [k, e] of g?.billboards || []) put(`panel ${String(k).split("|")[0]}`, e.el);
  put("search panel", document.querySelector<HTMLElement>(".domvec-search3d"));
  const far = (g?.graph?.controls?.() as any)?.target;
  if (far) { const s = g.graph.graph2ScreenCoords(0, 0, 0); if (Number.isFinite(s?.x) && Math.abs(s.x) < 4000 && Math.abs(s.y) < 4000) out.world = [s.x, s.y, s.x, s.y]; }
  return out;
}

/** The links as they were last drawn, by what draws them: the strength of all of a kind together, and how far the worst end of those
 *  that join the world to the ego stands from what it is tied to. */
function linksNow(app: any): { links: Record<string, number>; off: Record<string, number> } {
  const g: any = app.workspace.getLeavesOfType("domvec-graph-view")[0]?.view, links: Record<string, number> = {}, off: Record<string, number> = {};
  const scene = g?.graph?.scene?.(), cam = g?.graph?.camera?.(), el = g?.graph?.renderer?.()?.domElement;
  if (!scene || !cam || !el) return { links, off };
  scene.traverseVisible((o: any) => {
    const p = o.isLine && o.geometry?.attributes?.position?.array; if (!p) return;
    const col = o.geometry.attributes.color, a = col?.itemSize === 4 ? col.array : null, n = Math.min(p.length / 3, o.geometry.drawRange.count);
    let sum = 0;
    for (let i = 0; i + 1 < n; i += 2) if (p[i * 3] !== p[i * 3 + 3] || p[i * 3 + 1] !== p[i * 3 + 4] || p[i * 3 + 2] !== p[i * 3 + 5]) sum += a ? a[i * 4 + 3] + a[i * 4 + 7] : 2;
    const k = `links of ${String(o.name || o.parent?.name || "?").replace(/^domvec-/, "").replace(/-links$/, "")}`; links[k] = (links[k] || 0) + sum * (o.material?.opacity ?? 1);
  });
  for (const s of Array.from(document.querySelectorAll("svg.domvec-search-links, svg.domvec-tethers"))) links[`links of ${s.classList[0].replace(/^domvec-/, "")}`] = s.querySelectorAll("line").length;
  const bc = g.browseCentroid, rays = bc?.group?.visible && bc.group.children[1], at = rays && rays.geometry.attributes.position, V = cam.position.constructor;
  const px = (x: number, y: number, z: number) => { const v = new V(x, y, z).project(cam); return v.z < 1 ? [v.x * el.clientWidth / 2, v.y * el.clientHeight / 2] : null; };
  if (at && at.count === bc.tied.length * 2) bc.tied.forEach((t: any, i: number) => {
    const to = t.at(), a = to && px(to[0], to[1], to[2]), b = px(at.getX(i * 2 + 1), at.getY(i * 2 + 1), at.getZ(i * 2 + 1));
    if (a && b) off["links of search rays"] = Math.max(off["links of search rays"] || 0, Math.hypot(a[0] - b[0], a[1] - b[1]));
  });
  return { links, off };
}

/** Where each element of the interface stands: one short string each, so a change is a comparison. */
export function stateNow(app: any): Record<string, string> {
  const leaf = (t: string) => app.workspace.getLeavesOfType(t)[0]?.view;
  const g: any = leaf("domvec-graph-view"), b: any = app.workspace.getLeavesOfType("domvec-browser-view").map((l: any) => l.view).find((v: any) => v?.pinnedState);
  let page = "";
  try { page = b.webview.getURL(); } catch { /* not ready */ }
  const panels = [...(g?.billboards || [])].map(([k, e]: any) => `${String(k).split("|")[0]}:${e.form || ""}:${e.pinned ? "stuck" : "open"}${e.el?.offsetWidth ? "" : " unseen"}`).sort();
  const cam = g?.graph?.camera?.(), at = (g?.graph?.controls?.() as any)?.target;
  return {
    level: String(g?.level ?? ""), view: g?.atlasOn ? "atlas" : "map", page,
    pointed: (g?.graph?.graphData?.().nodes || []).filter((n: any) => n.hovered).map((n: any) => n.id).join(" "),
    preview: g?.hoverPopover?.hoverEl?.isConnected ? String(g.previewCid || "note") : "",
    panels: panels.join(" "), pins: (b?.pinnedState?.() || []).map((p: any) => p.cid).sort().join(" "),
    cards: Array.from(document.querySelectorAll<HTMLElement>(".domvec-plane-card")).filter((c) => c.offsetWidth).map((c) => c.dataset.path || "?").sort().join(" "),
    fences: Array.from(document.querySelectorAll<HTMLElement>(".domvec-chunk-cell-dual")).filter((c) => c.offsetWidth).map((c) => c.dataset.form || "empty").sort().join(" "),
    search: String(g?.searchField?.input?.value || ""),
    menus: String(document.querySelectorAll(".menu").length),
    camera: cam ? [...cam.position.toArray(), ...(at?.toArray?.() || [])].map((x: number) => Math.round(x / 5) * 5).join(",") : "",
  };
}

export function tracker(app: any) {
  let on = false, raf = 0, last = 0, t0 = 0, was: Record<string, string> = {}, seen = new Map<string, any>(), stamp = 0;
  let out: Tracked, rows: Row[] = [], down = false;
  let moved0 = false; const press = (e: PointerEvent) => { down = e.buttons > 0; if (e.type === "pointermove") moved0 = true; };
  // The page of each open note: where what is in sight stands, added up from frame to frame, so a page that is thrown
  // somewhere else is a snap like any other (333: every result pulled the page back to the text cursor). The reader's own wheel and keys are not.
  let byHand = 0; const hand = () => { byHand = performance.now(); };
  // By the line in sight that went least: when a browser goes from above a cell to below it, some have to give way, and the page was
  // thrown only if none held. A line drawn anew is another element with the same words.
  const notes = new Map<Element, { at: number; scroll: number; tops: Map<Element, number>; words: Map<string, number> }>();
  const pages = (now: number, places: Record<string, number[]>) => document.querySelectorAll<HTMLElement>(".cm-scroller").forEach((s) => {
    const box = s.getBoundingClientRect(), n = notes.get(s), tops = new Map<Element, number>(), words = new Map<string, number>();
    if (!box.height) return;
    const said = (l: Element) => (l.classList.contains("cm-line") ? l.textContent!.trim() : "");
    const all = Array.from(s.querySelectorAll(".cm-content > *")).map((l) => ({ l, r: l.getBoundingClientRect() })).filter((x) => x.r.height > 8 && x.r.bottom > box.top + 4 && x.r.top < box.bottom), whole = all.filter((x) => x.r.top >= box.top);
    for (const { l, r } of whole.length ? whole : all) { tops.set(l, r.top - box.top); const w = said(l); if (w) words.set(w, words.has(w) ? NaN : r.top - box.top); }
    const went = n ? [...tops].map(([l, y]) => y - (n.tops.get(l) ?? n.words.get(said(l)) ?? NaN)).filter(Number.isFinite).sort((a, b) => Math.abs(a) - Math.abs(b)) : [];
    const at = (n?.at || 0) + (!n || now - byHand < 300 ? 0 : went.length ? went[0] : n.scroll - s.scrollTop);
    notes.set(s, { at, scroll: s.scrollTop, tops, words });
    places[`page of ${s.closest<HTMLElement>(".domvec-plane-card")?.dataset.path || s.closest(".workspace-leaf-content")?.querySelector(".view-header-title")?.textContent || "a note"}`] = [0, at, 0, at];
  });
  /** See `Row.shift`. A piece is watched from when it came until it goes; a link by what it joins, for a new page brings new objects. */
  let watched = new Map<string, number[]>();
  /** Of each picture card: its px, and what it grew by in the last two frames. A card is 0 px while its piece is an orb. */
  let cards = new Map<any, number[]>();
  const stepped = (g: any) => {
    const now = new Map<any, number[]>(), cam = g?.graph?.camera?.(); let n = 0, most = 0; if (!cam || !g.batch) return {};
    g.batch.picturePx(cam, (p: any, px: number) => now.set(p, [px, 0, 0]));
    for (const p of new Set([...cards.keys(), ...now.keys()])) {
      const was = cards.get(p), v = now.get(p) || (p.__bpic === false ? [0, 0, 0] : null); if (!v) continue;      // (behind the camera)
      if (was) { v[1] = v[0] - was[0]; v[2] = was[1]; const d = Math.abs(was[1]); if (d > 12 && d > 3 * Math.max(Math.abs(was[2]), Math.abs(v[1]))) { n++; most = Math.max(most, d); } }
      else if (seen.has(p.id)) v[1] = v[0];      // it was an orb
      if (v[0] || v[1] || v[2]) now.set(p, v);
    }
    cards = now; return n ? { cards: n, most } : {};
  };
  const same = (g: any) => {
    const b = g?.batch, cam = g?.graph?.camera?.(), el = g?.graph?.renderer?.()?.domElement; if (!b || !cam || !el) return {};
    const V = cam.position.constructor, w = el.clientWidth / 2, h = el.clientHeight / 2, now = new Map<string, number[]>(), px: number[] = [], size: number[] = [], lit: number[] = [];
    const mid = (v: number[]) => (v.length < 4 ? undefined : v.sort((x, y) => x - y)[v.length >> 1]), seen = (x: number, y: number) => Math.abs(x) < w && Math.abs(y) < h;
    const look = (n: any) => {
      const p = b.placeOf(n), v = new V(p.x, p.y, p.z || 0).project(cam), x = v.x * w, y = v.y * h, r = n.__bi === undefined ? 0 : b.meshOf(n.__bm).size.getX(n.__bi) * b.zoom / cam.position.distanceTo(p), was = watched.get(n.id); if (!(v.z < 1)) return;
      if (was && !g.folding?.has(String(n.id)) && (seen(x, y) || seen(was[0], was[1]))) px.push(Math.hypot(x - was[0], y - was[1]));
      if (was && was[2] && r) size.push(r / was[2]);
      now.set(n.id, [x, y, r]);
    };
    const nodes = nodesOf();
    for (const n of nodes) if (watched.has(n.id)) look(n);
    for (const n of nodes) { if (now.size >= 200) break; if (!watched.has(n.id)) look(n); }
    const A = b.lineCol?.array;
    b.drawnLinks?.slice(0, 200).forEach((l: any, j: number) => {
      const k = `${l.source.id} ${l.target.id}`, a = A[j * 8 + 3] + A[j * 8 + 7] + 0.005, was = watched.get(k);
      if (was) lit.push(a / was[0]);
      now.set(k, [a]);
    });
    watched = now;
    return { shift: mid(px), grew: mid(size), lit: mid(lit) };
  };
  const nodesOf = () => (app.workspace.getLeavesOfType("domvec-graph-view")[0]?.view?.graph?.graphData?.().nodes || []) as any[];
  const frame = () => {
    if (!on) return;
    const now = performance.now();
    const s = stateNow(app);
    out.frames.push(now - last);
    const g = app.workspace.getLeavesOfType("domvec-graph-view")[0]?.view;
    const places = placesNow(app); pages(now, places);
    rows.push({ at: Math.round(now - t0), ms: now - last, down, places, state: s, eye: g?.graph?.camera?.()?.position?.toArray?.(), glow: g?.batch?.haloCrowd?.n ? g.batch.haloCrowd.k : undefined, joined: g?.graph?.graphData?.().links.filter((l: any) => !l.force).length, hand: moved0 || !(window as any).__domvecHostPointer || undefined, own: now - byHand < 300 || undefined, ...same(g), ...stepped(g), ...linksNow(app) }); moved0 = false; last = now;
    for (const k in s) if (s[k] !== was[k] && k !== "camera") out.moves.push({ at: Math.round(now - t0), key: k, from: was[k], to: s[k] });
    was = s; stamp++;
    let moved = 0;
    for (const n of nodesOf()) {
      const h = seen.get(n.id);
      if (!h) { seen.set(n.id, { x: n.x, y: n.y, z: n.z, f: stamp }); if (stamp > 1) out.nodes.came++; continue; }
      const d = Math.hypot(n.x - h.x, n.y - h.y, n.z - h.z);
      if (d > 0.01) { moved++; if (d > out.nodes.furthest) out.nodes.furthest = Math.round(d * 10) / 10; 
        // farther than the whole map is wide: who, from where, how fast
        if (!(d < 5000) && out.nodes.thrown.length < 6) out.nodes.thrown.push({ at: Math.round(now - t0), id: n.id, level: n.level, force: !!n.force, from: [h.x, h.y, h.z], to: [n.x, n.y, n.z], v: [n.vx, n.vy, n.vz], fit: [n.fitX, n.fitY, n.fitZ], pinned: n.fx ?? null, held: !!n.holdAt, glide: !!n.__glide });
        h.x = n.x; h.y = n.y; h.z = n.z; }
      h.f = stamp;
    }
    if (stamp % 30 === 0) for (const [id, h] of seen) if (h.f !== stamp) { seen.delete(id); out.nodes.went++; }
    if (moved > out.nodes.most_moved) out.nodes.most_moved = moved;
    raf = requestAnimationFrame(frame);
  };
  return {
    state: () => stateNow(app),
    start(): void {
      on = true; stamp = 0; seen = new Map(); was = stateNow(app); last = t0 = performance.now();
      rows = []; notes.clear(); watched = new Map(); cards = new Map(); for (const t of ["pointerdown", "pointerup", "pointermove"] as const) window.addEventListener(t, press, true);
      for (const t of ["wheel", "keydown"] as const) window.addEventListener(t, hand, true);
      out = { jitters: [], frames: [], ms: 0, moves: [], nodes: { drawn: 0, came: 0, went: 0, most_moved: 0, furthest: 0, thrown: [] }, state: was };
      cancelAnimationFrame(raf); raf = requestAnimationFrame(frame);
    },
    /** `places`: each drawn node's place too, for a second run to be compared with. */
    stop(places = false): Tracked & { places?: Record<string, number[]> } {
      on = false; cancelAnimationFrame(raf);
      for (const t of ["pointerdown", "pointerup", "pointermove"] as const) window.removeEventListener(t, press, true);
      for (const t of ["wheel", "keydown"] as const) window.removeEventListener(t, hand, true);
      const ns = nodesOf();
      return { ...out, jitters: jitters(rows), view: rows.filter((r) => r.eye && r.glow != null).map((r) => [r.at, Math.round(Math.hypot(...r.eye!)), r.glow!]), ms: Math.round(performance.now() - t0), state: stateNow(app), nodes: { ...out.nodes, drawn: ns.length },
               long: ((window as any).__domvecLoaf || []).filter((x: any) => x.at + x.ms >= performance.timeOrigin + t0),
               ...(places ? { places: Object.fromEntries(ns.map((n) => [n.id, [n.x, n.y, n.z].map((x) => Math.round(x * 10) / 10)])) } : {}) };
    },
  };
}
