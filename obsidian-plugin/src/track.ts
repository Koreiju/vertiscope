/**
 * Everything on screen, followed every frame while gestures run (PLUGIN_GOAL 327: "continuously track everything (i.e. 3D
 * positions, previews, each state-diagram element ...) determinism and persistence between UI elements"). `chains.mjs` starts
 * it before a gesture and reads it after:
 *   frames  how long each took;
 *   moves   each change of a state element, when, from what to what: the state diagram as it was walked;
 *   nodes   how many are drawn, came, went, and how many moved in the frame that moved most;
 *   state   where every element stands at the end, and where each node is.
 */
export interface Tracked {
  frames: number[]; ms: number;
  moves: { at: number; key: string; from: string; to: string }[];
  nodes: { drawn: number; came: number; went: number; most_moved: number; furthest: number; thrown: any[] };
  state: Record<string, string>;
  /** What ran in each frame over 150 ms (the lag recorder's long animation frames). */
  long?: any[];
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
  let out: Tracked;
  const nodesOf = () => (app.workspace.getLeavesOfType("domvec-graph-view")[0]?.view?.graph?.graphData?.().nodes || []) as any[];
  const frame = () => {
    if (!on) return;
    const now = performance.now();
    out.frames.push(now - last); last = now;
    const s = stateNow(app);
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
      out = { frames: [], ms: 0, moves: [], nodes: { drawn: 0, came: 0, went: 0, most_moved: 0, furthest: 0, thrown: [] }, state: was };
      cancelAnimationFrame(raf); raf = requestAnimationFrame(frame);
    },
    /** `places`: each drawn node's place too, for a second run to be compared with. */
    stop(places = false): Tracked & { places?: Record<string, number[]> } {
      on = false; cancelAnimationFrame(raf);
      const ns = nodesOf();
      return { ...out, ms: Math.round(performance.now() - t0), state: stateNow(app), nodes: { ...out.nodes, drawn: ns.length },
               long: ((window as any).__domvecLoaf || []).filter((x: any) => x.at + x.ms >= performance.timeOrigin + t0),
               ...(places ? { places: Object.fromEntries(ns.map((n) => [n.id, [n.x, n.y, n.z].map((x) => Math.round(x * 10) / 10)])) } : {}) };
    },
  };
}
