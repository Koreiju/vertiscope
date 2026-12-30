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
  /** How large most orbs are drawn, in the world's own measure; and that the pointer moved. */
  orb?: number; hand?: boolean }
export interface Jitter { at: number; key: string; kind: "snap" | "flip" | "late" | "blink" | "loose" | "gone"; what: string; frame_ms: number }

/**
 * What did not hold still or did not last, with the frame it came in:
 *   snap  a thing (the corner of it that went less: one that grows keeps a corner) went over 8 px in one frame, and four times as fast as in the frames before and after it. 
 *         A glide, a drag and a slow frame are none. So for the page of a note, for a glow or the size of the orbs that goes over a fifth in one frame,
 *         and for the world's links, where they are half as strong again, or as weak, in one frame and neither the pointer nor a new page is why;
 *   flip  a state element left its value and was back within 0.6 s, or had a third one: seen as a flicker;
 *   late  what goes with the view stood still while the view moved, and caught up in one frame (331: "zoom and glow are staggered");
 *   blink the links of one kind were a tenth stronger or weaker for less than 0.3 s and then as before (334: "link flickering between
 *         the 3D world and ego nodes"): one line for all of them, with how often;
 *   loose an end of a link stood more than 3 px from what it is tied to;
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
    if (from === to || k === "camera" || k === "search") continue;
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
    const by = (x = 0, y = 0) => (x > 0 && y > 0 ? Math.abs(Math.log(y / x)) : 0), pct = (x: number, y: number) => `${Math.round(100 * (y / x - 1))}% in one frame`;
    if (by(a.orb, b.orb) > 0.2 && by(a.orb, b.orb) > 4 * Math.max(by(rows[i - 2]?.orb, a.orb), by(b.orb, rows[i + 1]?.orb))) out.push({ at: b.at, key: "size of the orbs", kind: "snap", what: pct(a.orb!, b.orb!), frame_ms: Math.round(b.ms) });
    const u = a.links?.["links of world"] || 0, v = b.links?.["links of world"] || 0;
    if (a.joined !== undefined && a.joined === b.joined && Math.abs(u - v) > 1 && by(u + 0.5, v + 0.5) > 0.4 && by(v + 0.5, (rows[i + 1]?.links?.["links of world"] ?? v) + 0.5) < 0.1 && !rows.slice(Math.max(0, i - 6), i + 1).some((r) => r.hand))
      out.push({ at: b.at, key: "links of world", kind: "snap", what: u < 0.5 ? "out of nothing" : pct(u, v), frame_ms: Math.round(b.ms) });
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
  put("search panel", document.querySelector<HTMLElement>(".domvec-search3d"));
  const far = (g?.graph?.controls?.() as any)?.target;
  if (far) { const s = g.graph.graph2ScreenCoords(0, 0, 0); if (Number.isFinite(s?.x) && Math.abs(s.x) < 4000 && Math.abs(s.y) < 4000) out.world = [s.x, s.y, s.x, s.y]; }
  return out;
}

/** How large the middle one of the first 200 orbs is drawn. */
function orbNow(g: any): number | undefined {
  const m = g?.batch?.glass, n = Math.min(200, m?.geo?.instanceCount || 0); if (n < 8) return undefined;
  return Array.from(m.size.array.slice(0, n) as Float32Array).sort((a, b) => a - b)[n >> 1] * g.batch.zoom;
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
  let moved0 = false; const press = (e: PointerEvent) => { down = e.buttons > 0; if (e.type === "pointermove") moved0 = true; };
  // The page of each open note: where the first line in sight stands, added up from frame to frame, so a page that is thrown
  // somewhere else is a snap like any other (333: every result pulled the page back to the text cursor). The reader's own wheel and keys are not.
  let byHand = 0; const hand = () => { byHand = performance.now(); };
  const notes = new Map<Element, { line: Element | null; words: string; top: number; scroll: number; at: number }>();
  const pages = (now: number, places: Record<string, number[]>) => document.querySelectorAll<HTMLElement>(".cm-scroller").forEach((s) => {
    const box = s.getBoundingClientRect(), n = notes.get(s) || { line: null, words: "", top: 0, scroll: s.scrollTop, at: 0 };
    if (!box.height) return;
    // a line drawn anew is another element with the same words: the page has moved only if the words have
    if (n.line && !n.line.isConnected && n.words) n.line = Array.from(s.querySelectorAll(".cm-content > *")).filter((l) => l.textContent === n.words)
      .sort((a, b) => Math.abs(a.getBoundingClientRect().top - box.top - n.top) - Math.abs(b.getBoundingClientRect().top - box.top - n.top))[0] || null;
    const top = n.line?.isConnected ? n.line.getBoundingClientRect().top - box.top : null;
    if (now - byHand > 300) n.at += top === null ? n.scroll - s.scrollTop : top - n.top;
    if (top === null || top < 0 || top > 200) {
      // one that begins in sight: a tall one that begins above it may shrink up there, and nothing in sight moves
      const all = Array.from(s.querySelectorAll(".cm-content > *")).map((l) => ({ l, r: l.getBoundingClientRect() })).filter((x) => x.r.height > 8), whole = all.filter((x) => x.r.top >= box.top && x.r.top < box.bottom);
      const seen = (whole.length ? whole : all.filter((x) => x.r.bottom > box.top + 4)).map((x) => x.l);      // (a marker has no height, and is there many times)
      n.line = seen.slice(0, 12).find((l) => l.textContent?.trim()) || seen[0] || null; n.words = n.line?.textContent || "";
    }
    n.top = n.line ? n.line.getBoundingClientRect().top - box.top : 0; n.scroll = s.scrollTop; notes.set(s, n);
    places[`page of ${s.closest<HTMLElement>(".domvec-plane-card")?.dataset.path || s.closest(".workspace-leaf-content")?.querySelector(".view-header-title")?.textContent || "a note"}`] = [0, n.at, 0, n.at];
  });
  const nodesOf = () => (app.workspace.getLeavesOfType("domvec-graph-view")[0]?.view?.graph?.graphData?.().nodes || []) as any[];
  const frame = () => {
    if (!on) return;
    const now = performance.now();
    const s = stateNow(app);
    out.frames.push(now - last);
    const g = app.workspace.getLeavesOfType("domvec-graph-view")[0]?.view;
    const places = placesNow(app); pages(now, places);
    rows.push({ at: Math.round(now - t0), ms: now - last, down, places, state: s, eye: g?.graph?.camera?.()?.position?.toArray?.(), glow: g?.batch?.haloCrowd?.n ? g.batch.haloCrowd.k : undefined, joined: g?.graph?.graphData?.().links.filter((l: any) => !l.force).length, orb: orbNow(g), hand: moved0 || undefined, ...linksNow(app) }); moved0 = false; last = now;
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
      rows = []; notes.clear(); for (const t of ["pointerdown", "pointerup", "pointermove"] as const) window.addEventListener(t, press, true);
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
