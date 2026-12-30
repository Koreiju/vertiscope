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
}

/** One frame: when, how long it took, whether a mouse button was down, where each thing stood on the screen (left, top, right, bottom), what each state element was. */
export interface Row { at: number; ms: number; down: boolean; places: Record<string, number[]>; state: Record<string, string> }
export interface Jitter { at: number; key: string; kind: "snap" | "flip"; what: string; frame_ms: number }

/**
 * What did not hold still or did not last, with the frame it came in:
 *   snap  a thing (the corner of it that went less: one that grows keeps a corner) went over 8 px in one frame, and four times as fast as in the frames before and after it. 
 *         A glide, a drag and a slow frame are none;
 *   flip  a state element left its value and was back within 0.6 s, or had a third one: seen as a flicker.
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
    if (from === to || k === "camera" || k === "search") continue;
    const p = last[k];
    if (p && rows[i].at - p.at < 600 && p.from !== p.to) out.push({ at: rows[i].at, key: k, kind: "flip", what: `${p.from || "none"} to ${p.to || "none"} to ${to || "none"} in ${rows[i].at - p.at} ms`, frame_ms: Math.round(rows[i].ms) });
    last[k] = { at: rows[i].at, from, to };
  }
  return out;
}

/** Where each thing on the screen stands, by what it is: the preview, the cards, the panels, and the world as the camera sees it. */
function placesNow(app: any): Record<string, number[]> {
  const g: any = app.workspace.getLeavesOfType("domvec-graph-view")[0]?.view, out: Record<string, number[]> = {};
  const put = (key: string, el: HTMLElement | null | undefined) => { const r = el?.isConnected ? el.getBoundingClientRect() : null; if (r?.width) out[key] = [r.left, r.top, r.right, r.bottom]; };
  put(`preview ${g?.previewCid || ""}`, g?.hoverPopover?.hoverEl);
  document.querySelectorAll<HTMLElement>(".domvec-plane-card").forEach((c) => put(`card ${c.dataset.path || "?"}`, c));
  put("search panel", document.querySelector<HTMLElement>(".domvec-search3d"));
  const far = (g?.graph?.controls?.() as any)?.target;
  if (far) { const s = g.graph.graph2ScreenCoords(0, 0, 0); if (Number.isFinite(s?.x) && Math.abs(s.x) < 4000 && Math.abs(s.y) < 4000) out.world = [s.x, s.y, s.x, s.y]; }
  return out;
}

/** Where each element of the interface stands: one short string each, so a change is a comparison. */
export function stateNow(app: any): Record<string, string> {
  const leaf = (t: string) => app.workspace.getLeavesOfType(t)[0]?.view;
  const g: any = leaf("domvec-graph-view"), b: any = app.workspace.getLeavesOfType("domvec-browser-view").map((l: any) => l.view).find((v: any) => v?.pinnedState);
  let page = "";
  try { page = b.webview.getURL(); } catch { /* not ready */ }
  const panels = [...(g?.billboards || [])].map(([k, e]: any) => `${String(k).split("|")[0]}:${e.form || ""}:${e.pinned ? "stuck" : "open"}`).sort();
  const cam = g?.graph?.camera?.(), at = (g?.graph?.controls?.() as any)?.target;
  return {
    level: String(g?.level ?? ""), view: g?.atlasOn ? "atlas" : "map", page,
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
  const press = (e: PointerEvent) => { down = e.buttons > 0; };
  const nodesOf = () => (app.workspace.getLeavesOfType("domvec-graph-view")[0]?.view?.graph?.graphData?.().nodes || []) as any[];
  const frame = () => {
    if (!on) return;
    const now = performance.now();
    const s = stateNow(app);
    out.frames.push(now - last);
    rows.push({ at: Math.round(now - t0), ms: now - last, down, places: placesNow(app), state: s }); last = now;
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
      rows = []; for (const t of ["pointerdown", "pointerup"] as const) window.addEventListener(t, press, true);
      out = { jitters: [], frames: [], ms: 0, moves: [], nodes: { drawn: 0, came: 0, went: 0, most_moved: 0, furthest: 0, thrown: [] }, state: was };
      cancelAnimationFrame(raf); raf = requestAnimationFrame(frame);
    },
    /** `places`: each drawn node's place too, for a second run to be compared with. */
    stop(places = false): Tracked & { places?: Record<string, number[]> } {
      on = false; cancelAnimationFrame(raf);
      for (const t of ["pointerdown", "pointerup"] as const) window.removeEventListener(t, press, true);
      const ns = nodesOf();
      return { ...out, jitters: jitters(rows), ms: Math.round(performance.now() - t0), state: stateNow(app), nodes: { ...out.nodes, drawn: ns.length },
               long: ((window as any).__domvecLoaf || []).filter((x: any) => x.at + x.ms >= performance.timeOrigin + t0),
               ...(places ? { places: Object.fromEntries(ns.map((n) => [n.id, [n.x, n.y, n.z].map((x) => Math.round(x * 10) / 10)])) } : {}) };
    },
  };
}
