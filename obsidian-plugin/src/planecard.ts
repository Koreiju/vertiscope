import { mdTitle } from "./titles";
/**
 * A panel on the 2D plane is DRAGGABLE and CONTAINED (PLUGIN_GOAL 57,
 * 2026-11-01: "the panels should still be draggable and contained within the
 * 2D computation graph plane").
 *
 * The handle is the panel's header node -- the slate's title node when open,
 * its circle when minimized (items 54-55) -- so there is no chrome to add. A
 * press on it is taken before CodeMirror sees it (a drag never selects text);
 * the right-click that folds the slate is left alone. The card is clamped to
 * the plane on every move and whenever the plane resizes, and its place is
 * remembered per card.
 */

// The graph form's empty ground drags too (150: "I can't drag the computation
// graph"); its nodes do not -- they wire (UR N.4) and fold.
// A plain-note card (G-418) has no slate title: its own first heading is the
// grip, SOFT -- a press there drags only once it moves 3px, and a still click
// is the editor's, so the heading stays editable (2026-11-24: "I can't click
// and drag the ego panel anywhere"). Planted `__domvecPlantNoHeadingGrip`.
const SOFT = ".cm-line.HyperMD-header-1, .markdown-rendered h1, .inline-title";
const HANDLE = ".domvec-var-title, .domvec-slate-circle, .domvec-slate-circle-dot, .domvec-plane-head-node, .domvec-slate-graph";

export interface PlaceStats { drags: number; clamped: number }

/** How much of a card stays on the plane, in px, when it is moved off an edge. */
export const KEEP_PX = 56;

/**
 * A card may hang off the plane (PLUGIN_GOAL 219 b: "move the panel
 * semi-occluded and not with a collision barrier on the boundaries"): only
 * `KEEP_PX` of it, and its top edge -- the header it is dragged by -- must stay
 * on the plane, so it can always be taken back. Planted
 * `__domvecPlantHardClamp`: wholly inside, as before 219.
 */
export function clampToPlane(card: HTMLElement, plane: HTMLElement): boolean {
  const pw = plane.clientWidth, ph = plane.clientHeight, cw = card.offsetWidth, ch = card.offsetHeight;
  if (!pw || !ph || !card.style.left) return false;
  const x = parseFloat(card.style.left) || 0, y = parseFloat(card.style.top) || 0;
  const hard = !!(window as any).__domvecPlantHardClamp;
  const keepW = Math.min(KEEP_PX, cw), keepH = Math.min(KEEP_PX, ch);
  const nx = hard ? Math.max(0, Math.min(x, pw - cw)) : Math.max(keepW - cw, Math.min(x, pw - keepW));
  const ny = hard ? Math.max(0, Math.min(y, ph - ch)) : Math.max(0, Math.min(y, ph - keepH));
  if (nx === x && ny === y) return false;
  card.style.left = `${nx}px`; card.style.top = `${ny}px`;
  return true;
}

/**
 * A card is as tall as what it shows (PLUGIN_GOAL 219 a: "when I collapse the
 * fields the panel must resize to shrink to the markdown size"). The height
 * the reader gave it (`data-max-h`, set by a resize) is a CEILING; below it the
 * card follows its editor's content, so folding a heading shrinks the card and
 * unfolding grows it back. Planted `__domvecPlantFixedCardHeight`: fixed.
 */
/**
 * The ONE rule both card fitters obey (this file's `fitToContent` and
 * `PlaneDesk.fit`, which sizes to the editor's RENDERED lines every 400 ms):
 * a card SHRINKS only when its note's text changed (its size on disk); growing
 * is free. The rendered extent and the editor's height map are estimates that
 * move as the card scrolls -- scrolling resized a card 120 <-> 360 px
 * (2026-11-30, "more flickering"). Records the size each resize was made at.
 * Planted `__domvecPlantFitShrinks`: every refit allowed.
 */
export function fitMayResize(card: HTMLElement, want: number, stats?: any): boolean {
  const f: any = (window as any).app?.vault?.getAbstractFileByPath?.(card.dataset.path || "");
  const size = f?.stat ? String(f.stat.size) : "";
  if (want < card.offsetHeight - 2 && !(window as any).__domvecPlantFitShrinks && size && card.dataset.fitSize === size) {
    if (stats) stats.shrink_held = (stats.shrink_held || 0) + 1;
    return false;
  }
  if (Math.abs(want - card.offsetHeight) > 2) card.dataset.fitSize = size;
  return true;
}

export function fitToContent(card: HTMLElement, stats?: any): () => void {
  let raf = 0;
  const hist: { h: number; t: number }[] = [];
  // A hand resize (the card's edge or corner) sets the reader's height.
  const up = () => { if (card.dataset.resizing !== "1" && card.style.height) card.dataset.userH = String(card.offsetHeight); };
  card.addEventListener("pointerup", up, true);
  // Any height not set by this fit (a restored size, a drag, the cockpit's
  // own sizing) is the card's own: it raises the ceiling.
  let lastSet = "";
  const own = new MutationObserver(() => {
    const h = card.style.height;
    if (h && h !== lastSet && !(window as any).__domvecPlantFitFlicker) card.dataset.userH = String(parseFloat(h) || card.offsetHeight);
  });
  own.observe(card, { attributes: true, attributeFilter: ["style"] });
  const fit = () => {
    raf = 0;
    if ((window as any).__domvecPlantFixedCardHeight || card.hasClass("is-collapsed")) return;
    const scroller = card.querySelector(".cm-scroller, .markdown-preview-view") as HTMLElement | null;
    const sizer = card.querySelector(".cm-sizer, .markdown-preview-sizer") as HTMLElement | null;
    if (!scroller || !sizer || !card.offsetHeight) return;
    // 2026-11-29: "all panel sizes are now flickering down and compacted".
    // Two causes, both ended here. (1) A card the reader made (or found)
    // taller than the default ceiling was cut down to it: the ceiling is now
    // the larger of the default and the card's own height when first fitted
    // or last resized by hand (`data-user-h`). (2) Fitting changed the width
    // the text wrapped at, which changed the content height, which fitted
    // again: a card that flips back to a height it held within the last
    // second is frozen there instead. Planted `__domvecPlantFitFlicker`.
    const plant = !!(window as any).__domvecPlantFitFlicker;
    if (!card.dataset.userH) card.dataset.userH = String(card.offsetHeight);
    const base = parseFloat(card.dataset.maxH || "") || card.offsetHeight;
    if (!card.dataset.maxH) card.dataset.maxH = String(base);
    const ceiling = plant ? base : Math.max(base, parseFloat(card.dataset.userH) || 0);
    const chrome = card.offsetHeight - scroller.clientHeight;
    const want = Math.max(80, Math.min(ceiling, Math.ceil(chrome + sizer.offsetHeight + 8)));
    // (3) 2026-11-30, "more flickering": scrolling a card resized it 120 <->
    // 360 px in 8 s, the bottom row jumping with it. The editor's height is
    // an ESTIMATE that moves as fences enter and leave its viewport; the
    // note did not change. So a card only SHRINKS when its note's text did
    // (its size on disk); growing stays free. Planted `__domvecPlantFitShrinks`.
    if (!fitMayResize(card, want, stats)) return;
    if (Math.abs(want - card.offsetHeight) > 2) {
      const now = performance.now();
      if (!plant && hist.some((h) => Math.abs(h.h - want) <= 2 && now - h.t < 1000)) { if (stats) stats.flips_held = (stats.flips_held || 0) + 1; return; }
      hist.push({ h: card.offsetHeight, t: now }); if (hist.length > 4) hist.shift();
      card.style.height = `${want}px`; lastSet = card.style.height;
      if (stats) stats.fitted = (stats.fitted || 0) + 1;
    }
  };
  const ask = () => { if (!raf) raf = window.requestAnimationFrame(fit); };
  const ro = new ResizeObserver(ask);
  // The editor is mounted after the card: watch for its sizer to appear.
  let watched: Element | null = null;
  const attach = () => {
    const s = card.querySelector(".cm-sizer, .markdown-preview-sizer");
    if (s && s !== watched) { if (watched) ro.unobserve(watched); ro.observe(s); watched = s; }
    ask();
  };
  const mo = new MutationObserver(attach);
  mo.observe(card, { childList: true, subtree: true });
  attach();
  return () => { ro.disconnect(); mo.disconnect(); own.disconnect(); card.removeEventListener("pointerup", up, true); if (raf) cancelAnimationFrame(raf); };
}

/** How near, in px, a dropped card's edge must come to another's to snap. */
export const SNAP_PX = 14;

/**
 * MAGNETIC bare edges (PLUGIN_GOAL 134: "drag to snap on magnetic naked edges
 * without any additional visual elements"): a card dropped with an edge within
 * `SNAP_PX` of another card's opposite edge, the two overlapping along it,
 * moves flush against it and remembers whom it is attached to on that side
 * (`data-magnet-left/right/top/bottom` = the neighbour's path) -- the cells a
 * chat cell's context is read from. Nothing is drawn. Planted
 * `__domvecPlantNoMagnet`: dropped where released, as before.
 */
export function snapToNeighbour(card: HTMLElement, plane: HTMLElement, stats: any): string {
  for (const side of ["left", "right", "top", "bottom"]) delete card.dataset["magnet" + side[0].toUpperCase() + side.slice(1)];
  if ((window as any).__domvecPlantNoMagnet) return "";
  const p = plane.getBoundingClientRect(), r = card.getBoundingClientRect();
  let best: { d: number; dx: number; dy: number; side: string; other: HTMLElement } | null = null;
  for (const o of Array.from(plane.querySelectorAll(".domvec-plane-card")) as HTMLElement[]) {
    if (o === card || !o.isConnected || o.offsetParent === null) continue;
    const q = o.getBoundingClientRect();
    const vOverlap = Math.min(r.bottom, q.bottom) - Math.max(r.top, q.top) > 0;
    const hOverlap = Math.min(r.right, q.right) - Math.max(r.left, q.left) > 0;
    const cands: [number, number, number, string][] = [];
    if (vOverlap) { cands.push([Math.abs(r.left - q.right), q.right - r.left, 0, "left"]); cands.push([Math.abs(r.right - q.left), q.left - r.right, 0, "right"]); }
    if (hOverlap) { cands.push([Math.abs(r.top - q.bottom), 0, q.bottom - r.top, "top"]); cands.push([Math.abs(r.bottom - q.top), 0, q.top - r.bottom, "bottom"]); }
    for (const [d, dx, dy, side] of cands) if (d <= SNAP_PX && (!best || d < best.d)) best = { d, dx, dy, side, other: o };
  }
  if (!best) return "";
  card.style.right = "auto";
  card.style.left = `${(parseFloat(card.style.left) || (r.left - p.left)) + best.dx}px`;
  card.style.top = `${(parseFloat(card.style.top) || (r.top - p.top)) + best.dy}px`;
  card.dataset["magnet" + best.side[0].toUpperCase() + best.side.slice(1)] = best.other.dataset.path || "";
  stats.snapped = (stats.snapped || 0) + 1;
  return best.side;
}

/** The pane under (x, y) a card may live on: the 3D view's plane itself, or
 *  another workspace leaf's content (the browser cell, a note). Planted
 *  `__domvecPlantNoCrossPane`: none, the card stays on its plane. */
export function paneUnder(card: HTMLElement, x: number, y: number, home: HTMLElement): HTMLElement | null {
  if ((window as any).__domvecPlantNoCrossPane) return null;
  const was = card.style.pointerEvents; card.style.pointerEvents = "none";
  const under = document.elementFromPoint(x, y) as HTMLElement | null;
  card.style.pointerEvents = was;
  if (!under) return null;
  if (home.contains(under) || under === home) return home;
  const leaf = under.closest(".workspace-leaf-content") as HTMLElement | null;
  return leaf && !leaf.contains(home) ? leaf : null;
}

/** Re-parent `card` onto `to`, keeping it where it was dropped on screen. */
export function moveToPane(card: HTMLElement, from: HTMLElement, to: HTMLElement, x: number, y: number): void {
  const r = card.getBoundingClientRect();
  if (getComputedStyle(to).position === "static") to.style.position = "relative";
  to.appendChild(card);
  const t = to.getBoundingClientRect();
  card.style.position = "absolute"; card.style.right = "auto"; card.style.zIndex = "30";
  // At the DROP point (the header grabbed near its left end), not where the
  // drag left it clamped to the pane it came from.
  card.style.left = `${Math.round(Math.max(0, x - t.left - 6))}px`; card.style.top = `${Math.round(Math.max(0, y - t.top - Math.min(12, r.height / 2)))}px`;
  card.dataset.pane = to === from ? "" : (to.closest(".workspace-leaf")?.querySelector(".view-header-title")?.textContent || "pane");
}

export function makeDraggable(card: HTMLElement, home: HTMLElement, key: string, stats: PlaceStats,
                              onClick?: () => void, onDrop?: (x: number, y: number) => boolean,
                              onMoved?: () => void,
                              /** Called while the card moves, at most once a frame: the
                               *  card's node follows it DURING the drag (PLUGIN_GOAL 159:
                               *  "there is also lag with the node form and the panel
                               *  form" -- the node moved only on release). Planted
                               *  `window.__domvecPlantNodeOnDrop`: on release only. */
                              onMoving?: () => void): () => void {
  let movingRaf = 0;
  // The pane the card is on NOW: the 3D view's plane, or another pane it was
  // carried to (PLUGIN_GOAL 133: "move the computational graph editor
  // nodes/panels *across* panes like the 3D world viewer and the browser").
  let plane = home;
  try {
    const saved = JSON.parse(window.localStorage.getItem(key) || "null");
    if (saved && Number.isFinite(saved.x) && Number.isFinite(saved.y)) {
      card.style.right = "auto"; card.style.left = `${saved.x}px`; card.style.top = `${saved.y}px`;
    }
  } catch { /* a convenience only */ }
  let start: { x: number; y: number; left: number; top: number } | null = null;
  let soft = false;
  const down = (e: MouseEvent) => {
    const tg = e.target as HTMLElement;
    if (e.button === 0 && !(window as any).__domvecPlantNoHeadingGrip && !tg?.closest?.(HANDLE) && tg?.closest?.(SOFT)) {
      const r = card.getBoundingClientRect(), p = plane.getBoundingClientRect();
      start = { x: e.clientX, y: e.clientY, left: r.left - p.left, top: r.top - p.top };
      (card as any).__dragFrom = { left: start.left, top: start.top };
      soft = true;
      window.addEventListener("mousemove", move, true);
      window.addEventListener("mouseup", up, true);
      return;                                    // the editor still gets the press
    }
    if (e.button !== 0 || !tg?.closest?.(HANDLE)) return;
    if (tg.closest?.(".domvec-slate-graph") && (tg.closest?.(".domvec-slate-graph-node") || tg.getAttribute?.("data-path") != null)) return;
    e.preventDefault(); e.stopPropagation();
    const r = card.getBoundingClientRect(), p = plane.getBoundingClientRect();
    start = { x: e.clientX, y: e.clientY, left: r.left - p.left, top: r.top - p.top };
    (card as any).__dragFrom = { left: start.left, top: start.top };
    window.addEventListener("mousemove", move, true);
    window.addEventListener("mouseup", up, true);
  };
  const move = (e: MouseEvent) => {
    if (!start) return;
    if (soft) {
      if (Math.hypot(e.clientX - start.x, e.clientY - start.y) < 3) return;
      soft = false; window.getSelection()?.removeAllRanges();
    }
    e.preventDefault(); e.stopPropagation();
    card.style.right = "auto";
    card.style.left = `${start.left + e.clientX - start.x}px`;
    card.style.top = `${start.top + e.clientY - start.y}px`;
    if (clampToPlane(card, plane)) stats.clamped++;
    if (onMoving && !movingRaf && !(window as any).__domvecPlantNodeOnDrop) {
      movingRaf = window.requestAnimationFrame(() => { movingRaf = 0; onMoving(); });
    }
  };
  const up = (e?: MouseEvent) => {
    window.removeEventListener("mousemove", move, true);
    window.removeEventListener("mouseup", up, true);
    if (!start) return;
    // Pressed and released in place: a CLICK on the header node, not a drag
    // (PLUGIN_GOAL 81: the halo opens on it).
    const still = !e || Math.hypot(e.clientX - start.x, e.clientY - start.y) < 3;
    start = null;
    if (soft) { soft = false; return; }          // a click on the heading: the editor's
    if (still && onClick) { onClick(); return; }
    stats.drags++;
    // A drop the desk consumes (graph form's wiring): the card goes back.
    if (e && onDrop) {
      const back = { left: card.style.left, top: card.style.top };
      const s0 = (card as any).__dragFrom as { left: number; top: number } | undefined;
      if (onDrop(e.clientX, e.clientY)) {
        if (s0) { card.style.left = `${s0.left}px`; card.style.top = `${s0.top}px`; } else { card.style.left = back.left; card.style.top = back.top; }
        return;
      }
    }
    if (e) { const to = paneUnder(card, e.clientX, e.clientY, home); if (to && to !== plane) { moveToPane(card, plane, to, e.clientX, e.clientY); plane = to; (stats as any).crossed = ((stats as any).crossed || 0) + 1; } }
    snapToNeighbour(card, plane, stats);
    // The card's place is its node's place in the ego's 2D plane: told at once.
    onMoved?.();
    try { window.localStorage.setItem(key, JSON.stringify({ x: parseFloat(card.style.left) || 0, y: parseFloat(card.style.top) || 0 })); }
    catch { /* a convenience only */ }
  };
  card.addEventListener("mousedown", down, true);
  const sizes = new ResizeObserver(() => { if (clampToPlane(card, plane)) stats.clamped++; });
  sizes.observe(plane);
  return () => { card.removeEventListener("mousedown", down, true); sizes.disconnect(); };
}

/** PLUGIN_GOAL 151: "The markdown view of a cell must be its own cell, and
 *  cannot be editable." A chunk's markdown note (`domvec/chunks/<cid>.md`,
 *  not a chat or slate note kept there) opens in Obsidian's reading view --
 *  the same native renderer, read-only. Planted `__domvecPlantChunkEditable`. */
/** A chunk's note as one ```chunk fence (PLUGIN_GOAL 228): `cid:` on top, and
 *  any text it already held kept below the separator. The fence is made one
 *  backtick longer than any run inside, so the text cannot close it. */
/** A chunk's id as the reader sees it: the page's full url with the store id as its
 *  tail, `<url>#<cid>` (2026-12-11). The fence parser (chunkcell) reads either form back. */
export function chunkIdOf(cid: string, url = ""): string {
  return url && /^[a-z]+:\/\//i.test(url) && !String(cid).includes("://") ? url.split("#")[0] + "#" + cid : cid;
}
export function chunkFenceNote(cid: string, body: string, title = "", url = ""): string {
  const NL = String.fromCharCode(10);
  const text = String(body || "").replace(/\s+$/, "");
  const longest = Math.max(2, ...(text.match(/`{3,}/g) || []).map((s) => s.length));
  const F = "`".repeat(longest + 1);
  const cleanTitle = String(title || "").replace(/[\r\n#]+/g, " ").trim().slice(0, 80);
  const lead = cleanTitle ? ["# " + cleanTitle, ""] : [""];
  return [...lead, F + "chunk", "cid: " + chunkIdOf(cid, url), ...(text ? ["---", text] : []), F, ""].join(NL);
}

/** The path of a chunk's note, written the first time it is asked for. */
export async function ensureChunkNote(app: any, cid: string, payload: () => Promise<any>, fallback = "", made: () => void = () => {}): Promise<string> {
  const folder = "domvec/chunks", path = `${folder}/${String(cid).replace(/[^\w.-]+/g, "_")}.md`;
  const vault = app.vault;
  if (!vault.getAbstractFileByPath(path)) {
    if (!vault.getAbstractFileByPath(folder)) await vault.createFolder(folder).catch(() => undefined);
    const pay: any = await payload();
    const body = (pay ? (pay.lines || []).map((l: any) => String(l.text || "")).join("\n").trim() : "") || fallback;
    const title = mdTitle(String(pay?.lines?.[0]?.text || "")) || String(cid).slice(0, 16);
    await vault.create(path, chunkFenceNote(String(cid), body, title, String(pay?.url || ""))).catch(() => undefined);
    made();
    // A note made this instant is not indexed yet, and the hover preview of an
    // unindexed note opens nothing: wait (<= 1.5 s) for the metadata cache.
    for (let i = 0; i < 30; i++) {
      const f: any = vault.getAbstractFileByPath(path);
      if (f && app.metadataCache.getFileCache(f)) break;
      await new Promise((r) => window.setTimeout(r, 50));
    }
  }
  return path;
}

export function chunkNoteState(path: string): any {
  const chunk = /^domvec\/chunks\//.test(path) && !/^domvec\/chunks\/(chat|slate) /.test(path);
  // 228 over 151: a chunk note is a ```chunk fence, read in LIVE PREVIEW --
  // the page outside the cursor, the markdown inside. Reading view would never
  // let the cursor in. The plain-note plant keeps 151's read-only view.
  // The cursor parked on line 0, outside the fence: an editor restoring a cursor INSIDE
  // showed the markdown in the fence and the page beside it (agent b, case 4).
  if (chunk && !(window as any).__domvecPlantChunkPlainNote) return { state: { mode: "source", source: false }, eState: { cursor: { from: { line: 0, ch: 0 }, to: { line: 0, ch: 0 } } } };
  const ro = chunk && !(window as any).__domvecPlantChunkEditable;
  return { state: { mode: ro ? "preview" : "source", source: false } };
}
