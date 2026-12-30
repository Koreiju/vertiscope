/**
 * The 3D view: chunks placed by both vector spaces, in their own pane.
 *
 * A separate scene, not an extension of Obsidian's graph. The core graph has
 * no plugin API -- the one community plugin that extends it patches
 * undocumented internals and warns in its own README that settings can be
 * lost -- and it draws NOTES, one dot per file, which is the wrong unit here:
 * a page is many chunks and the interesting structure is between them. So the
 * native graph keeps doing what it does with the wikilinks the exporter
 * writes, and this shows the other thing.
 *
 * The placement is not computed here. `domvec/obsidian/layout.py` fits it,
 * because the vectors, numpy and UMAP already live in Python and a projection
 * fitted twice in two languages is two projections. This asks for coordinates
 * and draws them.
 */

import { padStop, padTo, padStats, isMuted, setMuted } from "./projsound";
import { chosen, type Switches } from "./switches";
import { callsNote } from "./fencecode";
import { UserAgent } from "./useragent";
import { Craft } from "./craft";
import { spreadFactor, adaptiveSpreadFactor } from "./spread.ts";
import { unitOf, lineAddr, inUnit } from "./address.ts";
import { centredTelescope, relaxCloud, zoomFor, similarityFit, similarityInverse, rotateInverse, type V3 } from "./camera";
import { profiler } from "./profile";
import { ItemView, MarkdownRenderer, WorkspaceLeaf, requestUrl } from "obsidian";
import ForceGraph3D, { ForceGraph3DInstance } from "3d-force-graph";
// `d3-force-3d` is what `3d-force-graph` runs its simulation on, so this is
// the same module instance the graph already uses -- not a second copy whose
// forces the graph would ignore.
import { forceCenter, forceCollide, forceManyBody } from "d3-force-3d";
import type { ForceNodeDelta } from "./forcetree";
import type { CentralDiff } from "./types";
import * as THREE from "three";
import { BrowseCentroid } from "./browsecentroid";
import { chunkFenceNote, ensureChunkNote, chunkNoteState } from "./planecard";
import { UnitPointLayer, parseUnitId } from "./pbrglyphs";  // 260: PBR glyphs, material from the projector
import { SplatLayer as AtlasLayer } from "./splatlayer";
import { TileAtlas } from "./tileatlas";
// 2026-12-17: parked, then un-parked the same hour (user: "it actually looks really good. let's keep it
// in"). The switch stays so a park is one line; true = nothing of the atlas is built, loaded or shown.
const ATLAS_PARKED = false;   // 282: Carter in 3D, sharp dataset-example tiles   // 265: splats, not cards (264)
const ATLAS_RADIUS = 300;
const ATLAS_DWELL = 300;  // ms the pointer rests on an atlas cell before its note previews
import { formatChunkFence, formatChunkFenceBody } from "./chunkcell";
import { fitColour } from "./fitcolour";
import { NodeLook, Picture, SceneBatch, goOn, goOver, placeOf, PIC_PX } from "./scenebatch";
import { flushTiny, octreeVerdict } from "./octreeguard";
import { MotionRecorder } from "./motion";

import { Sidecar } from "./sidecar";
import { ChunkSurface, SurfaceHost } from "./surface";
import { baseFor, faviconFor, getSnapshot, pictureFor, putSnapshot, renderSnapshot } from "./snapshot";
import type { ActRecord, ActResult } from "./panelact";
import { PANEL_VIEW, PanelView } from "./panelview";
import { SearchField, brightness, fade, holdStep, type FieldHit, type FieldAnswer } from "./searchfield";
import { edgeResizable } from "./edgeresize";
import { mdTitle, escapeHtml } from "./titles";
import { helpButton, GESTURES_2D, GESTURES_3D_MOUSE, readmeTools } from "./help";
import { CAPS } from "./useragent";
import { SearchLinks } from "./searchlinks";

export const GRAPH_VIEW = "domvec-graph-view";
/** G-400: the ego's glow in the world (183: "glowing 3D nodes"). */
const EGO_GLOW = "#ffc857";

export interface LayoutNode {
  cid: string;
  /** What this node stands for: "page", "path" (a branch part-way down a
   *  page's trie), or a chunk when absent. Decides what a click does. */
  level?: string;
  /** The xpath this node sits at, for the next unravelling step. */
  path?: string;
  /** The size the renderer should draw it at, when the layout has an
   *  opinion -- a page's is its chunk count, not its character count. */
  val?: number;
  /** How many chunks this node stands for, when stage two merged it with
   *  others (`G-26`). 1 for an ordinary chunk. */
  members?: number;
  url: string;
  title: string;
  rank: number;
  chars: number;
  tokens?: number;
  pos: number[];
  /**
   * Three MORE components of the same projection, as (hue, saturation,
   * value).
   *
   * Not a palette. The fit is six-dimensional: three axes stand the node in
   * space and three colour it, so hue carries a direction of the joint
   * frequency+semantic space the camera has no room for. Two nodes that look
   * alike ARE alike in that direction.
   */
  hsv?: number[];
  /** The chunk's first picture, absolutised, when it showed one. */
  image?: { src: string; alt: string };
}

interface Layout {
  nodes: LayoutNode[];
  edges: { source: string; target: string }[];
  spaces: string[];
  n: number;
  dims?: number;
  /** 6 when the colour came from the fit; 3 when it did not. */
  fitted_dims?: number;
  hsv?: boolean;
  images?: number;
  /** Half the width of the cube the coordinates are delivered in. */
  extent?: number;
  /** Nearest-neighbour distance quantiles over the placed nodes, from the
   *  fit itself. `p50` is the projection's own scale; see the sizing note. */
  spacing?: { p05: number; p25: number; p50: number; n: number };
  /** Which space the fit actually used. `semantic: false` means the workspace
   *  had no embeddings and the frequency FALLBACK drew this picture, which is
   *  not the projection the goal asks for — so the bar has to say so. */
  fitted_on?: { semantic: boolean };
  /** "page" when the fit is the collapsed view (`G-53`). */
  level?: string;
  /** How many chunks stand behind the pages, at page level. */
  chunks?: number;
  note?: string;
  /** Answered by the chunk projector: which fit, and how far its stream is. */
  source?: string;
  epoch?: number;
  seq?: number;
  fitting?: boolean;
  projector?: any;
}

/**
 * The colour the fit gave this node.
 *
 * `hsv` when the projection produced it, which is the whole point of fitting
 * six dimensions: the colour is three more directions of the same space, so
 * it MEASURES something. The host hash below is the fallback for a sidecar
 * that only fitted three, and it is a legend rather than a measurement -- it
 * says which site a node came from, which the node's own label already says.
 */
function colourOf(node: LayoutNode): string {
  if (node.hsv && node.hsv.length >= 3) {  // [3..] are material channels
    return fitColour(node.hsv);
  }
  return hue(node.url);
}

/**
 * The largest picture worth turning into a billboard, in bytes.
 *
 * A base64 `data:` url is a third larger than the bytes it carries and is
 * held in memory for the life of the pane, so a corpus of full-resolution
 * photographs would be held twice over. Thumbnails and logos -- what a node
 * actually shows at this size -- are far under this.
 */
const MAX_TEXTURE_BYTES = 2 * 1024 * 1024;

/** The type a url implies, when the host did not say. */
function guessType(src: string): string {
  const m = /\.(png|jpe?g|gif|webp|svg)($|\?)/i.exec(src);
  if (!m) return "";
  const ext = m[1].toLowerCase();
  if (ext === "svg") return "image/svg+xml";
  if (ext === "jpg" || ext === "jpeg") return "image/jpeg";
  return `image/${ext}`;
}

/**
 * An SVG as a data url a WebGL texture can actually be made from.
 *
 * `TextureLoader` draws through an `<img>` onto a canvas, and an `<img>`
 * holding an SVG with no width/height has no intrinsic size -- so the draw
 * produces nothing and the texture never appears. Sites overwhelmingly ship
 * their logos that way, sizing them in CSS instead. Measured on this corpus:
 * 43 of the 110 billboards are SVG, which is very nearly the whole of what
 * was still failing after the CORS problem was solved.
 *
 * So a size is given when the file does not carry one, taken from `viewBox`
 * where there is one so the aspect ratio survives.
 *
 * Encoded with `encodeURIComponent` rather than base64: the bytes are text,
 * and this keeps the url readable when one has to be looked at.
 *
 * The markup never reaches the DOM as markup -- it goes into an `<img>`,
 * where browsers do not run scripts in SVG -- and from there into a texture.
 */
function svgDataUrl(markup: string): string | null {
  const open = /<svg\b[^>]*>/i.exec(markup);
  if (!open) return null;
  let tag = open[0];
  // The word boundaries are load-bearing: without them `stroke-width="2"`
  // reads as a width, so an SVG that sets a stroke and no size is
  // judged already sized and still draws nothing.
  if (!/\bwidth\s*=/i.test(tag) || !/\bheight\s*=/i.test(tag)) {
    const box = /viewBox\s*=\s*["']\s*[-\d.]+[ ,]+[-\d.]+[ ,]+([\d.]+)[ ,]+([\d.]+)/i
      .exec(tag);
    const w = box ? Math.round(parseFloat(box[1])) || 256 : 256;
    const h = box ? Math.round(parseFloat(box[2])) || 256 : 256;
    tag = tag.replace(/^<svg/i, `<svg width="${w}" height="${h}"`);
    markup = markup.replace(open[0], tag);
  }
  return "data:image/svg+xml;charset=utf-8," + encodeURIComponent(markup);
}

/** One colour per host, so a site reads as a region without a legend. */
function hue(url: string): string {
  let host = url;
  try {
    host = new URL(url).host;
  } catch {
    /* keep the raw string; a stable hash is all this needs */
  }
  let h = 0;
  for (let i = 0; i < host.length; i++) h = (h * 31 + host.charCodeAt(i)) | 0;
  return `hsl(${Math.abs(h) % 360}, 65%, 62%)`;
}

/**
 * The collider of a projected node (`G-21`, amended by Addendum IX / `G-94`).
 *
 * Addendum IX: "collision boundaries defined as the diameter multiplied by
 * some safety factor for space between real nodes by some extra invisible
 * barrier length that I would argue is integer-valued in its safety
 * factors". It replaces the "quarter distance safety factor" (1.25) of
 * Addendum I, under which the collapsed picture still read as jumbled
 * (2026-09-27). The collider is the drawn radius times an INTEGER, plus an
 * invisible margin in scene units.
 */
/**
 * The fitted layout drawn as a THICK DISC facing the default camera
 * (2026-09-27, G-94): the camera looks down z, and a full-depth cloud stacked
 * page behind page -- 29 of 199 nodes buried on the working store. Depth is
 * kept, compressed; display only (the fit and the stored coordinates are
 * untouched).
 */
const DEPTH = 0.4;

const COLLIDER_SAFETY = 2;
const COLLIDER_MARGIN = 1;

/**
 * Streaming (force-directed) nodes, Addendum IX (`G-93`, `G-94`).
 *
 * "without an upper bound on link lengths and perhaps more lenient/relaxed
 * attractive forces (rather than strong repulsion)"; siblings kept apart by
 * "the diameter multiplied by some safety factor ... integer-valued", plus an
 * invisible margin. The spring rested every node 12 units from its parent
 * and pushed siblings apart only inside 8, so a 100-chunk drain packed into
 * one grey ball.
 */
export const STREAM = {
  /** Rest length of a link: BASE + PER * sqrt(nodes hanging below the child). Unbounded. */
  BASE: 18,
  PER: 7,
  /** Pull toward the rest length, per tick (it was 0.6). */
  PULL: 0.18,
  /** Sibling clearance: diameter x SAFETY (an integer) + MARGIN. */
  SAFETY: 3,
  MARGIN: 2,
  /** A streaming node's drawn radius, in scene units, and its opacity. */
  RADIUS: 2.2,
  OPACITY: 0.35,
  /** Planted by G-93's check: the spring this replaced (rest 12, pull 0.6,
   *  siblings apart inside 8, groups over 400 not spread). */
  LEGACY: false,
};

/**
 * How much wider a picture panel may be than the sphere it replaces (`G-21`).
 *
 * This is the one real trade in the relaxation, and it was measured rather
 * than chosen. A panel has to be given room, so the collider evicts whatever
 * the fit had put next to it; the bigger the panel, the more of the
 * embedding is spent buying it. Scored live as neighbourhood retention --
 * of a node's ten nearest neighbours in the fit, how many are still its ten
 * nearest afterwards -- over a 300-node sample, against a null arm that
 * shuffles the final positions between nodes and scores 0.001:
 *
 *     gain   edge   panels   spheres   extent
 *     1.00   2.73    0.841     0.937      305
 *     1.75   4.77    0.690     0.925      309
 *     2.50   6.82    0.547     0.914      328
 *     4.00  10.90    0.355     0.879      429
 *
 * Every one of those reaches zero overlapping pairs, so the gain does not buy
 * the `G-20` guarantee -- it buys picture size, and pays in embedding.
 *
 * 1.75 puts a panel's edge at 4.77 against this fit's median node spacing of
 * 4.19: a panel is as wide as the room the embedding allotted a node, and no
 * wider. Past that it is taking territory that belongs to other chunks, and
 * the reader can zoom for detail. Note the last column of the sphere score:
 * an oversized panel was displacing plain nodes too, and this wins 0.11 back
 * for the 4,510 chunks that never showed a picture at all.
 */
const PANEL_GAIN = 1.35;

/**
 * The edge of the square panel a picture node draws on, in world units.
 *
 * Sized from the fit, like `nodeRelSize` and for the same reason. This was
 * `clamp(sqrt(val) * 4, 6, 18)` -- an absolute world size that knew nothing
 * about the corpus it was drawing. `nodeRelSize` was 5.124 when those numbers
 * were picked and is 0.699 now, so every panel had grown to roughly 26 times
 * the sphere it stood in for, and the clamp had flattened them: nearly every
 * panel sat at the ceiling of 18, the same size whatever the chunk. That is
 * precisely the defect `relSize` already documents for spheres, left standing
 * one function away.
 *
 * A function rather than the same expression written at each place that needs
 * it. `billboard()` scales the sprite by this and the collider sizes its
 * sphere from it, and the two silently disagreeing is exactly the defect the
 * branch below exists to fix.
 */
function billboardEdge(node: { val?: number }, relSize: number): number {
  const sphere = Math.cbrt(Math.max(node.val ?? 1, 1e-9)) * relSize;
  // `* sqrt(2)` turns the circumradius the gain names back into an edge: the
  // panel's bounding sphere is what has to be `PANEL_GAIN` times the node's.
  return sphere * PANEL_GAIN * Math.SQRT2;
}

/**
 * The radius a node actually occupies -- which is not one formula, because
 * the pane does not draw one shape.
 *
 * A plain chunk is a sphere of `cbrt(val) * nodeRelSize`. A chunk that showed
 * a picture is a square PANEL instead, and a panel differs in both size and
 * kind: it is a `THREE.Sprite`, so it turns to face the camera, and across an
 * orbit it sweeps the sphere that circumscribes it. That radius is the
 * half-DIAGONAL, `edge / sqrt(2)` -- taking the half-edge would let two
 * panels rest corner into corner at every angle but the one facing them.
 *
 * Sizing every node as a sphere is not a small error here. Measured in the
 * app with the single-formula collider, on a 1,200-node sample: 96
 * overlapping pairs, and every one of them involved a panel -- 66
 * panel-on-panel, 30 panel-on-sphere, 0 sphere-on-sphere. The collider was
 * reserving 1.93 units for a node drawing at 12.73, a factor of 6.6, so the
 * simulation believed it had resolved a corpus it had never measured. The
 * sphere arm was already correct and stays untouched.
 */
function drawnRadius(node: any, relSize: number, media: boolean): number {
  if (media && node?.image?.src) {
    return billboardEdge(node, relSize) * Math.SQRT1_2;
  }
  return Math.cbrt(Math.max(node.val ?? 1, 1e-9)) * relSize;
}

/**
 * A cluster node's size (page, group, branch). The layout sends sqrt(members),
 * which drew a 400-chunk page at ~2.7x a chunk's radius, a sphere that
 * swallowed its own chunks (2026-12-05: "the large nodes are *too* large").
 * Damped to members^(1/4): order is kept, so a bigger page still draws bigger,
 * and the same page draws at ~1.6x a chunk. Planted `__domvecPlantBigPages`:
 * the layout's value as sent.
 */
function clusterVal(v: number): number {
  if ((globalThis as any).__domvecPlantBigPages) return v;
  return Math.max(1, Math.sqrt(Math.max(v, 1)));
}

/** Pictures drawn at once: the nodes nearest the pointer's ray (`refreshDetail`). */
const DETAIL_PICTURES = 64;
/** The least share of its drawn radius a node keeps when spacing shrinks it. */
const MIN_SPACING_SHARE = 0.3;

export class GraphView extends ItemView {
  /** Put the camera back outside the cloud, looking at the middle. */
  private reframe: (() => void) | null = null;
  /** Planted (item 116): every framing aims at the origin, as before. */
  plantOriginFrame = false;
  /** Planted (G-5): the frame is fitted to the BULK of the cloud -- the
   *  median offset on each axis, and the servo (`framePose`) reads the middle
   *  half of the picture -- not to its extremes, so the outer nodes fall off
   *  screen. The servo is the guarantor: planting the distance alone, it
   *  corrected 1,965 back to the frame. (A vertical-fov-only plant was tried first and bit only
   *  when the horizontal term bound: 1,920 -> 987 in one state, 2,090 -> 1,918
   *  in another, every node still on screen.) */
  plantFrameBulk = false;
  /**
   * Planted (G-5): the default frame is fitted ONCE and not held while the
   * layout is still moving -- a fresh load's cloud spread after the framing
   * and left 14-206 page nodes off screen (runs 31-46).
   */
  plantNoFrameHold = false;
  frameHoldStats = { holds: 0 };
  private frameHold: (() => void) | null = null;
  /** How much of the pane the cloud fills and how far off-centre it sits. */
  screenCoverage: (() => { w: number; h: number; dx: number; dy: number } | null) | null = null;
  /** Frame what an expansion just opened. Set in `draw`. */
  private frameOn: ((subset: any[]) => void) | null = null;
  /**
   * Fetched pictures, shared across every instance of the view.
   *
   * Many nodes of one site point at the same avatar or logo, and reopening
   * the pane refits and rebuilds every sprite. Without this, closing and
   * reopening the graph re-downloads the corpus's images.
   */
  private static textures = new Map<string, string | null>();
  private graph: ForceGraph3DInstance | null = null;
  /** The projector fit this picture was drawn from, and how far into its
   *  stream the pane has applied. -1 when the layout did not come from it. */
  projEpoch = -1;
  projSeq = 0;
  /** The projector's last reported state, for the caption and the harness. */
  projStatus: any = null;
  /** What the stream has done to this pane, counted. */
  streamApplied = { deltas: 0, moved: 0, added: 0, gone: 0, pages: 0,
                    reloads: 0, lastAt: 0 };
  private pulling = false;
  /** Chunks the reader had open when a new fit was announced, kept until a
   *  picture in the NEW fit is actually drawn and they can be re-placed. */
  private reopen = new Set<string>();
  reopenStats = { asked: 0, placed_again: 0 };
  private retryLoad = 0;
  //: The caption is written on load and the picture changes afterwards.
  //  Unfolding took 96 nodes to 122 and the bar still said "96 pages", which
  //  is the one number on screen a reader uses to check the pane against the
  //  store. Keep the element and the invariant half of the text so the
  //  counts can be restated whenever the graph is mutated.
  private statusEl: HTMLElement | null = null;
  //: `G-57`. The chunk panel opens HERE, beside the node it belongs to,
  //  rather than taking over an Obsidian pane. Keyed by cid so clicking the
  //  same node twice does not stack two of them.
  private billboards = new Map<string, {
    el: HTMLElement; node: any; pinned: boolean;
    /** The mounted chunk surface, released when the billboard closes. */
    surface?: ChunkSurface | null;
    /** Opened by a right-click in the browser (`G-78`): it stays until the
     *  markdown side lets it go, and a click on the node does not close it. */
    fromBrowser?: boolean;
    /** Opened by a hover (a preview): it passes the pointer through (`G-243`). */
    fromHover?: boolean;
    minimized?: boolean;
    openedAt?: number;
  }>();
  /**
   * G-400 (PLUGIN_GOAL 183: "hovering over higher rank nodes means more
   * comprehensive canvases are billboarded in 3D"): the pointer held on a
   * craft node billboards that node's canvas beside it -- the ego's whole
   * canvas (every component it holds), a note's rank-1 outline, a cell's own
   * lines -- the higher the rank, the more it shows. Click still includes the
   * node on the plane or relegates it (the craft's own click). Planted
   * `plantNoEgoBillboard`: the hover shows nothing.
   */
  egoBillboardStats = { shown: 0, rendered: 0, last: null as null | { id: string; kind: string; level: number; lines: number } };
  plantNoEgoBillboard = false;
  private egoHoverId = "";
  private egoHoverTimer = 0;
  private egoLoseTimer = 0;
  /** Previews closed by a hover moving off (for B-231b). */
  egoFlips = 0;
  private egoBoard: HTMLElement | null = null;
  orbClicks = 0;
  /** The ego orb (227) nearest a screen point, within 16 px: its craft node. */
  orbAtScreen(x: number, y: number): any {
    if (!this.graph) return null;
    const body: any = (this.craft as any)?.body;
    if (!body || !body.visible || !(this.craft as any)?.bodyStats?.shown) return null;
    const r = this.graph.renderer().domElement.getBoundingClientRect(), cam = this.graph.camera();
    let best: any = null, bd = 16;
    for (const s of body.children) {
      const v = new THREE.Vector3(); s.getWorldPosition(v); v.project(cam);
      if (v.z > 1) continue;
      const d = Math.hypot(r.left + (v.x + 1) / 2 * r.width - x, r.top + (1 - v.y) / 2 * r.height - y);
      if (d < bd) { bd = d; best = (s as any).__orbOf; }
    }
    return best;
  }
  egoHover(x: number, y: number): void {
    let cn: any = x < 0 || this.plantNoEgoBillboard ? null : (this.craft?.nodeAt(x, y) || null);
    // 227: the ego's orbs are named on hover -- the nearest orb within 16 px.
    // Planted `__domvecPlantOrbsUnnamed`.
    if (!cn && x >= 0 && !this.plantNoEgoBillboard && !(window as any).__domvecPlantOrbsUnnamed) cn = this.orbAtScreen(x, y);
    const id = cn ? cn.id : "";
    if (id === this.egoHoverId) {
      window.clearTimeout(this.egoLoseTimer); this.egoLoseTimer = 0;
      if (this.egoBoard && cn) { this.egoBoard.style.left = x + 18 + "px"; this.egoBoard.style.top = y + 18 + "px"; } return;
    }
    // 231 (again, 2026-11-29: "the clipboard panel keeps flickering open/closed"):
    // the orbs travel with the vehicle, so a pointer at an orb's 16 px edge
    // found it, lost it and found it again, and the preview closed and reopened
    // each time. Losing the node (moving onto NOTHING) waits 400 ms; the node
    // coming back in that time cancels the close. Moving onto ANOTHER node
    // switches at once. Planted `__domvecPlantEgoHoverNoGrace`.
    if (!cn && this.egoHoverId && x >= 0 && !(window as any).__domvecPlantEgoHoverNoGrace) {
      if (!this.egoLoseTimer) this.egoLoseTimer = window.setTimeout(() => { this.egoLoseTimer = 0; this.egoHover(-1, -1); }, 400);
      return;
    }
    window.clearTimeout(this.egoLoseTimer); this.egoLoseTimer = 0;
    if (this.egoBoard) this.egoFlips++;
    this.egoHoverId = id;
    if (this.craft) this.craft.hovered = id;
    window.clearTimeout(this.egoHoverTimer);
    this.egoBoard?.remove(); this.egoBoard = null;
    // One preview (2026-12-11): an ego orb opens the same Obsidian preview as a world
    // node -- its note, or its pinned chunk -- with the same tools. Planted
    // `__domvecPlantEgoBoard`: the old board of ours.
    const unified = !(window as any).__domvecPlantEgoBoard;
    if (!cn) { if (unified && !this.atlasHover) this.leavePreview(); return; }
    if (unified) {
      window.clearTimeout(this.previewLeaveTimer);
      const web = cn.kind === "web" ? String(cn.id).replace(/^craft:web:/, "") : "";
      const tgt = web ? { id: web, url: cn.world?.url || "" } : cn.path ? { id: cn.id, notePath: cn.path } : null;
      if (tgt) { this.egoHoverTimer = window.setTimeout(() => void this.previewNode(tgt), 350); return; }
    }
    this.egoHoverTimer = window.setTimeout(() => void this.showEgoBoard(cn, x, y), 350);
  }
  /** The canvas a craft node stands for, at its rank: [level, title, lines]. */
  async egoCanvasOf(cn: any): Promise<{ level: number; title: string; lines: string[] }> {
    const c: any = this.craft;
    const all: any[] = c?.allNodes || c?.nodes || [], edges: any[] = c?.allEdges || [];
    if (cn.kind === "ego") {
      const kids = edges.filter((e) => e.a === cn.id && e.kind === "root").map((e) => all.find((n) => n.id === e.b)).filter(Boolean);
      // Drawn as a world node: the ego's components are its notes (egoUrls).
      const labels = kids.length ? kids.map((n: any) => n.label)
        : [...this.egoUrls].map((u) => GraphView.egoPath(u)).filter((p) => p !== "domvec/ego.md").map((p) => p.split("/").pop()!.replace(/[.]md$/, ""));
      return { level: 3, title: "ego -- the whole canvas", lines: labels.slice(0, 24).map((l: string) => "▸ " + l) };
    }
    const f: any = this.app.vault.getAbstractFileByPath(cn.path);
    const text: string = f && f.extension ? await this.app.vault.cachedRead(f) : "";
    const ls = text.replace(/^---[\s\S]*?\n---\n?/, "").split("\n");
    if (cn.kind === "note") {
      const out = ls.filter((l) => /^(#{1,6} |```\w)/.test(l.trim()) || (l.trim() && !/^(```|<!--|>|\|)/.test(l.trim()))).map((l) => l.trim()).slice(0, 12);
      return { level: 2, title: cn.label, lines: out };
    }
    const from = Math.max(0, (cn.line ?? 0) - (text.split("\n").length - ls.length));
    return { level: 1, title: cn.label, lines: ls.slice(from, from + 6).map((l) => l.replace(/\s+$/, "")) };
  }
  plantStickyEgoBoard = false;
  /** Remove the hover preview, and any a closed or reloaded view left on the body. */
  clearEgoBoard(): void {
    window.clearTimeout(this.egoHoverTimer);
    window.clearTimeout(this.egoLoseTimer); this.egoLoseTimer = 0;
    this.egoHoverId = "";
    this.egoBoard?.remove(); this.egoBoard = null;
    for (const b of Array.from(document.querySelectorAll(".domvec-ego-billboard"))) b.remove();
  }
  private async showEgoBoard(cn: any, x: number, y: number): Promise<void> {
    if (this.egoHoverId !== cn.id) return;
    const { level, title, lines } = await this.egoCanvasOf(cn);
    if (this.egoHoverId !== cn.id) return;
    const b = document.body.createDiv({ cls: "domvec-ego-billboard" });
    b.dataset.node = cn.id; b.dataset.level = String(level);
    b.createDiv({ cls: "domvec-ego-billboard-head", text: title });
    // RENDERED, as the note's own billboard draws it (237, 2026-11-30:
    // "hovering craft nodes should preview their regular cell billboards") --
    // not its raw markdown in a monospace box. A note shows its text (front
    // matter dropped, first 80 lines); a cell its lines; the ego its notes.
    // Planted `__domvecPlantEgoPreviewRaw`: the raw <pre>, as before.
    if ((window as any).__domvecPlantEgoPreviewRaw) {
      const pre = b.createEl("pre");
      pre.setText(lines.join("\n") || "(empty)");
    } else {
      let md = lines.join("\n");
      if (cn.kind === "note" && cn.path) {
        const f: any = this.app.vault.getAbstractFileByPath(cn.path);
        if (f && f.extension) md = (await this.app.vault.cachedRead(f)).replace(/^---[\s\S]*?\n---\n?/, "").split("\n").slice(0, 80).join("\n");
      }
      if (this.egoHoverId !== cn.id) { b.remove(); return; }
      const box = b.createDiv({ cls: "domvec-ego-billboard-body markdown-rendered" });
      await MarkdownRenderer.render(this.app, md || "*(empty)*", box, cn.path || "", this);
      this.egoBillboardStats.rendered = (this.egoBillboardStats.rendered || 0) + 1;
    }
    b.style.left = x + 18 + "px"; b.style.top = y + 18 + "px";
    this.egoBoard = b;
    this.egoBillboardStats.shown++;
    this.egoBillboardStats.last = { id: cn.id, kind: cn.kind, level, lines: lines.length };
  }
  private billboardFrame = 0;
  private billboardLayer: HTMLElement | null = null;
  private canvasEl: HTMLElement | null = null;
  private captionTail = "";
  /** Which embedding space to ask the fit for: "" for the Euclidean one,
   *  "S3" for the quaternion metric (`G-18`). Empty by default, on the
   *  measurement recorded in `layout.py`. */
  private space = "";
  /** Which unit the fit draws: "" for the server's default, which is pages
   *  (`G-53`), or "chunk" for every chunk. */
  private level = chosen().chunks ? "chunk" : "";
  /** Watches the canvas's box so the controls are recalibrated whenever
   *  it actually changes. Disconnected in `onClose`: an observer left on a
   *  detached canvas keeps the view, its WebGL context and its 5,337 node
   *  objects alive for as long as the app runs. */
  private resizeObserver: ResizeObserver | null = null;
  /** Where billboards fetch and enact from: the plugin. */
  private surfaceHost: SurfaceHost;
  /** Ask the browser's overlay to restrict its ranking to one page, or to
   *  release it (`G-70`). Set by the plugin, because a graph pane must work
   *  with no browser open. */
  onScope: (url: string) => void = () => {};
  //: Clicking a node takes the BROWSER to it (`G-40`). Set by the
  //  plugin, which is what knows whether a browser pane is open --
  //  neither pane may require the other, so this is brokered rather
  //  than held by either.
  onReveal: (url: string, xpath: string) => void = () => {};

  constructor(leaf: WorkspaceLeaf, private sidecar: Sidecar,
              surfaceHost: SurfaceHost,
              private media: () => boolean) {
    super(leaf);
    this.surfaceHost = surfaceHost;
  }

  getViewType() { return GRAPH_VIEW; }
  getDisplayText() { return "domvec 3D graph"; }
  getIcon() { return "git-fork"; }

  async onOpen() {
    for (const b of Array.from(document.querySelectorAll(".domvec-ego-billboard"))) b.remove();
    // The craft (the ego set "similar" and ego search rank over) is made
    // whether or not this view is drawing: a 3D view in a background tab
    // ticks rarely, and after a reload no ego list reached the sidecar
    // (2026-11-07). Planted `__domvecPlantCraftOnFrame`: made by the frame only.
    this.registerInterval(window.setInterval(() => {
      if (!this.craft && this.graph && !(window as any).__domvecPlantCraftOnFrame) { try { this.craftFrame(); (this.craft as any)?.dirty?.(); } catch { /* not ready */ } }
    }, 2000));
    const root = this.containerEl.children[1] as HTMLElement;
    root.empty();
    root.addClass("domvec-graph-root");

    const bar = root.createDiv({ cls: "domvec-graph-bar" });
    // The agent's control strip is DEPRECATED (2026-10-29: "deprecate sliders
    // and the panel you have currently"): its controls are to be cards in the
    // mortegon dialect (G-274). The keys work without it.
    const status = bar.createSpan({ cls: "domvec-graph-status",
                                    text: "fitting…" });
    const again = bar.createEl("button", { text: "refit" });
    const recentre = bar.createEl("button", { text: "recentre" });
    recentre.onclick = () => this.reframe?.();
    // "snap to craft" (2026-12-01): the world's camera stays where it is; the
    // craft comes back to rest in front of it (place, zoom, turn undone).
    const snapCraft = bar.createEl("button", { text: "snap to craft", attr: { "aria-label": "bring the ego craft back to its rest in front of the camera; the world view does not move" } });
    snapCraft.onclick = () => { this.craft?.snap(); };
    // Which geometry the fit runs in (`G-18`). A switch rather than a
    // setting, because the two are a thing to compare: the quaternion fit
    // keeps about half as many of the encoder's neighbourhoods on the corpus
    // measured so far, and the only way that number moves is if someone can
    // look at both pictures of the same data.
    // Pages or chunks (`G-53`). A switch, because the collapsed view is the
    // one a reader can hold and the expanded one is where the detail is, and
    // neither is a setting you choose once.
    // 261: the activation atlas, toggled against the UMAP view.
    // A click keeps no focus: Space or Enter, meant for something else, pressed the button again. Tab still reaches it.
    bar.addEventListener("click", (e) => {
      if (e.detail && (window as any).__domvecPlantSwitch !== "focus") (e.target as HTMLElement).closest("button")?.blur();
    });
    // `data-wide` holds the room of the longer word, so that the next click meets the same button.
    const flip = (key: keyof Switches, off: string, on: string, get: () => boolean, set: (to: boolean) => void) => {
      const b = bar.createEl("button", { attr: { "data-wide": on.length > off.length ? on : off } });
      b.onclick = (e) => {
        const to = !get();
        if (e.isTrusted && (window as any).__domvecPlantSwitch !== "forget") chosen()[key] = to;   // a check's click is not the reader's choice
        set(to);
        this.showSwitches();
      };
      this.switches.push({ key, b, off, on, get, set });
    };
    // the mute switch stands where the atlas/umap toggle stood (user, 2026-12-17)
    setMuted(!chosen().sound);
    this.switches = [];
    flip("sound", "sound off", "sound on", () => !isMuted(), (to) => setMuted(!to));
    if (!ATLAS_PARKED) flip("atlas", "umap", "atlas", () => this.atlasOn, (to) => this.setAtlasOn(to));
    flip("chunks", "pages", "chunks", () => this.level === "chunk", (to) => { this.level = to ? "chunk" : ""; void load(); });
    // G-196 (2026-10-17: "a toggle to switch on and off the panels always
    // opening on fly-to nodes and instead opening when a right-click action
    // is made"). The fly itself is unchanged.
    flip("rightclick", "panels: fly-to", "panels: right-click", () => this.panelsOn === "rightclick", (to) => this.setPanelsOn(to ? "rightclick" : "flyto"));
    // G-241: the code graph's edges, drawn between the chunks of an open
    // code page -- each kind its own colour and its own switch.
    // Shown only while a code page is open: on web pages they switch nothing
    // (2026-10-18: "what are the inherits and calls buttons for?").
    for (const kind of ["CALLS", "INHERITS"] as const) {
      const b = bar.createEl("button", { text: (this.codeEdgeKinds[kind] ? "" : "no ") + kind.toLowerCase() });
      b.setAttr("title", kind === "CALLS"
        ? "Code graph: draw a function's calls (orange) between the chunks of an open code page"
        : "Code graph: draw a class's base classes (green) between the chunks of an open code page");
      b.style.display = "none";
      this.codeEdgeButtons.push(b);
      b.onclick = () => {
        this.codeEdgeKinds[kind] = !this.codeEdgeKinds[kind];
        b.setText((this.codeEdgeKinds[kind] ? "" : "no ") + kind.toLowerCase());
        this.batchDirty = true;
      };
    }
    // The SIDECAR trigger, where "euclidean" was (2026-11-04, PLUGIN_GOAL 130:
    // "replace the euclidean button with a sidecar trigger to load and verify
    // the sidecar is setup"). Its dot is the sidecar's state; a click checks it
    // and starts one when none answers. The S3 toggle stays a command.
    // PLUGIN_GOAL 144: the workspace menu, like Obsidian's vault switcher.
    const ws = bar.createEl("button", { text: "workspace ▾" });
    ws.addClass("domvec-workspace-menu");
    this.workspaceButton = ws;
    ws.onclick = (e) => this.onWorkspaceMenu(e as MouseEvent, ws);
    // The idle drift, on the bar where it can be seen (it was a command only).
    const drift = bar.createEl("button", { text: this.driftEnabled ? "drift ●" : "drift ○" });
    drift.addClass("domvec-drift-toggle");
    drift.setAttr("aria-label", "Idle drift: the camera turns and the colours cycle after a few seconds of no input");
    this.driftButton = drift;
    drift.onclick = () => { this.driftEnabled = !this.driftEnabled; };
    // The guides (159): hover expands, a click pins. The 3D keys are the
    // agent's own table; the tools are the README's first table, read now.
    {
      helpButton(bar, "? 2D", "The 2D computation-graph plane: gestures", () => GESTURES_2D);
      helpButton(bar, "? 3D", "The 3D view: keys and mouse", () => [
        ...CAPS.map(([, label, what]) => [label, what] as [string, string]),
        ...GESTURES_3D_MOUSE,
      ]);
      helpButton(bar, "? tools", "The cell-level tools (README, first table)", () => readmeTools(this.app));
    }
    // The ego graph as the 2D plane or in 3D (158).
    flip("ego2d", "ego 3D", "ego 2D", () => (this.craft ? !this.craft.spatial : chosen().ego2d), (to) => { if (this.craft) { this.craft.spatial = !to; (this.craft as any).key = ""; } });
    const egoView = this.switches[this.switches.length - 1].b;
    egoView.addClass("domvec-ego-view-toggle");
    egoView.setAttr("aria-label", "Ego graph: the flat 2D plane facing you, or its 3D layout");
    this.showSwitches();
    const side = bar.createEl("button", { text: "sidecar ○" });
    side.addClass("domvec-sidecar-trigger");
    side.setAttr("title", "Click: verify or start the sidecar · Right-click: start / restart / stop menu");
    this.sidecarButton = side;
    side.onclick = async () => {
      side.setText("sidecar …");
      try { side.setText(await this.onSidecarTrigger()); } catch (e) { side.setText("sidecar ✕"); }
    };
    side.oncontextmenu = (e: MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      this.onSidecarMenu(e, side);
    };

    const canvas = root.createDiv({ cls: "domvec-graph-canvas" });
    // The billboards hang off the CANVAS, not the pane.
    // `graph2ScreenCoords` answers in the canvas's own coordinates,
    // and the caption bar sits above it -- anchoring to the pane would
    // have drawn every panel one bar-height below its node.
    this.canvasEl = canvas;
    // The reader moving the camera, for holding stream deltas (G-227).
    const moved = () => { this.camMovedAt = performance.now(); };
    canvas.addEventListener("wheel", moved, { passive: true, capture: true });
    // The ego flight is selective (2026-10-30, items 39, 46): a drag on the
    // canvas is a hand on the stick -- the flight and its velocity dropped --
    // and the wheel re-reads the distance a flight in progress stops at.
    canvas.addEventListener("pointerdown", (e: PointerEvent) => { if (!this.onScene(e)) { this.downAt = null; return; } this.downAt = [e.clientX, e.clientY]; if (!this.plantHoldFlight) this.agent.release(); }, { passive: true, capture: true });
    // A click the library's pick missed lands on what the hover shows (see
    // nodeAtScreen). After the library's own handling: if it clicked a node,
    // nothing more happens. Not on the craft, not after a drag.
    canvas.addEventListener("click", (e: MouseEvent) => {
      if (this.plantNoClickFallback || !this.clickNode || !this.graph || e.button !== 0 || !this.onScene(e)) return;
      if (!this.downAt || Math.hypot(e.clientX - this.downAt[0], e.clientY - this.downAt[1]) > 4) return;
      const x = e.clientX, y = e.clientY, at = performance.now();
      window.setTimeout(() => {
        if (this.nodeClickAt >= at - 400) return;
        if (this.craft?.nodeAt(x, y)) return;
        const n = (this.hover3dNode && Math.hypot(x - this.hover3dX, y - this.hover3dY) <= 4)
          ? this.hover3dNode
          : this.nodeAtScreen(x, y);
        this.hover3dX = -1e9;
        this.hover3dY = -1e9;
        if (n) { this.clickFallbackStats.used++; this.clickNode!(n); } else this.clickFallbackStats.none++;
      }, 0);
    });
    // Shift+scroll zooms the 2D EGO PLANE; a plain scroll (and a pinch, which
    // Chromium sends as wheel + ctrl) stays the 3D view's zoom (158; 159: "I
    // think we should remove the pinch gesture because it gets confused with
    // regular scroll and stick to shift scroll"). Shift+wheel arrives as a
    // HORIZONTAL delta on Windows, so either axis counts. Capture phase, so
    // the orbit controls and the zoom-through never see it. Planted
    // `plantPlaneZoomIs3D`: every scroll zooms the 3D view, as before.
    canvas.addEventListener("wheel", (e: WheelEvent) => {
      if (this.plantPlaneZoomIs3D || !this.craft || !e.shiftKey || !this.onScene(e)) return;
      const d = e.deltaY || e.deltaX;
      if (!d) return;
      e.preventDefault(); e.stopImmediatePropagation();
      this.craft.zoomPlane(Math.exp(-d * 0.0015));
    }, { passive: false, capture: true });
    // Grab a craft node and drag: the whole ego graph moves (2026-11-14: "I
    // should also be able to click and drag the ego graph when grabbing one
    // of the nodes"). Capture phase on the canvas, so the orbit controls never
    // see the press; a press that does not move is still the click (pointerup
    // below reads downAt). Planted `plantNoCraftDrag`.
    canvas.addEventListener("pointerdown", (e: PointerEvent) => {
      if (this.plantNoCraftDrag || e.button !== 0 || !this.craft || !this.onScene(e)) return;
      const cn = this.craft.nodeAt(e.clientX, e.clientY);
      if (!cn) return;
      e.stopImmediatePropagation(); e.preventDefault();
      this.craft.dragStats.started++;
      let lx = e.clientX, ly = e.clientY;
      const nid = (cn as any).id;
      // 239 (1): "hovering on a craft's node and dragging moves it ... dragging
      // adjusts xy" -- the craft, in the camera's plane (as 2026-11-14's "drag
      // the ego graph when grabbing one of the nodes"). Planted
      // `__domvecPlantNodeDragMovesNode`: only that node moves.
      const move = (m: PointerEvent) => { const dx = m.clientX - lx, dy = m.clientY - ly; if ((window as any).__domvecPlantNodeDragMovesNode) this.craft?.moveNodeBy(nid, dx, dy); else { this.craft?.dragBy(dx, dy); this.craftInputStats.drags++; } lx = m.clientX; ly = m.clientY; };
      const up = () => { window.removeEventListener("pointermove", move, true); window.removeEventListener("pointerup", up, true); };
      window.addEventListener("pointermove", move, true);
      window.addEventListener("pointerup", up, true);
    }, { capture: true });
    // THE CRAFT'S CONTROLS (238, 2026-11-30: "an independent and camera-focused
    // view that allows for dragging the graph and zooming in/out while also
    // enabling for clicks and drags in surrounding space to rotate the craft,
    // but the wasd+arrows are for the 3D world navigation only, with a full box
    // overlaid on the 3D craft's UI coverage for dragging"). Inside the craft's
    // box a drag moves its graph and the wheel zooms it; a drag in the space
    // around it turns the craft; the mouse no longer turns or zooms the world
    // (its orbit controls are off -- the keys are its navigation). A press
    // that does not move is still a click on whatever is under it.
    // Planted `__domvecPlantCraftInputToWorld`: 236 c's split, the world's mouse.
    const plant238 = () => !!(window as any).__domvecPlantCraftInputToWorld;
    const mouseOff = () => {
      const ctl: any = this.graph?.controls?.();
      if (!ctl) return;
      // The world's mouse stays ON: a drag off the craft's box orbits the
      // world (2026-11-30: "i can no longer click and drag" ... "dragging now
      // only works on the craft"); the box's capture listeners take presses
      // inside it first. Planted `__domvecPlantWorldMouseOff`: 238's off.
      const off = !plant238() && !!this.craft && !!(window as any).__domvecPlantWorldMouseOff;
      if ("enableRotate" in ctl) ctl.enableRotate = !off;
      // The wheel off the craft zooms the world as it normally would (2026-11-30:
      // "scrolling to zoom as would normally be the case has degraded"); over
      // the craft's box the craft's own wheel takes it first. Planted
      // `__domvecPlantNoWorldWheel`: the world's zoom off too.
      const zoomOff = !!this.craft && !!(window as any).__domvecPlantNoWorldWheel;
      if ("enableZoom" in ctl) ctl.enableZoom = !zoomOff;
      if ("enablePan" in ctl) ctl.enablePan = !off;
      if ("noRotate" in ctl) ctl.noRotate = off;
      if ("noZoom" in ctl) ctl.noZoom = zoomOff;
      if ("noPan" in ctl) ctl.noPan = off;
    };
    canvas.addEventListener("wheel", (e: WheelEvent) => {
      mouseOff();
      if (plant238() || !this.craft || e.shiftKey || !this.onScene(e)) return;
      // 239 (1): the wheel works only inside the craft's (hidden) box.
      if (!this.craft.regionAt(e.clientX, e.clientY)) return;
      const d = e.deltaY || e.deltaX; if (!d) return;
      e.preventDefault(); e.stopImmediatePropagation();
      this.craft.zoomPlane(Math.exp(-d * 0.0015));
      this.craftInputStats.wheel++;
    }, { passive: false, capture: true });
    canvas.addEventListener("pointerdown", (e: PointerEvent) => {
      mouseOff();
      if (plant238() || (e.button !== 0 && e.button !== 2) || !this.craft || !this.onScene(e)) return;
      // 239 (1): off the nodes but over the (hidden) box, a drag turns the
      // craft; a right-drag there moves it in xy. Outside the box the mouse
      // does nothing to the craft (keys navigate the world).
      // Outside the box the press is the WORLD's: its orbit controls turn and
      // pan the camera (2026-11-30: "dragging now only works on the craft").
      const inside = this.craft.regionAt(e.clientX, e.clientY);
      if (!inside) return;
      const pan = e.button === 2;
      e.stopImmediatePropagation(); e.preventDefault();
      let lx = e.clientX, ly = e.clientY, moved = 0;
      const move = (m: PointerEvent) => {
        const dx = m.clientX - lx, dy = m.clientY - ly; lx = m.clientX; ly = m.clientY;
        moved += Math.abs(dx) + Math.abs(dy);
        if (moved < 4) return;
        if (pan) { this.craft?.dragBy(dx, dy); this.craftInputStats.drags++; }
        else { this.craft?.turnBy(dx, dy); this.craftInputStats.turns++; }
      };
      const up = () => { window.removeEventListener("pointermove", move, true); window.removeEventListener("pointerup", up, true); };
      window.addEventListener("pointermove", move, true);
      window.addEventListener("pointerup", up, true);
    }, { capture: true });
    // A double right-click on a halo node deletes it from the halo (G-284).
    canvas.addEventListener("contextmenu", (e: MouseEvent) => {
      const h = this.halo && this.onScene(e) ? this.haloAt(e.clientX, e.clientY) : null;
      if (!h) return;
      e.preventDefault(); e.stopPropagation();
      const now = performance.now();
      if (now - this.haloRightAt < 450) { this.haloRightAt = 0; this.haloDrop(h); }
      else this.haloRightAt = now;
    }, true);
    // G-389 (175 b): a right-click on a CRAFT node -- the ego graph, on the
    // 2D plane or in 3D -- folds the craft nodes it dominates by rank into
    // it, or unfolds them. The world's nodes keep T-16 / G-110 below.
    canvas.addEventListener("contextmenu", (e: MouseEvent) => {
      if (!this.craft || !this.onScene(e)) return;
      const cn = this.craft.nodeAt(e.clientX, e.clientY);
      if (cn && this.craft.toggleFold(cn)) { e.preventDefault(); e.stopImmediatePropagation(); }
    }, true);
    // A right-click on a bisector folds / unfolds what it dominates (G-282).
    canvas.addEventListener("contextmenu", (e: MouseEvent) => {
      const hit = this.onScene(e) ? this.bisectorAt(e.clientX, e.clientY) : null;
      if (hit && this.toggleDominance(hit)) { e.preventDefault(); e.stopPropagation(); }
    }, true);
    // A click (no drag) on a bisector opens / closes its graph in 2D (G-282).
    canvas.addEventListener("pointerup", (e: PointerEvent) => {
      if (!this.onScene(e) || !this.downAt || Math.hypot(e.clientX - this.downAt[0], e.clientY - this.downAt[1]) > 4) return;
      // A craft node: its panel on the plane, or closed back into it (item 65).
      const cn = this.craft?.nodeAt(e.clientX, e.clientY);
      // The codebase hub: a click unnests its modules, or folds them back.
      if (cn && cn.id === "craft:codebase") { this.craft!.toggleCode(); return; }
      if (cn) {
        // T-8 (PLUGIN_GOAL 145): a CLICK opens the node's halo (retrieval is
        // the primary act); a DOUBLE-click opens / closes its panel. The click
        // waits out the double-click window. Planted `plantCraftClickOpens`.
        if (this.plantCraftClickOpens) { this.craft!.click(cn); return; }
        const now = performance.now();
        if (this.craftClickAt && now - this.craftClickAt < 320 && this.craftClickId === cn.id) {
          window.clearTimeout(this.craftClickTimer); this.craftClickAt = 0;
          this.craftClicks.double++;
          // 159: a node that brings in links to world nodes FLIES the plane
          // to them; one with none opens / closes its panel, as before.
          if (this.flyThroughPlane(cn)) return;
          if (cn.kind !== "web") this.craft!.click(cn);
          return;
        }
        // A tagged web chunk has no halo (no note): ONE click opens its panel
        // -- and a second inside the window is a double-click (159's fly).
        if (cn.kind === "web" && !this.plantWebNodeNoOpen) { this.craft!.select(cn.id); this.craft!.click(cn); this.craftClickAt = now; this.craftClickId = cn.id; return; }
        this.craftClickAt = now; this.craftClickId = cn.id;
        // Selected at once, and SEEN selected (158: "I also can't select the
        // nodes"): a ring on it; after the double-click window, a single click
        // opens / closes the node's panel on the plane (159: "Clicking on an
        // ego node should open the markdown or linked nodes locally") without
        // spawning the deprecated 2D halo overlay.
        this.craft!.select(cn.id);
        window.clearTimeout(this.craftClickTimer);
        this.craftClickTimer = window.setTimeout(() => {
          this.craftClickAt = 0;
          // A run's stray clicks do not open panels; a check that clicks on
          // purpose says so (`__domvecCraftClickInRun`, B-236b).
          if ((window as any).__domvec?.verify?.state?.()?.running && !(window as any).__domvecCraftClickInRun) return;
          this.craft?.click(cn);
        }, 330);
        return;
      }
      // G-205: the browser centroid node -- its click opens the artifact's card.
      if (this.graph && this.browseCentroid.hit(this.graph, e.clientX, e.clientY)) { this.browseCentroid.click(); return; }
      const hit = this.bisectorAt(e.clientX, e.clientY);
      if (hit) this.toggleBisector(hit);
    }, { passive: true, capture: true });
    canvas.addEventListener("wheel", () => this.agent.zoomed(), { passive: true, capture: true });
    // Zoom passes INTO the ego (PLUGIN_GOAL 97: "zoom to pass into the
    // microscope of the ego"): in the map view, wheel-in over a craft node
    // steps the camera toward IT (the node becomes the focus), and close
    // enough the zoom passes through -- its panel opens on the plane.
    canvas.addEventListener("wheel", (e: WheelEvent) => {
      if (this.plantNoMicroscope || e.deltaY >= 0 || this.agent.mode !== "map" || !this.craft || !this.onScene(e)) return;
      const n = this.craft.nodeAt(e.clientX, e.clientY);
      if (!n || !n.mesh) return;
      e.preventDefault(); e.stopPropagation();
      this.microscopeStep(n);
    }, { passive: false, capture: true });
    // Zoom passes THROUGH the cockpit (G-311, G-274; item 75): in the ego
    // view's third person the wheel closes the chase on the vehicle, and
    // close enough it passes into the cockpit -- first person; wheel-out in
    // the cockpit backs out to third person. Planted `plantNoZoomThrough`.
    canvas.addEventListener("wheel", (e: WheelEvent) => {
      if (this.plantNoZoomThrough || this.agent.mode !== "ego" || !this.onScene(e)) return;
      const took = this.agent.zoomThrough(e.deltaY);
      // Immediate: the orbit controls listen on this same canvas and would dolly too.
      if (took) { e.preventDefault(); e.stopImmediatePropagation(); }
    }, { passive: false, capture: true });
    // At most every 50 ms, and where the pointer comes to rest (314): it walks every node, 1 ms of each 4 ms frame.
    let egoAt = 0, egoRest = 0;
    canvas.addEventListener("pointermove", (e) => {
      if (e.buttons) { moved(); return; }
      window.clearTimeout(egoRest);
      const x = e.clientX, y = e.clientY, look = () => { egoAt = performance.now(); if (!this.closed) this.egoHover(x, y); };
      const wait = 50 - (performance.now() - egoAt);
      if (wait <= 0) look(); else egoRest = window.setTimeout(look, wait);
    }, { passive: true, capture: true });
    // The ego hover preview goes when the pointer leaves the canvas (2026-11-29:
    // a "notebook 6" preview stayed on screen, stuck and not interactive).
    // Planted `plantStickyEgoBoard`.
    canvas.addEventListener("pointerleave", () => { window.clearTimeout(egoRest); if (!this.plantStickyEgoBoard) this.clearEgoBoard(); }, { passive: true });
    // Batch 65 (227): a click on an orb includes its note on the plane, as a
    // click on the note's world node does (G-400). Planted `__domvecPlantOrbsInert`.
    canvas.addEventListener("click", (e) => {
      if ((window as any).__domvecPlantOrbsInert) return;
      const n = this.orbAtScreen(e.clientX, e.clientY);
      if (!n) return;
      // A craft NODE under the pointer is the craft's own click (pointerup,
      // above), which opens or closes its panel after the double-click window.
      // Answered here as well, the panel opened at once and that click then
      // CLOSED it (236 b, 2026-11-29: "Clicking on nodes opens panels that
      // immediately disappear"). Planted `__domvecPlantDoubleOpen`.
      if (!(window as any).__domvecPlantDoubleOpen && this.craft?.nodeAt(e.clientX, e.clientY)) return;
      e.stopPropagation();
      this.orbClicks++;
      if (this.craft) this.craft.select(this.craft.selected === n.id ? "" : n.id);
      if (n.kind === "web") {
        const cid = String(n.id).replace(/^craft:web:/, "");
        void this.pinChunk(cid, !this.plantPanelAtWorld ? { x: e.clientX, y: e.clientY } : null).then(() => { this.pinWanted.delete(cid); });
        return;
      }
      void this.includeEgo("vault://" + this.app.vault.getName() + "/" + n.path);
    }, true);
    canvas.addEventListener("pointerleave", () => this.egoHover(-1, -1), { passive: true });
    const planeChanged = () => {
      if (this.egoUrls.size) {
        this.batchDirty = true;
        if (this.plantPerNode || (window as any).__domvecPlantDigestFlicker) this.graph?.nodeColor(this.graph.nodeColor());
      }
    };
    window.addEventListener("domvec-plane-changed", planeChanged);
    this.registerInterval(window.setInterval(() => { if (this.egoUrls.size) void this.drawEgoLinks(); }, 300));
    this.register(() => window.removeEventListener("domvec-plane-changed", planeChanged));
    // A RIGHT-CLICK ON A LINK toggles it as a memory link (PLUGIN_GOAL
    // 135(d)): solid (on) or translucent (off). Only within 6 px of a drawn
    // segment; anywhere else the right-click is what it was.
    canvas.addEventListener("contextmenu", (e: MouseEvent) => {
      if (this.plantNoLinkToggle || !this.onScene(e)) return;
      const l = this.linkAt(e.clientX, e.clientY);
      if (!l) return;
      e.preventDefault(); e.stopImmediatePropagation();
      l.memory = l.memory === true ? false : true;
      this.batch?.setLinkAlpha(l, l.memory ? 0.95 : 0.05);
      this.linkToggleStats.toggled++; this.linkToggleStats.last = { on: l.memory, a: String(l.source?.id ?? l.source).slice(0, 40), b: String(l.target?.id ?? l.target).slice(0, 40) };
      this.batchDirty = true;
    }, { capture: true });
    // Arrow keys pan, precisely, while the pointer is over the 3D view and no
    // text field has the keyboard (2026-10-12, PLUGIN_GOAL 114). A held key
    // steps faster the longer it is held, as the k/n fields do (item 109).
    // Also told to the hover raycast (esbuild `ray-on-change`): off the canvas, no raycast.
    canvas.addEventListener("pointerenter", () => { this.pointerOver = true; (window as any).__domvecPointerOver = true; });
    canvas.addEventListener("pointerleave", () => { this.pointerOver = false; (window as any).__domvecPointerOver = false; });
    // A MOVE over the canvas is over it too (G-107, 2026-11-29): a pointer
    // already resting on the canvas when the pane was built never fires
    // pointerenter, and every hover raycast stayed gated off (0 of 10 picks).
    // Planted `__domvecPlantOverOnEnterOnly`: only pointerenter sets it.
    canvas.addEventListener("pointermove", () => {
      if ((window as any).__domvecPlantOverOnEnterOnly || this.pointerOver) return;
      this.pointerOver = true; (window as any).__domvecPointerOver = true;
    });
    // Arrows TURN the camera about the focus now, with Q/R rolling it (2026-10-29,
    // "full 3 DOF rotational motion control"), through the user agent. The
    // translating pan they did since 2026-10-12 is planted `plantArrowPan`.
    this.registerDomEvent(window, "keydown", (e: KeyboardEvent) => {
      if (this.plantArrowPan && this.arrowPan(e)) return;
      this.agentKey(e);
    });
    this.registerDomEvent(window, "keyup", (e: KeyboardEvent) => {
      if (e.key.startsWith("Arrow")) this.panHeldSince = 0;
      this.agent.keyUp(e);
    });
    // The naked search field, middle-bottom of the 3D panel (PLUGIN_GOAL 84).
    this.searchField = new SearchField(canvas, (q, k, ref) => this.searchAsk(q, k, ref),
                                       (hits, d, soft) => this.showSearch(hits, d, soft), () => this.clearSearch());
    // The web half on the search BUTTON (and Enter) only -- typing never
    // reaches the browser cell (item 107).
    this.searchField.onSubmit = (q) => {
      // 240: the web toggle off, the browser cell is not asked.
      if (this.searchField && !this.searchField.scopes.web && !(window as any).__domvecPlantNoScopes) { this.followStore(q); return; }
      this.searchStats.web_asked++;
      // The browser cell is an INPUT of the search node while this query
      // stands (G-372: "the browser cell when web is on").
      if (this.onWebSearch(q) !== false) this.webInputFor = q;
      this.followStore(q);
    };
    // Per query, on BOTH paths (tiered and single): counted, the store
    // followed, and the plants applied where the field really asks.
    // 240: ego / world toggles -> the db scope ("web" is the sidecar's name
    // for the world without the ego's notes).
    this.searchField.onScopes = (s) => {
      this.searchScopeStats.changes++;
      this.setSearchWhere(s.ego && s.world ? "" : s.ego ? "ego" : s.world ? "web" : "none");
    };
    this.searchField.onAsked = (q) => {
      this.searchStats.asked++;
      if (this.plantWebOnType) { this.searchStats.web_asked++; this.onWebSearch(q); }
      this.followStore(q);
    };
    this.searchField.onAnswered = async (_q, hits) => { if (this.plantPlaceResults) await this.placeResultsPlanted(hits); };
    // The results strip (G-222): each item named as its node is, and a hover
    // on one takes the hover's own path -- the stored node placed if it is
    // not drawn, flown to, its panel opened (PLUGIN_GOAL 151: "hovering scroll
    // results includes the fly-to-node feature").
    this.searchField.labelOf = (h) => {
      // The result's OWN words first: a url names its page, and two pages
      // held every result -- each item read "duckduckgo.com/" (2026-10-18).
      const line = String(h.preview || "").split(String.fromCharCode(10)).map((x) => x.replace(/[#*>`_\[\]]/g, "").trim()).find((x) => x.length >= 3);
      if (line) return line.slice(0, 60);
      const n: any = this.graph ? (this.graph.graphData() as any).nodes.find((x: any) => x.id === h.cid) : null;
      const t = n && (n.name || n.title);
      if (t) return String(t).slice(0, 60);
      try { const u = new URL(h.url); return (u.hostname + u.pathname).slice(0, 60); } catch { return h.url.slice(0, 60); }
    };
    // Passed over on the way to somewhere else is not hovered: crossing the list opened three panels in 0.3 s and closed the
    // answer's (330). Planted `__domvecPlantStripNoRest`: each at once, as before.
    let rest = 0, hovering = false;
    this.searchField.onHoverHit = (h) => {
      this.stripHovered = h;
      window.clearTimeout(rest);
      if (h && !hovering && !(window as any).__domvecPlantStripNoRest) { rest = window.setTimeout(() => { hovering = true; hoverHit(h); }, 150); return; }
      if (h || hovering || (window as any).__domvecPlantStripNoRest) { hovering = !!h; hoverHit(h); }
    };
    const hoverHit = (h: FieldHit | null) => {
      if (!h) { this.focusOn(null); this.hoverPanel(null); this.unspread(); return; }
      this.searchStats.strip_hovers++;
      this.spreadUrl(h.url);
      this.resolveSearch();
      const st = this.searchState;
      const i = st ? st.hits.findIndex((x) => x.cid === h.cid) : -1;
      const n = i >= 0 ? st!.targets[i] : null;
      if (this.plantStripNoFlight) return;
      if (this.panelsOn === "flyto") this.ensureFlytoReady();
      if (!n) { this.highlightChunk(h.cid, h.url, h.cid); return; }
      this.focusOn(n);
      // The panels toggle governs the strip as it governs the browser hover
      // (G-232, PLUGIN_GOAL 161): right-click mode flies without a panel.
      if (this.panelsOn === "rightclick" && !this.plantStripIgnoresToggle) { this.panelModeStats.strip_flown++; return; }
      // Planted: the hover opens its panel whatever the toggle, as before.
      // Straight to the panel: `hoverPanel` checks the mode too, and the
      // planted arm went through it and could never fail (2026-10-18).
      if (this.plantStripIgnoresToggle && this.panelsOn === "rightclick") { void this.openBillboard(this.stripTarget(h, n), false, true); return; }
      this.hoverPanel(this.stripTarget(h, n));
    };
    this.searchField.onRightHit = (h) => {
      const st = this.searchState;
      const i = st ? st.hits.findIndex((x) => x.cid === h.cid) : -1;
      const n = i >= 0 ? st!.targets[i] : null;
      if (!n) return;
      this.panelModeStats.strip_right++;
      void this.openBillboard(this.stripTarget(h, n));
    };
    // Tiered retrieval (G-210): url nodes first, then each url's chunks.
    this.searchField.tiers = {
      pages: async (q, k) => {
        const got: any = (await this.sidecar.searchPages(q, k)) || { pages: null };
        this.tierMatching = { q, n: typeof got.matching === "number" ? got.matching : null };
        return got.pages;
      },
      matching: (q) => (this.tierMatching && this.tierMatching.q === q ? this.tierMatching.n : null),
      page: async (q, url, k) => {
        const got: any = await this.sidecar.search(q, { k, url });
        return got ? { hits: (got.hits || []).map((h: any) => ({ cid: String(h.cid), url: String(h.url || ""), score: Number(h.score) || 0,
                                                                  preview: String(h.preview || "") })),
                       n: Number(got.n) || 0 } : null;
      },
    };

    // **One load in flight** (2026-10-24: "the full chunks view doesn't load
    // anymore"). The stream, the level switch and the retries each called
    // `load`, and each sent its own `/layout`: four chunk-level layouts ran
    // at once on a cold sidecar, each over every page, none finishing.
    // Calls made while one is out become ONE reload after it, which reads
    // whatever level and space the view holds by then. Planted
    // `plantLoadPileUp`: every call its own request, as before.
    let loading = false, loadAgain = false;
    // Batch 72: the pane says it is loading until the first layout lands, so
    // a fresh open is never a bare black frame. Removed by draw(). Planted
    // `__domvecPlantNoWait`: no overlay.
    if (!(window as any).__domvecPlantNoWait && !canvas.querySelector(".domvec-graph-wait")) {
      canvas.createDiv({ cls: "domvec-graph-wait", text: "loading the 3D world…" });
      this.waitStats.shown++;
    }
    const load = async (): Promise<void> => {
      if (loading && !this.plantLoadPileUp) { loadAgain = true; return; }
      loading = true;
      try { await loadOnce(); }
      finally {
        loading = false;
        if (loadAgain) { loadAgain = false; void load(); }
      }
    };
    const loadOnce = async () => {
      // Not over the force tree's caption: a retry every 3 s wrote
      // "fitting…" across a pane that was drawing (`G-89`).
      // "loading", not "fitting": this reads stored positions; a fit is
      // reported only when the sidecar says one is running (PLUGIN_GOAL 108).
      if (this.layoutMode !== "force") status.setText("loading…");
      const asked = this.space;
      const asking = this.level;
      const layout = (await this.sidecar.layout(3, asked, asking)) as
        Layout | null;
      // Switched while it was on its way: an answer for the other view is not drawn.
      if ((this.level !== asking || this.space !== asked) && (window as any).__domvecPlantSwitch !== "late") { loadAgain = true; return; }
      if (!layout) {
        status.setText("no sidecar — start it to see the graph");
        return;
      }
      if (layout.fitting) {
        // The projector is making its fit. Say so and ask again; the old
        // separate fits are not a fallback, because the stream never places
        // into them.
        const ps = layout.projector || {};
        const fitting = `projector fitting · ${ps.chunks_now ?? "?"} chunks` +
                        ` · sample ≤ ${ps.fit_sample || 4000}`;
        // The force tree is what is drawn meanwhile (`G-89` C5): say both.
        status.setText(this.layoutMode === "force" ? `${forceText()} · ${fitting}` : fitting);
        // One pending retry, not one per caller: the stream also asks for a
        // reload while a fit is running, and each used to queue its own.
        window.clearTimeout(this.retryLoad);
        this.retryLoad = window.setTimeout(() => void load(), 3000);
        return;
      }
      {
        const before = layout.nodes.length;
        layout.nodes = layout.nodes.filter((n: any) => !this.isNote(n.url));
        // The server names a node by `cid`. Asked by `id` this dropped every link of every fitted view (2026-11-29 to
        // 12-29: "zero links, 800 nodes"). Planted `__domvecPlantDropLinks`: asked by `id`, as before.
        const keep = new Set(layout.nodes.map((n: any) => String((window as any).__domvecPlantDropLinks ? n.id : n.cid ?? n.id)));
        const L: any = layout as any;
        if (Array.isArray(L.edges)) L.edges = L.edges.filter((l: any) => keep.has(String(l.source?.id ?? l.source)) && keep.has(String(l.target?.id ?? l.target)));
        this.ownDocsDropped = before - layout.nodes.length;
      }
      if (!layout.nodes.length) {
        status.setText(this.layoutMode === "force"
          ? `${forceText()} · the projector has nothing to place yet`
          : (layout.note || "nothing to place yet"));
        canvas.querySelector<HTMLElement>(".domvec-graph-wait")?.setText("Nothing here yet. Open a web page, and its pieces appear.");
        // Ask again: a fresh store gets its first fit once enough chunks
        // have vectors, and nothing else would bring the pane to it. Slow:
        // an empty store polled every 3 s kept the projector busy for nothing.
        window.clearTimeout(this.retryLoad);
        this.retryLoad = window.setTimeout(() => void load(), 15000);
        return;
      }
      this.draw(canvas, layout);
      // The projector's page view is drawn; the pending diff stays drawn,
      // force-directed, hung from its pages, until the transform places it
      // (`G-89` C6, C8 -- and a refit must not drop it).
      this.setMode("projector", layout.source === "projector"
        ? `projector epoch ${layout.epoch ?? "?"}` : `layout from ${layout.source ?? "?"}`);
      if (this.forceSpecs.size) {
        // A piece that waits for its place keeps its node until the placed one is drawn (`collapseCovered`), whichever page
        // it is of: a fit is made of what had a vector by then. A page a notebook reads is in no browser, and its whole
        // tree went for 2.4 s: 645 of 660 links (334). Planted `__domvecPlantFitDropsPending`: only the browser's page kept.
        if ((window as any).__domvecPlantFitDropsPending) {
          const keep = this.browsingUrl ? this.browsingUrl() : "";
          for (const [id, spec] of this.forceSpecs) if (spec.url !== keep) this.forceSpecs.delete(id);
        }
        this.redrawForce();
        this.collapseCovered();
      }
      const epochWas = this.projEpoch;
      this.projEpoch = layout.source === "projector" ? (layout.epoch ?? -1) : -1;
      // A full refit landed (a new epoch, not the first): the stage of the page
      // being browsed, with the fit's own identity as provenance.
      if (epochWas > 0 && this.projEpoch > 0 && this.projEpoch !== epochWas && this.browsingUrl) {
        profiler().mark(this.browsingUrl(), "refit", { epoch: this.projEpoch, fit_sample: (layout as any).projector?.fit_sample ?? null });
      }
      this.projSeq = layout.seq ?? 0;
      this.projStatus = layout.projector ?? null;
      // What the reader had open before a new fit, placed again in it.
      if (this.reopen.size && this.projEpoch >= 0) {
        // Only what the new layout did not already draw. In the CHUNK view
        // the layout is every drawable chunk, so nothing: re-placing the whole
        // view after a refit sent 150 requests of 400 chunks (2026-10-29,
        // ~99k "open", 40k of them copies the store no longer draws) and held
        // /place at 1.1-9.9 s while hover and the panel stream waited behind
        // it. Planted `__domvecPlantReopenAll`.
        const drawn = new Set(((this.graph?.graphData().nodes ?? []) as any[]).map((n) => String(n.id)));
        const all = (window as any).__domvecPlantReopenAll;
        const open = this.level === "chunk" && !all ? []
          : [...this.reopen].filter((id) => all || !drawn.has(id));
        this.reopenStats = { asked: this.reopen.size, placed_again: open.length };
        this.reopen.clear();
        void (async () => {
          for (let i = 0; i < open.length; i += 400) {
            const got: any = await this.sidecar.place(open.slice(i, i + 400));
            if (got?.nodes?.length) this.absorb(got.nodes, got.edges);
          }
        })();
      }
      // Composing the LABEL must not be able to break the PANE.
      //
      // The picture is already on screen by this line. Everything below is a
      // caption, and a caption that throws used to leave the status on
      // "fitting…" forever -- a working graph that read as a hung one. Each
      // field below is also read defensively, but the guard is what makes that
      // a belt rather than the only thing holding it up: the next field the
      // backend renames should cost a word of the caption, not the pane.
      try {
      // `fitted_on.semantic` rather than the space name alone. The projector
      // fits on the semantic space (D-1), and frequency survives only as the
      // fallback for a workspace with no embeddings. Those two produce
      // different pictures and look identical from the pane, so the pane says
      // which one it is looking at.
      //
      // Read defensively: this pane reads a report from a separately-running
      // sidecar, which may be an older build than the plugin. It previously
      // read `layout.halves.equalised` unguarded, and when the backend stopped
      // reporting `halves` the throw landed AFTER `draw()` -- so the canvas
      // painted, the status stayed on "fitting…" forever, and the pane looked
      // hung while working. A missing field must degrade to a weaker label,
      // never to an exception.
      const fit = layout.fitted_on
        ? (layout.fitted_on.semantic
            ? "semantic fit"
            : "FREQUENCY FALLBACK — no embeddings")
        : "fit unreported";
      // `fitted_dims`, not an assumption: a viewer colouring by hue is
      // showing three more dimensions of the projection, and one falling back
      // to a per-host palette is showing a legend. The two look identical
      // from the pane, so the pane says which it is.
      const colour = layout.hsv
        ? `${layout.fitted_dims ?? 6}D · colour from the fit`
        : "3D · colour by host";
      const pictures = layout.images
        ? ` · ${layout.images} with a picture` : "";
      // What the nodes ARE, not "chunks" regardless. The collapsed view drew
      // 96 pages over 14,169 chunks and the caption said "96 chunks", which
      // is the one number on screen a reader would use to check the pane
      // against the store -- and it disagreed with both.
      const unit = layout.level === "page"
        ? `${layout.n} pages · ${layout.chunks ?? "?"} chunks`
        : `${layout.n} chunks`;
      this.statusEl = status;
      // The fit's description only. The projector's state changes every
      // second and is composed in at display time -- never appended here,
      // or each refresh stacks another copy onto the last.
      this.captionTail =
        `${(layout.spaces ?? []).join(" + ")} · ${fit} · ${colour}${pictures}`;
      this.setStatus(`${unit} · ${this.captionTail}${this.projectorCaption()}`);
      } catch (err) {
        // Say the count, which is the one thing a reader needs to know the
        // pane is alive, and name the failure rather than swallowing it.
        status.setText(`${layout.nodes.length} nodes · caption failed: ` +
                       `${err instanceof Error ? err.message : String(err)}`);
      }
    };

    // "refit" asks the PROJECTOR to refit, in the background. The picture
    // stays until the new fit is complete; the stream then reports a new
    // epoch and `pullDelta` redraws once.
    again.onclick = async () => {
      status.setText("projector refitting in the background…");
      await this.sidecar.layout(3, this.space, this.level, true);
    };
    this.reload = load;
    const forceText = () => {
      const n = this.graph ? this.graph.graphData().nodes.length : 0;
      return `${n} streamed nodes from ${this.forceStats.drains} drains`;
    };
    this.forceCaption = () => status.setText(`${forceText()} · fitting UMAP`);
    // NOT awaited (2026-11-29): Obsidian's layout restore waits on every
    // view's onOpen, and at a cold start this load waits on a sidecar still
    // starting -- layoutReady came at 47.8 s with the main thread idle all
    // but 1.2 s of it, and Obsidian said "Slow startup time detected". The
    // pane says "fitting…" until the load lands. Planted
    // `__domvecPlantAwaitLoad`: awaited, as before.
    if ((window as any).__domvecPlantAwaitLoad) await load();
    else void load();
    // The stream. Once a second: what the projector placed since the last
    // sequence number this pane applied. O(delta) -- a quiet corpus costs
    // one empty reply.
    this.registerInterval(window.setInterval(() => void this.pullDelta(load), 1000));
  }

  /**
   * Fetch the layout again from whichever sidecar the plugin points at, and
   * redraw. The in-app fresh-store run switches the sidecar and calls this,
   * so the pane shows the store the checks read -- without a plugin reload,
   * which would end the run that asked for it.
   */
  reload: () => Promise<void> = async () => {};
  /** PLUGIN_GOAL 144: another workspace is a different store -- nothing the
   *  old one drew may stay (an empty new store's load returns early and left
   *  the old map's 931 nodes on screen). */
  clearForWorkspace(): void {
    this.viewStale = true;
    this.projEpoch = -1; this.projSeq = 0;
    this.payloadCache.clear();
    this.forceSpecs.clear();
    this.reopen.clear();
    this.egoUrls = new Set(); this.batchDirty = true;
    if (this.graph) this.graph.graphData({ nodes: [], links: [] });
  }

  // -- the force-directed tree, first and primary (`G-89`) ------------------

  /**
   * What the pane is drawing: nothing yet, the force-directed tree built in
   * the renderer from the drains, or the projector's layout. Read by the
   * harness; `phaseLog` is its history, which is what the phase contracts
   * are checked against.
   */
  layoutMode: "empty" | "force" | "projector" = "empty";
  phaseLog: { at: number; mode: string; nodes: number; why: string }[] = [];
  /** Per-drain renderer cost and counts, for C3. */
  forceStats = { drains: 0, added: 0, removed: 0, reparented: 0, ms: [] as number[],
                 toScene: [] as number[],
                 /** Mean movement of the already-drawn streaming nodes between updates. */
                 jitter: [] as number[],
                 /** `jitter` without each node's ONE move to its fit (G-93 calm). */
                 jitterHeld: [] as number[],
                 /** That one move, per update: how far projected nodes glided (radii x RADIUS). */
                 glide: [] as number[],
                 /** [ms, nodes the drain touched] per drain: O(delta) is judged
                  *  per touched node, not per drain (a page's first drain
                  *  carries 500 chunks, later ones a handful). */
                 sized: [] as [number, number][] };

  private setMode(mode: "empty" | "force" | "projector", why: string): void {
    this.motion.event("mode", { mode, why: String(why).slice(0, 60) });
    if (mode === this.layoutMode) return;
    this.layoutMode = mode;
    const nodes = this.graph ? this.graph.graphData().nodes.length : 0;
    this.phaseLog.push({ at: Date.now(), mode, nodes, why });
    if (this.phaseLog.length > 200) this.phaseLog.shift();
  }

  /** The forces a TREE wants -- the ones a projector layout switches off. */
  private forceConfigure(): void {
    const g: any = this.graph;
    if (!g) return;
    g.d3Force("home", null);
    g.d3Force("contain", null);
    // Charge builds an octree every tick too: sanitised first (D-38).
    const charge: any = forceManyBody().strength(-60).distanceMax(220);
    let chargeNodes: any[] = [];
    const safeCharge: any = (alpha: number) => {
      this.sanitize(chargeNodes);
      if (this.octreeOk(chargeNodes, "charge", false)) charge(alpha);
    };
    safeCharge.initialize = (...a: any[]) => { chargeNodes = a[0] || []; return charge.initialize(...a); };
    g.d3Force("charge", safeCharge);
    g.d3Force("center", forceCenter());
    g.d3Force("link")?.strength(0.9).distance(18);
    g.d3AlphaDecay(0.0228).d3VelocityDecay(0.4).d3AlphaMin(this.plantNoAlphaMin ? 0 : 0.001);
    this.installHold();
    this.watchForces();
  }

  /**
   * CALM BETWEEN UPDATES (2026-09-28: "Force-directed scans in rapid fire on
   * the julia page are fast and responsive, but the force directed layout in
   * 3D is way too chaotic between scan updates"). Every drain hands the graph
   * a new node array, and that restarts the simulation at full heat: a burst
   * of drains re-shook the whole tree -- charge, springs, siblings -- for the
   * few nodes each one added. Now the nodes already drawn are HELD where they
   * are for 1.5 s after each update (renewed while updates keep coming); only
   * the newcomers are free to settle, and they start where they belong.
   */
  private installHold(): void {
    const g: any = this.graph;
    if (!g) return;
    let held: any[] = [];
    const hold: any = () => {
      const now = performance.now();
      for (const n of held) {
        const at = n.holdAt;
        if (!at) continue;
        if (now > n.holdUntil) {
          n.holdAt = undefined;
          // Release only a pin the hold set: a glide, a fold or calm own theirs.
          if (n.__heldFx) { n.fx = undefined; n.fy = undefined; n.fz = undefined; n.__heldFx = false; }
          continue;
        }
        // HARD (2026-10-30): pinned where it was drawn. The spring below let
        // charge, the links and collision move a held node 4-7 radii between
        // updates 250 ms apart (G-93, move p90 7.2 radii against a bar of 1).
        if (!this.plantSoftHold) {
          if (n.fx == null && !n.__glide) { n.fx = at[0]; n.fy = at[1]; n.fz = at[2]; n.__heldFx = true; }
          continue;
        }
        n.vx = (n.vx ?? 0) * 0.2 + (at[0] - (n.x ?? 0)) * 0.5;
        n.vy = (n.vy ?? 0) * 0.2 + (at[1] - (n.y ?? 0)) * 0.5;
        n.vz = (n.vz ?? 0) * 0.2 + (at[2] - (n.z ?? 0)) * 0.5;
      }
    };
    hold.initialize = (nodes: any[]) => { held = nodes || []; };
    g.d3Force("hold", hold);
  }

  /** Planted by G-93's check: no hold -- every update re-shakes the whole tree. */
  plantNoHold = false;
  /** Planted (G-93): the hold is a spring, not a pin -- held nodes drift, as before. */
  plantSoftHold = false;
  /** Planted (G-93): a newborn streaming node is held at the next update, before it has spread. */
  plantHoldNewborn = false;
  /** How long a streaming node settles before it is held (G-93). */
  static SETTLE_MS = 1200;

  /** Hold every streaming node already drawn (not `fresh`), and measure how
   *  far the held ones moved since the last update (`forceStats.jitter`). */
  private holdAll(nodes: any[], fresh: Set<string>): void {
    const now = performance.now();
    let moved = 0, n = 0, movedHeld = 0, nHeld = 0, glided = 0, nGlided = 0;
    for (const x of nodes) {
      if (!x.force || fresh.has(x.id) || !Number.isFinite(x.x)) continue;
      if (x.__bornT === undefined) x.__bornT = now;
      if (x.lastAt) {
        const d = Math.hypot(x.x - x.lastAt[0], x.y - x.lastAt[1], (x.z ?? 0) - x.lastAt[2]);
        moved += d;
        n++;
        // A node whose projection landed since the last update made its one
        // designed move -- grey force place to its fit (PLUGIN_GOAL 48). G-93's
        // "too chaotic between scan updates" is the OTHER motion: re-shaking.
        // Both are kept; the calm bar reads the second -- of nodes that were
        // HELD (settled): a newcomer still settling is meant to move.
        if (x.projectedAt && x.projectedAt > (x.lastAtT ?? 0)) { glided += d; nGlided++; }
        else if (x.__wasHeld) { movedHeld += d; nHeld++; }
      }
      x.lastAt = [x.x, x.y, x.z ?? 0];
      x.lastAtT = now;
      if (this.plantNoHold) continue;
      // Held once SETTLED, not at the next update: a drain of 220 nodes
      // pinned 250 ms after it spawned was frozen as a ball (2026-10-30).
      // Planted `plantHoldNewborn`: held at once, as before.
      if (!this.plantHoldNewborn && now - x.__bornT < GraphView.SETTLE_MS) continue;
      x.holdAt = x.holdAt && x.__heldFx ? x.holdAt : [x.x, x.y, x.z ?? 0];
      x.holdUntil = now + 1500;
      x.__wasHeld = true;
    }
    if (n) {
      this.forceStats.jitter.push(moved / n);
      if (this.forceStats.jitter.length > 500) this.forceStats.jitter.shift();
    }
    if (nHeld) {
      this.forceStats.jitterHeld.push(movedHeld / nHeld);
      if (this.forceStats.jitterHeld.length > 500) this.forceStats.jitterHeld.shift();
    }
    if (nGlided) {
      this.forceStats.glide.push(glided / nGlided);
      if (this.forceStats.glide.length > 500) this.forceStats.glide.shift();
    }
  }

  /**
   * One drain's delta, applied to the force tree (`G-89` C2-C4).
   *
   * Called by the browser cell the moment a drain is decoded -- before the
   * capture's round trip, so nothing here waits on the sidecar, the store,
   * the embedder or the projector. O(delta): only what the drain added,
   * removed or re-parented is touched; every other node keeps its object,
   * so its position and velocity carry on (the tree grows, it is not
   * redrawn). Ignored once the projector draws the pane (C7): from then on
   * a drain reaches the picture through the stream.
   */
  /**
   * A drain's delta, held while the reader's camera is MOVING and applied in
   * one batch when it rests (2026-10-17, PLUGIN_GOAL 156: "zooming lags
   * heavily for throughput streams (maybe some throttling here)"): each delta
   * rebuilds the graph's data, and one per drain landed between zoom frames.
   * Held at most `DELTA_DEFER_MAX_MS`, so the stream never waits on a zoom
   * that does not end. Planted `plantNoDeltaDefer`: every delta at once.
   */
  forceDelta(d: ForceNodeDelta): void {
    if (this.plantNoDeltaDefer) { this.applyForceDelta(d); return; }
    if (!this.deltaQueue.length) this.deltaQueuedAt = performance.now();
    this.deltaQueue.push(d);
    if (this.deltaTimer) return;
    const flush = () => {
      this.deltaTimer = 0;
      const now = performance.now();
      if (now - this.camMovedAt < 250 && now - this.deltaQueuedAt < GraphView.DELTA_DEFER_MAX_MS) {
        this.deltaStats.deferred++;
        this.deltaTimer = window.setTimeout(flush, 120);
        return;
      }
      const q = this.deltaQueue;
      this.deltaQueue = [];
      if (q.length > 1) this.deltaStats.batched += q.length - 1;
      // ONE graph rebuild for the whole batch (G-145, 2026-11-08): each delta
      // copied all ~62k nodes, filtered ~52k links, mapped every node, and
      // handed the graph new data -- a full force re-initialize per delta --
      // so a streaming tab kept the main thread ~74% busy in chunk view.
      // Planted `plantDeltaPerApply`: one rebuild per delta, as before.
      if (q.length > 1 && this.graph && !this.plantDeltaPerApply) {
        const data: any = this.graph.graphData();
        const batch = { nodes: data.nodes.slice(), links: data.links.slice(),
                        byId: new Map<string, any>(data.nodes.map((n: any) => [n.id, n])), expanded: null as Set<string> | null };
        const n0 = batch.nodes.length, l0 = batch.links.length;
        for (const x of q) this.applyForceDelta(x, batch);
        const same = batch.nodes.length === n0 && batch.links.length === l0 && q.every((x) => !(x.removed || []).length && !(x.reparented || []).length);
        if (same) { this.deltaStats.noops = (this.deltaStats.noops || 0) + 1; this.deltaStats.rebuilds = (this.deltaStats.rebuilds || 0) - 1; }
        else {
          this.graph.graphData({ nodes: batch.nodes, links: batch.links });
          if (this.layoutMode === "projector" && (!this.umapAuthority() || this.plantReheatAlways)) { this.treeSpring(); this.graph.d3ReheatSimulation?.(); }
        }
        this.deltaStats.rebuilds = (this.deltaStats.rebuilds || 0) + 1;
      } else {
        for (const x of q) this.applyForceDelta(x);
        this.deltaStats.rebuilds = (this.deltaStats.rebuilds || 0) + q.length;
      }
    };
    // A large graph waits a beat so deltas arriving together share one
    // rebuild (G-145); a small one flushes at once, as before.
    const big = !this.plantDeltaPerApply && (this.graph?.graphData().nodes.length || 0) > 5000;
    const huge = big && (this.graph?.graphData().nodes.length || 0) > 20000;
    this.deltaTimer = window.setTimeout(flush, huge ? this.hugeDeltaWaitMs : big ? 400 : 0);
  }
  static DELTA_DEFER_MAX_MS = 1500;
  private deltaQueue: ForceNodeDelta[] = [];
  private deltaQueuedAt = 0;
  private deltaTimer = 0;
  /** When the READER last moved the camera (wheel, drag) -- not the idle turn. */
  camMovedAt = 0;
  deltaStats: { deferred: number; batched: number; rebuilds?: number; noops?: number } = { deferred: 0, batched: 0 };
  plantNoDeltaDefer = false;
  /** Planted (G-145): every delta rebuilds the graph on its own, as before. */
  plantDeltaPerApply = false;
  /** Over 20k nodes, deltas gather this long so several share one rebuild (G-145). */
  hugeDeltaWaitMs = 2000;

  private applyForceDelta(d: ForceNodeDelta, batch?: { nodes: any[]; links: any[]; byId: Map<string, any>; expanded: Set<string> | null }): void {
    if (d && d.url && d.added && d.added.length) profiler().mark(d.url, "grey", { nodes: d.added.length });
    if (!this.canvasEl) return;
    const t0 = performance.now();
    if (!this.graph) {
      this.draw(this.canvasEl, { nodes: [], edges: [] } as any);
    }
    if (!this.graph) return;
    if (this.layoutMode === "empty") this.forceConfigure();
    const data: any = this.graph.graphData();
    const gone = new Set(d.removed);
    const end = (x: any) => (typeof x === "object" && x ? x.id : x);
    const moving = new Map(d.reparented.map((r) => [r.id, r.parent]));
    // In a batch (G-145): one copy of the arrays and one id map for every
    // delta of the batch, filtered only when this delta removes or moves.
    const srcNodes: any[] = batch ? batch.nodes : data.nodes, srcLinks: any[] = batch ? batch.links : data.links;
    let nodes = gone.size ? srcNodes.filter((n: any) => !gone.has(n.id)) : (batch ? srcNodes : srcNodes.slice());
    let links = (gone.size || moving.size || !batch) ? srcLinks.filter((l: any) =>
      !gone.has(end(l.source)) && !gone.has(end(l.target)) && !moving.has(end(l.target))) : srcLinks;
    for (const id of gone) this.forceSpecs.delete(id);
    const byId: Map<string, any> = batch ? batch.byId : new Map<string, any>(nodes.map((n: any) => [n.id, n]));
    if (batch) for (const id of gone) byId.delete(id);
    const pageNode = this.projectedPage(d.url, byId);
    for (const [id, parent] of moving) {
      const spec = this.forceSpecs.get(id);
      if (spec) spec.parent = parent;
      const to = this.parentFor(parent, d.url, byId, pageNode);
      if (byId.has(id) && to) links.push({ source: to, target: id, force: true });
    }
    // After the fit a page's pending diff is drawn only while the reader has
    // that page EXPANDED; collapsed, it is kept and not drawn (2026-09-26).
    // ... or while the page is new since the fit (no page node yet): its
    // force tree is the only immediate picture of the scan.
    const drawHere = this.layoutMode !== "projector" || !pageNode
      || (batch ? (batch.expanded ??= this.expandedUrls(byId)) : this.expandedUrls(byId)).has(d.url);
    let pageMates: any[] | null = null;
    for (const a of d.added) {
      if (byId.has(a.id)) continue;
      // A trie BRANCH is drawn when a pending chunk hangs under it (`ensure`
      // below, from `d.branches`), never on its own: on a stored page every
      // chunk settles, and the branches drawn eagerly stood as 15 empty
      // scaffolding nodes -- the whole "pending diff" of a return to Trie
      // (G-91, 2026-11-29). Planted `__domvecPlantEagerBranches`: drawn as announced.
      if ((a as any).branch && d.branches && d.branches[a.id] && !(window as any).__domvecPlantEagerBranches) continue;
      // A page the projector already draws needs no root of its own: the
      // pending diff hangs from its projected page node (C6, C8).
      if (!a.parent && pageNode) {
        this.forceSpecs.set(a.id, { parent: "", url: d.url, title: a.title, lines: 0 });
        continue;
      }
      const cid = d.covers ? d.covers[a.id] : undefined;
      // Stored before this visit and unchanged: already transformed.
      // Planted `__domvecPlantStoredAsPending` (G-91): stored chunks drawn as the diff.
      const plantSP = !!(window as any).__domvecPlantStoredAsPending;
      if (!plantSP && !a.again && d.settled && d.settled.includes(a.id)) { this.forceSpecs.delete(a.id); continue; }
      // Already drawn by the projector: not the diff, nothing to draw -- unless
      // its content just CHANGED (`again`), in which case what is drawn is the
      // old content and this stays pending until the new one is placed.
      if (!plantSP && cid && !a.again && byId.has(cid) && !byId.get(cid).force) { this.forceSpecs.delete(a.id); continue; }
      this.forceSpecs.set(a.id, { parent: a.parent, url: d.url, title: a.title, lines: a.lines,
                                  cid, stale: !!a.again, born: Date.now(), branch: !!(a as any).branch } as any);
      if (a.parent) {
        this.life.nodes.set(a.id, { url: d.url, drawnAt: Date.now(), cid });
        if (this.life.nodes.size > 20000) this.life.nodes.delete(this.life.nodes.keys().next().value as string);
      }
      // A page the reader folded by right-click keeps its diff pending, not
      // drawn: the page node alone stands for it (`collapsedByReader`).
      if (!drawHere || (a.parent && this.readerCollapsed(d.url))) continue;
      // The chunk's trie parent, drawn with its missing ancestors (G-116):
      // a branch announced while the page was folded, or pruned since, was
      // not drawn, and the chunk fell back to the page node -- johnwick's
      // stream read 13/13 on the page with the skeleton built.
      const ensure = (id: string, depth = 0): string => {
        if (!id || depth > 40) return "";
        if (byId.has(id)) return id;
        const br = d.branches ? d.branches[id] : undefined;
        if (!br) return "";
        const up = ensure(br.parent, depth + 1) || (pageNode ? pageNode.id : "");
        const pu = up ? byId.get(up) : null;
        const bn: any = { id, level: "path", name: br.title || id, url: d.url, members: 1, tokens: 0,
                          force: true, branch: true, val: 0.35, color: "#5f6368",
                          x: (pu?.x ?? 0) + (Math.random() - 0.5) * 8, y: (pu?.y ?? 0) + (Math.random() - 0.5) * 8,
                          z: (pu?.z ?? 0) + (Math.random() - 0.5) * 8 };
        nodes.push(bn);
        byId.set(id, bn);
        if (up) links.push({ source: up, target: id, force: true });
        this.forceSpecs.set(id, { parent: br.parent, url: d.url, title: br.title, lines: 0, branch: true } as any);
        return id;
      };
      const to = a.parent ? (ensure(a.parent) || this.parentFor(a.parent, d.url, byId, pageNode)) : "";
      const p = to ? byId.get(to) : null;
      // Where it belongs, not a random jitter: a spring length from its
      // parent, in the next direction of a Fibonacci sphere of its siblings.
      // A FREE slot: nothing spaces streaming nodes after they are placed
      // (the map is the authority, so the stream never reheats and the
      // sibling push never runs: spring calls 0 in G-93), and cousins under
      // neighbouring trie branches landed on one another -- nn p10 0.3 radii.
      // The next slot is taken until one clears every streaming node of this
      // page by the sibling clearance. Planted `__domvecPlantAnySlot`.
      const slot = (k: number) => {
        const zz = 1 - 2 * ((k % 32) + 0.5) / 32, rr = Math.sqrt(Math.max(0, 1 - zz * zz));
        const th = k * Math.PI * (3 - Math.sqrt(5));
        // Shell by shell: 32 directions per shell, one BASE further out each
        // (sibling 33 landed ON sibling 1, G-93 run 44). Planted `__domvecPlantOneShell`.
        const R = STREAM.BASE * ((window as any).__domvecPlantOneShell ? 1 : 1 + Math.floor(k / 32));
        return [rr * Math.cos(th) * R, rr * Math.sin(th) * R, zz * R];
      };
      let k = (this.childCount.get(to) || 0);
      let off = slot(k);
      if (p && !(window as any).__domvecPlantAnySlot) {
        const clear = 2 * STREAM.RADIUS * STREAM.SAFETY + STREAM.MARGIN;
        const mates = pageMates ??= nodes.filter((m: any) => m.force && m.url === d.url && Number.isFinite(m.x));
        const busy = (o: number[]) => mates.some((m: any) => Math.hypot(m.x - ((p.x ?? 0) + o[0]), m.y - ((p.y ?? 0) + o[1]), (m.z ?? 0) - ((p.z ?? 0) + o[2])) < clear);
        for (let tries = 0; tries < 96 && busy(off); tries++) { k++; off = slot(k); this.slotStats.skipped++; }
      }
      this.childCount.set(to, k + 1);
      const jitter = (i: number) => (p ? off[i] : (Math.random() - 0.5) * 6);
      const page = !a.parent;
      // A branch of the page's patricia trie: a small interior node the
      // stream's chunks hang from (`ForceTree.skeleton`, G-116).
      const branch = !!(a as any).branch;
      const n: any = {
        id: a.id, level: page ? "page" : branch ? "path" : "chunk", name: a.title || a.id,
        url: d.url, members: 1, tokens: 0, force: true, branch,
        val: page ? 3 : branch ? 0.35 : 1,
        color: page ? "#8ab4f8" : branch ? "#5f6368" : "#9aa0a6",
        x: (p?.x ?? 0) + jitter(0), y: (p?.y ?? 0) + jitter(1), z: (p?.z ?? 0) + jitter(2),
      };
      nodes.push(n);
      if (pageMates) pageMates.push(n);
      byId.set(n.id, n);
      if (p) links.push({ source: p.id, target: n.id, force: true });
    }
    this.holdAll(nodes, new Set(d.added.map((a) => a.id)));
    this.touchActive(d.url);
    this.motion.event("drain", { url: d.url.slice(-50), added: d.added.length, removed: d.removed.length,
                                 reparented: d.reparented.length });
    // Nothing drawn changed -- no node added, none removed or moved, no link
    // -- so handing the graph its whole data again would only re-initialize
    // every force for the same picture (G-145). Planted `plantDeltaPerApply`.
    const unchanged = !this.plantDeltaPerApply && !gone.size && !moving.size
      && nodes.length === srcNodes.length && links.length === srcLinks.length;
    if (unchanged) this.deltaStats.noops = (this.deltaStats.noops || 0) + 1;
    if (batch) { batch.nodes = nodes; batch.links = links; }
    else if (!unchanged) {
      this.graph.graphData({ nodes, links });
      if (this.layoutMode === "projector" && (!this.umapAuthority() || this.plantReheatAlways)) {
        this.treeSpring();
        this.graph.d3ReheatSimulation?.();
      }
    }
    // Time to the SCREEN, not to the data: the next frame after the nodes
    // were handed over is when the renderer draws them (`G-90`).
    if (d.t0 && d.added.length) {
      const from = d.t0, traceId = d.trace;
      window.requestAnimationFrame(() => {
        const toScene = performance.now() - from;
        this.forceStats.toScene.push(toScene);
        if (this.forceStats.toScene.length > 500) this.forceStats.toScene.shift();
        const t = traceId ? profiler().get(traceId) : undefined;
        if (t) profiler().stage(t, "drain_to_3d", toScene);
      });
    }
    const ms = performance.now() - t0 + d.ms;
    this.forceStats.drains++;
    this.forceStats.added += d.added.length;
    this.forceStats.removed += d.removed.length;
    this.forceStats.reparented += d.reparented.length;
    this.forceStats.ms.push(ms);
    if (this.forceStats.ms.length > 500) this.forceStats.ms.shift();
    this.forceStats.sized.push([ms, d.added.length + d.removed.length + d.reparented.length]);
    if (this.forceStats.sized.length > 500) this.forceStats.sized.shift();
    if (this.layoutMode !== "projector") {
      this.setMode("force", `drain on ${d.url}`);
      this.forceCaption?.();
    }
  }

  /** Children placed under each parent so far, for the newcomers' directions. */
  private childCount = new Map<string, number>();
  /** Slots passed over because a streaming node of the page already sat there (G-93). */
  slotStats = { skipped: 0 };

  /** Every force node drawn: what a redraw needs to put it back. */
  private forceSpecs = new Map<string, { parent: string; url: string; title: string;
                                          lines: number; cid?: string; stale?: boolean;
                                          born?: number }>();
  private settleTimer = 0;

  /** Set by the plugin: check the sidecar, start it if none answers; the button's new text. */
  onSidecarTrigger: () => Promise<string> = async () => "sidecar ?";
  onSidecarMenu: (e: MouseEvent, button: HTMLElement) => void = () => {};
  onWorkspaceMenu: (e: MouseEvent, button: HTMLElement) => void = () => {};
  onHalo: (path: string) => void = () => {};
  plantCraftClickOpens = false;
  craftClicks = { halo: 0, double: 0 };
  private craftClickAt = 0;
  private craftClickId = "";
  private craftClickTimer = 0;
  workspaceButton: HTMLElement | null = null;
  sidecarButton: HTMLElement | null = null;
  /** The S3 toggle, kept as a command now the button is the sidecar's. */
  toggleSpace(): void { this.space = this.space ? "" : "S3"; }
  /** Set by the plugin: the url the browser cell is showing. */
  browsingUrl: (() => string) | null = null;
  /** Set by the plugin: a code chunk sent to a notebook as a prototype cell (G-105). */
  onPrototype: ((cid: string) => Promise<any>) | null = null;
  /**
   * The 2D computation-graph PLANE over the 3D view (PLUGIN_GOAL 50, 52-53:
   * "A plane inside the 3D view"; the cockpit "detached from the 2D
   * computation graph plane overtop of the 3D graph editor" was the defect).
   * A layer over the canvas that lets the 3D view take every pointer event
   * except on what is stuck to it -- the cockpit first.
   */
  plane(): HTMLElement | null {
    if (!this.canvasEl) return null;
    let p = this.canvasEl.querySelector(":scope > .domvec-plane") as HTMLElement | null;
    if (!p) p = this.canvasEl.createDiv({ cls: "domvec-plane" });
    return p;
  }

  /** Set by the plugin: a chunk pulled into the notebook's chat (P-N7). */
  onPullToChat: ((cid: string) => Promise<any>) | null = null;
  /** Set by the plugin: a code node's module opened in its artifact panel (P-C1). */
  onOpenCode: ((url: string) => Promise<any>) | null = null;

  /** Force nodes still waiting on a transform -- for the harness. */
  pendingState() {
    const drawn = this.graph ? this.graph.graphData().nodes.filter((n: any) => n.force).length : 0;
    return { force_nodes: this.forceSpecs.size, drawn,
             covered_known: [...this.forceSpecs.values()].filter((x) => x.cid).length,
             timed_out: this.forceTimedOut,
             expanded: [...this.expandedUrls()].length };
  }

  /** Pages the reader has EXPANDED: their chunks are drawn (not force ones). */
  private expandedUrls(byId?: Map<string, any>): Set<string> {
    const nodes: any[] = byId ? [...byId.values()]
      : (this.graph ? this.graph.graphData().nodes : []);
    return new Set(nodes.filter((n: any) => !n.force && n.level !== "page" && n.url)
      .map((n: any) => n.url));
  }

  /**
   * A projector layout switches the spring and repulsion forces off (the fit
   * IS the layout), so force nodes drawn inside an expanded page had nothing
   * but collision and piled up (2026-09-26: "way too jumbled"). This spring
   * acts on force nodes only: each is pulled to a rest distance from its
   * parent, and nothing the projector placed moves.
   */
  springSeen = { calls: 0, alphaMax: 0, alphaLast: 0 };
  private treeSpring(): void {
    const g: any = this.graph;
    if (!g) return;
    let links: any[] = [];
    // How many nodes hang below each node, so a link's rest length grows
    // with what it carries: a big subtree is given room, a leaf stays close.
    let below = new Map<string, number>();
    let siblings = new Map<string, number>();
    const spring: any = (alpha: number) => {
      // G-93 evidence: the alpha the spring runs at, and how many force links it acts on.
      this.springSeen.calls++; this.springSeen.alphaMax = Math.max(this.springSeen.alphaMax, alpha); this.springSeen.alphaLast = alpha;
      const bySource = new Map<string, Set<any>>();
      for (const l of links) {
        const s = l.source, t = l.target;
        if (!t || !t.force || typeof s !== "object") continue;
        // A streamed chunk the fit has already placed is not sprung back
        // toward its parent: the fit says where it goes (PLUGIN_GOAL 48).
        if (t.projected) continue;
        const dx = (t.x ?? 0) - (s.x ?? 0), dy = (t.y ?? 0) - (s.y ?? 0), dz = (t.z ?? 0) - (s.z ?? 0);
        const d = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1;
        // Room for what hangs below this child AND for the siblings sharing
        // its shell: n siblings need a sphere of radius ~ clear*sqrt(n/4pi).
        // No upper bound (Addendum IX).
        const clearance = 2 * STREAM.RADIUS * STREAM.SAFETY + STREAM.MARGIN;
        const shell = clearance * Math.sqrt((siblings.get(typeof s === "object" ? s.id : s) || 1) / (4 * Math.PI)) * 1.2;
        const rest = STREAM.LEGACY ? 12 : Math.max(STREAM.BASE + STREAM.PER * Math.sqrt(below.get(t.id) || 0), shell);
        const k = ((d - rest) / d) * alpha * (STREAM.LEGACY ? 0.6 : STREAM.PULL);
        t.vx = (t.vx ?? 0) - dx * k; t.vy = (t.vy ?? 0) - dy * k; t.vz = (t.vz ?? 0) - dz * k;
        // Grouped by PAGE, not by parent: since the stream draws the trie's
        // branches (G-116) a page's chunks hang under many parents, and
        // cousins under neighbouring branches were never kept apart -- G-93
        // measured 82 of 126 streamed nodes overlapping, nn p10 0.1 radii
        // (2026-10-07), where it passed with every chunk a sibling.
        const group = STREAM.LEGACY ? s.id : (t.url || s.id);
        let kids = bySource.get(group);
        if (!kids) { kids = new Set(); bySource.set(group, kids); }
        kids.add(t);
        if (!STREAM.LEGACY && s.force && s.url === t.url) kids.add(s);
      }
      // A PAGE's streamed nodes apart: with no charge and no collision room,
      // the spring alone let force nodes under one parent settle on one point
      // (G-4 counted 8 coincident nodes). Short-range and among force nodes
      // only, so nothing the projector placed is touched.
      const clear = STREAM.LEGACY ? 8 : 2 * STREAM.RADIUS * STREAM.SAFETY + STREAM.MARGIN;
      for (const kidSet of bySource.values()) {
        const kids = [...kidSet];
        if (kids.length < 2 || (STREAM.LEGACY && kids.length > 400)) continue;
        // A grid of cells one clearance wide: each node is compared with the
        // 27 cells around it, so a 1,260-sibling drain costs O(n), not O(n^2)
        // -- the old pairwise loop skipped groups over 400, and exactly those
        // packed into one ball (G-93: nn p50 0.4 radii on a heavy page).
        const cell = new Map<string, any[]>();
        const key = (x: number, y: number, z: number) => `${Math.floor(x / clear)},${Math.floor(y / clear)},${Math.floor(z / clear)}`;
        for (const a of kids) {
          const k = key(a.x ?? 0, a.y ?? 0, a.z ?? 0);
          const list = cell.get(k); if (list) list.push(a); else cell.set(k, [a]);
        }
        const pairs: [any, any][] = [];
        for (const a of kids) {
          const cx = Math.floor((a.x ?? 0) / clear), cy = Math.floor((a.y ?? 0) / clear), cz = Math.floor((a.z ?? 0) / clear);
          for (let ox = -1; ox <= 1; ox++) for (let oy = -1; oy <= 1; oy++) for (let oz = -1; oz <= 1; oz++) {
            for (const b of cell.get(`${cx + ox},${cy + oy},${cz + oz}`) || []) if (a.id < b.id) pairs.push([a, b]);
          }
        }
        for (const [a, b] of pairs) {
          {
            let dx = (a.x ?? 0) - (b.x ?? 0), dy = (a.y ?? 0) - (b.y ?? 0), dz = (a.z ?? 0) - (b.z ?? 0);
            let d2 = dx * dx + dy * dy + dz * dz;
            if (d2 > clear * clear) continue;
            if (d2 < 1e-6) { dx = Math.random() - 0.5; dy = Math.random() - 0.5; dz = Math.random() - 0.5; d2 = 0.25; }
            const d = Math.sqrt(d2), push = ((clear - d) / d) * alpha * 0.5;
            a.vx = (a.vx ?? 0) + dx * push; a.vy = (a.vy ?? 0) + dy * push; a.vz = (a.vz ?? 0) + dz * push;
            b.vx = (b.vx ?? 0) - dx * push; b.vy = (b.vy ?? 0) - dy * push; b.vz = (b.vz ?? 0) - dz * push;
          }
        }
      }
    };
    spring.initialize = () => {
      links = (g.graphData().links || []).filter((l: any) => l.force);
      const kids = new Map<string, string[]>();
      for (const l of links) {
        const sid = typeof l.source === "object" ? l.source.id : l.source;
        const tid = typeof l.target === "object" ? l.target.id : l.target;
        const k = kids.get(sid) || [];
        k.push(tid);
        kids.set(sid, k);
      }
      below = new Map();
      siblings = new Map([...kids.entries()].map(([k, v]) => [k, v.length]));
      const count = (id: string, seen: Set<string>): number => {
        if (below.has(id)) return below.get(id)!;
        if (seen.has(id)) return 0;
        seen.add(id);
        let n = 0;
        for (const c of kids.get(id) || []) n += 1 + count(c, seen);
        below.set(id, n);
        return n;
      };
      for (const id of kids.keys()) count(id, new Set());
    };
    g.d3Force("treeSpring", spring);
    this.installHold();
    this.watchForces();
  }

  /** The projector's page node for `url`, if it draws one. */
  private projectedPage(url: string, byId?: Map<string, any>): any {
    const nodes: any[] = byId ? [...byId.values()]
      : (this.graph ? this.graph.graphData().nodes : []);
    return nodes.find((n: any) => !n.force && n.level === "page" && n.url === url) || null;
  }

  /** Where a force node hangs: its force parent, or -- for a page root --
   *  the page's projected node when the projector draws one. */
  private parentFor(parent: string, url: string, byId: Map<string, any>,
                    pageNode?: any): string {
    if (parent && byId.has(parent)) return parent;
    // The parent chunk already collapsed: hang from the projected chunk it
    // collapsed into, which is where its content is drawn now.
    const into = parent ? this.collapsedTo.get(parent) : undefined;
    if (into && byId.has(into)) return into;
    // The page node, looked up ONCE per drain by the caller: scanning the
    // graph for it per added node made a drain O(drain x graph) -- the
    // renderer's per-drain p95 went from 14 to 60 ms (G-89 C3).
    const page = pageNode !== undefined ? pageNode : this.projectedPage(url, byId);
    return page ? page.id : (byId.has(parent) ? parent : "");
  }

  /**
   * The browser's chunk map now names the stored chunk covering these force
   * nodes. Each collapses as soon as that chunk's projected node is drawn;
   * until then it stays the pending diff (`G-89` C7).
   */
  coverForce(url: string, covers: Record<string, string>, settled: string[] = []): void {
    // The capture's reply: the store has SAVED these (Addendum IX, stage 4:
    // "The moment the store confirms a node saved, THAT node collapses into
    // its page's root node -- before any vector, before any projection").
    // It used to wait for the projected node to be DRAWN -- G-89's older
    // order -- so a saved chunk stayed a streaming node through embedding
    // and placement, and on a collapsed page for good (2026-09-28).
    const now = Date.now();
    const saved = new Set<string>();
    for (const [id, cid] of Object.entries(covers)) {
      const spec = this.forceSpecs.get(id);
      if (!spec || !cid) continue;
      spec.cid = cid;
      spec.stale = false;
      saved.add(id);
      const l = this.life.nodes.get(id);
      if (l && !l.savedAt) l.savedAt = now;
    }
    for (const id of settled) if (this.forceSpecs.has(id)) saved.add(id);
    // A chunk the store already held before this visit (the central diff's
    // `known`) is drawn from the store, never a new streaming node.
    for (const [id, cid] of Object.entries(covers)) {
      if (cid && this.knownCids.has(cid) && this.forceSpecs.has(id)) saved.add(id);
    }
    // Planted by G-92's check: the old order, collapse only once projected.
    if (this.plantLateCollapse) { this.collapseCovered(); return; }
    if (saved.size) this.foldIn(saved);
    this.collapseCovered();
  }

  /** Planted (G-253): unfolding a page draws its current chunks only. */
  plantNoVersionUnfold = false;

  /** Planted by G-92's check: a saved node waits for its projection (the old order). */
  plantLateCollapse = false;

  /** What the central diff has done to this view, counted (`G-109`). */
  diffStats = { applied: 0, retired_removed: 0, renamed: 0, carried: 0, known: 0 };
  /** Planted by G-109's check: the view ignores the central diff (the old
   *  behaviour: a retired chunk's node stays drawn for good). */
  plantNoDiff = false;
  /** Cids the store held before the visit that rendered them (the diff's `known`). */
  private knownCids = new Set<string>();
  /** A renamed chunk's NEW cid -> where the retired node stood, so the node
   *  absorb places next starts there and glides to its fit. */
  private renamedFrom = new Map<string, { at: number[]; t: number }>();

  /**
   * Apply the central diff (`_page_diff` in the sidecar) to this view.
   *
   * The diff is a diff of the patricia trie's rendered chunks, keyed on the
   * cid the 3D node, the store row and the projector all share. This READS
   * `retired` / `renamed` / `known` and WRITES the drawn node set and the
   * pending force specs; nothing is inferred from the page or the stream:
   *
   * * `retired` -- the store dropped the chunk, so its node and links go
   *   (new arrays, never spliced in place: D-38, see `addEdges`). Before
   *   this a chunk retired at a settle stayed drawn for good: 24 of 65
   *   stored nodes had no chunk in the store after one search.
   * * `renamed` -- same content, new address (a shift): the old node's
   *   position is carried to the new cid, so when `absorb` places it the node
   *   starts where the old one stood and glides to its fit, not from nowhere.
   *   A force spec pointing at the retired cid is re-pointed at the new one.
   * * `known` -- stored before this visit: a force node covering one is
   *   settled, never drawn as a new streaming node.
   */
  applyDiff(diff: CentralDiff | null | undefined): void {
    if (this.plantNoDiff || !diff || !Array.isArray(diff.retired)) return;
    const st = this.diffStats;
    st.applied++;
    const renamed = diff.renamed || {};
    const retired = new Set<string>(diff.retired);
    st.renamed += Object.keys(renamed).length;
    st.known += (diff.known || []).length;
    for (const c of diff.known || []) this.knownCids.add(c);
    if (this.knownCids.size > 40000) this.knownCids = new Set(diff.known || []);

    // The pending force tree: specs that named a retired cid.
    const settledNow = new Set<string>();
    for (const [id, spec] of this.forceSpecs) {
      if (spec.cid && retired.has(spec.cid)) spec.cid = renamed[spec.cid];   // re-point, or drop
      else if (spec.cid && !spec.stale && this.knownCids.has(spec.cid)) settledNow.add(id);
    }
    if (settledNow.size) this.coverForce(diff.url, {}, [...settledNow]);

    // A22: the atlas drops what a retired chunk streamed into its field (the built samples stay). A node that
    // only left the view is not retired. Planted `__domvecPlantNoFieldDrop`: its features stay beside the new.
    if (retired.size && this.tileAtlas && !(window as any).__domvecPlantNoFieldDrop) {
      void fetch(`${this.tileAtlas.base}/field_drop`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ cids: [...retired], renamed }) }).catch(() => {});
    }
    if (!this.graph || !retired.size || (window as any).__domvecPlantNodeKeepsRetired) return;
    const data: any = this.graph.graphData();
    const byId = new Map<string, any>(data.nodes.map((n: any) => [n.id, n]));
    const hold = new Set<string>(this.billboards.keys() as any);
    const gone = new Set<string>();
    const now = Date.now();
    for (const old of retired) {
      const n = byId.get(old);
      if (!n || n.force || n.level === "page" || String(old).startsWith("path:")) continue;
      if (hold.has(old)) continue;                      // an open billboard keeps its node
      gone.add(old);
      const to = renamed[old];
      if (to && !byId.has(to) && [n.x, n.y, n.z ?? 0].every(Number.isFinite)) {
        this.renamedFrom.set(to, { at: [n.x, n.y, n.z ?? 0], t: now });
      }
      if (n.__glide) { delete n.__glide; this.glides.delete(n); }
    }
    if (this.renamedFrom.size > 5000) {
      for (const [k, v] of this.renamedFrom) if (now - v.t > 60000) this.renamedFrom.delete(k);
    }
    if (!gone.size) return;
    const end = (x: any) => (typeof x === "object" && x ? x.id : x);
    this.graph.graphData({
      nodes: data.nodes.filter((n: any) => !gone.has(n.id)),
      links: data.links.filter((l: any) => !gone.has(end(l.source)) && !gone.has(end(l.target))),
    });
    st.retired_removed += gone.size;
    this.collideSoon();
    this.graph.d3ReheatSimulation?.();
    this.sayCounts();
  }

  /**
   * Drawn stored-chunk nodes whose chunk the store no longer has (`G-109`).
   *
   * A stored-chunk node is non-force, non-page, not a `path:` fork. The store's
   * cids for each url come from `/page_map` (the chunks anchored in the page's
   * trie); a drawn node whose cid is not among them is a retirement some view
   * missed. Zero is the invariant; the planted arm (`plantNoDiff`) must read
   * more than zero or this measures nothing. A node held by an open billboard
   * is counted separately in `staleDetail`, not hidden.
   */
  staleDetail: { stale: number; held: number; urls: number; sample: string[] } | null = null;
  async staleStored(): Promise<number> {
    if (!this.graph) return 0;
    const nodes: any[] = this.graph.graphData().nodes.filter((n: any) =>
      !n.force && n.level !== "page" && n.url && !String(n.id).startsWith("path:"));
    const urls = [...new Set<string>(nodes.map((n: any) => n.url))];
    const have = new Map<string, Set<string> | null>();
    await Promise.all(urls.map(async (u) => {
      const got: any = await this.sidecar.pageMap(u).catch(() => null);
      have.set(u, got && got.chunks ? new Set(Object.keys(got.chunks)) : null);
    }));
    const hold = new Set<string>(this.billboards.keys() as any);
    let stale = 0, held = 0;
    const sample: string[] = [];
    for (const n of nodes) {
      const cids = have.get(n.url);
      if (!cids || cids.has(n.id)) continue;          // no answer is not a verdict
      stale++;
      if (hold.has(n.id)) held++;
      if (sample.length < 5) sample.push(String(n.id));
    }
    this.staleDetail = { stale, held, urls: urls.length, sample };
    return stale;
  }
  /**
   * D-38, found 2026-09-28 by pausing the frozen renderer: the stack was
   * `add3 <- addAll3 <- octree <- collide force <- tick`, heap 866 MB and
   * climbing. d3-octree skips a NaN coordinate but not +-Infinity: an infinite
   * extent makes `add`'s subdivision loop (and `cover`'s) never end, and each
   * turn allocates -- Chromium: "Renderer process oom", the whole window gone.
   * So no node reaches an octree with a non-finite (or runaway, > 1e7)
   * position: it goes back to its fit, still, and is RECORDED with everything
   * that moved it, so the force that produced it can be named.
   */
  nonFinite: any[] = [];
  nonFiniteCount = 0;
  /** Which FORCE first left a non-finite velocity, per tick it happened (D-38). */
  nanBy: { at: number; force: string; nodes: number; alpha: number; sample: any }[] = [];

  /**
   * Every force the pane runs, wrapped: after it acts, velocities are
   * checked, and the FIRST force to leave a non-finite one is named -- the
   * guard (`sanitize`) keeps the octree safe, this says where the NaN came
   * from. O(nodes) per force per tick.
   */
  /** Planted (G-145): the link force walks every link in chunk view at strength 0. */
  plantLinkForceAtZero = false;
  linkSkips = 0;
  /** Is the link force's strength a constant 0? (d3 hands back a function.) */
  private linkStrengthZero(f: any): boolean {
    const st = f.strength();
    let zero = false;
    try { zero = typeof st === "function" ? st({ source: {}, target: {} }) === 0 : st === 0; } catch { zero = false; }
    if (zero) this.linkSkips++;
    return zero;
  }
  private watchForces(): void {
    const g: any = this.graph;
    if (!g) return;
    for (const name of ["link", "center", "charge", "home", "contain", "collide", "treeSpring", "hold"]) {
      const f: any = g.d3Force(name);
      if (!f || f.__watched) continue;
      let nodes: any[] = [];
      let calls = 0;
      const w: any = (alpha: number) => {
        // G-145 (2026-11-08): chunk view sets the link force's strength to 0
        // -- it contributes nothing -- yet each tick it still walked ~52k
        // links (~30 ms a tick, 14 ticks in 5 s while streaming kept the
        // simulation warm). Skipped there: the same result, none of the
        // work. Planted `plantLinkForceAtZero`: it runs, as before.
        if (name === "link" && this.level === "chunk" && !this.plantLinkForceAtZero
            && typeof f.strength === "function" && this.linkStrengthZero(f)) return;
        const before = this.motion.forceBefore(nodes);
        f(alpha);
        this.motion.forceAfter(name, nodes, before, alpha);
        // Which force made a velocity non-finite: a diagnosis, read every
        // fourth call -- per force per tick it was 8 passes over 23k nodes.
        // `sanitize` repairs every tick regardless.
        if ((++calls & 3) !== 0) return;
        for (const n of nodes) {
          if (Number.isFinite(n.vx) && Number.isFinite(n.vy) && Number.isFinite(n.vz ?? 0)) continue;
          if (n.vx === undefined) continue;
          const bad = nodes.filter((m) => m.vx !== undefined && !(Number.isFinite(m.vx) && Number.isFinite(m.vy) && Number.isFinite(m.vz ?? 0)));
          if (this.nanBy.length < 40) this.nanBy.push({ at: Date.now(), force: name, nodes: bad.length, alpha,
            sample: { id: String(n.id).slice(0, 60), level: n.level, force: !!n.force, x: n.x, vx: String(n.vx), fitX: n.fitX, val: n.val,
                      anchor: n.anchorPos, room: n.room, hold: n.holdAt } });
          break;
        }
      };
      w.initialize = (...a: any[]) => { nodes = a[0] || []; return f.initialize ? f.initialize(...a) : undefined; };
      // The accessors the rest of the pane calls on these forces pass through.
      for (const k of ["strength", "distance", "radius", "iterations", "distanceMax", "links", "id", "x", "y", "z"]) {
        if (typeof f[k] === "function") w[k] = (...a: any[]) => { const r = f[k](...a); return a.length ? w : r; };
      }
      w.__watched = true;
      g.d3Force(name, w);
    }
  }
  /** Ticks an octree force sat out because a node could not be placed in
   *  one (octreeguard), and the last such, for the harness. */
  octreeSkips: { collide: number; charge: number; flushed: number; last: any } = { collide: 0, charge: 0, flushed: 0, last: null };

  private octreeOk(nodes: any[], force: "collide" | "charge", predicted: boolean): boolean {
    const v = octreeVerdict(nodes, predicted);
    if (v.ok) return true;
    this.octreeSkips[force]++;
    this.octreeSkips.last = { at: Date.now(), force, bad: v.bad, of: nodes.length, sample: v.sample };
    return false;
  }

  private sanitize(nodes: any[]): void {
    for (const n of nodes) {
      const x = n.x, y = n.y, z = n.z ?? 0;
      const vx = n.vx ?? 0, vy = n.vy ?? 0, vz = n.vz ?? 0;
      // Positions AND velocities: collision's octree is built on x + vx (the
      // predicted position), so an infinite velocity hangs it as surely --
      // finite positions passed this check and the renderer still froze.
      if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)
          && Math.abs(x) < 1e7 && Math.abs(y) < 1e7 && Math.abs(z) < 1e7
          && Number.isFinite(vx) && Number.isFinite(vy) && Number.isFinite(vz)
          && Math.abs(vx) < 1e6 && Math.abs(vy) < 1e6 && Math.abs(vz) < 1e6) continue;
      // Not placed yet: left for d3 to place. The octree does NOT skip it --
      // it inserts it at the origin -- so `octreeOk` keeps such a tick out
      // of the build instead.
      if (x === undefined) continue;
      this.nonFiniteCount++;
      if (this.nonFinite.length < 40) {
        const r = (v: any) => (typeof v === "number" ? (Number.isFinite(v) ? Math.round(v * 100) / 100 : String(v)) : v);
        this.nonFinite.push({ at: Date.now(), id: String(n.id).slice(0, 80), force: !!n.force, level: n.level,
          x: r(x), y: r(y), z: r(z), vx: r(n.vx), vy: r(n.vy), vz: r(n.vz), fx: r(n.fx),
          fit: [r(n.fitX), r(n.fitY), r(n.fitZ)], hold: n.holdAt ? n.holdAt.map(r) : null,
          anchor: n.anchorPos ? n.anchorPos.map(r) : null, room: r(n.room), val: r(n.val),
          folding: this.folding.has(n.id), mode: this.layoutMode });
      }
      const fit = [n.fitX, n.fitY, n.fitZ];
      const to = fit.every(Number.isFinite) ? fit : [0, 0, 0];
      n.x = to[0]; n.y = to[1]; n.z = to[2];
      n.vx = 0; n.vy = 0; n.vz = 0;
      if (n.fx != null && !(Number.isFinite(n.fx) && Number.isFinite(n.fy) && Number.isFinite(n.fz))) {
        n.fx = undefined; n.fy = undefined; n.fz = undefined;
      }
      if (n.holdAt && !n.holdAt.every(Number.isFinite)) n.holdAt = undefined;
    }
  }

  /** Collision runs until this time (performance.now); see `draw`. */
  collideUntil = 0;
  /** Planted by the host-load check: collision on every tick, as before. */
  plantAlwaysCollide = false;
  /** The projected layout changed: collision spaces it for the next 3 s. */
  private collideSoon(): void { this.collideUntil = performance.now() + 3000; }

  /** Planted by G-97's check: projected chunks drawn away from their fit, `home` off. */
  plantScatter = false;

  /**
   * The lifecycle of every diff node through the stream, for the checks and
   * the reader's corner: when it was drawn, saved, folded into its root, and
   * when its chunk was placed by the fit (Addendum IX's order, stage by stage).
   */
  life = {
    nodes: new Map<string, { url: string; drawnAt: number; savedAt?: number; foldedAt?: number; cid?: string }>(),
    placed: new Map<string, { at: number; drawn: boolean; url: string }>(),
    folded_unopened: 0, moved: 0, replaced_force: 0,
  };

  /** Force nodes folding into their page's root right now (a 250 ms tween). */
  private folding = new Map<string, { t0: number; from: number[]; to: any; node: any }>();

  /**
   * SAVED nodes fold into their page's root: the projected page node, or --
   * a page not projected yet -- its own force-directed root. Drawn, they
   * travel into it over 250 ms (what "folding in" looks like); not drawn,
   * they simply go.
   */
  private foldIn(ids: Set<string>): void {
    this.motion.event("fold", { nodes: ids.size });
    if (!this.graph) return;
    const data: any = this.graph.graphData();
    const byId = new Map<string, any>(data.nodes.map((n: any) => [n.id, n]));
    const now = performance.now(), wall = Date.now();
    const at = new Set<string>();
    for (const id of ids) {
      const spec = this.forceSpecs.get(id);
      const n = byId.get(id);
      const l = this.life.nodes.get(id);
      if (l) l.foldedAt = wall;
      // On the node too: branch nodes have no lifecycle row (G-93 tells a fold from a stream).
      if (n) n.__foldedAt = wall;
      if (!spec || !spec.parent) continue;              // a root folds into nothing
      const root = this.projectedPage(spec.url, byId) || byId.get(`f:${spec.url}`);
      if (!n || !root || this.folding.has(id)) { at.add(id); continue; }
      // ONE animator per node: the fold takes the node over from any glide.
      // Since the fold writes x itself, a running glide wrote it back each
      // frame -- 632 glide and 628 fold writes of >100 units in one revisit
      // (G-108). Planted `plantFoldWithGlide`: both run.
      if (!this.plantFoldWithGlide && n.__glide) { delete n.__glide; this.glides.delete(n); }
      this.folding.set(id, { t0: now, from: [n.x ?? 0, n.y ?? 0, n.z ?? 0], to: root, node: n });
    }
    if (at.size) this.redrawForce(at);
    if (!this.folding.size) return;
    const step = () => {
      const t = performance.now();
      const done = new Set<string>();
      for (const [id, f] of this.folding) {
        // 450 ms, like a glide: at 250 a fold's peak step crossed 10 units a frame
        // and the flight recorder read the pane's own animation as a teleport.
        const k = Math.min(1, (t - f.t0) / 450);
        const e = k * k * (3 - 2 * k);
        f.node.fx = f.from[0] + ((f.to.x ?? 0) - f.from[0]) * e;
        f.node.fy = f.from[1] + ((f.to.y ?? 0) - f.from[1]) * e;
        f.node.fz = f.from[2] + ((f.to.z ?? 0) - f.from[2]) * e;
        // The fold moves the node itself, not only its pin: with the
        // simulation cooled (Item 141) nothing carried x to fx, the node sat
        // still and the next graphData swap snapped it the whole way (G-108
        // revisit: x 153 while fx 81, 48 swaps in one run). Planted
        // `plantFoldPinOnly`: the pin alone, as before.
        if (!this.plantFoldPinOnly) { f.node.x = f.node.fx; f.node.y = f.node.fy; f.node.z = f.node.fz; f.node.vx = 0; f.node.vy = 0; f.node.vz = 0; this.posDirty = true; }
        if (k >= 1) done.add(id);
      }
      for (const id of done) this.folding.delete(id);
      if (done.size) this.redrawForce(done);
      if (this.folding.size) window.requestAnimationFrame(step);
    };
    window.requestAnimationFrame(step);
  }

  /**
   * The stream's lifecycle, measured: how long each stage took, how many
   * nodes skipped a stage or ran out of order, and whether projected chunks
   * sit where the fit put them (in collider units). For checks and the MCP.
   */
  lifecycleState(url = ""): any {
    const q = (xs: number[], p: number) => { if (!xs.length) return null; const s2 = xs.slice().sort((a, b) => a - b); return Math.round(s2[Math.min(s2.length - 1, Math.floor(p * s2.length))]); };
    const rows = [...this.life.nodes.values()].filter((l) => !url || l.url === url);
    const saved = rows.filter((l) => l.savedAt);
    const drawnToSaved = saved.map((l) => l.savedAt! - l.drawnAt);
    const savedToFolded = saved.filter((l) => l.foldedAt).map((l) => l.foldedAt! - l.savedAt!);
    const foldedBeforeSaved = rows.filter((l) => l.foldedAt && (!l.savedAt || l.foldedAt < l.savedAt)).length;
    const savedNotFolded = saved.filter((l) => !l.foldedAt && Date.now() - l.savedAt! > 2000).length;
    const savedToPlaced: number[] = [];
    let placedBeforeSaved = 0, alreadyStored = 0;
    for (const l of saved) {
      const pl = l.cid ? this.life.placed.get(l.cid) : undefined;
      if (!pl) continue;
      // Placed before the node was even DRAWN: content the store held from an
      // earlier visit, re-drained -- not a stage run out of order.
      if (pl.at <= l.drawnAt) { alreadyStored++; continue; }
      if (pl.at < l.savedAt!) placedBeforeSaved++;
      else savedToPlaced.push(pl.at - l.savedAt!);
    }
    // Projected chunks: how far from the fit's position, in colliders.
    const off: number[] = [];
    let duplicates = 0;
    if (this.graph) {
      const relSize = this.graph.nodeRelSize(), media = this.media();
      const nodes = this.graph.graphData().nodes as any[];
      const drawnCids = new Set<string>();
      for (const n of nodes) {
        if (n.force || n.level === "page" || (url && n.url !== url) || !Number.isFinite(n.fitX)) continue;
        drawnCids.add(n.id);
        const c = drawnRadius(n, relSize, media) * COLLIDER_SAFETY + COLLIDER_MARGIN;
        // Where the fit put it, AS DRAWN: under the scaled map that is S x fit (G-324).
        const t = this.scaledMode ? this.mapTarget(n) : [n.fitX, n.fitY, n.fitZ || 0];
        off.push(Math.hypot(n.x - t[0], n.y - t[1], (n.z || 0) - t[2]) / Math.max(c, 1e-6));
      }
      // A force node still drawn beside the stored node it became.
      for (const n of nodes) {
        if (!n.force) continue;
        const spec = this.forceSpecs.get(n.id);
        if (spec && spec.cid && drawnCids.has(spec.cid)) duplicates++;
      }
    }
    const offQ = (p: number) => { if (!off.length) return null; const s2 = off.slice().sort((a, b) => a - b); return Math.round(s2[Math.min(s2.length - 1, Math.floor(p * s2.length))] * 100) / 100; };
    return {
      drawn: rows.length, saved: saved.length, folded: rows.filter((l) => l.foldedAt).length,
      drawn_to_saved_ms: { p50: q(drawnToSaved, 0.5), p95: q(drawnToSaved, 0.95) },
      saved_to_folded_ms: { n: savedToFolded.length, p50: q(savedToFolded, 0.5), p95: q(savedToFolded, 0.95) },
      saved_to_placed_ms: { n: savedToPlaced.length, p50: q(savedToPlaced, 0.5), p95: q(savedToPlaced, 0.95) },
      out_of_order: { folded_before_saved: foldedBeforeSaved, saved_not_folded: savedNotFolded, placed_before_saved: placedBeforeSaved },
      already_stored: alreadyStored,
      projected_drawn: off.length, off_fit_colliders: { p50: offQ(0.5), p90: offQ(0.9), max: offQ(1) },
      force_beside_stored: duplicates,
      folded_unopened: this.life.folded_unopened, fit_moves: this.life.moved,
    };
  }

  /**
   * Remove every force node whose covering chunk the projector now draws.
   * Called when chunks arrive (a capture, the stream, a placement) and on a
   * slow timer that also notices a page being expanded or collapsed.
   */
  collapseCovered(): void {
    if (!this.graph || !this.forceSpecs.size) return;
    const drawn = new Set<string>(this.graph.graphData().nodes
      .filter((n: any) => !n.force).map((n: any) => n.id));
    const done = new Set<string>();
    const now = Date.now();
    for (const [id, spec] of this.forceSpecs) {
      if (spec.cid && !spec.stale && drawn.has(spec.cid)) { done.add(id); continue; }
      // Not every sensor chunk is stored (the store drops what draws
      // nothing), and not every stored chunk gets a vector. A capture's reply
      // drops the ones it did not store (`onUnstored` -> `dropForceIds`), so
      // an uncovered node waits for ITS capture, not a clock: under a slow
      // store (captures p90 15 s, 55 s seen, 2026-10-18) a flat 20 s threw
      // away grey nodes a capture was about to save -- 2,060 in one session,
      // read as "a lot of diff scans not yet at least projected after
      // vectorization". 120 s is the net for a page that never captures;
      // covered and never placed, 90 s as before. Planted
      // `plantUncoveredClock`: 20 s, as before.
      const age = now - (spec.born ?? now);
      const uncoveredMs = this.plantUncoveredClock ? 20000 : 120000;
      if (spec.parent && ((!spec.cid && age > uncoveredMs) || (spec.cid && age > 90000))) {
        done.add(id);
        this.forceTimedOut++;
      }
    }
    const key = [...this.expandedUrls()].sort().join("\n");
    if (done.size || key !== this.lastExpanded) this.redrawForce(done);
    if (!this.settleTimer && this.forceSpecs.size) {
      this.settleTimer = window.setInterval(() => {
        if (this.closed) { GraphView.closedTick(); return; }
        if (!this.forceSpecs.size) { window.clearInterval(this.settleTimer); this.settleTimer = 0; return; }
        this.collapseCovered();
      }, 1500);
    }
  }

  /**
   * Drop `collapse` from the drawn force nodes, re-hang what remains on the
   * current page nodes, and put back any force node a redraw removed.
   */
  private redrawForce(collapse: Set<string> = new Set()): void {
    if (!this.graph) return;
    for (const id of collapse) {
      const cid = this.forceSpecs.get(id)?.cid;
      if (cid) this.collapsedTo.set(id, cid);
      this.forceSpecs.delete(id);
    }
    // A trie branch with nothing left under it goes too, bottom-up: its
    // chunks folded into stored nodes and it would hang as scaffolding.
    for (let changed = true; changed;) {
      changed = false;
      const parents = new Set<string>([...this.forceSpecs.values()].map((x: any) => x.parent));
      for (const [id, spec] of [...this.forceSpecs] as any) {
        if (spec.branch && !parents.has(id)) { this.forceSpecs.delete(id); changed = true; }
      }
    }
    if (this.collapsedTo.size > 20000) this.collapsedTo.clear();
    const data: any = this.graph.graphData();
    const end = (x: any) => (typeof x === "object" && x ? x.id : x);
    let nodes = data.nodes.filter((n: any) => !(n.force && !n.unit && !this.forceSpecs.has(n.id)));
    let links = data.links.filter((l: any) => !l.force);
    const byId = new Map<string, any>(nodes.map((n: any) => [n.id, n]));
    // A page root is dropped once its page is drawn by the projector.
    for (const [id, spec] of this.forceSpecs) {
      if (!spec.parent && this.projectedPage(spec.url, byId) && byId.has(id)) {
        nodes = nodes.filter((n: any) => n.id !== id);
        byId.delete(id);
      }
    }
    const expanded = this.expandedUrls(byId);
    // A force ROOT whose chunks have all collapsed, on a page the projector
    // now draws chunks for, has nothing left to hold: it goes too (it was
    // left behind as a lone dot, "1 in the force tree").
    const pendingChunkUrls = new Set([...this.forceSpecs.values()]
      .filter((x: any) => x.parent && !x.branch).map((x) => x.url));
    for (const [id, spec] of [...this.forceSpecs]) {
      if (!spec.parent && !pendingChunkUrls.has(spec.url) && expanded.has(spec.url)) {
        this.forceSpecs.delete(id);
        nodes = nodes.filter((n: any) => n.id !== id);
        byId.delete(id);
      }
    }
    const visible = (url: string) => this.layoutMode !== "projector" || expanded.has(url)
      || !this.projectedPage(url, byId);
    // Force nodes of collapsed pages are not drawn after the fit; nor are the
    // chunks of a page the reader folded by right-click, whatever the layout
    // mode (its root, if it has no page node yet, still is).
    const shown = (url: string, chunk: boolean) => visible(url) && !(chunk && this.readerCollapsed(url));
    nodes = nodes.filter((n: any) => !n.force || n.unit || shown(n.url, n.level !== "page"));
    for (const id of [...byId.keys()]) {
      const n = byId.get(id);
      if (n.force && !n.unit && !shown(n.url, n.level !== "page")) byId.delete(id);
    }
    for (const [id, spec] of this.forceSpecs) {
      if (!spec.parent && this.projectedPage(spec.url, byId)) continue;
      if (!shown(spec.url, !!spec.parent)) continue;
      if (!byId.has(id)) {
        const n: any = { id, level: spec.parent ? "chunk" : "page", name: spec.title || id,
                         url: spec.url, members: 1, tokens: 0, force: true,
                         val: spec.parent ? 1 : 3,
                         color: spec.parent ? "#9aa0a6" : "#8ab4f8" };
        nodes.push(n);
        byId.set(id, n);
      }
    }
    // One page-node lookup per page, not one scan per force node.
    const pageByUrl = new Map<string, any>();
    for (const n of byId.values()) {
      if (!n.force && n.level === "page" && n.url && !pageByUrl.has(n.url)) pageByUrl.set(n.url, n);
    }
    for (const [id, spec] of this.forceSpecs) {
      if (!spec.parent || !byId.has(id)) continue;
      const to = this.parentFor(spec.parent, spec.url, byId, pageByUrl.get(spec.url) || null);
      if (to && to !== id) links.push({ source: to, target: id, force: true });
    }
    this.keepUnits(nodes, links, byId);
    // Place a returning node beside its parent rather than at the origin.
    for (const l of links) {
      const t = byId.get(end(l.target)), s = byId.get(end(l.source));
      if (t && s && t.x === undefined) {
        t.x = (s.x ?? 0) + (Math.random() - 0.5) * 6;
        t.y = (s.y ?? 0) + (Math.random() - 0.5) * 6;
        t.z = (s.z ?? 0) + (Math.random() - 0.5) * 6;
      }
    }
    this.holdAll(nodes, new Set());
    this.graph.graphData({ nodes, links });
    if (this.layoutMode === "projector" && (!this.umapAuthority() || this.plantReheatAlways)) {
      this.treeSpring();
      this.graph.d3ReheatSimulation?.();
    }
    this.lastExpanded = [...expanded].sort().join("\n");
  }

  /** Planted: an uncovered grey node goes after 20 s whatever its capture is doing. */
  plantUncoveredClock = false;
  /** Pending force nodes dropped because nothing ever covered or placed them. */
  forceTimedOut = 0;

  /** Pages the reader opened in the graph themselves -- never auto-collapsed. */
  openedByReader = new Set<string>();

  /**
   * The reader left `url` and its last diff is settled: its chunk nodes fold
   * back into its page node (S-6). Chunk nodes of pages browsed and left used
   * to stay drawn for good -- 52, then 122, then 280 of them after five pages.
   * A page the reader opened in the graph stays open, and a chunk held by an
   * open billboard (a pin) stays drawn.
   */
  collapsePage(url: string): void {
    this.touchActive(url);
    this.motion.event("collapse", { url: url.slice(-50) });
    if (!this.graph || !url || this.openedByReader.has(url)) return;
    if (this.layoutMode !== "projector") return;
    this.foldChunks(url);
  }

  /**
   * Pages whose chunks the reader folded into the page node themselves, by
   * right-click on it (2026-10-04). The mirror of `openedByReader`: that set
   * keeps a page's chunks drawn when the reader browses away, this one keeps
   * them folded when the reader browses TO the page -- `absorb` draws the page
   * being browsed, and without this a late placement redrew a page the reader
   * had just collapsed. Read by `absorb` (nothing of a url in here is drawn
   * from a placement) and cleared by an explicit expand.
   */
  collapsedByReader = new Set<string>();

  /** `url` is held folded by the reader (fragment-insensitive, like browsing). */
  private readerCollapsed(url: string): boolean {
    return !!url && this.collapsedByReader.size > 0
      && (this.collapsedByReader.has(url) || this.collapsedByReader.has(url.split("#")[0]));
  }

  /** Planted (G-110): right-click does what it did before -- release the scope. */
  plantNoToggle = false;

  /** Every toggle, for the harness. */
  toggled: { at: number; url: string; action: string; nodes: number }[] = [];

  /**
   * Right-click on a PAGE node (2026-10-04: "no right-click on central url
   * nodes collapsing the chunks into the node and expanding the full UMAPped
   * chunk set"). A toggle on one url's subtree of the trie:
   *
   * * chunk nodes of the url are drawn -> they fold into the page node (its
   *   root in the trie); the url joins `collapsedByReader`, leaves
   *   `openedByReader`, and a pending force diff for it stays folded too;
   * * none are drawn -> EVERY chunk the store holds under the url is read
   *   (`pageCids`, the trie's leaves for that url), placed by the projector's
   *   transform and drawn at its UMAP position -- not the page's first
   *   unfold step, the whole set.
   *
   * Anything that is not a page node keeps its old meaning (release the
   * scope). Returns what was done, for the harness.
   */
  /** Planted: a right-click folds whenever anything of the page is drawn. */
  plantToggleByDrawn = false;

  /**
   * T-16: what a node DOMINATES is what lies under it in the trie -- for a
   * page, every page whose url extends its own (same host, deeper path); for
   * a chunk, every chunk of its page whose xpath extends its own. A
   * right-click folds those into it (taken out of the drawn graph, kept) and
   * a second one puts them back where they were. Planted `plantNoTrieDominance`.
   */
  plantNoTrieDominance = false;
  /**
   * TETHERS (PLUGIN_GOAL 150: "a clearer connection between the ego's
   * computation graph in 3D and its corresponding panel"): every panel open
   * on the plane that is a craft node is joined by a line from its card to
   * that node where it is drawn in 3D, redrawn as the camera or the card
   * moves. Planted `plantNoTether`.
   */
  plantNoTether = false;
  /** 150: the camera to a craft node (map view), the node at the centre. */
  flyToCraft(path: string): boolean {
    const g: any = this.graph, C: any = this.craft;
    const n = C?.nodes?.find((x: any) => x.path === path && (x.kind === "note" || x.kind === "ego") && x.mesh);
    if (!g || !n) return false;
    this.agent.setMode("map");
    const q = n.mesh.position, cam = g.camera(), ctl = g.controls();
    const R = (C.stats.radius || 10) * 1.6;
    const dx = cam.position.x - q.x, dy = cam.position.y - q.y, dz = cam.position.z - q.z, d = Math.hypot(dx, dy, dz) || 1;
    cam.position.set(q.x + dx / d * R, q.y + dy / d * R, q.z + dz / d * R);
    ctl.target.set(q.x, q.y, q.z); cam.lookAt(q.x, q.y, q.z); ctl.update?.();
    this.intoCraftStats.flown++;
    return true;
  }
  intoCraftStats = { flown: 0 };
  /**
   * THE PLANE FLIES TO WHAT A NODE LINKS (PLUGIN_GOAL 159: "double-clicking on
   * nodes that bring in links to other nodes should be such that the ego in
   * the 2D camera plane flies to the linked node in 3D at the same level where
   * the ego camera plane intersects with the selected linked node (or a
   * centroid for the case of MIMO nodes local to rank-1) and at the event of
   * the intersection, the node becomes a part of the 2D computation graph
   * plane").
   *
   * The plane rides on the camera (`Craft.inset`), so the camera is carried
   * by exactly the vector from the plane's centre to the target: orientation
   * and the plane's depth are kept, and on arrival the plane passes through
   * the linked node -- the centroid of the rank-1 links (`Craft.linkedWorld`)
   * for a node with several. At that moment each linked CHUNK not yet in the
   * ego is tagged in (`ego/tag`), which is what puts a world node on the
   * plane. Reads the trie's addresses (cids, `page:` urls); writes the camera
   * and the ego's tags. Planted `plantDblNoFly`: the panel opens, as before.
   */
  plantDblNoFly = false;
  flyStats: { asked: number; flown: number; arrived: number; tagged: number; tag_failed: number; already: number; last: any } =
    { asked: 0, flown: 0, arrived: 0, tagged: 0, tag_failed: 0, already: 0, last: null };
  /** Times the frame loop found the camera outside the world and reframed. */
  cameraRescues = { n: 0, last: null as any };
  /** Camera destinations refused at the choke point (see the graph's build). */
  cameraRefused = { n: 0, last: null as any };
  private flyRaf = 0;
  flyThroughPlane(cn: any): boolean {
    const C: any = this.craft, g: any = this.graph;
    this.flyStats.asked++;
    if (this.plantDblNoFly || !C || !g) return false;
    const link = C.linkedWorld(cn);
    if (!link) return false;
    if (this.agent.mode !== "map") this.agent.setMode("map");
    if (!C.flatView) { C.flatView = true; C.key = ""; }
    const ins = C.inset();
    if (!ins) return false;
    const cam = g.camera(), ctl = g.controls();
    const d = { x: link.at.x - ins.at.x, y: link.at.y - ins.at.y, z: link.at.z - ins.at.z };
    const p0 = cam.position.clone(), t0 = ctl.target.clone(), started = performance.now(), dur = 700;
    this.flyStats.flown++;
    this.flyStats.last = { node: cn.id, links: link.ids.length, chunks: link.cids.length, travel: Math.round(Math.hypot(d.x, d.y, d.z)), arrived: false };
    window.cancelAnimationFrame(this.flyRaf);
    const step = () => {
      const k = Math.min(1, (performance.now() - started) / dur);
      const e = k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2;
      cam.position.set(p0.x + d.x * e, p0.y + d.y * e, p0.z + d.z * e);
      ctl.target.set(t0.x + d.x * e, t0.y + d.y * e, t0.z + d.z * e);
      ctl.update?.();
      if (k < 1) { this.flyRaf = window.requestAnimationFrame(step); return; }
      // THE INTERSECTION: where the plane's centre is now, against the target.
      const now = C.inset()?.at;
      const miss = now ? Math.hypot(now.x - link.at.x, now.y - link.at.y, now.z - link.at.z) : null;
      this.flyStats.arrived++;
      this.flyStats.last = { ...this.flyStats.last, arrived: true, miss: miss === null ? null : Math.round(miss * 100) / 100 };
      void (async () => {
        for (const cid of link.cids) {
          if (this.egoTags.has(cid)) { this.flyStats.already++; continue; }
          if (await this.tagEgo(cid, true)) this.flyStats.tagged++; else this.flyStats.tag_failed++;
        }
      })();
    };
    this.flyRaf = window.requestAnimationFrame(step);
    return true;
  }
  tetherStats = { drawn: 0, under_panel: 0 };
  /** Planted (159): a tether drawn to a node hidden behind a panel, over the panel. */
  plantTetherOverPanels = false;
  private tetherSvg: SVGSVGElement | null = null;
  private tetherAt = 0;
  private drawTethers(): void {
    const now = performance.now();
    if (now - this.tetherAt < 80) return;
    this.tetherAt = now;
    const plane = this.plane(), g: any = this.graph, C: any = this.craft;
    if (!plane || !g || !C) return;
    const NS = "http://www.w3.org/2000/svg";
    if (!this.tetherSvg || !plane.contains(this.tetherSvg)) {
      this.tetherSvg = document.createElementNS(NS, "svg") as SVGSVGElement;
      this.tetherSvg.classList.add("domvec-tethers");
      plane.appendChild(this.tetherSvg);
    }
    const svg = this.tetherSvg;
    while (svg.firstChild) svg.firstChild.remove();
    this.tetherStats.drawn = 0; this.tetherStats.under_panel = 0;
    // Tethers belong to the retired node graph (182-186); the craft group is
    // now visible for the 227 orb body alone, so visibility no longer says it.
    if (this.plantNoTether || !C.group?.visible || !(globalThis as any).__domvecPlantCraft) return;
    const desk: any = (window as any).__domvecPlane;
    const cam = g.camera(), pr = plane.getBoundingClientRect(), cr = this.canvasEl!.getBoundingClientRect();
    const v = new THREE.Vector3();
    for (const n of C.nodes || []) {
      if ((n.kind !== "note" && n.kind !== "ego") || !n.mesh) continue;
      const card: HTMLElement | undefined = desk?.panelOf?.(n.path)?.card;
      if (!card || card.hasClass("is-collapsed") || card.querySelector(".domvec-slate-circle")) continue;
      v.copy(n.mesh.position).project(cam);
      if (v.z > 1) continue;
      const x2 = cr.left + (v.x + 1) / 2 * cr.width - pr.left, y2 = cr.top + (1 - v.y) / 2 * cr.height - pr.top;
      // A node BEHIND a panel (the ego is on the camera now, under the cards)
      // gets no tether: its end ring was drawn over the panel's text (159: "I
      // can also see the selected node in the background of the panel").
      if (!this.plantTetherOverPanels) {
        const over = document.elementFromPoint(x2 + pr.left, y2 + pr.top) as HTMLElement | null;
        if (over?.closest?.(".domvec-plane-card, .domvec-bb")) { this.tetherStats.under_panel++; continue; }
      }
      const r = card.getBoundingClientRect();
      const cx = r.left + r.width / 2 - pr.left, cy = r.top + r.height / 2 - pr.top;
      const dx = x2 - cx, dy = y2 - cy;
      const t = Math.min(Math.abs((r.width / 2) / (dx || 1e-9)), Math.abs((r.height / 2) / (dy || 1e-9)), 1);
      const l = document.createElementNS(NS, "line");
      l.setAttribute("x1", String(cx + dx * t)); l.setAttribute("y1", String(cy + dy * t));
      l.setAttribute("x2", String(x2)); l.setAttribute("y2", String(y2));
      (l as any).dataset.path = n.path;
      svg.appendChild(l);
      const dot = document.createElementNS(NS, "circle");
      dot.setAttribute("cx", String(x2)); dot.setAttribute("cy", String(y2)); dot.setAttribute("r", "5");
      svg.appendChild(dot);
      this.tetherStats.drawn++;
    }
  }
  dominated = new Map<string, { nodes: any[]; links: any[] }>();
  dominanceStats = { folded: 0, unfolded: 0, last: 0 };
  private pageOpen(n: any): boolean {
    const d: any = this.graph?.graphData();
    return !!d && d.nodes.some((m: any) => m.level !== "page" && m.url === n.url);
  }
  private trieKey(n: any): string {
    if (n.level === "page") { try { const u = new URL(String(n.url)); return u.host + u.pathname.replace(/\/+$/, ""); } catch { return String(n.url); } }
    return String(n.url) + "|" + String(n.path || n.xpath || "");
  }
  toggleDominance2(n: any): boolean {
    const g: any = this.graph;
    if (!g) return false;
    const id = String(n.id);
    const data: any = g.graphData();
    const kept = this.dominated.get(id);
    if (kept) {
      this.dominated.delete(id);
      g.graphData({ nodes: data.nodes.concat(kept.nodes), links: data.links.concat(kept.links) });
      this.dominanceStats.unfolded++; this.dominanceStats.last = kept.nodes.length;
      return true;
    }
    const k = this.trieKey(n);
    const sep = n.level === "page" ? "/" : "/";
    const under = data.nodes.filter((m: any) => m !== n && m.level === n.level && (n.level !== "page" || true)
      && (() => { const mk = this.trieKey(m); return mk.length > k.length && mk.startsWith(k) && mk[k.length] === sep; })());
    if (!under.length) return false;
    const gone = new Set(under.map((m: any) => String(m.id)));
    const idOf = (x: any) => String(typeof x === "object" ? x.id : x);
    const links = data.links.filter((l: any) => gone.has(idOf(l.source)) || gone.has(idOf(l.target)));
    g.graphData({ nodes: data.nodes.filter((m: any) => !gone.has(String(m.id))), links: data.links.filter((l: any) => !links.includes(l)) });
    this.dominated.set(id, { nodes: under, links });
    this.dominanceStats.folded++; this.dominanceStats.last = under.length;
    return true;
  }
  async togglePage(node: any): Promise<{ action: string; url: string; nodes: number }> {
    if (this.plantNoToggle || !node || node.level !== "page" || !node.url) {
      this.onScope("");
      return { action: "scope", url: String(node?.url || ""), nodes: 0 };
    }
    const url: string = node.url;
    const out = (action: string, nodes: number) => {
      this.toggled.push({ at: Date.now(), url, action, nodes });
      if (this.toggled.length > 50) this.toggled.shift();
      this.motion.event("toggle", { url: url.slice(-50), action, nodes });
      return { action, url, nodes };
    };
    if (!this.graph) return out("none", 0);
    const drawn = this.graph.graphData().nodes
      // Force chunks count: the page being browsed is drawn by the stream.
      .some((n: any) => n.url === url && n.level !== "page");
    // The READER's last gesture decides first (2026-10-11: "re-right clicking
    // doesn't open chunks back up in chunk view"). A page the reader folded
    // opens on the next right-click even while something of it is still drawn
    // -- the page being browsed keeps drawing its stream's pending nodes, and
    // a pinned chunk stays -- which made every right-click a fold of nothing.
    // Planted: decided by what is drawn alone, as before.
    const folded = !this.plantToggleByDrawn && this.collapsedByReader.has(url);
    if (drawn && !folded) {
      this.openedByReader.delete(url);
      this.collapsedByReader.add(url);
      return out("collapse", this.foldChunks(url));
    }
    this.collapsedByReader.delete(url);
    this.openedByReader.add(url);
    void this.loadCodeEdges(url);                  // G-241: a code page's calls and bases
    void this.loadFiles(url);                      // 186k: the special files it links to
    const cids = await this.sidecar.pageCids(url).catch(() => [] as string[]);
    // And its earlier contents the store kept (G-253: a version's url is the
    // page's marked with `#~v`, which no positional read of the page sees).
    // Placement hands them back under the page's url, so they fold with it.
    if (!this.plantNoVersionUnfold) cids.push(...await this.sidecar.pageCids(url + "#~v").catch(() => [] as string[]));
    let placed = 0;
    // 400 a request, as the reopen after a refit does: a 1,109-chunk page is
    // three placements, each absorbed as it lands.
    for (let i = 0; i < cids.length; i += 400) {
      // The reader folded it again while the placements were in flight.
      if (this.collapsedByReader.has(url)) break;
      const got: any = await this.sidecar.place(cids.slice(i, i + 400));
      if (got?.nodes?.length) placed += this.absorb(got.nodes, got.edges).added;
    }
    // Its chunks' payloads fetched ahead (G-224): the click that follows an
    // unfold opened its panel cold -- the prefetch ran only for the page
    // being BROWSED.
    if (placed) this.prefetchPayloads(url);
    // The page's streamed chunks come back with its stored ones (G-199).
    if (!this.plantFoldForgets) { const before = this.graph.graphData().nodes.length; this.redrawForce(); placed += Math.max(0, this.graph.graphData().nodes.length - before); }
    return out("expand", placed);
  }

  /**
   * Fold every chunk node of `url` into its page node, in any layout mode;
   * a chunk held by an open billboard (a pin) stays. Returns how many went.
   */
  private foldChunks(url: string): number {
    if (!this.graph) return 0;
    const data: any = this.graph.graphData();
    const keep = new Set<string>(this.billboards.keys() as any);
    const gone = new Set<string>(data.nodes
      .filter((n: any) => n.url === url && n.level !== "page" && !keep.has(n.id))
      .map((n: any) => n.id));
    if (!gone.size) return 0;
    const end = (x: any) => (typeof x === "object" && x ? x.id : x);
    const next = {
      nodes: data.nodes.filter((n: any) => !gone.has(n.id)),
      links: data.links.filter((l: any) => !gone.has(end(l.source)) && !gone.has(end(l.target))),
    };
    this.collideSoon();
    const pageNode = next.nodes.find((n: any) => !n.force && n.level === "page" && n.url === url);
    if (pageNode && pageNode.fullVal !== undefined && pageNode.val !== pageNode.fullVal) {
      const was = pageNode.val;
      pageNode.val = pageNode.fullVal;
      this.rescaleObject(pageNode, was);
    }
    this.graph.graphData(next);
    this.graph.d3ReheatSimulation?.();
    // A fold HIDES the page's streamed (grey) chunks -- `collapsedByReader`
    // keeps them undrawn -- it does not forget them: deleting their specs
    // here made a scanned page's unfold bring back only what the store held
    // (Bluesky, 2026-10-17: 339 grey nodes folded, 1 chunk on unfold; "right/
    // left clicking on the url nodes don't explode/collapse as I would
    // anticipate for scanned nodes"). Planted: forgotten, as before.
    if (this.plantFoldForgets) for (const [id, spec] of [...this.forceSpecs]) if (spec.url === url) this.forceSpecs.delete(id);
    this.collapsed.push({ at: Date.now(), url, nodes: gone.size });
    if (this.collapsed.length > 50) this.collapsed.shift();
    return gone.size;
  }

  /** The pending diff of a page the reader is leaving: gone at once. */
  dropForce(url: string): void {
    // Before the first fit the force trees ARE the picture of every page
    // scanned: leaving one must not wipe it (G-89 C4 saw one tree at a time).
    if (this.layoutMode !== "projector") return;
    let any = false;
    for (const [id, spec] of [...this.forceSpecs]) {
      if (spec.url === url) { this.forceSpecs.delete(id); any = true; }
    }
    if (any) this.redrawForce();
  }

  /** Force nodes known not to be pending (never stored): gone. */
  dropForceIds(ids: string[]): void {
    // Before the fit a never-stored chunk is still part of the scan's tree.
    if (this.layoutMode !== "projector") return;
    let any = false;
    for (const id of ids) if (this.forceSpecs.delete(id)) any = true;
    if (any) this.redrawForce();
  }

  /** Every collapse, for the harness: when, which page, how many nodes. */
  collapsed: { at: number; url: string; nodes: number }[] = [];

  /** A collapsed force node -> the projected chunk it collapsed into. */
  private collapsedTo = new Map<string, string>();

  /** Which pages were expanded at the last force redraw. */
  private lastExpanded = "";

  /**
   * The plugin now points at a DIFFERENT store: what is drawn belongs to the
   * old one. Emptied, and back to `empty`, so the next picture -- a force
   * tree from the first drain, or the new store's fit -- starts from nothing
   * (`G-89` C1). Open billboards belong to the old store too and go with it.
   */
  resetForStore(why: string): void {
    this.viewStale = true;
    for (const id of [...this.billboards.keys()]) this.closeBillboard(id as string);
    if (this.graph) this.graph.graphData({ nodes: [], links: [] });
    this.projEpoch = -1;
    this.projSeq = 0;
    this.reopen.clear();
    this.collapsedByReader.clear();
    this.forceStats = { drains: 0, added: 0, removed: 0, reparented: 0, ms: [], toScene: [],
                        jitter: [], jitterHeld: [], glide: [], sized: [] };
    this.forceSpecs.clear();
    this.layoutMode = "force";            // so setMode records the change
    this.setMode("empty", why);
  }

  /** Set by `onOpen`: the caption while the force tree is what is drawn. */
  private forceCaption: (() => void) | null = null;

  /** The projector's state, in the caption's words. */
  /** Batch 24 (replacing 221's question): the ego's orbs counted where the
   *  reader reads the graph's numbers -- "N ego orbs of M notes". */
  private egoCaption(): string {
    const c: any = this.craft;
    if (!c || !c.bodyStats) return "";
    const notes = (c.nodes || []).filter((n: any) => n.kind === "note").length;
    return c.bodyStats.shown ? ` · ${c.bodyStats.orbs} ego orbs of ${notes} notes` : "";
  }
  private projectorCaption(): string {
    return this.egoCaption() + this.projectorCaptionOnly();
  }
  private projectorCaptionOnly(): string {
    const ps = this.projStatus;
    if (this.projEpoch < 0 || !ps) return " · legacy fit";
    const refit = ps.refit_at
      ? ` · refits at ${ps.refit_at} chunks` + (ps.chunks_now ? ` (now ${ps.chunks_now})` : "")
      : "";
    const queue = ps.queue ? ` · ${ps.queue} queued` : "";
    // The epoch is an identity (milliseconds), not a count; say WHEN.
    const when = new Date(this.projEpoch).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    return ` · chunk projector: UMAP on ${ps.fit_sample ?? "?"} ${ps.last_fit?.kind === "page" ? "pages" : "chunks"} (fit ${when}) · ` +
           `${ps.projected ?? "?"} chunks placed by transform` +
           `${refit}${queue}${ps.fitting ? " · refitting" : ""}`;
  }

  /**
   * Apply what the chunk projector placed since this pane last looked.
   *
   * * a chunk the pane draws that the stream re-placed moves to its new fit
   *   position (its text changed, so its meaning did);
   * * a chunk on a page the pane has OPEN that it does not draw yet is
   *   placed -- this is how a page's late-embedded chunks arrive without
   *   the reader doing anything;
   * * a chunk the stream says is gone is removed, with its links;
   * * a page whose chunks changed moves to the new transform of its mean;
   * * a new epoch -- the projector refit at 2x growth -- redraws once, and
   *   re-places every chunk that was open, so the reader keeps what they
   *   had unfolded, in the new fit's coordinates.
   */
  /** Planted (143): a pane that loaded before the fit stays on the force layout. */
  plantNoLateFit = false;
  private lateFitAt = 0;
  lateFitStats = { asked: 0, loaded: 0 };
  /** A page's fit as the projector sent it (`pullDelta`); the harness calls it too. */
  applyPageFit(node: any, pos: number[]): void {
    node.fitX = pos[0]; node.fitY = pos[1]; node.fitZ = pos[2] * DEPTH;
    node.anchorPos = [pos[0], pos[1], pos[2] * DEPTH];
    // The fit the projector just sent IS this page's home. A page the
    // parting pass had nudged kept its PREVIOUS fit in `homeFit`, and the
    // next pass restored it over this one: an online update moved
    // Radix_tree's fit ~34 units, its chunks followed, the page went
    // back (G-94 run 130, page_xyz != fit_xyz, pinned). Planted
    // `plantStaleHomeFit`: the old home kept.
    if (!this.plantStaleHomeFit) { node.homeFit = undefined; node.homeAnchor = undefined; node.__partedAt = undefined; node.__partedFrom = undefined; }
    else if (node.homeFit) this.pageDeltaStats.stale_home++;
    this.pageDeltaStats.applied++;
    this.glide(node, [node.fitX, node.fitY, node.fitZ]);
  }

  private async pullDelta(reload: () => Promise<void>): Promise<void> {
    // STRICT UMAP on every node (PLUGIN_GOAL 143: "We need strict UMAP fits on
    // all things"): a pane that loaded before the sidecar answered (or before
    // any fit) never had an epoch, so it never asked again and drew the force
    // layout forever -- found 2026-11-08 with 62,350 chunks already placed.
    // Every 3 s until it has one, it asks the projector and loads the fit.
    if (this.projEpoch < 0 && !this.pulling && !this.plantNoLateFit && performance.now() - this.lateFitAt > 3000) {
      this.lateFitAt = performance.now();
      this.lateFitStats.asked++;
      this.pulling = true;
      try {
        const st: any = await this.sidecar.projectorStatus?.().catch(() => null);
        if (st && st.fitted && !st.fitting) { this.lateFitStats.loaded++; this.capturePose(); await reload(); }
      } finally { this.pulling = false; }
      return;
    }
    if (!this.graph || this.projEpoch < 0 || this.pulling) return;
    this.pulling = true;
    try {
      const d: any = await this.sidecar.projectorDelta(this.projSeq, this.projEpoch);
      if (!d) return;
      if (d.status) this.projStatus = d.status;
      if (d.reload) {
        // Nothing to redraw INTO until the new fit is complete; asking for a
        // layout meanwhile is what produced a reload a second.
        if (d.status?.fitting || !d.status?.fitted_chunks) return;
        const before: any = this.graph.graphData();
        for (const n of before.nodes) {
          if (n.level !== "page" && !String(n.id).startsWith("path:")) {
            this.reopen.add(String(n.id));
          }
        }
        this.streamApplied.reloads++;
        this.capturePose();              // G-194: the camera comes back registered, not reframed
        await reload();                  // re-places `reopen` once it draws
        return;
      }
      if (typeof d.seq !== "number" || d.seq === this.projSeq) {
        this.refreshCaption();
        return;
      }
      this.projSeq = d.seq;
      const data: any = this.graph.graphData();
      const byId = new Map<string, any>(data.nodes.map((n: any) => [n.id, n]));
      const openUrls = new Set<string>(data.nodes
        .filter((n: any) => n.level !== "page").map((n: any) => n.url));
      let moved = 0, gone = 0, pages = 0, structural = false;
      const toPlace: string[] = [];
      for (const [cid, got] of Object.entries<any>(d.chunks || {})) {
        if (this.takeUnit(cid, got.pos, got.hsv)) continue;
        const node = byId.get(cid);
        if (node && got.pos) {
          // The fit's new coordinates ARE the node's place (stage 7: an
          // online update or a refit moves projected chunks; `home` carries
          // them there, collision only spacing them).
          node.fitX = got.pos[0]; node.fitY = got.pos[1]; node.fitZ = got.pos[2] * DEPTH;
          node.projX = node.fitX; node.projY = node.fitY; node.projZ = node.fitZ;
          // PLUGIN_GOAL 251 ("fix ... returning nodes"), traced live 2026-12-05:
          // all 25 returns were holeRoom (fitChunkSizes) and this glide taking
          // turns -- the hole put a chunk outside its page, this sent it back to
          // the raw fit, the next pass out again. A chunk the hole places has
          // ONE authority: fitChunkSizes runs below and places it.
          // Planted `__domvecPlantHoleTwoAuthorities`: glided to the raw fit too.
          if (!this.holeOwns(node)) this.glide(node, [node.fitX, node.fitY, node.fitZ]);
          this.life.moved++;
          moved++;
        } else if (!node && got.url && openUrls.has(got.url)) {
          toPlace.push(cid);
        }
      }
      // G-109's plant removes EVERY retirement path, this one included: the
      // projector reports a retired chunk gone as well as the central diff
      // naming it, and a plant that left this open measured nothing (the
      // planted arm read stale 0 in the Verifier, 2026-10-06).
      if (!this.plantNoDiff && d.gone) this.unitLayer?.removeIds(d.gone);
      const goneIds = new Set<string>(this.plantNoDiff ? [] : (d.gone || []).filter((c: string) => byId.has(c)));
      if (goneIds.size) {
        data.nodes = data.nodes.filter((n: any) => !goneIds.has(n.id));
        data.links = data.links.filter((l: any) =>
          !goneIds.has(l.source?.id ?? l.source) && !goneIds.has(l.target?.id ?? l.target));
        gone = goneIds.size;
        structural = true;
      }
      for (const [url, got] of Object.entries<any>(d.pages || {})) {
        if (!got?.pos) continue;
        if (this.isNote(url)) { this.toEgo(); continue; }
        const node = byId.get("page:" + url);
        if (node) {
          this.applyPageFit(node, got.pos);
        } else {
          const members = got.projected ?? 1;
          const built = this.nodeFrom({ cid: "page:" + url, url, title: url,
            level: "page", pos: got.pos, members, rank: 0, chars: 0, tokens: 0,
            val: clusterVal(Math.max(1, Math.sqrt(Math.max(members, 1)))),
            hsv: got.hsv } as any);
          built.anchorPos = [built.fitX, built.fitY, built.fitZ];
          built.room = Math.max(6, Math.cbrt(Math.max(built.val ?? 1, 1e-9)) * 2.5);
          // A new array, never pushed in place (D-38; see `addEdges`).
          data.nodes = data.nodes.concat([built]);
          structural = true;
        }
        pages++;
      }
      // The fit's new coordinates are the PHANTOM, not the drawn place: an
      // online update, a url's local refit or a streamed placement moved
      // these, and they glided to the raw fit -- off-centre, packed, onto
      // their url node -- until some other change re-ran the telescope
      // (2026-10-10: 2,069 overlapping pairs and 68 chunks inside the url
      // node on ko.wikipedia, gone the moment the pass ran by hand; "Weird
      // phantom open-links": a page node moved without its cloud). The pass
      // runs NOW and every moved node glides to its relaxed target.
      if ((moved || pages) && !this.plantRawMoves) {
        this.fitChunkSizes(data);
        for (const [cid] of Object.entries<any>(d.chunks || {})) {
          const node = byId.get(cid);
          if (node && Number.isFinite(node.fitX) && !this.holeOwns(node)) this.glide(node, [node.fitX, node.fitY, node.fitZ ?? 0]);
        }
        for (const [url] of Object.entries<any>(d.pages || {})) {
          const node = byId.get("page:" + url);
          if (node && Number.isFinite(node.fitX)) this.glide(node, [node.fitX, node.fitY, node.fitZ ?? 0]);
        }
      }
      if (structural) this.graph.graphData(data);
      if (moved || gone || pages || structural) {
        if (!this.umapAuthority()) this.collideSoon();
        // Under the authority every mapped node is pinned and every force is
        // off: a reheat only re-ran d3's tick over all 62k nodes for nothing
        // (G-145 profile, 2026-11-08: tick/step/initialize ~2.9 s of 15 s).
        if (!this.umapAuthority() || this.plantReheatAlways) this.graph.d3ReheatSimulation();
        // The ONE post-process (T-1): once the stream settles, a single spacing
        // pass over what is new, applied in one step, then nothing moves.
        if (this.umapAuthority()) {
          window.clearTimeout(this.postTimer);
          this.postTimer = window.setTimeout(() => { this.postStats.runs++; this.relaxChunkView(); }, 1500);
        }
      }
      let added = 0;
      if (toPlace.length) {
        const trace = profiler().begin("stream", [...openUrls][0] || "");
        profiler().fact(trace, "stream_cids", toPlace.length);
        const got: any = await this.sidecar.place(toPlace);
        if (got?.nodes?.length) added = this.absorb(got.nodes, got.edges, trace.id).added;
        else profiler().finish(trace, "nothing_placed");
      }
      const a = this.streamApplied;
      a.deltas++; a.moved += moved; a.added += added; a.gone += gone;
      a.pages += pages; a.lastAt = Date.now();
      this.refreshCaption();
    } catch {
      // A missed delta is re-asked for next second from the same `since`.
    } finally {
      this.pulling = false;
    }
  }

  private refreshCaption(): void {
    if (!this.captionTail) return;
    this.sayCounts();
  }

  /**
   * One line, always. The caption is rebuilt from its parts on every
   * refresh; it used to be edited in place with a regex, and when the text
   * it looked for was renamed the regex stopped matching and a copy was
   * appended each second -- measured, a bar 12,620 px tall covering the
   * whole projector. The full text stays readable as a tooltip.
   */
  private setStatus(text: string): void {
    if (!this.statusEl) return;
    this.statusEl.setText(text);
    this.statusEl.setAttr("title", text);
  }

  async onClose() {
    // Planted (G-175): the view is never closed -- nothing torn down -- as a
    // view the workspace dropped without closing it.
    if ((window as any).__domvecPlantSkipClose) return;
    this.hoverPopover?.hide?.(); this.hoverPopover = null;   // ours stands in the document, not in this view
    this.tileAtlas?.dispose();  // 289: closes the diff stream, or every reload leaves a subscriber
    this.clearEgoBoard();
    // `_destructor` releases the WebGL context. Without it, reopening the
    // pane a few times exhausts the browser's context limit and every graph
    // after that renders black.
    // Before `_destructor`: the observer's callback touches `graph`, and a
    // resize landing between the teardown and the disconnect would call into a
    // destroyed renderer.
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.stopBatch();
    // The global the checks read goes with it (2026-11-14): after a plugin
    // reload with no graph (the sidecar down) it still named the UNLOADED
    // instance's craft, and G-356 dragged a card in the new code while
    // reading nodes from the old -- "a probe scores the instrument that is
    // LOADED". Unset, a check reads "no craft" instead of a stale answer.
    if ((window as any).__domvecCraft === this.craft) (window as any).__domvecCraft = null;
    this.craft?.unload(); this.craft = null;
    // Every timer this view started that the plugin did not register: left
    // running, a closed view's code kept firing after a plugin RELOAD -- the
    // old build's profiler replaced the new one's, and the two thrashed
    // (2026-10-11). A relax in flight is abandoned by its sequence number.
    if (!(window as any).__domvecPlantLeakTimers) {
      window.clearInterval(this.settleTimer); this.settleTimer = 0 as any;
      window.clearInterval(this.hoverSweep); this.hoverSweep = 0;
      window.clearInterval(this.webTimer); this.webTimer = 0;
      window.clearTimeout(this.hoverBbTimer); this.hoverBbTimer = 0;
    }
    this.relaxSeq++;
    this.closed = true;
    this.dropPreview();
    this.graph?._destructor?.();
    this.graph = null;
  }
  /** Set by `onClose`: a timer that outlived it has nothing to do. */
  closed = false;
  /** Times a render loop that had stopped was started again (219). */
  loopRevives = 0;
  private loopGuard = false;
  /** The plugin load this view was born in (`__domvecLoadGen`, G-175). */
  private loadGen: number = (window as any).__domvecLoadGen || 0;
  /** A timer firing on a CLOSED view, counted on the window, which outlives
   *  the plugin (planted by `__domvecPlantLeakTimers`: the timers left on). */
  static closedTick(): void { const w = window as any; w.__domvecClosedTicks = (w.__domvecClosedTicks || 0) + 1; }

  /**
   * A sprite carrying the chunk's first picture, or null for a plain node.
   *
   * Returning null rather than a blank sprite is what makes 3d-force-graph
   * fall back to its own sphere, so a chunk with no picture is still drawn --
   * and drawn in the colour the fit gave it, which a transparent sprite would
   * have replaced with nothing.
   *
   * The texture loads asynchronously and the sprite exists before it
   * arrives, which is why the material starts opaque and coloured. An image
   * that never loads leaves a tile rather than an invisible node, so a dead
   * asset host cannot silently empty the graph.
   */
  /** A streaming node: a small translucent sphere in its own colour. */
  /** One geometry for every streaming node, and one material per colour
   *  (G-90: a new geometry and material per node cost a 356-node drain its
   *  p95 of 52 ms in the graph). Scaled per node, not rebuilt. */
  private static streamGeo: any = null;
  private static streamMats = new Map<string, any>();
  private static ringMat: any = null;
  materialStats = { made: 0, drawn: 0 };
  private streamingSphere(node: any): any {
    const r = node.level === "page" ? STREAM.RADIUS * 1.6 : STREAM.RADIUS;
    if (!GraphView.streamGeo) GraphView.streamGeo = new THREE.SphereGeometry(1, 12, 10);
    const colour = node.color || "#9aa0a6";
    // The projector's material channels (hsv[3..5]) set the finish; quantised so
    // materials stay shared. Emissive keeps the node glowing. Planted
    // `__domvecPlantNoWorldMaterial`: flat Lambert, as before.
    const m = (window as any).__domvecPlantNoWorldMaterial ? null : node.hsv?.length > 5 ? node.hsv.slice(3, 6).map((x: number) => Math.round(x * 4) / 4) : null;
    const key = m ? colour + "|" + m.join(",") : colour;
    let mat = GraphView.streamMats.get(key);
    if (!mat) {
      const c = new THREE.Color(colour);
      mat = m
        ? new THREE.MeshPhysicalMaterial({ color: c, emissive: c, emissiveIntensity: 0.35,
            roughness: 0.05 + 0.6 * m[0], metalness: 0.9 * m[1], iridescence: m[2], clearcoat: 1,
            transparent: true, opacity: STREAM.OPACITY, depthWrite: false })
        : new THREE.MeshLambertMaterial({ color: c, transparent: true, opacity: STREAM.OPACITY, depthWrite: false });
      GraphView.streamMats.set(key, mat);
      if (m) this.materialStats.made++;
    }
    if (m) this.materialStats.drawn++;
    const mesh = new THREE.Mesh(GraphView.streamGeo, mat);
    mesh.scale.setScalar(r);
    (mesh as any).__streaming = true;
    return mesh;
  }

  private billboard(node: any, relSize: number): any {
    const src = node?.image?.src;
    if (!src) return null;
    const material = new THREE.SpriteMaterial({
      color: new THREE.Color(node.color || "#888"),
      transparent: true,
      opacity: 0.95,
    });
    const sprite = new THREE.Sprite(material);
    const size = billboardEdge(node, relSize);
    sprite.scale.set(size, size, 1);

    this.texture(src)
      .then((dataUrl) => {
        if (!dataUrl) return;
        // An `<img>` this method owns, rather than `THREE.TextureLoader`.
        //
        // The loader silently declined every SVG: 66 of 110 billboards had a
        // picture and the 44 without were exactly the 43 SVG sources plus one
        // video, while the very same data url loaded in an `<img>` at its
        // right size. Its error callback is a callback nobody was passing, so
        // the failure had no way to reach anyone.
        //
        // Building the texture from an image directly is what the loader does
        // anyway, and this way the failure path is one we can see.
        const img = new Image();
        img.onload = () => {
          const texture = new THREE.Texture(img);
          texture.colorSpace = THREE.SRGBColorSpace;
          texture.needsUpdate = true;
          material.map = texture;
          node.imgLoaded = true;           // for the harness: the picture is ON the node
          // White once a picture is on it: the colour was standing in for the
          // image, and leaving it would tint every photograph.
          material.color = new THREE.Color(0xffffff);
          material.needsUpdate = true;
        };
        img.onerror = () => {
          console.warn("domvec: billboard image would not decode", src);
        };
        img.src = dataUrl;
      })
      .catch(() => {
        // Left as the coloured tile it already is. A dead asset host and an
        // empty corpus must not look the same from the pane.
      });
    return sprite;
  }

  /**
   * The picture as a `data:` url, fetched the one way that works here.
   *
   * A WebGL texture has to be CORS-clean, and most hosts serve images without
   * an `Access-Control-Allow-Origin` header -- they were never expecting to
   * be read by a canvas. Measured against this corpus's own hosts: of eight,
   * two sent CORS and six served the picture happily to an `<img>` and
   * refused it to a texture. That is why 27 of 110 billboards had a picture
   * and the rest were coloured tiles, and no amount of retrying would have
   * fixed it -- the browser is enforcing a rule the host declined to waive.
   *
   * `requestUrl` is Obsidian's own HTTP client and runs outside the renderer,
   * so it is not subject to CORS at all. The bytes come back, become a
   * `data:` url, and a `data:` url is same-origin -- so the texture is clean
   * by construction.
   *
   * Only reached when the reader has remote media on. This does not widen
   * what gets fetched; it makes what was already being fetched usable.
   */
  private async texture(src: string): Promise<string | null> {
    const cached = GraphView.textures.get(src);
    if (cached !== undefined) return cached;
    let out: string | null = null;
    try {
      const res = await requestUrl({ url: src, method: "GET" });
      const bytes = new Uint8Array(res.arrayBuffer);
      const type = (res.headers?.["content-type"] || "").split(";")[0]
        || guessType(src);
      if (bytes.byteLength && bytes.byteLength <= MAX_TEXTURE_BYTES) {
        if (type === "image/svg+xml" || /\.svg($|\?)/i.test(src)) {
          out = svgDataUrl(new TextDecoder().decode(bytes));
        } else {
          // In 32 KB slices: one character at a time was the slowest thing
          // on the main thread while a corpus's pictures loaded.
          let binary = "";
          for (let i = 0; i < bytes.length; i += 0x8000) {
            binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000) as any);
          }
          out = `data:${type || "image/png"};base64,${btoa(binary)}`;
        }
      }
    } catch {
      out = null;
    }
    // Negative results are cached too. A host that refuses once will refuse
    // for every node pointing at it, and a graph re-fit would otherwise ask
    // again for each.
    GraphView.textures.set(src, out);
    return out;
  }

  /**
   * Add edges the server supplied, resolving their endpoints ourselves.
   *
   * `forceLink` rewrites `source`/`target` from ids to node objects when it
   * initialises, and it has already initialised by the time anything is
   * added live -- so an edge handed in as a pair of strings after that is
   * never resolved and never drawn. Looking the nodes up here is what makes
   * a late edge behave like one that was there at boot.
   */
  /**
   * Say what is on screen NOW, after the picture has been mutated.
   *
   * The load-time caption describes the fit, which does not change; the
   * counts do, on every unfold, every hit list and every live capture. A bar
   * that keeps reporting the load-time numbers is worse than one with no
   * numbers, because it is the thing a reader checks the pane against.
   */
  private sayCounts(): void {
    if (!this.statusEl || !this.graph) return;
    const d: any = this.graph.graphData();
    const opened = d.nodes.filter((n: any) => n.unfolded).length;
    const parts = [`${d.nodes.length} nodes`, `${d.links.length} links`];
    if (opened) parts.push(`${opened} opened`);
    this.setStatus(`${parts.join(" · ")} · ${this.captionTail}${this.projectorCaption()}`);
  }

  private addEdges(data: any, edges?: { source: string; target: string }[]) {
    if (!edges || !edges.length) return 0;
    const byId = new Map<string, any>(data.nodes.map((n: any) => [n.id, n]));
    const have = new Set(data.links.map(
      (l: any) => `${l.source?.id ?? l.source} ${l.target?.id ?? l.target}`));
    let added = 0;
    const fresh: any[] = [];
    for (const edge of edges) {
      const source = byId.get(edge.source);
      const target = byId.get(edge.target);
      if (!source || !target || source === target) continue;
      const key = `${edge.source} ${edge.target}`;
      if (have.has(key)) continue;
      have.add(key);
      fresh.push({ source, target });
      added++;
    }
    // NEVER in place (D-38): the simulation iterates this very array, and its
    // forces' per-item arrays (link strengths and distances, collision radii)
    // are rebuilt only at the graph's deferred digest -- a frame ticked in
    // between read the grown array with the old weights, `l * undefined`
    // wrote NaN velocities, and collision's octree looped until the renderer
    // died of out-of-memory (paused in `add3 <- addAll3 <- octree <- collide`,
    // the NaN first written by the link force). A NEW array; the digest adopts it.
    if (added) data.links = data.links.concat(fresh);
    if (added) this.treeOnly(data);
    return added;
  }

  /** Planted by G-94's check: every containment edge kept (the web). */
  plantWeb = false;

  /**
   * A drawn page is a SIMPLE TREE (2026-09-27: "the densely packed maybe not
   * tree structures should be less interconnected and a simple tree").
   * Containment is transitive -- a chunk is contained by its parent, its
   * grandparent and its page -- and every one of those edges was drawn, so
   * each chunk hung from several nodes and an open page read as a web. Each
   * node keeps ONE incoming edge: from the deepest container drawn (one that
   * no other container of it contains), chunks preferred over the page.
   */
  /** Planted (G-7): the one-parent rule over page links too, as before. */
  plantTreeOnlyPages = false;
  private treeOnly(data: any): void {
    if (this.plantWeb) return;
    const end = (x: any) => (typeof x === "object" && x ? x.id : x);
    const byId = new Map<string, any>(data.nodes.map((n: any) => [n.id, n]));
    const into = new Map<string, any[]>();
    const outOf = new Map<string, Set<string>>();
    for (const l of data.links) {
      if (l.force) continue;
      const s = end(l.source), t = end(l.target);
      // **Containment only.** An edge INTO a page node is a web link (or a
      // directory edge), not a container -- a page linked from many pages
      // keeps them all. Run over every link, the one-parent rule kept one
      // incoming link per page and drew 232 of the layout's 914 edges; a
      // vault note's retrieval link to a well-linked page was never drawn
      // (2026-10-24, G-7). Planted `plantTreeOnlyPages`.
      if (byId.get(t)?.level === "page" && !this.plantTreeOnlyPages) continue;
      (into.get(t) || into.set(t, []).get(t)!).push(l);
      (outOf.get(s) || outOf.set(s, new Set()).get(s)!).add(t);
    }
    const drop = new Set<any>();
    for (const [t, links] of into) {
      if (links.length < 2) continue;
      const sources = links.map((l) => end(l.source));
      const isPage = (id: string) => (byId.get(id)?.level === "page");
      // Deepest: a source that no other source of t contains.
      const deepest = sources.filter((s) => !isPage(s) && !sources.some((o) => o !== s && outOf.get(s)?.has(o)));
      const keep = deepest[0] ?? sources.find((s) => !isPage(s)) ?? sources[0];
      for (const l of links) if (end(l.source) !== keep) drop.add(l);
    }
    if (drop.size) data.links = data.links.filter((l: any) => !drop.has(l));
  }

  /**
   * Open a page to exactly what the reader has scrolled to (`G-55`, `G-56`).
   *
   * The two requirements are one mechanism. `G-56` says only the chunks
   * matching the latest debounced query are drawn live inside their unfolded
   * page; `G-55` says how far a page unfolds follows how many results the
   * reader has scrolled through. The overlay's hit list is both of those
   * things at once -- it IS the matching set, and it grows as they scroll --
   * so the map opens where attention actually went rather than where someone
   * clicked once.
   *
   * Structural unravelling (`G-54`) is what a click does with no query
   * running. This is what it does with one.
   */
  async showHits(url: string, cids: string[]): Promise<void> {
    if (!this.graph || !url) return;
    const data: any = this.graph.graphData();
    const known = new Set(data.nodes.map((n: any) => n.id));
    const wanted = cids.filter((cid) => cid && !known.has(cid));
    // The page is OPEN whether or not its hits needed placing. Landing on a
    // page now places all of it, so a query scoped to the page being read
    // finds every hit already drawn -- and this returned before marking the
    // hub, leaving the page drawn as closed with its hits hanging off it.
    const openHub = data.nodes.find((n: any) => n.id === "page:" + url);
    if (openHub && cids.some((cid) => known.has(cid))) {
      openHub.unfolded = true;
      this.sayCounts();
    }
    if (!wanted.length) return;

    const placed = await this.sidecar.place(wanted);
    const nodes = (placed && (placed.nodes as LayoutNode[])) || [];
    if (!nodes.length) return;

    const fresh: any = this.graph.graphData();
    // The page node STAYS, and for the same reason `unfoldNode` keeps its
    // hub: it is what the hits hang from. Removing it left the matching
    // chunks as an unconnected scatter with no way to see which page they
    // came out of.
    const pageId = "page:" + url;
    const hub = fresh.nodes.find((n: any) => n.id === pageId);
    if (hub) hub.unfolded = true;
    const have = new Set(fresh.nodes.map((n: any) => n.id));
    const drawn: string[] = [];
    const built: any[] = [];
    for (const node of nodes) {
      if (!node || !node.cid || have.has(node.cid)) continue;
      built.push(this.nodeFrom(node));
      drawn.push(node.cid);
    }
    // A new array, never pushed in place (D-38; see `addEdges`).
    if (built.length) fresh.nodes = fresh.nodes.concat(built);
    const star = hub
      ? drawn.map((cid) => ({ source: pageId, target: cid }))
      : [];
    this.addEdges(fresh, [
      ...star,
      ...((placed?.edges as { source: string; target: string }[]) || []),
    ]);
    this.graph.graphData(fresh);
    if (!this.umapAuthority() || this.plantReheatAlways) this.graph.d3ReheatSimulation();
    this.sayCounts();
    void this.drawContainment();
  }

  /**
   * Unravel one node into what is under it (`G-54`), KEEPING it (`G-6`).
   *
   * It used to be removed, on the reasoning that it no longer stood for
   * anything a reader could not see. That reasoning cost the picture every
   * edge it had. Containment runs parent to child and the branches an
   * unfolding returns are disjoint subtrees, so the only containment edges
   * this step reveals are the ones from the parent to each branch -- and
   * removing the parent deletes all of them. Measured on RFC 9110 with the
   * parent gone: 26 nodes, **0 edges**, against the 31 and 30 the PRD
   * recorded when it was still there.
   *
   * So the unfolded node stays as the HUB of what it opened into. It is
   * marked `unfolded` so it draws as an opened container rather than as a
   * page still claiming to stand for its contents.
   */
  /**
   * Show which node the reader is hovering in the browser (`G-38`).
   *
   * A ring, not a recolour: colour is the fit's own six-dimensional
   * statement about the chunk (`D-1`), and overwriting it to signal a
   * transient hover would be destroying a measurement to draw a cursor. The
   * previous highlight is always cleared first, so the state is "at most one
   * node is hovered" rather than a trail of them.
   */
  /** A hovered copy's lead, as the sidecar's `place` aliased it (G-38). */
  private hoverAliases = new Map<string, string>();
  private hoverPlaced = new Set<string>();
  private hoverPlacedFor = "";
  /** Planted (G-38): a hovered copy looked up by its own id, as before. */
  plantHoverIgnoresAlias = false;
  /** Planted (G-113, PLUGIN_GOAL 162): a lead on another page is followed. */
  plantFlyToForeignLead = false;
  /** Planted (G-38): a hovered `base|element` is looked up by its full id only. */
  plantRingIgnoresBase = false;
  /** Planted (G-38, 162): a copy whose lead is on another page is left undrawn. */
  plantCopyUndrawn = false;
  /** The last hover ring's resolution, for the harness. */
  hoverRing: any = null;
  highlightChunk(cid: string, url = "", stored = ""): void {
    if (!this.graph) return;
    // The hovered url spreads; off every chunk, it goes back (G-230).
    if (cid && url) this.spreadUrl(url); else if (!cid) this.scheduleUnspread();
    if (cid && url) void this.loadFiles(url);
    const data: any = this.graph.graphData();
    const seq = ++this.hoverSeq;
    // The stored chunk under the pointer, placed if it is not drawn yet, so
    // the camera and its panel go to THAT chunk (2026-10-06: "the camera
    // doesn't 'fly' for hovering over different chunks ... this also opens
    // the panels on the 3D side, but closes them when the hovering stops").
    // Each id placed once per url: `cid` includes `|xpath`, which changes on
    // every child element under the mouse, so clearing `hoverPlaced` on `cid`
    // re-asked `/place` and re-ran `absorb` on every mouse move over a copy.
    const urlKey = String(url || "").split("#")[0];
    if (urlKey !== this.hoverPlacedFor) { this.hoverPlacedFor = urlKey; this.hoverPlaced.clear(); }
    const baseCid = String(cid || "").split("|")[0];
    const resolvedStored = (!this.plantHoverIgnoresAlias && stored && this.hoverAliases.get(stored)) || stored;
    if (cid && stored
        && !data.nodes.some((n: any) => n.id === stored || n.id === resolvedStored || (baseCid && n.id === baseCid))
        && !this.readerCollapsed(url)
        && !this.hoverPlaced.has(stored)) {
      this.hoverPlaced.add(stored);
      void this.sidecar.place([stored]).then((got: any) => {
        if (seq !== this.hoverSeq || !got || !got.nodes || !got.nodes.length) return;
        this.absorb(got.nodes, got.edges);
        // A COPY is drawn as its lead (store-wide dedup: one content, one
        // drawn chunk), so the reply aliases it -- and looked up by its own
        // id it was never found and the ring fell back to the page node
        // (2026-10-30, G-38: 10 of 11 hovers on Trie rang the page). Ring the
        // lead. Planted `plantHoverIgnoresAlias`: the copy's own id, as before.
        let lead = !this.plantHoverIgnoresAlias && got.aliases && got.aliases[stored];
        // A lead on ANOTHER page is not followed (PLUGIN_GOAL 162: "Fly to the
        // copy on the page you are reading; the lead elsewhere is only a dedup
        // detail"): the hover stays on this page's chunk -- its stored node
        // if drawn, else the page's streamed chunk. A lead on the same page
        // (a merge group's lead) is this page's chunk and is still rung.
        // Planted `plantFlyToForeignLead`: any lead, wherever it is drawn.
        if (lead && lead !== stored && !this.plantFlyToForeignLead) {
          // The lead's page: from the reply, else from the drawn graph -- a
          // lead already drawn is not in the reply, and was followed unchecked.
          const ln = (got.nodes || []).find((n: any) => (n.cid ?? n.id) === lead)   // the reply keys `cid`; `absorb` renames it
            || ((this.graph?.graphData().nodes || []) as any[]).find((n: any) => n.id === lead);
          const docOf = (u: string) => String(u || "").split("#")[0];
          if (ln && ln.url && docOf(ln.url) !== urlKey) {
            this.hoverStats.foreign_lead = (this.hoverStats.foreign_lead || 0) + 1; lead = "";
            // This page's copy, drawn ON this page: a copy is drawn as its lead,
            // and its streamed chunk was folded into it, so with the lead
            // refused it was drawn nowhere and the ring fell to the page (G-38,
            // run 121: Wikipedia's "Page tools" on Trie, its lead on Durham, NC;
            // 3 of 14 hovers). Its own unit node under this page, as a pin's.
            // Planted `plantCopyUndrawn`: left undrawn, as before.
            if (!this.plantCopyUndrawn && !(this.graph?.graphData().nodes || []).some((n: any) => n.id === stored)) {
              this.ensureUnitNode({ id: stored, url, name: stored });
              this.hoverStats.own_copy_drawn = (this.hoverStats.own_copy_drawn || 0) + 1;
            }
          }
          else if (!ln || !ln.url) this.hoverStats.lead_page_unknown = (this.hoverStats.lead_page_unknown || 0) + 1;
        }
        if (lead && lead !== stored) {
          if (this.hoverAliases.size > 4000) this.hoverAliases.clear();
          this.hoverAliases.set(stored, lead);
        }
        this.highlightChunk(cid, url, lead || stored);
      }).catch(() => undefined);
    }
    // The chunk's own node if it is drawn; otherwise the PAGE node standing
    // for it. At the default level the picture is 96 pages and no chunk node
    // exists at all, so ringing only exact ids would light nothing up for
    // every hover until the reader had already unfolded that page -- which
    // is the one case they least need the correspondence drawn.
    let via = "";
    let target = cid ? data.nodes.find((n: any) => n.id === cid) : null;
    if (target) via = "cid";
    // The hovered chunk by its BASE id: the cell hands `base|element` for an
    // element inside a chunk, and the streamed node is drawn as `base`.
    // Planted `plantRingIgnoresBase`.
    if (!target && baseCid && baseCid !== cid && !this.plantRingIgnoresBase) { target = data.nodes.find((n: any) => n.id === baseCid) || null; if (target) via = "base"; }
    if (!target && stored) { target = data.nodes.find((n: any) => n.id === stored) || null; if (target) via = "stored"; }
    if (!target && stored && this.hoverAliases.has(stored)) {
      const lead = this.hoverAliases.get(stored);
      target = data.nodes.find((n: any) => n.id === lead) || null;
      if (target) via = "alias";
    }
    // A streamed chunk already folded into a stored one: that one.
    if (!target && cid) {
      const into = this.collapsedTo.get(cid) || this.forceSpecs.get(cid)?.cid;
      if (into) { target = data.nodes.find((n: any) => n.id === into) || null; if (target) via = "collapsed"; }
    }
    if (!target && cid && url) {
      target = data.nodes.find(
        (n: any) => n.level === "page" && n.url === url);
      if (target) via = "page";
    }
    // How the ring was found, for the harness (G-38, run 120: a copy whose
    // lead is on another page rang its page while its streamed node was drawn).
    if (cid) { this.hoverRing = { cid: cid.slice(-60), base: baseCid.slice(-60), stored, via: via || "none",
      streamed_drawn: !!baseCid && data.nodes.some((n: any) => n.id === baseCid), collapsed_to: (this.collapsedTo.get(cid) || this.collapsedTo.get(baseCid) || "") };
    }
    const touchedHover: any[] = [];
    for (const n of data.nodes) {
      const want = !!target && n === target;
      if (!!n.hovered !== want) { n.hovered = want; touchedHover.push(n); }
    }
    if (touchedHover.length) {
      if (!this.plantPerNode && !(window as any).__domvecPlantDigestFlicker && this.batch) {
        const rs = this.graph.nodeRelSize();
        if (this.batch.patch(touchedHover, (nd: any) => this.lookOf(nd, rs, this.drawnMedia)) > 0) this.batchDirty = true;
      } else {
        this.batchDirty = true;
        this.graph.nodeColor(this.graph.nodeColor());
      }
    }
    // Only a CHUNK moves the camera and opens a panel: a page node is the
    // fallback when the hovered chunk is not drawn, and flying to it made the
    // camera alternate between the chunk and its page on every poll
    // (measured 4-6 flights per hover, ending on the page).
    // No drawn node for the hovered chunk, only its page: a STREAMED chunk
    // still shows its own content, at its page's place (PLUGIN_GOAL 125:
    // "view the base-content extracted/detected on the diff tree in just
    // their markdown form") -- not the page, and not a stored ancestor.
    if (target && target.level === "page" && cid && cid.startsWith("f:") && !this.plantNoVirtualPanel
        && this.forcePayloadFor(cid)) {
      target = { id: cid, url, level: "chunk", virtual: true, x: target.x, y: target.y, z: target.z ?? 0 };
    }
    // A grey chunk hovered at an ELEMENT: the panel is that element's (a tile
    // in a container chunk several tiles share), keyed `cid|element` so each
    // tile opens its own, placed where the chunk is drawn.
    // The panel is the hovered ELEMENT's unit, for a grey or a stored chunk:
    // `base|element`, turned into `base|unit` when the panel opens.
    const el = cid && target && target.level !== "page" && target.level !== "path" && !this.plantNoVirtualPanel
      ? this.hoverElementOf(cid) : "";
    // A GREY chunk: the unit's own chunk, found among the page's live chunks
    // (the sensor's hovered chunk may not hold the tile at all).
    const focusTarget = target;
    const gu = cid && cid.startsWith("f:") && target && (target.force || target.virtual) && !this.plantNoVirtualPanel
      ? this.greyUnitFor(cid) : null;
    if (gu) {
      target = { id: `${gu.id}|${gu.at}`, url, level: "chunk", virtual: true, base: focusTarget, x: target.x, y: target.y, z: target.z ?? 0 };
    } else if (el && !String(target.id).includes("|")) {
      target = { id: `${target.id}|${el}`, url, level: "chunk", virtual: true, base: target, hoverCid: cid, x: target.x, y: target.y, z: target.z ?? 0 };
    }
    const isChunk = !!target && target.level !== "page" && target.level !== "path";
    if (cid && url) { this.hoverAskAt = performance.now(); this.hoverAskUrl = url; }
    if (!cid || isChunk) {
      if (!cid || this.panelsOn === "flyto" || (this as any).plantFlyInRightClick) {
        if (cid && this.panelsOn === "flyto") this.ensureFlytoReady();
        this.focusOn(cid ? (focusTarget || target) : null);
      }
      this.hoverPanel(cid ? target : null);
    } else {
      // Off every drawn chunk (the page node is only the fallback): the
      // hover panel closes -- it stayed open until the pointer left the page
      // (2026-10-06: "Billboards are slow to close when not hovered").
      this.hoverPanel(null);
    }
    // A streaming node is its own translucent mesh: ring it by its material.
    for (const n of data.nodes) {
      const obj: any = n.force ? (n as any).__threeObj : null;
      if (obj && obj.__streaming) {
        // Materials are shared: the ring swaps in its own, never recolours one.
        if (n.hovered) {
          if (!GraphView.ringMat) GraphView.ringMat = new THREE.MeshLambertMaterial({ color: new THREE.Color("#ffffff"),
            transparent: true, opacity: 0.9, depthWrite: false });
          obj.material = GraphView.ringMat;
        } else {
          obj.material = GraphView.streamMats.get(n.color || "#9aa0a6") || obj.material;
        }
      }
    }
  }

  /** The dwell before a hover opens its panel: long enough that sweeping the
   *  pointer across a page does not open one per chunk passed, short enough to
   *  read as immediate (2026-10-11, item 91: hover-to-panel was 209 ms at the
   *  stored stage, 150 of them this dwell). Was 150. */
  hoverDwellMs = 60;
  /** How long the first paint waits for the page form before drawing the markdown (was 80). */
  pageFormWaitMs = 30;
  private hoverSeq = 0;
  /** When the last hover reached the 3D view, and on which page (item 91). */
  private hoverAskAt = 0;
  private hoverAskUrl = "";
  private hoverBbTimer = 0;
  private hoverBbPending = "";
  /** The billboard a hover opened (closed when the hover moves on or ends). */
  private hoverBb = "";

  /**
   * A hovered CHUNK opens its panel in 3D, after the same dwell as the
   * camera; the panel a hover opened closes when the hover moves on or stops
   * -- unless the reader pinned it (dragged it, or the browser holds it).
   */
  /**
   * Panels opened by hovering in the browser PERSIST after the hover ends and
   * close themselves a minute after their chunk was last hovered (2026-10-10:
   * "showing hovered panels in the 3D gui when hovered on the 2D browser
   * should persist, but disappear after a minute maybe" -- replacing
   * 2026-10-06's "closes them when the hovering stops"). Hovering it again
   * renews the minute; at most `hoverPanelCap` stay open, oldest first out.
   */
  hoverPanelTtlMs = 60000;
  /** ONE: only the most recently hovered panel persists (2026-10-10: "I should
   *  only see a single most recently hovered and flown to panel persist its
   *  billboard rendering, not multiple"). */
  hoverPanelCap = 1;
  /** Planted: the old close-on-hover-end behaviour. */
  plantCloseOnLeave = false;
  hoverStats: { empty_skipped: number; units?: number; stale_stored?: number; moved_on?: number; foreign_lead?: number; lead_page_unknown?: number; own_copy_drawn?: number; tones?: number; lastHz?: number } = { empty_skipped: 0 };
  private hoverSweep = 0;

  private expireHoverPanels(): void {
    const now = performance.now();
    const open = [...this.billboards.entries()].filter(([, e]: [string, any]) => e.fromHover && !e.pinned && !e.fromBrowser);
    for (const [id, e] of open as [string, any][]) {
      if (id === this.hoverBb) continue;
      if (now - (e.hoverAt ?? e.openedAt ?? now) > this.hoverPanelTtlMs) {
        this.closeBillboard(id);
        this.expiredAt.set(id, Date.now());
        this.panelTimes.close.push(now - (e.hoverAt ?? now));
        if (this.panelTimes.close.length > 200) this.panelTimes.close.shift();
      }
    }
    const left = [...this.billboards.entries()].filter(([, e]: [string, any]) => e.fromHover && !e.pinned && !e.fromBrowser)
      .sort((a: any, b: any) => (a[1].hoverAt ?? 0) - (b[1].hoverAt ?? 0));
    while (left.length > this.hoverPanelCap) {
      const [id] = left.shift() as [string, any];
      if (id !== this.hoverBb) this.closeBillboard(id);
    }
    if (!this.hoverSweep && left.length) this.hoverSweep = window.setInterval(() => {
      if (this.closed) { GraphView.closedTick(); return; }
      this.expireHoverPanels();
      if (![...this.billboards.values()].some((e: any) => e.fromHover)) { window.clearInterval(this.hoverSweep); this.hoverSweep = 0; }
    }, 1000);
  }

  /** G-196: billboards open on a fly-to ("flyto", the default) or only on a right-click. */
  panelsOn: "flyto" | "rightclick" = chosen().rightclick ? "rightclick" : "flyto";
  switches: { key: keyof Switches; b: HTMLElement; off: string; on: string; get: () => boolean; set: (to: boolean) => void }[] = [];
  /** The bar's words, from what stands: whoever changed it. */
  showSwitches(): void { for (const s of this.switches) s.b.setText(s.get() ? s.on : s.off); }
  /** The switches as the reader left them: called when a check or a test workspace ends. */
  readersSwitches(): void {
    for (const s of this.switches) if (s.get() !== chosen()[s.key]) s.set(chosen()[s.key]);
    this.showSwitches();
  }
  panelModeStats = { hover_skipped: 0, right_opened: 0, strip_flown: 0, strip_right: 0 };
  /** A right-click over the browser on a hovered chunk (G-215): in
   *  right-click mode its panel opens, as a hover's would in fly-to mode. */
  rightPanel(cid: string, url: string, stored: string): void {
    if (this.panelsOn !== "rightclick" || !this.graph) return;
    const nodes = this.graph.graphData().nodes;
    const target = (stored && nodes.find((n: any) => String(n.id) === stored))
      || nodes.find((n: any) => String(n.id) === cid);
    if (!target) return;
    this.panelModeStats.right_opened++;
    void this.openBillboard(target, false, true);
  }
  /** Ensure `panels: fly-to` has active first-person ego flight ready (`G-445` post-search/map hardening). */
  private ensureFlytoReady(): void {
    if (this.panelsOn !== "flyto" || !this.agent || this.plantNo3DHoverFly || (this as any).plantKeepMapOnFlyto) return;
    if (this.agent.mode === "map") {
      this.agent.setMode("ego");
      this.zoomState = { zoomedFor: "", zoomedAt: -1e9 };
    }
    if (this.agent.view === "third") this.agent.setView("first");
    if (this.agent.paused) this.agent.paused = false;
    if (!(this.agent.throttle > 0)) this.agent.setThrottle(0.25);
  }

  setPanelsOn(mode: "flyto" | "rightclick"): void {
    this.panelsOn = mode;
    // G-445 (PLUGIN_GOAL 200 a, 201 h): `panels: fly-to` ensures ego flight mode is
    // active so hovered browser panels and 3D nodes actually fly into focus.
    if (mode === "flyto") {
      this.zoomState = { zoomedFor: "", zoomedAt: -1e9 };
      this.ensureFlytoReady();
    }
    this.showSwitches();
  }

  /** The hover region glows (2026-12-11): a point light at the hovered node, in its
   *  colour, so the materials around it catch its light. Planted `__domvecPlantNoHoverLight`. */
  hoverLight: any = null;
  hoverLightStats = { lit: 0, off: 0 };
  private lightHover(target: any): void {
    const g: any = this.graph;
    if (!g || (window as any).__domvecPlantNoHoverLight) return;
    if (!this.hoverLight) { this.hoverLight = new THREE.PointLight(0xffffff, 0, 0, 1.6); g.scene().add(this.hoverLight); }
    if (!target || target.x == null) { this.hoverLight.intensity = 0; this.hoverLightStats.off++; return; }
    this.hoverLight.color = new THREE.Color(target.color || "#ffffff");
    this.hoverLight.position.set(target.x, target.y || 0, target.z || 0);
    this.hoverLight.distance = 18 * STREAM.RADIUS; this.hoverLight.intensity = 6;
    this.hoverLightStats.lit++;
  }
  private hoverPanel(target: any, dwell = this.hoverDwellMs): void {
    this.lightHover(target);
    if (this.plantNoFocus) return;
    if (this.panelsOn === "rightclick") { this.panelModeStats.hover_skipped++; return; }
    const isChunk = !!target && target.level !== "page" && target.level !== "path";
    const close = () => {
      const e: any = this.hoverBb ? this.billboards.get(this.hoverBb) : null;
      if (e && e.fromHover && !e.pinned && !e.fromBrowser) {
        if (this.plantCloseOnLeave) this.closeBillboard(this.hoverBb);
        else e.hoverAt = performance.now();          // its minute starts now
      }
      this.hoverBb = "";
      if (!this.plantCloseOnLeave) this.expireHoverPanels();
    };
    if (!isChunk) {
      if (!this.plantHoverBillboard && !this.atlasHover) this.leavePreview();   // an atlas cell owns the preview
      // One left before its panel came opens none; a search's answer is not a hover, and still comes.
      if (this.hoverBbPending && this.hoverBbPending !== "-" && this.hoverBbPending !== this.flightOpened) { window.clearTimeout(this.hoverBbTimer); this.hoverBbPending = ""; }
      if (this.hoverBbPending || !this.hoverBb) return;
      window.clearTimeout(this.hoverBbTimer);
      this.hoverBbPending = "-";
      this.hoverBbTimer = window.setTimeout(() => { this.hoverBbPending = ""; close(); }, 250);
      return;
    }
    // The open chunk asserted again CANCELS a pending close: without this a
    // momentary off-chunk hover closed the panel and the next ask reopened
    // it -- open, close, open (2026-10-06: "flickering on the billboards").
    if (this.hoverBb === target.id) {
      if (this.hoverBbPending === "-") { window.clearTimeout(this.hoverBbTimer); this.hoverBbPending = ""; }
      return;
    }
    if (this.hoverBbPending === target.id) return;
    window.clearTimeout(this.previewLeaveTimer);
    window.clearTimeout(this.hoverBbTimer);
    this.hoverBbPending = target.id;
    // Fetched NOW, during the dwell, so the panel draws from the cache.
    void this.chunkLook(String(target.id));
    this.hoverBbTimer = window.setTimeout(async () => {
      // In a frame that takes long the time runs out while the pointer is on its way: its moves come before the next frame, and
      // one of them asks for something else (334: three previews in 0.4 s under a pointer that crossed the world). Planted `__domvecPlantSlowFrameRests`.
      const mine = this.hoverBbTimer;
      if (!(window as any).__domvecPlantSlowFrameRests) { await new Promise((r) => requestAnimationFrame(r)); if (this.hoverBbTimer !== mine || this.hoverBbPending !== target.id) return; }
      this.hoverBbPending = "";
      // `base|element` -> `base|unit`: the element's tile within the chunk.
      // A move inside one tile lands on the same unit and renews its panel.
      if (String(target.id).includes("|")) {
        const bar = String(target.id).indexOf("|");
        const base = String(target.id).slice(0, bar), el = String(target.id).slice(bar + 1);
        const bp: any = await this.chunkPayload(base);
        const u = bp && bp.lines ? unitOf(bp.lines, el) : null;
        let id = u ? `${base}|${u.at}` : base;
        // A STORED chunk is a recording of what each address held when it was
        // captured; a virtual list (archive.org's tiles) reuses addresses for
        // other items, so the record can name a different tile than the page
        // draws now -- every tile opened its slot's former occupant
        // (2026-10-17, PLUGIN_GOAL 149). When the page's live tree holds
        // the unit and its lines are not all in the stored unit, the live
        // unit is the truth. Planted: `plantTrustStored`.
        if (!base.startsWith("f:") && target.hoverCid && !this.plantTrustStored) {
          const gu = this.greyUnitFor(target.hoverCid);
          if (gu) {
            const live: any = await this.chunkPayload(`${gu.id}|${gu.at}`);
            const have = new Set((u ? u.lines : []).map((l: any) => String(l.text || "").trim()));
            const fresh = (live && live.lines ? live.lines : []).map((l: any) => String(l.text || "").trim()).filter(Boolean);
            if (fresh.length && fresh.some((t: string) => !have.has(t))) {
              id = `${gu.id}|${gu.at}`;
              this.hoverStats.stale_stored = (this.hoverStats.stale_stored || 0) + 1;
            }
          }
        }
        if (id !== target.id) {
          const existingBase = !id.includes("|")
            ? ((target.base && !target.base.virtual && String(target.base.id) === id ? target.base : null)
               || ((this.graph?.graphData() as any)?.nodes || []).find((n: any) => String(n.id) === id))
            : null;
          target = existingBase || { ...target, id, virtual: id.includes("|") || id.startsWith("f:") };
        }
        if (u) this.hoverStats.units = (this.hoverStats.units || 0) + 1;
      }
      close();
      const had: any = this.billboards.get(target.id);
      // Already open (an earlier hover's panel, still within its minute):
      // renewed, not reopened.
      if (had) { this.hoverBb = target.id; had.hoverAt = performance.now(); this.expireHoverPanels(); return; }
      // Nothing to show -- no stored lines and no page form: a hover opens
      // no panel ("(no lines stored for this chunk)", 2026-10-10).
      const pay: any = await this.chunkLook(String(target.id));
      if (!(pay && pay.lines && pay.lines.length) && !getSnapshot(target.id)) { this.hoverStats.empty_skipped++; return; }
      if (this.hoverBbPending) { this.hoverStats.moved_on = (this.hoverStats.moved_on || 0) + 1; return; }   // the pointer moved on meanwhile
      // Under the atlas the only sound is a cell's own recording (285): the UMAP pad stays silent. Planted `__domvecPlantPadUnderAtlas`.
      if (!this.atlasOn || (window as any).__domvecPlantPadUnderAtlas) { const t = padTo(target.hsv); if (t) { this.hoverStats.tones = (this.hoverStats.tones || 0) + 1; this.hoverStats.lastHz = t.root; } }   // 268, 274: the pad glides to this node's chord
      if (!this.plantHoverBillboard) { await this.previewNode(target); return; }
      this.hoverBb = target.id;
      await this.openBillboard(target, false, true);
      const e: any = this.billboards.get(target.id);
      if (e) e.hoverAt = performance.now();
      this.expireHoverPanels();
    }, dwell);
  }

  /**
   * **Unit nodes** (G-251, 2026-10-18: "hovering over sub-components of the
   * same overall chunk only renders those components in the same node ...
   * each panel comes from the same node"). A hovered unit -- a tile, a track
   * row, a list -- is a node of its own, grey (no vector yet: it is drawn
   * from the sensor's tree before anything is embedded, PLUGIN_GOAL 48/125),
   * one level BELOW its chunk: hung from the chunk's node, or from the
   * page's when the chunk is not drawn. Units of one chunk sit on a shell
   * around it, so their panels leave from distinct places. Kept through
   * redraws (they are not in `forceSpecs`, whose drain owns streamed
   * chunks); the oldest beyond `unitNodeCap` go, never one with a panel
   * open. Planted `plantSharedAnchor`: the panel hangs from a copy of the
   * chunk's position, as before.
   */
  plantSharedAnchor = false;
  unitNodeCap = 96;
  unitStats = { made: 0, reused: 0, dropped: 0, unplaced: 0 };
  private unitNodes = new Map<string, { base: string; url: string; at: number }>();
  private unitParent(base: string, url: string, byId: Map<string, any>): any {
    if (base && byId.has(base)) return byId.get(base);
    const into = base ? (this.collapsedTo.get(base) || this.forceSpecs.get(base)?.cid) : undefined;
    if (into && byId.has(into)) return byId.get(into);
    const key = String(url || "").split("#")[0];
    return [...byId.values()].find((n: any) => n.level === "page" && !n.force && String(n.url || "").split("#")[0] === key)
      || [...byId.values()].find((n: any) => n.level === "page" && String(n.url || "").split("#")[0] === key) || null;
  }
  plantUnitAtOrigin = false;
  ensureUnitNode(v: any): any {
    if (!this.graph || !v || !v.id) return v;
    const id = String(v.id);
    const data: any = this.graph.graphData();
    const byId = new Map<string, any>(data.nodes.map((n: any) => [String(n.id), n]));
    const had = byId.get(id);
    if (had) {
      const r = this.unitNodes.get(id);
      if (r) r.at = performance.now();
      this.unitStats.reused++;
      return had;
    }
    const bar = id.indexOf("|");
    const base = v.parentId ? String(v.parentId) : bar > 0 ? id.slice(0, bar) : (v.base && v.base.id ? String(v.base.id) : "");
    const p = this.unitParent(base === id ? "" : base, v.url, byId);
    const pid = p ? String(p.id) : "";
    // No placed parent and no position of its own: it waits. It was made at the
    // ORIGIN (v.x ?? 0), pinned there, and every link to it drew from the craft's
    // spot out to the map (2026-12-11: "the broken links are attached to the
    // *craft*"). Planted `plantUnitAtOrigin`.
    if (!(p && Number.isFinite(p.x)) && !Number.isFinite(v.x) && !this.plantUnitAtOrigin) { this.unitStats.unplaced++; return v; }
    const k = this.childCount.get(pid || id) || 0;
    this.childCount.set(pid || id, k + 1);
    // The next direction of a Fibonacci sphere about the parent, as a
    // streamed chunk is placed about its trie parent.
    const zz = 1 - 2 * ((k % 24) + 0.5) / 24, rr = Math.sqrt(Math.max(0, 1 - zz * zz));
    const th = k * Math.PI * (3 - Math.sqrt(5));
    const R = STREAM.BASE * (p && p.level === "page" ? 1 : 0.7);
    const cx = p && Number.isFinite(p.x) ? p.x : (v.x ?? 0), cy = p && Number.isFinite(p.y) ? p.y : (v.y ?? 0);
    const cz = p && Number.isFinite(p.z) ? p.z : (v.z ?? 0);
    // A unit of a chunk the projector placed is a part of THAT chunk and
    // takes its colour; only a unit of a grey (streamed) chunk is grey.
    const color = v.color ? v.color : p && !p.force && p.level !== "page" && p.color ? p.color : "#9aa0a6";
    const ux = cx + rr * Math.cos(th) * R, uy = cy + rr * Math.sin(th) * R, uz = cz + zz * R;
    const pinUnit = this.umapAuthority() && !this.plantReheatAlways;
    const n: any = { id, level: "chunk", name: v.name || id, url: v.url, members: 1, tokens: 0,
                     force: true, unit: true, val: v.kgEntity ? 0.45 : 0.6, color, fileRef: v.fileRef, kgEntity: v.kgEntity,
                     x: ux, y: uy, z: uz,
                     ...(pinUnit ? { fx: ux, fy: uy, fz: uz } : {}) };
    const nodes = data.nodes.slice();
    const links = data.links.slice();
    nodes.push(n);
    if (pid) links.push({ source: pid, target: id, force: true, unit: true });
    this.unitNodes.set(id, { base, url: String(v.url || ""), at: performance.now() });
    this.unitStats.made++;
    // The oldest units beyond the cap go -- never one a panel holds.
    if (this.unitNodes.size > this.unitNodeCap) {
      const old = [...this.unitNodes.entries()].filter(([u]) => !this.billboards.has(u) && u !== id && !u.startsWith("file:") && !u.startsWith("kg:"))
        .sort((a, b) => a[1].at - b[1].at).slice(0, this.unitNodes.size - this.unitNodeCap).map(([u]) => u);
      const drop = new Set(old);
      for (const u of old) this.unitNodes.delete(u);
      this.unitStats.dropped += old.length;
      const end = (x: any) => String(typeof x === "object" && x ? x.id : x);
      const keepN = nodes.filter((m: any) => !drop.has(String(m.id)));
      const keepL = links.filter((l: any) => !drop.has(end(l.source)) && !drop.has(end(l.target)));
      this.graph.graphData({ nodes: keepN, links: keepL });
    } else {
      this.graph.graphData({ nodes, links });
    }
    if (!pinUnit) {
      if (this.layoutMode === "projector") this.treeSpring();
      this.graph.d3ReheatSimulation?.();
    }
    this.batchDirty = true;
    return n;
  }
  /** The unit nodes put back after a redraw that rebuilt the force picture. */
  private keepUnits(nodes: any[], links: any[], byId: Map<string, any>): void {
    if (!this.unitNodes.size) return;
    const was: any[] = this.graph ? (this.graph.graphData() as any).nodes : [];
    const prior = new Map<string, any>(was.filter((n: any) => n.unit).map((n: any) => [String(n.id), n]));
    for (const [id, r] of this.unitNodes) {
      let n = byId.get(id);
      if (!n) {
        n = prior.get(id);
        if (!n) continue;                       // dropped by a fold: made again when hovered
        nodes.push(n);
        byId.set(id, n);
      }
      const p = this.unitParent(r.base, r.url, byId);
      if (p && String(p.id) !== id) links.push({ source: String(p.id), target: id, force: true, unit: true });
    }
  }

  /** Planted (item 91): payloads held 10 s and never prefetched, as before. */
  plantShortPayloadCache = false;
  prefetchStats = { pages: 0, asked: 0, done: 0 };
  private prefetching = new Set<string>();
  /** Every drawn chunk of a page, its payload fetched ahead: 400 at most, 4 at a time. */
  private prefetchPayloads(url: string): void {
    if (this.plantShortPayloadCache || !this.graph || this.prefetching.has(url)) return;
    this.prefetching.add(url);
    this.prefetchStats.pages++;
    const cids = ((this.graph.graphData() as any).nodes as any[])
      .filter((n) => n.url === url && !n.force && n.level !== "page" && !String(n.id).startsWith("path:"))
      .map((n) => String(n.id)).filter((c) => !this.payloadCache.has(c)).slice(0, 400);
    let next = 0;
    const worker = async () => {
      while (next < cids.length) {
        const c = cids[next++];
        this.prefetchStats.asked++;
        await this.chunkPayload(c).catch(() => null);
        this.prefetchStats.done++;
      }
    };
    void Promise.all([worker(), worker(), worker(), worker()]).finally(() => {
      // Again on the next landing: a page's chunks change as it streams.
      window.setTimeout(() => this.prefetching.delete(url), 5000);
    });
  }

  /** Open/close timings of hover panels, for the harness (`app_anomalies`). */
  panelTimes = { first_paint: [] as number[], page_paint: [] as number[], close: [] as number[] };
  private payloadCache = new Map<string, { at: number; p: Promise<any> }>();
  /** A chunk's payload, shared by the hover prefetch and the panel (10 s). */
  /** Is a node with this id drawn? */
  hasNode(id: string): boolean {
    return !!this.graph && this.graph.graphData().nodes.some((n: any) => String(n.id) === id);
  }
  /** The chunk holding a hovered grey element's unit, and the unit. */
  /** Tier 1's corpus-wide match count for the query it answered. */
  private tierMatching: { q: string; n: number | null } | null = null;
  greyUnitFor: (cid: string) => { id: string; at: string } | null = () => null;
  /** Planted: a stored chunk's unit is shown even where the live page draws other content there. */
  plantTrustStored = false;
  /** Planted: the speck clamp pulls in a kept-zoom flight too (the reader's zoom-out lost). */
  plantClampKeptZoom = false;
  /** Planted: a strip hover opens its panel in right-click mode too. */
  plantStripIgnoresToggle = false;
  /** Planted: a hover preview takes the pointer (and blocks the nodes beneath). */
  plantPreviewBlocks = false;
  /** A strip result's panel target: its chunk node, or -- standing in its
   *  page (url view) -- the CHUNK's panel at the page's place. */
  private stripTarget(h: { cid: string; url: string }, n: any): any {
    return n.level !== "page" && n.level !== "path" ? n
      : { id: h.cid, url: h.url, level: "chunk", virtual: true, x: n.x, y: n.y, z: n.z ?? 0 };
  }
  /** The hovered element for a grey chunk (the browser's pipebox). */
  hoverElementOf: (cid: string) => string = () => "";
  /** Planted: a hovered undrawn grey chunk opens no panel (its page stands for it). */
  plantNoVirtualPanel = false;
  /** A grey node's provisional payload, from the browser's drain (G-198). */
  forcePayloadFor: (id: string) => any = () => null;
  chunkPayload(cid: string): Promise<any> {
    // `base|unit`: the base chunk's lines under that unit (a tile's).
    const bar = String(cid).indexOf("|");
    if (bar > 0) {
      const base = String(cid).slice(0, bar), at = String(cid).slice(bar + 1);
      return this.chunkPayload(base).then((p: any) => {
        if (!p || !p.lines) return p;
        const pick = p.lines.filter((l: any) => inUnit(lineAddr(l), at));
        return pick.length ? { ...p, cid, lines: pick } : p;
      });
    }
    // A grey node: its streamed markdown, now -- never cached, it is still
    // being rewritten (PLUGIN_GOAL 125).
    if (String(cid).startsWith("f:")) return Promise.resolve(this.forcePayloadFor(cid));
    const now = performance.now();
    const hit = this.payloadCache.get(cid);
    // Held for a minute, not ten seconds: a chunk the stream rewrites is
    // dropped from here the moment it is reported (`refreshBillboards`), so
    // the age limit only guards against a change nothing reported.
    if (hit && now - hit.at < (this.plantShortPayloadCache ? 10000 : 60000)) return hit.p;
    const p = this.sidecar.chunk(cid).catch(() => null);
    this.payloadCache.set(cid, { at: now, p });
    const cap = ((this.graph?.graphData?.()?.nodes?.length || 0) > 5000 && !this.plantBloatedChunkCache) ? 64 : 160;
    while (this.payloadCache.size > cap) this.payloadCache.delete(this.payloadCache.keys().next().value as string);
    return p;
  }

  /** A chunk only to be looked at: the held one, else the store's lines without the page's controls (326). */
  chunkLook(cid: string): Promise<any> {
    if (/^f:|\|/.test(cid)) return this.chunkPayload(cid);
    const now = performance.now(), held = this.payloadCache.get(cid), had = this.looks.get(cid);
    if (held && now - held.at < 60000) return held.p;
    if (had && now - had.at < 10000) return had.p;
    const p = this.sidecar.chunk(cid, true).catch(() => null);
    this.looks.set(cid, { at: now, p });
    while (this.looks.size > 32) this.looks.delete(this.looks.keys().next().value as string);
    return p;
  }
  private looks = new Map<string, { at: number; p: Promise<any> }>();

  /** Planted by the focus check: hover rings only, the camera stays. */
  plantNoFocus = false;
  focusStats = { asked: 0, flown: 0, followed: 0, released: 0, last: "", zoomed: 0, kept_zoom: 0, last_d: 0, clamped: 0, agent: 0, atlas_held: 0 };
  /** A flight never ends with its target smaller than this radius on screen (px). */
  minTargetPx = 6;
  /** Planted: the reader's zoom kept whatever the target's size (the speck flights). */
  plantSpeckFlights = false;
  /** The navigation the camera last zoomed for, and when (performance.now). */
  private zoomState = { zoomedFor: "", zoomedAt: -1e9 };
  /** Planted: every flight re-zooms (the old behaviour), and tracking copies every jitter. */
  plantAlwaysZoom = false;
  /** Planted (G-124, 2026-11-15): the agent flies without the zoom decision, as before. */
  plantAgentIgnoresZoom = false;
  plantNoSmooth = false;
  private focusTimer = 0;
  private focusPending: any = null;
  /** What the hover currently asks for, so a deferred flight can tell it is still wanted. */
  private focusWant: any = null;
  private focusFrame = 0;
  private focusNode: any = null;
  private focusLast: number[] | null = null;
  private focusHooked = false;

  /**
   * The camera goes to the chunk the reader hovers in the browser, and stays
   * on it while the forces move it (2026-10-06: "hovering overlays should
   * zoom-focus the camera in the 3D editor on the specific chunk, no matter
   * placement in the diff, with focus persisting on force-directed
   * updates"). After a 200 ms dwell on one chunk -- a pointer sweeping the
   * page must not throw the camera about -- it flies there (400 ms), then
   * follows the node frame by frame by the node's own displacement. The
   * reader's own camera gesture releases it.
   */
  private focusOn(target: any): void {
    if (this.plantNoFocus || !this.graph || target?.orb) return;
    // Under the atlas the graph is hidden: a flight to a browsed page carried the view off the
    // atlas ("empty atlas", user 2026-12-13). Planted `__domvecPlantFlyUnderAtlas`.
    if (this.atlasOn && target && !(window as any).__domvecPlantFlyUnderAtlas) { this.focusStats.atlas_held++; return; }
    this.focusWant = target || null;
    if (!target) { window.clearTimeout(this.focusTimer); this.focusPending = null; return; }
    // The SAME target asked again (every pushed and every polled hover asks)
    // leaves its dwell alone: resetting it on each ask meant it never ran --
    // measured 23 asks, 0 flights (2026-10-06).
    // By ID, not by object: a hovered browser ELEMENT is a fresh virtual
    // target on every poll (`base|element`), so an identity test restarted
    // the dwell on each poll and the flight never came -- 1,428 asks, 644
    // flights (2026-10-30, item 48: "ego motion is desynched from hovered
    // browser UI panels"). And the node flown to last is flown to AGAIN once
    // its flight is over (item 47, "aims don't update"): only a flight still
    // under way, or a dwell already waiting, swallows a repeat.
    const same = (a: any) => !!a && (a === target || (!this.plantIdentityDwell && a.id === target.id));
    if (same(this.focusPending)) return;
    if (same(this.focusNode) && (this.agent.target ? same(this.agent.target) : this.focusFrame || this.plantIdentityDwell)) return;
    window.clearTimeout(this.focusTimer);
    this.focusPending = target;
    this.focusStats.asked++;
    this.focusTimer = window.setTimeout(() => requestAnimationFrame(() => { if (this.focusPending !== target) return; this.focusPending = null; this.flyTo(target); }), 200);      // (a frame: as for the preview)
  }

  private flyTo(n: any, waited = 0): void {
    const g: any = this.graph;
    if (!g || !n) return;
    const drawn = g.graphData().nodes as any[];
    if (n.virtual && n.base?.id) {
      const liveBase = drawn.find((x) => String(x.id) === String(n.base.id));
      if (liveBase && Number.isFinite(liveBase.x)) {
        n.base = liveBase; n.x = liveBase.x; n.y = liveBase.y; n.z = liveBase.z ?? 0;
      }
    } else if (n.id !== undefined && !drawn.includes(n)) {
      const live = drawn.find((x) => String(x.id) === String(n.id));
      if (live) n = live;
    }
    // A node just placed from the store has no position until the forces
    // tick it, and the hover that asked for it has already stopped asking:
    // returning here left the camera where it was, with the panel open
    // (G-113 on the working store, 2026-10-07: panel yes, flights 0). Wait
    // for the position for as long as this node is still what is hovered.
    if (!Number.isFinite(n.x)) {
      if (waited < 3000 && this.focusWant === n && !this.plantNoFocus) {
        this.focusTimer = window.setTimeout(() => this.flyTo(n, waited + 100), 100);
      }
      return;
    }
    if (!this.focusHooked) {
      const c: any = g.controls();
      if (c && c.addEventListener) {
        c.addEventListener("start", () => {
          // The agent is released by the canvas's own pointerdown (a drag),
          // not here: TrackballControls also starts on the wheel, and a
          // zoom-out mid-flight must not end the flight (item 46).
          if (!this.focusNode) return;
          this.focusNode = null; this.focusStats.released++;
        });
        this.focusHooked = true;
      }
    }
    const cam = g.camera().position;
    const r = drawnRadius(n, g.nodeRelSize(), this.media());
    // ZOOM on a new navigation only; after that the reader's own zoom is kept
    // and the camera just re-aims (2026-10-10: "fly-to-node should zoom
    // initially, but preserve user zoom while still tracking during
    // fly-throughs"; "some kind of debounce on ... re-setting the zoom action
    // for 'new navigations'"). A navigation is the browser cell's page; two
    // within 1.5 s zoom once.
    const bv: any = ((window as any).__domvecActiveBrowser?.() ?? this.app.workspace.getLeavesOfType("domvec-browser-view")[0]?.view);
    const nav = String((bv && bv.session) || n.url || "");
    const ctl: any = g.controls();
    const tgt = ctl && ctl.target ? ctl.target : null;
    const userD = tgt ? Math.hypot(cam.x - tgt.x, cam.y - tgt.y, cam.z - tgt.z) : NaN;
    const decided = zoomFor(this.zoomState, nav, performance.now(), userD, Math.max(45, 10 * r),
                            { always: this.plantAlwaysZoom });
    let D = decided.distance;
    if (decided.zoom) this.focusStats.zoomed++; else this.focusStats.kept_zoom++;
    // The reader's zoom is kept -- but never so far out that the target is a
    // speck: a flight landed on a chunk a pixel or two wide, its links running
    // off-screen, and read as "an empty nodes problem" (2026-10-10). The
    // target keeps at least `minTargetPx` of radius on screen.
    const camObj: any = g.camera();
    const fov = ((camObj && camObj.fov) || 50) * Math.PI / 180;
    const H = (g.renderer && g.renderer().domElement && g.renderer().domElement.clientHeight) || 800;
    const Dvisible = r * (H / 2) / (this.minTargetPx * Math.tan(fov / 2));
    // ...on a flight that ZOOMS only. Applied to every flight, it pulled the
    // camera in on each hover the search scroll made onto a small result, and
    // the reader's zoom-out was lost (2026-10-17, PLUGIN_GOAL 158: "zooming
    // out while scanning doesn't persist over later node hovers"). A kept
    // zoom is the reader's. Planted `plantClampKeptZoom`: as before.
    if (!this.plantSpeckFlights && (decided.zoom || this.plantClampKeptZoom)
        && Number.isFinite(Dvisible) && Dvisible > 0 && D > Dvisible) {
      D = Dvisible; this.focusStats.clamped++;
    }
    let dx = cam.x - n.x, dy = cam.y - n.y, dz = cam.z - (n.z || 0);
    const len = Math.hypot(dx, dy, dz) || 1;
    dx /= len; dy /= len; dz /= len;
    const to = { x: n.x + dx * D, y: n.y + dy * D, z: (n.z || 0) + dz * D };
    // The user agent flies it (PLUGIN_GOAL 2026-10-29): slowly, to a hard
    // floor, in ego view; not at all in map view. Planted
    // `agent.plantFastFlight`: the 0.4 s tween below.
    // The zoom decision goes WITH the flight: the agent was handed the node
    // alone, so a navigation's first flight never zoomed in and the decision
    // was counted but never flown (G-124 run 100: planted plantAlwaysZoom,
    // 2 zooms decided, the distance unchanged). Planted `plantAgentIgnoresZoom`.
    if (this.agent.fly(n, decided.zoom && !this.plantAgentIgnoresZoom)) {
      this.focusStats.flown++;
      this.focusStats.agent = (this.focusStats.agent || 0) + 1;
      // Which node, on this path too: only the tween's path named it, so a
      // flight the agent flew read as a flight to nowhere (G-113's flew_to "").
      this.focusStats.last = String(n.id).slice(0, 60);
      this.focusNode = n;
      this.focusLast = [n.x, n.y, n.z || 0];
      return;
    }
    g.cameraPosition(to, { x: n.x, y: n.y, z: n.z || 0 }, 400);
    this.focusStats.flown++;
    this.focusStats.last_d = Math.round(D * 10) / 10;
    this.focusStats.last = String(n.id).slice(0, 60);
    this.focusNode = null;
    window.setTimeout(() => {
      this.focusNode = n;
      this.focusLast = [n.x, n.y, n.z || 0];
      if (!this.focusFrame) this.followFocus();
    }, 420);
  }

  private followFocus(): void {
    const step = () => {
      const g: any = this.graph, n = this.focusNode;
      if (!g || !n || !this.focusLast) { this.focusFrame = 0; return; }
      const ids = g.graphData().nodes;
      if (!ids.includes(n)) { this.focusNode = null; this.focusFrame = 0; return; }
      const [lx, ly, lz] = this.focusLast;
      // Debounced: a dead-band ignores the collider's sub-0.05 wobble, and
      // the camera closes a quarter of the gap a frame -- it glides after the
      // node instead of copying every jitter (2026-10-10: "some kind of
      // debounce on continuous tracking"). The reader's distance is kept: the
      // camera and its target move by the same step.
      const ex = n.x - lx, ey = n.y - ly, ez = (n.z || 0) - lz;
      if (Math.abs(ex) + Math.abs(ey) + Math.abs(ez) > (this.plantNoSmooth ? 1e-3 : 0.05)) {
        const k = this.plantNoSmooth ? 1 : 0.25;
        const ddx = ex * k, ddy = ey * k, ddz = ez * k;
        const cam = g.camera().position;
        const to = [lx + ddx, ly + ddy, lz + ddz];
        g.cameraPosition({ x: cam.x + ddx, y: cam.y + ddy, z: cam.z + ddz }, { x: to[0], y: to[1], z: to[2] }, 0);
        this.focusLast = to;
        this.focusStats.followed++;
      }
      this.focusFrame = window.requestAnimationFrame(step);
    };
    this.focusFrame = window.requestAnimationFrame(step);
  }

  /**
   * Open a chunk's panel as a billboard IN the projector (`G-57`).
   *
   * The panel is already generated and already in the store; what changes is
   * where it opens. Taking over an Obsidian pane put the thing a reader
   * clicked on the far side of the workspace from the picture they clicked
   * it in, and made the two representations compete for the same screen.
   *
   * **Anchored, then pinned.** It follows its node while the camera moves --
   * that is what makes it a billboard rather than a dialog -- until the
   * reader drags it, after which it stays where they put it. Dragging is how
   * a reader says "keep this where I can see it", and a panel that snapped
   * back would be arguing with them.
   */
  /** 231: when the expiry sweep last closed each hover panel. */
  expiredAt = new Map<string, number>();
  flickerStats = { held_back: 0 };
  async openBillboard(node: any, fromBrowser = false, fromHover = false): Promise<void> {
    if (!node || !node.id || !this.graph) return;
    // No reopen loop (PLUGIN_GOAL 231: "the clipboard also keeps flickering
    // open and closed"): a hover panel the sweep closed stays closed for 4 s
    // unless the READER has moved since (the agent's fly-to re-hovered it each
    // pass). Planted `__domvecPlantHoverReopen`.
    if (fromHover && !fromBrowser && !(window as any).__domvecPlantHoverReopen) {
      const shut = this.expiredAt.get(String(node.id));
      if (shut && Date.now() - shut < 4000 && ((window as any).__domvecReaderAt || 0) < shut) { this.flickerStats.held_back++; return; }
    }
    this.batchDirty = true;
    const existing = this.billboards.get(node.id);
    if (existing) {
      // Asked for by the browser -- a pin, or a click on its card in the
      // side panel: shown, and expanded if it had been minimized.
      if (fromBrowser) { existing.fromBrowser = true; existing.el.removeClass("is-preview"); this.setMinimized(existing, false); return; }
      // A click on a node whose HOVER preview is open keeps it: the preview
      // becomes an ordinary panel the pointer can use (G-243).
      if (existing.fromHover && !fromHover && !existing.pinned) {
        existing.fromHover = false; existing.pinned = true; existing.el.removeClass("is-preview"); return;
      }
      // A second click closes it -- unless the browser's markdown side is
      // holding it open, in which case that side is where it closes.
      if (existing.fromBrowser) return;
      this.closeBillboard(node.id);
      return;
    }
    if (!this.billboardLayer) {
      const host = this.canvasEl || this.contentEl;
      // OVER every pane (2026-11-07: "chunk panels are supposed to be layered
      // *overtop* and not underneath the browser"): the layer lives on the
      // document body, fixed over the 3D view's own rectangle and free to
      // overflow it, so a panel near the edge is drawn over the browser
      // beside it instead of cut by the pane. Its origin is the canvas's,
      // so every panel position is unchanged. Planted `plantLayerInPane`.
      if (this.plantLayerInPane) this.billboardLayer = host.createDiv({ cls: "domvec-bb-layer" });
      else {
        const layer = document.body.createDiv({ cls: "domvec-bb-layer is-overlay" });
        this.billboardLayer = layer;
        const sync = () => {
          if (!host.isConnected) { layer.style.display = "none"; return; }
          const r = host.getBoundingClientRect();
          const hidden = r.width === 0 || r.height === 0;
          layer.style.display = hidden ? "none" : "";
          Object.assign(layer.style, { left: r.left + "px", top: r.top + "px", width: r.width + "px", height: r.height + "px" });
        };
        sync();
        const ro = new ResizeObserver(sync); ro.observe(host);
        const tick = window.setInterval(sync, 250);
        this.register(() => { ro.disconnect(); window.clearInterval(tick); layer.remove(); });
      }
    }
    const el = this.billboardLayer.createDiv({ cls: "domvec-bb" });
    // A HOVER preview passes the pointer through to the graph: an open
    // preview stood over the nodes beneath it and they could not be hovered
    // (2026-10-18, PLUGIN_GOAL 172). A click keeps it (see above), and it is
    // an ordinary panel from then on. Planted `plantPreviewBlocks`.
    if (fromHover && !this.plantPreviewBlocks) el.addClass("is-preview");
    // Resized from any edge or corner, found by hovering (159: "panels should
    // be resizable with regular hover on edges"); never while a preview.
    edgeResizable(el, { enabled: () => !el.hasClass("is-preview"),
      // A panel following its node is placed by an offset from it: a left /
      // top edge drag moves that offset, or the next frame undoes it.
      shift: (dl, dt) => { const en: any = this.billboards.get(node.id); if (en && !en.pinned) { en.dx = (en.dx ?? 12) + dl; en.dy = (en.dy ?? 12) + dt; } } });
    // Which chunk this panel is, readable without the view: a hover panel and
    // a pinned one can be open at once, and "the first .domvec-bb" read the
    // wrong one (D-36, 2026-10-07).
    el.dataset.cid = String(node.id);
    const slateStyle = !this.plantLegacyFlipButton;
    if (slateStyle) el.addClass("domvec-slate-bb");
    const head = el.createDiv({ cls: "domvec-bb-head" });
    let titlePill: HTMLElement | null = null;
    let egoChip: HTMLElement | null = null;
    let paintEgoChip: (() => void) | null = null;
    if (slateStyle) {
      const rawTitle = mdTitle(String(node.name || node.title || "")) || (() => { try { return new URL(String(node.url || "")).hostname; } catch { return String(node.id).slice(0, 16); } })();
      titlePill = head.createSpan({ cls: "domvec-plane-head-node", text: rawTitle.slice(0, 32) });
      titlePill.title = String(node.url || node.id);
      if (node.level !== "page" && !String(node.id || "").startsWith("page:")) {
        const cidStr = String(node.id);
        egoChip = head.createSpan({ cls: "domvec-plane-maps" });
        egoChip.title = "this chunk's membership in the 3D ego graph (click to toggle)";
        paintEgoChip = () => {
          const on = this.egoTags.has(cidStr) || this.egoTags.has(this.storedCidOf(cidStr));
          egoChip!.setText(on ? "ego" : "web");
          egoChip!.toggleClass("is-ego", on);
        };
        paintEgoChip();
        egoChip.onpointerdown = (e: PointerEvent) => e.stopPropagation();
        egoChip.onclick = (e: MouseEvent) => {
          e.stopPropagation();
          const on = this.egoTags.has(cidStr) || this.egoTags.has(this.storedCidOf(cidStr));
          void this.tagEgo(this.storedCidOf(cidStr) || cidStr, !on).then(() => paintEgoChip?.());
        };
      }
    }
    // The chunk's full patricia-trie address (2026-10-06: "the header of the
    // panel should show the full patricia trie address"): `url : xpath`,
    // filled in when the store answers; the url alone until then.
    const addr = head.createDiv({ cls: "domvec-bb-addr" });
    addr.setText(String(node.url || node.name || node.id));
    if (slateStyle) {
      head.createSpan({ cls: "domvec-bb-spacer" });
      if (node.level !== "page" && !String(node.id || "").startsWith("page:")) {
        const simBtn = head.createSpan({ cls: "domvec-plane-cell-tool is-similar", text: "similar" });
        simBtn.title = "find chunks and notes similar to this chunk";
        simBtn.onpointerdown = (e: PointerEvent) => e.stopPropagation();
        simBtn.onclick = (e: MouseEvent) => {
          e.stopPropagation();
          this.searchField?.similar({ cid: this.storedCidOf(String(node.id)) || String(node.id), url: String(node.url || ""), preview: titlePill?.textContent || String(node.id) });
        };
      }
    }
    // Minimize: down to the title bar, the chunk still open (2026-09-26).
    const min = head.createSpan({ cls: "domvec-bb-min" });
    min.setText("\u2013");
    min.setAttr("aria-label", "minimize");
    min.onpointerdown = (e: PointerEvent) => e.stopPropagation();
    min.onclick = (e: MouseEvent) => {
      e.stopPropagation();
      const en: any = this.billboards.get(node.id);
      if (en) this.setMinimized(en, !en.minimized);
    };
    // A package chunk goes to a notebook as a prototype cell (G-105).
    if (String(node.url || "").startsWith("code://") && node.level !== "page") {
      const cell = head.createSpan({ cls: "domvec-bb-cell", text: "cell" });
      cell.setAttr("aria-label", "this code as a notebook cell");
      cell.onpointerdown = (e: PointerEvent) => e.stopPropagation();
      cell.onclick = (e: MouseEvent) => { e.stopPropagation(); void this.onPrototype?.(String(node.id)); };
    }
    // 233 / 236 e: no buttons under or on a chunk panel beyond the card's own
    // row -- chat, + ego and triples left the header (the pull, the ego tag
    // and the extraction stay as functions). Planted `plantChunkHeadButtons`.
    // Any chunk pulled into the notebook's chat (P-N7).
    if (this.plantChunkHeadButtons && node.level !== "page" && !String(node.id || "").startsWith("page:")) {
      const pull = head.createSpan({ cls: "domvec-bb-cell domvec-bb-chat", text: "chat" });
      pull.setAttr("aria-label", "pull this chunk into the notebook's chat");
      pull.onpointerdown = (e: PointerEvent) => e.stopPropagation();
      pull.onclick = (e: MouseEvent) => { e.stopPropagation(); void this.onPullToChat?.(String(node.id)); };
    }
    // The ego tag (item 74b): this chunk into the ego set, or out of it.
    if (this.plantChunkHeadButtons && node.level !== "page" && !String(node.id || "").startsWith("page:")) {
      const cid = String(node.id);
      const tag = head.createSpan({ cls: "domvec-bb-cell domvec-bb-ego" });
      const paint = () => { const on = this.egoTags.has(cid) || this.egoTags.has(this.storedCidOf(cid)); tag.setText(on ? "ego ✓" : "+ ego"); tag.toggleClass("is-on", on); };
      paint();
      tag.setAttr("aria-label", "tag this chunk into the ego");
      tag.onpointerdown = (e: PointerEvent) => e.stopPropagation();
      tag.onclick = (e: MouseEvent) => { e.stopPropagation(); void this.tagEgo(cid, !(this.egoTags.has(cid) || this.egoTags.has(this.storedCidOf(cid)))).then(paint); };
    }
    // Any code node opens its module as a standalone artifact (P-C1).
    if (String(node.url || "").startsWith("code://")) {
      (window as any).__domvecLastCodeUrl = String(node.url);
      const code = head.createSpan({ cls: "domvec-bb-cell domvec-bb-code", text: "code" });
      code.setAttr("aria-label", "open this module as a code artifact");
      code.onpointerdown = (e: PointerEvent) => e.stopPropagation();
      code.onclick = (e: MouseEvent) => { e.stopPropagation(); void this.onOpenCode?.(String(node.url)); };
    }
    const close = head.createSpan({ cls: "domvec-bb-close" });
    close.setText("\u00d7");
    close.onpointerdown = (e: PointerEvent) => e.stopPropagation();
    // The x takes the billboard out of the 3D view and nothing else: a
    // pinned chunk stays pinned -- its card in the browser's side panel and
    // its outline on the page -- and clicking that card brings the billboard
    // back (2026-09-26; it used to let go of all three).
    close.onclick = (e: MouseEvent) => {
      e.stopPropagation();
      // A STUCK pin panel is the pin's card now (PLUGIN_GOAL 133 replaced the
      // side card with it), so its x lets go of the pin as the card's x did:
      // outline, panel, all of it. Planted `plantStuckXKeepsPin`: the panel
      // closes and the pin stays, outline and all.
      const ent: any = this.billboards.get(String(node.id));
      const pins: string[] = ent && ent.pinned ? [...(ent.pins || []), String(node.id)] : [];
      this.closeBillboard(node.id);
      if (pins.length && !this.plantStuckXKeepsPin) for (const c of new Set(pins)) { this.pinWanted.delete(c); this.onBillboardClosed(c); }
    };
    const body = el.createDiv({ cls: "domvec-bb-body" });
    body.setText("\u2026");

    // `fromHover` is set NOW, not after the forms load: a hover that ended
    // while the panel was still loading found it unmarked and left it open
    // (2026-10-06: "Billboards don't close").
    // A panel with no drawn node of its own -- a unit (`chunk|unit`) of a
    // chunk several share, or a chunk whose page is not unfolded -- hangs
    // from its OWN grey node, made now (G-251). It hung from a copy of its
    // chunk's (or page's) position, so every track of a bandcamp list opened
    // from one node (2026-10-18: "each panel comes from the same node").
    if (node.virtual && !this.plantSharedAnchor) node = this.ensureUnitNode(node);
    const entry: any = { el, node, pinned: false, surface: null, fromBrowser, minimized: false,
                         fromHover, openedAt: performance.now() };
    this.billboards.set(node.id, entry);
    this.positionBillboard(entry);
    // Offline the panel is a MAIN pane, not a billboard (`G-59`).
    if (this.offlineNow()) void this.dockPanel(entry);
    this.startBillboardLoop();

    // RIGHT-CLICK CARRIES it (PLUGIN_GOAL 134: "The chunk panel right-clicked
    // by the mouse anywhere sticks to the mouse and carries until
    // right-clicked. If right-clicked over a markdown, it goes in the cell. If
    // over empty space in the 2D plane, then its own panel").
    head.addEventListener("contextmenu", (e: MouseEvent) => {
      if (this.plantNoCarry || this.carrying) return;
      e.preventDefault(); e.stopPropagation();
      this.startCarry(entry, e.clientX, e.clientY);
    });
    // Dragging pins it. Pointer events rather than mouse, so a drag that
    // leaves the pane still ends.
    head.onpointerdown = (down: PointerEvent) => {
      down.preventDefault();
      head.setPointerCapture(down.pointerId);
      const box = el.getBoundingClientRect();
      const host = (this.billboardLayer as HTMLElement).getBoundingClientRect();
      const dx = down.clientX - box.left;
      const dy = down.clientY - box.top;
      const move = (m: PointerEvent) => {
        entry.pinned = true;
        el.removeClass("is-preview");
        el.style.left = `${m.clientX - host.left - dx}px`;
        el.style.top = `${m.clientY - host.top - dy}px`;
      };
      const up = () => {
        head.removeEventListener("pointermove", move);
        head.removeEventListener("pointerup", up);
      };
      head.addEventListener("pointermove", move);
      head.addEventListener("pointerup", up);
    };

    // **Two forms (2026-10-06)**: the PAGE -- the live page's own rendering
    // of the chunk, read from the browser cell -- and MARKDOWN, drawn by
    // Obsidian's own renderer. "our webpage rendering view is basically the
    // correct result", so the distilled shadow-DOM form and its switch are
    // gone from the panel. The page form is the default whenever the chunk's
    // page is the one open in the cell.
    body.empty();
    if (node.level === "page" || node.level === "path") {
      body.setText("a page stands for its chunks -- click to unravel it");
      return;
    }
    if (node.fileRef) { this.renderFilePanel(node, body, addr); return; }
    if (node.kgEntity) { this.renderKgPanel(node, body, addr); return; }
    // The header's address fills in when the store answers -- NOT awaited:
    // the first paint must not wait for the sidecar (it queued behind
    // capture writes for 1.8 s at p90).
    void this.chunkPayload(node.id).then(async (payload: any) => {
      if (!payload) return;
      if (!entry.payload) entry.payload = payload;
      // The fast page form carried no addresses (its controls inert): now
      // that the store answered, re-read it addressed and redraw (G-111).
      if (entry.form === "page" && this.billboards.has(node.id)) {
        const b: any = ((window as any).__domvecActiveBrowser?.() ?? this.app.workspace.getLeavesOfType("domvec-browser-view")[0]?.view);
        if (b && typeof b.snapshotAddressed === "function" && await b.snapshotAddressed(node.id, payload.lines || [])) {
          if (this.billboards.has(node.id) && entry.form === "page") await this.renderForm(entry, "page", false);
        }
      }
      if (payload.url) {
        const full = `${payload.url} : ${payload.xpath || "/"}`;
        addr.setText(full);
        addr.setAttr("title", full);
        if (titlePill) {
          const firstWords = mdTitle(((payload.lines || []).map((l: any) => String(l.text || "")).find((t: string) => t.trim().length > 0)) || "");
          if (firstWords) titlePill.setText(firstWords.slice(0, 32));
          titlePill.title = full;
        }
        paintEgoChip?.();
      }
    });
    // A chunk's knowledge-graph triples, drawn as nodes hung from it (G-264,
    // G-260): Triplex over a web chunk's prose, the compact code KG for a
    // `code://` chunk. A field in the panel, not a verb typed anywhere.
    if (this.plantChunkHeadButtons && !this.plantNoKg && !String(node.id).includes("|") && !String(node.id).startsWith("f:")) {
      const kg = head.createSpan({ cls: "domvec-bb-kg", text: "triples" });
      kg.setAttr("aria-label", "extract this chunk's knowledge-graph triples and draw them");
      kg.onpointerdown = (e: PointerEvent) => e.stopPropagation();
      kg.onclick = (e: MouseEvent) => { e.stopPropagation(); void this.chunkTriples(node, kg); };
    }
    if (this.plantLegacyFlipButton) {
      const toggle = head.createSpan({ cls: "domvec-bb-form" });
      toggle.onpointerdown = (e: PointerEvent) => e.stopPropagation();
      toggle.onclick = (e: MouseEvent) => {
        e.stopPropagation();
        entry.userForm = true;
        void this.switchForm(entry, entry.form === "page" ? "markdown" : "page");
      };
      entry.toggle = toggle;
    }
    // FAST first: the markdown form from the store, at once; the PAGE form
    // replaces it only when its snapshot shows something -- visible text or
    // a picture (2026-10-06: panels "very slow to render, and don't show
    // anything at all" -- a chunk spanning johnwick's full-page backgrounds
    // snapshotted to an empty frame, and the panel waited for it).
    // The PAGE form first when the chunk's page is the one in the cell: it is
    // read from the live page through the browser's chunk map in a few ms.
    // Otherwise (or if it shows nothing) the markdown form from the store.
    // First paint NEVER waits on the page form: it gets 80 ms (the live
    // page's clone from the in-memory map is a few ms when the page draws the
    // chunk); otherwise the markdown paints now and the page form replaces it
    // the moment it arrives. ONE attempt per panel -- it is also the upgrade
    // (2026-10-11: the attempt ran twice and first paint took 222-763 ms).
    const pageAttempt = this.plantSerialPanel ? null : this.tryPageForm(entry);
    // Held on the entry so a caller that re-renders the panel (a pin making
    // it stuck) can let the page form land first (D-36, run 112).
    entry.pageAttempt = pageAttempt;
    const quick = this.plantSerialPanel
      ? await this.tryPageForm(entry)
      : await Promise.race([pageAttempt!, new Promise<string>((r) => window.setTimeout(() => r("slow"), this.pageFormWaitMs))]);
    if (quick !== true && entry.form !== "page") await this.renderForm(entry, "markdown", false, true);
    entry.firstPaintMs = Math.round(performance.now() - entry.openedAt);
    if (fromHover && this.hoverAskAt) {
      profiler().hover(this.hoverAskUrl || node.url || "", performance.now() - this.hoverAskAt, entry.firstPaintMs);
      this.hoverAskAt = 0;
    }
    this.panelTimes.first_paint.push(entry.firstPaintMs);
    if (this.panelTimes.first_paint.length > 200) this.panelTimes.first_paint.shift();
    const settle = this.plantSerialPanel ? this.upgradeToPage(entry) : pageAttempt!.then((ok: boolean) => {
      if (ok && entry.form === "page") {
        entry.pagePaintMs = Math.round(performance.now() - entry.openedAt);
        this.panelTimes.page_paint.push(entry.pagePaintMs);
        if (this.panelTimes.page_paint.length > 200) this.panelTimes.page_paint.shift();
      }
    });
    void Promise.resolve(settle).then(() => this.noteBillboard(node, body, entry.form || "none"));
  }

  /**
   * The chunk's page form: read from the live page, else the one SAVED when
   * it was scanned (`snapshots.py`, 2026-10-10: "I should also never see the
   * notification that something that we have already chunked and tracked is
   * inaccessible"). "live", "saved", or null when neither exists.
   */
  private async pageFormFor(entry: any, live = true): Promise<"live" | "saved" | null> {
    const id = entry.node.id;
    const ask = this.snapshotFor || ((cid: string, url: string, again?: boolean) => {
      const b: any = ((window as any).__domvecActiveBrowser?.() ?? this.app.workspace.getLeavesOfType("domvec-browser-view")[0]?.view);
      return b && typeof b.snapshotChunk === "function" ? b.snapshotChunk(cid, url, again) : Promise.resolve(false);
    });
    let fresh = false;
    if (live) { try { fresh = !!(await ask(id, entry.node.url || "", true)); } catch { /* not on the page */ } }
    if (fresh || (live && getSnapshot(id) && this.lastSnapOk(id))) return "live";
    if (this.plantNoSaved) return null;            // nothing kept from the scan
    const saved: any = await this.sidecar.savedSnapshot(id).catch(() => null);
    if (saved && saved.html) { putSnapshot(id, saved); entry.savedForm = true; this.formStats.saved++; return "saved"; }
    return getSnapshot(id) ? "live" : null;
  }

  private lastSnapOk(id: string): boolean {
    const b: any = ((window as any).__domvecActiveBrowser?.() ?? this.app.workspace.getLeavesOfType("domvec-browser-view")[0]?.view);
    const last = b && b.lastSnapshot;
    return !!last && last.cid === id && !!last.ok;
  }

  /** How much of the chunk the page form shows: the share of the markdown's
   *  words in its text (link targets excluded -- a rendered link shows its
   *  text). A page HIDES collapsed menus and language lists, and their page
   *  form showed 5-25% of chunks the store holds whole (Monarch butterfly,
   *  2026-10-10, 21 of 36 panels below 98%). */
  private async pageCoverage(entry: any): Promise<number> {
    const snap = getSnapshot(entry.node.id);
    if (!snap) return 0;
    const payload: any = await this.chunkPayload(entry.node.id);
    const md = payload && payload.lines ? payload.lines.map((l: any) => l.text).join("\n") : "";
    const words = (t: string) => (String(t || "")
      .replace(/!\[[^\]]*\]\([^)]*\)/g, " ").replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/<[^>]+>/g, " ").replace(/https?:\/\/\S+/g, " ").toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) || []);
    const want = words(md);
    if (!want.length) return 1;
    const text = String(snap.html || "").replace(/<style[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " ");
    const have = new Set(words(text));
    return want.filter((w) => have.has(w)).length / want.length;
  }

  /** The page form at once, if it exists and shows the chunk; false otherwise, nothing drawn. */
  private async tryPageForm(entry: any): Promise<boolean> {
    // What the attempt saw, on the entry, for the harness (D-36, run 113:
    // a held snapshot and a panel left in markdown).
    const t0 = performance.now();
    const note = (why: string, ok = false) => { entry.pageTry = { why, ok, ms: Math.round(performance.now() - t0), at: Math.round(t0 - (entry.openedAt || t0)) }; return ok; };
    const got = await this.pageFormFor(entry);
    const snap = got ? getSnapshot(entry.node.id) : null;
    if (!snap) return note("no snapshot (" + String(got) + ")");
    if (!this.billboards.has(entry.node.id)) return note("panel closed");
    const html = String(snap.html || "");
    const text = html.replace(/<style[\s\S]*?<\/style>/gi, "").replace(/<[^>]+>/g, " ").replace(/&[a-z#0-9]+;/gi, " ").trim();
    if (text.length < 3 && !/<(img|video|svg|canvas|picture)/i.test(html)) return note("empty snapshot");
    const ok = await this.renderForm(entry, "page", false);
    return note(ok ? "drawn" : "render refused", ok);
  }

  /** The page form, if it exists and shows the chunk; else the markdown stays. */
  private async upgradeToPage(entry: any): Promise<void> {
    if (!this.billboards.has(entry.node.id) || entry.form !== "markdown" || entry.userForm) return;
    const got = await this.pageFormFor(entry);
    const snap = got ? getSnapshot(entry.node.id) : null;
    if (!snap || !this.billboards.has(entry.node.id) || entry.form !== "markdown" || entry.userForm) return;
    const html = String(snap.html || "");
    const text = html.replace(/<style[\s\S]*?<\/style>/gi, "").replace(/<[^>]+>/g, " ").replace(/&[a-z#0-9]+;/gi, " ").trim();
    if (text.length < 3 && !/<(img|video|svg|canvas|picture)\b/i.test(html)) { entry.pageEmpty = true; return; }
    await this.renderForm(entry, "page", false);
    entry.pagePaintMs = Math.round(performance.now() - entry.openedAt);
    this.panelTimes.page_paint.push(entry.pagePaintMs);
    if (this.panelTimes.page_paint.length > 200) this.panelTimes.page_paint.shift();
  }

  /** A panel OPENS in page form only when the page draws this share of the chunk. */
  PAGE_FORM_COVERAGE = 0.9;
  /** Planted: page form whatever share of the chunk it shows (the Monarch chrome panels). */
  plantAnyCoverage = false;
  /** Planted: no saved page form is ever read (the banner's world). */
  plantNoSaved = false;

  /** The chunk's markdown, as Obsidian renders a note: one line per detection,
   *  its structural indent dropped (four spaces would make a code block). */
  private chunkMarkdown(payload: any): string {
    const lines: any[] = (payload && payload.lines) || [];
    // ONE image per element (2026-10-06: "many images for nodes seem
    // duplicative"). The live sensor gives an <img> two detections -- its
    // source accessor and its alt -- and each rendered a picture; measured on
    // an allrecipes card: the same jpg twice. Keyed on the element's address
    // (`url|xpath`), keeping the line that carries the alt.
    const imgAt = new Map<string, number>();
    const keep = lines.map(() => true);
    lines.forEach((l, i) => {
      const t = String(l.text || "").trim();
      if (!/^!\[/.test(t)) return;
      const el = String(l.key || "").split("|").slice(0, 2).join("|");
      if (!el) return;
      const j = imgAt.get(el);
      if (j === undefined) { imgAt.set(el, i); return; }
      const hasAlt = (s: string) => !/^!\[\]/.test(String(s || "").trim());
      if (hasAlt(t) && !hasAlt(lines[j].text)) { keep[j] = false; imgAt.set(el, i); }
      else keep[i] = false;
    });
    // Destinations are the PAGE's own (johnwick.movie stores
    // `assets/img/...`): absolutised against the chunk's url, or Obsidian
    // resolves them against the vault and every picture breaks. A video or
    // an audio file is a player, not a broken <img> (2026-10-06: "a lot of
    // rich video, audio, and images ... not registering").
    const base = baseFor(String((payload && payload.url) || ""));
    const abs = (u: string) => { try { return new URL(u, base).href; } catch { return u; } };
    const DEST = /(!?)\[([^\]]*)\]\(((?:[^()\s]|\((?:[^()\s]|\([^()\s]*\))*\))*)\)/g;
    const esc = (u: string) => u.replace(/"/g, "&quot;");
    return lines.filter((_l, i) => keep[i]).map((l) => {
      // In-page footnote jumps (`[[32]](#cite_note-...)`) are drawn by the
      // page as superscript marks; their nested brackets defeated the link
      // pattern and the markdown form showed "32(#cite_note-...)" as text
      // (Monarch_butterfly, 2026-10-11). The two forms match.
      const t = String(l.text || "").replace(/^\s+/, "")
        .replace(/\[\[([^\]]*)\]\]\(#[^)]*\)/g, (_m: string, n: string) => `<sup>[${n.trim()}]</sup>`)
        .replace(/\[([^\]\[]*)\]\(#[^)]*\)/g, (_m: string, txt: string) => txt);
      return t.replace(DEST, (_m, bang: string, label: string, dest: string) => {
        const u = dest ? abs(dest) : dest;
        if (bang && /\.(mp4|webm|mov|m4v|ogv)(\?|#|$)/i.test(u)) {
          return `<video controls preload="metadata" src="${esc(u)}" style="max-width:100%"></video>`;
        }
        if (bang && /\.(mp3|m4a|ogg|oga|wav|flac|aac)(\?|#|$)/i.test(u)) {
          return `<audio controls preload="metadata" src="${esc(u)}"></audio>`;
        }
        // `<...>` keeps a destination whole whatever it contains (CommonMark).
        return `${bang}[${label}](<${u}>)`;
      });
    }).reduce((out: string[], line: string, i: number, all: string[]) => {
      // A table's separator row, drawn here for the reader's renderer: the
      // stored lines pair one-to-one with addresses and hold none (`D-5`,
      // `markdown.py` `with_table_separators`).
      const row = (t: string) => /^\s*\|.*\|\s*$/.test(t || "");
      const cols = (t: string) => Math.max(1, (String(t).trim().match(/(?<!\\)\|/g) || []).length - 1);
      // A row of another width is another table (a nested one -- Wikipedia's
      // infobox "Time complexity"): one delimiter for both dropped the cells
      // past the first table's width (2026-10-18). Planted `plantOneTableRun`.
      const newTable = row(line) && row(all[i - 1]) && cols(line) !== cols(all[i - 1]) && !GraphView.plantOneTableRun;
      if (newTable) out.push("");
      // A table cannot interrupt a paragraph, and a plain line after one is
      // read as its next row: a blank line on each side (the panel drew the
      // rows as one paragraph of "| a | b |" text, 2026-10-18).
      else if (row(line) && !row(all[i - 1]) && out.length && String(out[out.length - 1]).trim()) out.push("");
      if (!row(line) && row(all[i - 1]) && String(line).trim()) out.push("");
      out.push(line);
      if (row(line) && (!row(all[i - 1]) || newTable)) {
        out.push("|" + Array(cols(line)).fill(" --- ").join("|") + "|");
      }
      return out;
    }, []).join("\n");
  }

  /**
   * Draw one form into the billboard's body. `page` re-reads the live page
   * every time it is asked (a held snapshot was served forever, so a chunk the
   * diff had rewritten showed its old rendering: "The html-side of the chunk
   * also doesn't update"). False when that form cannot be drawn.
   */
  /**
   * The page form, COMPLETE (2026-10-10: "The following method of feature
   * degradation on the dual panel representation shall be deprecated, with
   * full rendering, completeness, and matching guarantees as appropriate for
   * both panel views"). What the page DREW -- live, or as saved at scan time --
   * and beneath it every line of the chunk the page did not draw (a hidden
   * menu, a collapsed list), so the page form holds everything the markdown
   * form does. With nothing drawn or saved, the store's own HTML of the chunk.
   * Null only when the store holds no lines at all.
   */
  /**
   * 233 (a): a ```chunk fence drawn the way the 3D chunk panel draws it -- the
   * PAGE form (the cell's snapshot, else the stored page html, complemented
   * with the lines it missed), and when there is no page form, the MARKDOWN
   * form through Obsidian's renderer. One drawing for both places. Returns
   * which form was drawn.
   */
  async drawChunkForms(host: HTMLElement, cid: string, url: string, live = true): Promise<"page" | "markdown" | ""> {
    const entry: any = { node: { id: cid, url }, payload: null };
    const ask = this.snapshotFor || ((c: string, u: string, again?: boolean) => {
      const b: any = ((window as any).__domvecActiveBrowser?.() ?? this.app.workspace.getLeavesOfType("domvec-browser-view")[0]?.view);
      return b && typeof b.snapshotChunk === "function" ? b.snapshotChunk(c, u, again) : Promise.resolve(false);
    });
    // The latest draw into a host owns it: a fence re-rendered while an
    // earlier draw was still awaiting appended both (the "Help:IPA/English"
    // line twice, screenshot 192432). Planted `__domvecPlantFenceDoubleDraw`.
    const seq = String((Number((host as any).dataset.drawSeq) || 0) + 1);
    host.dataset.drawSeq = seq;
    const stale = () => host.dataset.drawSeq !== seq && !(window as any).__domvecPlantFenceDoubleDraw;
    if (!live) [entry.payload] = await Promise.all([this.chunkLook(cid), getSnapshot(cid) ? null : this.pageFormFor(entry, false)]);
    else try { await this.pageFormFor(entry); } catch { try { await ask(cid, url, false); } catch { /* offline */ } }
    const snap = await this.completePageSnapshot(entry);
    if (stale()) return "";
    host.empty();
    if (snap) {
      renderSnapshot(host, snap, { maxHeight: 520, onLink: (h) => this.onNavigate(h), cid, onAct: (rec) => this.onAct(cid, rec) });
      return "page";
    }
    const md = entry.payload ? this.chunkMarkdown(entry.payload) : "";
    if (!md.trim()) return "";
    const box = host.createDiv({ cls: "domvec-bb-md markdown-rendered" });
    await MarkdownRenderer.render(this.app, md, box, "", this);
    if (stale()) { box.remove(); return ""; }
    box.querySelectorAll("a").forEach((a: HTMLAnchorElement) => {
      a.onclick = (e: MouseEvent) => { e.preventDefault(); e.stopPropagation();
        const h = a.getAttribute("href") || a.getAttribute("data-href") || ""; if (/^https?:/.test(h)) this.onNavigate(h); };
    });
    return "markdown";
  }

  /** 234 (b): the chunk panel's MARKDOWN form, drawn into any host -- the same
   *  chunkMarkdown and the same Obsidian renderer the panel uses, links to the
   *  browser cell. Read-only, as 151 asks of a cell's markdown view. */
  async drawChunkMarkdown(host: HTMLElement, cid: string): Promise<boolean> {
    const payload: any = await this.chunkPayload(cid);
    const md = payload ? this.chunkMarkdown(payload) : "";
    host.empty();
    if (!md.trim()) { host.setText("(no lines stored for this chunk)"); return false; }
    const box = host.createDiv({ cls: "domvec-bb-md markdown-rendered" });
    await MarkdownRenderer.render(this.app, md, box, "", this);
    box.querySelectorAll("a").forEach((a: HTMLAnchorElement) => {
      a.onclick = (e: MouseEvent) => { e.preventDefault(); e.stopPropagation();
        const h = a.getAttribute("href") || a.getAttribute("data-href") || ""; if (/^https?:/.test(h)) this.onNavigate(h); };
    });
    return true;
  }

  private async completePageSnapshot(entry: any): Promise<any | null> {
    const id = entry.node.id;
    const payload: any = entry.payload || (await this.chunkPayload(id));
    if (payload) entry.payload = payload;
    const lines: any[] = (payload && payload.lines) || [];
    const base = baseFor(String((payload && payload.url) || entry.node.url || ""));
    const abs = (u: string) => { try { return new URL(u, base).href; } catch { return u; } };
    const esc = (t: string) => String(t).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
    const DEST = /(!?)\[([^\]]*)\]\(((?:[^()\s]|\((?:[^()\s]|\([^()\s]*\))*\))*)\)/g;
    const lineHtml = (t: string) => {
      let txt = String(t || "").replace(/^\s+/, "").replace(/^#+\s*/, "").replace(/^[-*]\s+/, "");
      // A control's GLYPHS are the distilled view's, not the page's: the
      // complement drew DuckDuckGo's hidden result menu as `( Only include
      // results for this site )` in a panel that must read like the page
      // (D-36, 2026-10-19). Its words stay; the marks go. Planted
      // `plantComplementGlyphs`.
      if (!this.plantComplementGlyphs) {
        const ctl = /^\(\s(.+)\s\)$/.exec(txt);
        if (ctl) txt = ctl[1];
        txt = txt.replace(/^\[[ xX]\]\s+/, "").replace(/^===\s*(.*?)\s*===$/, "$1");
      }
      let out = "", last = 0, m: RegExpExecArray | null;
      DEST.lastIndex = 0;
      while ((m = DEST.exec(txt))) {
        out += esc(txt.slice(last, m.index));
        const u = abs(m[3] || "");
        if (m[1]) out += /^https?:/.test(u) ? `<img src="${esc(u)}" alt="${esc(m[2])}" style="max-width:100%;height:auto">` : "";
        else out += /^https?:/.test(u) && !/^#/.test(m[3] || "") ? `<a href="${esc(u)}" data-href="${esc(u)}">${esc(m[2] || u)}</a>` : esc(m[2]);
        last = m.index + m[0].length;
      }
      out += esc(txt.slice(last));
      return out.trim() ? `<div style="margin:2px 0">${out}</div>` : "";
    };
    // Destinations are never content: `](dest)` is dropped whatever the
    // brackets before it hold -- a footnote `[[ 77 ]](#cite_note-...)` nests
    // them, and its "cite note" counted as undrawn words (ko.wikipedia, Higgs
    // boson, 2026-10-10: the complement repeated what the page had drawn).
    const words = (t: string) => (String(t || "").replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
      .replace(/\]\([^)]*\)/g, "] ").replace(/<[^>]+>/g, " ").replace(/https?:\/\/\S+/g, " ")
      .toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) || []);
    // A picture is the same picture at any size: a page draws the thumbnail
    // (`/thumb/.../250px-X.jpg`) of the file a line names (`X.jpg`).
    const picName = (u: string) => {
      let n = String(u || "").split("#")[0].split("?")[0];
      try { n = decodeURIComponent(n); } catch { /* as is */ }
      n = (n.split("/").pop() || "").toLowerCase().replace(/^\d+px-/, "");
      return n.replace(/\.(png|jpe?g|gif|webp|svg)\.(png|jpe?g|gif|webp)$/, ".$1");
    };
    let snap: any = getSnapshot(id);
    if (!snap) {
      const html = String((payload && payload.html) || "");
      const body = html.trim() ? html : lines.map((l) => lineHtml(l.text)).join("");
      if (!body.trim()) return null;
      this.formStats.from_store++;
      return { html: body, bg: "transparent", color: "#e4e6eb", font: "14px system-ui, -apple-system, sans-serif", elements: 0, found: 0,
               url: String((payload && payload.url) || entry.node.url || ""), at: Date.now() };
    }
    if (this.plantNoComplement || !lines.length) return snap;
    const drawn = new Set(words(String(snap.html || "").replace(/<style[\s\S]*?<\/style>/gi, " ")));
    const drawnPics = new Set<string>();
    String(snap.html || "").replace(/<img[^>]*\bsrc="([^"]+)"/gi, (_m: string, u: string) => { drawnPics.add(picName(u)); return ""; });
    const missing = lines.filter((l) => {
      const t = String(l.text || "");
      const img = /!\[[^\]]*\]\(([^)\s]+)/.exec(t);
      if (img) return !drawnPics.has(picName(abs(img[1])));
      // Only footnote MARKS (`[[ 33 ]](#cite_note-...)`, `[a](#...)`): the page
      // drew them as superscripts. An in-page link that NAMES something is
      // content -- a hidden menu or a table of contents of `#` anchors was
      // read as all marks and never complemented (G-130, 2026-10-11: 0 of 5
      // menu items shown). Planted with the complement (`plantNoComplement`).
      const rest = t.replace(/\[(\[?[^\]]*\]?)\]\((#[^)]*)\)/g, (m0: string, label: string, dest: string) => {
        const inner = String(label || "").replace(/[\[\]\s]/g, "");
        return /^#cite/i.test(dest) || /^[\p{L}\p{N}]{0,3}$/u.test(inner) ? " " : m0;
      }).replace(/[\[\]\s,;.]/g, "");
      if (!rest) return false;
      const w = words(t);
      return w.length > 0 && w.filter((x) => !drawn.has(x)).length / w.length > 0.5;
    });
    if (!missing.length) return snap;
    this.formStats.complemented++;
    entry.complemented = missing.length;
    return { ...snap, html: String(snap.html) +
      '<div class="domvec-complement" style="border-top:1px dashed rgba(128,128,128,.6);margin-top:8px;padding-top:6px">' +
      missing.map((l) => lineHtml(l.text)).join("") + "</div>" };
  }
  /** Planted: the page form shows only what the page drew (the incomplete one). */
  plantNoComplement = false;
  /** Planted (D-36): the complement keeps the distilled control glyphs. */
  plantComplementGlyphs = false;

  /** Planted (D-36): the fallback markdown overwrites a page form that landed while it waited. */
  plantPanelRace = false;
  private async renderForm(entry: any, form: "page" | "markdown", fresh = true, fallback = false): Promise<boolean> {
    // Renders are numbered on the entry: the LATEST-started owns the form.
    // The fallback markdown paint checked "has the page form landed?" before
    // its awaits, and wrote `form = markdown` 1 ms after the page form drew
    // (D-36, run 115: page at 157 ms, markdown at 158) -- the stuck panel
    // was then re-rendered as markdown over it. Planted `plantPanelRace`.
    const seq = entry.renderSeq = (entry.renderSeq || 0) + 1;
    const body = entry.el.querySelector(".domvec-bb-body") as HTMLElement | null;
    if (!body) return false;
    const id = entry.node.id;
    if (form === "page") {
      const ask = this.snapshotFor || ((cid: string, url: string, again?: boolean) => {
        const b: any = ((window as any).__domvecActiveBrowser?.() ?? this.app.workspace.getLeavesOfType("domvec-browser-view")[0]?.view);
        return b && typeof b.snapshotChunk === "function" ? b.snapshotChunk(cid, url, again) : Promise.resolve(false);
      });
      try { await ask(id, entry.node.url || "", fresh); } catch { /* not open in the cell */ }
      const snap = await this.completePageSnapshot(entry);
      if (!snap) return false;
      body.empty();
      renderSnapshot(body, snap, {
        maxHeight: 420, onLink: (h) => this.onNavigate(h), cid: id,
        onAct: (rec) => this.onAct(id, rec),
        onFieldDone: () => this.releaseHeld(entry),
      });
    } else {
      if (fresh || !entry.payload) entry.payload = (await this.chunkPayload(id)) || entry.payload;
      // The FALLBACK paint, while the page form was given its head start:
      // if the page form landed while the payload was fetched, it stays. The
      // markdown emptied the body after it and replaced a page form of 77
      // elements with its own half a second after the panel opened (D-36,
      // 2026-10-19: "form none" from the graph).
      if (fallback && (entry.form === "page" || entry.renderSeq !== seq) && !this.plantPanelRace) return true;
      body.empty();
      // A STUCK panel's markdown half is the notebook's own markdown cell --
      // the same Obsidian editor, with every feature the notes have (the
      // retrieval links, slate folds, code refs, run buttons), because those
      // are editor extensions and a static render has none of them
      // (PLUGIN_GOAL 133: "the panel is the exact same code over all three").
      // A hovered preview stays the light render. Planted
      // `plantStaticMarkdown`: every panel the static render, as before.
      // A HOVER preview is the same editor too (PLUGIN_GOAL 133: one panel
      // for billboards, code panels and cells) -- its open cost measured in
      // `cellStats.hover_ms`. Planted `plantHoverStatic`: the light render.
      // A STUCK panel too draws the light render first and swaps its editor in
      // once mounted: awaiting the mount on an emptied body left a pinned
      // panel blank for the editor's cold open (D-36 planted arm, 11-30:
      // board text "" ~1 s after the pin). Planted `plantStuckWaitsBlank`.
      const stuck = entry.el.hasClass("is-stuck");
      const hoverCell = (stuck ? !this.plantStuckWaitsBlank : this.plantHoverMountsCell) && !this.plantHoverStatic && !this.plantStaticMarkdown;
      if (stuck && this.plantStuckWaitsBlank && !this.plantStaticMarkdown) {
        const cellMd = this.chunkMarkdown(entry.payload);
        if (await this.mountCell(entry, body, cellMd)) { (entry.formLog = entry.formLog || []).push({ form: "markdown-cell", fresh, fallback, at: Math.round(performance.now() - (entry.openedAt || 0)), form_was: entry.form }); return true; }
      }
      const host = body.createDiv({ cls: "domvec-bb-md markdown-rendered" });
      let md = this.chunkMarkdown(entry.payload);
      // A chunk still being saved has no lines yet: say so and ask again for a few
      // seconds instead of a dead "(no lines stored)" panel (2026-12-12 screenshot).
      // Planted `plantNoSaveRetry`: the old message at once.
      for (let k = 0; !md.trim() && !this.plantNoSaveRetry && k < 6 && entry.el.isConnected; k++) {
        host.setText("saving this chunk\u2026");
        await new Promise((r) => window.setTimeout(r, 1500));
        this.payloadCache.delete(String(entry.node.id));
        const again: any = await this.chunkPayload(String(entry.node.id));
        if (again?.lines?.length) { entry.payload = again; md = this.chunkMarkdown(again); }
      }
      host.empty();
      if (!md.trim()) host.setText("(no lines stored for this chunk)");
      else await MarkdownRenderer.render(this.app, md, host, "", this);
      // A hover shows this light render AT ONCE, and becomes the editor when
      // the editor has mounted behind it (an editor leaf opens in ~2 s cold:
      // measured 2,070 ms, against 1 ms for this render).
      if (hoverCell && md.trim()) {
        const t0 = performance.now();
        const mine: { box?: HTMLElement; leaf?: any } = {};
        void this.mountCell(entry, body, md, true, mine).then((ok) => {
          if (!ok || !body.isConnected) return;
          // Overtaken (the page form drew while the editor mounted): the cell
          // is removed, or the panel showed the page AND an editor under it
          // (D-36, run 117: frame and cell both in one body).
          if (!this.plantPanelRace && (entry.renderSeq !== seq || entry.form === "page")) {
            // ITS OWN cell only: a stuck re-render may be mounting its cell in
            // the same body (D-36 run 118, planted arm: both removed, panel empty).
            mine.box?.remove();
            if (mine.leaf && entry.cellLeaf === mine.leaf) { try { mine.leaf.detach(); } catch { /* gone */ } entry.cellLeaf = null; }
            (entry.formLog = entry.formLog || []).push({ form: "cell-dropped", at: Math.round(performance.now() - (entry.openedAt || 0)) });
            return;
          }
          host.remove();
          const box = body.querySelector(".domvec-bb-cell") as HTMLElement | null;
          if (box) box.style.display = "";
          if (stuck) (entry.formLog = entry.formLog || []).push({ form: "markdown-cell", fresh, fallback, at: Math.round(performance.now() - (entry.openedAt || 0)), form_was: entry.form });
          this.cellStats.hover++; this.cellStats.hover_ms = Math.round(performance.now() - t0);
        });
      }
      // A link goes to the browser cell, never the vault's own router.
      host.querySelectorAll("a").forEach((a: HTMLAnchorElement) => {
        a.onclick = (e: MouseEvent) => {
          e.preventDefault(); e.stopPropagation();
          const h = a.getAttribute("href") || a.getAttribute("data-href") || "";
          if (/^https?:/.test(h)) this.onNavigate(h);
        };
      });
    }
    if (fallback && (entry.renderSeq !== seq || (form === "markdown" && entry.form === "page")) && !this.plantPanelRace) {
      (entry.formLog = entry.formLog || []).push({ form: form + "-overtaken", fresh, fallback, at: Math.round(performance.now() - (entry.openedAt || 0)) });
      return true;
    }
    entry.form = form;
    // The panel's form history, for the harness: which call set which form
    // and when (D-36, run 114: a page form drawn, then markdown, no click).
    (entry.formLog = entry.formLog || []).push({ form, fresh, fallback, at: Math.round(performance.now() - (entry.openedAt || 0)),
      by: String(new Error().stack || "").split("\n").slice(2, 5).map((x) => x.trim().replace(/^at /, "").replace(/\s*\(.*\)$/, "")).join(" < ") });
    if (entry.formLog.length > 12) entry.formLog.shift();
    entry.snapshot = form === "page";
    entry.el.toggleClass("is-md", form === "markdown");
    if (entry.toggle) entry.toggle.setText(form === "page" ? "markdown" : "page");
    return true;
  }

  /**
   * The top-right button: the other form, at that form's own size, resized
   * about the panel's CENTRE (2026-10-06: "resizing centered by the button
   * clicked at the top right corner of the panel to get the page and markdown
   * sizing unique").
   */
  /** The page button's outcomes, for the harness: asked, shown, unavailable (with why). */
  formStats = { asked: 0, shown: 0, unavailable: 0, saved: 0, from_store: 0, complemented: 0, last_why: "" };

  private async switchForm(entry: any, form: "page" | "markdown"): Promise<void> {
    const before = entry.el.getBoundingClientRect();
    const host = (this.billboardLayer as HTMLElement).getBoundingClientRect();
    const cx = before.left + before.width / 2 - host.left;
    const cy = before.top + before.height / 2 - host.top;
    if (form === "page") {
      // A FRESH read of the live page, else the form SAVED at scan time: the
      // snapshot taken when the panel opened may have failed (the chunk
      // scrolled out of a list since) and the button rendered only that
      // cached one -- it did nothing (2026-10-10: "'Page' button doesn't
      // work"), then said "scroll to where it was" ("I should also never see
      // the notification ...").
      this.formStats.asked++;
      if (!this.plantDeadPageButton) await this.pageFormFor(entry);
    }
    const ok = await this.renderForm(entry, form);
    if (!ok) {
      // Only a chunk with NO stored lines lands here; the button is never
      // shown as degraded (2026-10-10: that state "shall be deprecated").
      if (form === "page") { this.formStats.unavailable++; this.formStats.last_why = "no lines stored"; }
      return;
    }
    if (form === "page") this.formStats.shown++;
    const after = entry.el.getBoundingClientRect();
    const left = cx - after.width / 2, top = cy - after.height / 2;
    if (entry.pinned) {
      entry.el.style.left = `${Math.round(left)}px`;
      entry.el.style.top = `${Math.round(top)}px`;
      return;
    }
    // Following its node: keep the new offset from the node, so the centre
    // stays where it was and the panel goes on following.
    const at: any = this.graph ? (this.graph as any).graph2ScreenCoords(entry.node.x, entry.node.y, entry.node.z) : null;
    if (at) { entry.dx = Math.round(left - at.x); entry.dy = Math.round(top - at.y); }
  }

  /**
   * Every billboard opened, and what its body actually SHOWED 1.5 s later
   * (2026-10-06: "a clicked panel not rendering. This has begun to happen
   * quite a bit now"). Text and shadow-root content are measured where the
   * reader sees them; an empty body is recorded with what the node was.
   */
  billboardLog: { at: number; id: string; level: string; force: boolean; url: string;
                  via: string; text: number; shadow: number; frame: number; empty: boolean }[] = [];
  private noteBillboard(node: any, body: HTMLElement, via: string): void {
    window.setTimeout(() => {
      let shadow = 0, frame = 0;
      body.querySelectorAll("*").forEach((el: any) => {
        if (el.shadowRoot) shadow += (el.shadowRoot.textContent || "").trim().length
          + el.shadowRoot.querySelectorAll("img,svg,input,button,a").length;
        if (el.tagName === "IFRAME") {
          try { frame += ((el.contentDocument && el.contentDocument.body && el.contentDocument.body.textContent) || "").trim().length; }
          catch { frame += 1; }
        }
      });
      const text = (body.innerText || "").trim().length;
      const e: any = this.billboards.get(node.id);
      this.billboardLog.push({ at: Date.now(), id: String(node.id), level: String(node.level || ""),
        force: !!node.force, url: String(node.url || ""), via, text, shadow, frame,
        empty: text + shadow + frame === 0, first_paint_ms: e?.firstPaintMs ?? null,
        page_paint_ms: e?.pagePaintMs ?? null, page_empty: !!e?.pageEmpty, from_hover: !!e?.fromHover } as any);
      if (this.billboardLog.length > 100) this.billboardLog.shift();
    }, 1500);
  }

  /**
   * An open page's chunk nodes sized to FIT its neighbourhood (2026-09-27:
   * "a lot of it is way too far from the original set of nodes"). The
   * projector draws a page's chunks within 0.45x the distance to the nearest
   * other page; drawn at full size, 88 chunks and their colliders could not
   * fit there, the collision pushed them out to 1.1-1.8x that distance, and
   * each page became a ball engulfing its neighbours. n spheres of radius r
   * pack a sphere of radius R when r ~ R * (0.6 / n)^(1/3), and the collider
   * is the drawn radius x COLLIDER_SAFETY plus its margin.
   *
   * **Sizes only.** Where a projected chunk is drawn is its UMAP position
   * (Addendum IX, stage 5: "a projection REPLACES the force position; a light
   * force pass afterwards only keeps collision spacing"). A geometric layout
   * here -- a sunflower disc, then a radial tree, then a force-seeded tree --
   * replaced the fit for every open page, and "I'm honestly unsure if the UMAP
   * layouts are being followed at all" (2026-09-28) was right: they were not.
   */
  /** Planted: every `load` call sends its own layout request. */
  plantLoadPileUp = false;
  /** Telescope passes run and skipped (their inputs unchanged), for the harness. */
  teleRan = 0;
  /**
   * **A hole in the room** (G-94, PLUGIN_GOAL 165: "Leave a gap of the page's
   * drawn radius at the centre of its chunk cloud; chunks keep their UMAP
   * layout, pushed just outside the disc"). Measured before: Radix_tree's
   * page drew at ~3.4 units against a room of 3.26, so every chunk sat inside
   * its disc. Each chunk of an open page moves outward along its own
   * direction from the page by the page's drawn radius plus its own -- the
   * same shift for the whole cloud, so directions and the order by distance
   * are the fit's -- and the page keeps its full size. Planted `plantNoHole`:
   * the chunks at their raw fit and the page shrunk to its nearest chunks,
   * as before.
   */
  plantNoHole = false;
  holeStats = { pages: 0, chunks: 0, inside_before: 0, inside_after: 0 };
  private holeOn(): boolean { return this.umapAuthority() && !this.plantNoHole && this.level !== "chunk" && !this.scaledMode; }
  teleSkipped = 0;
  /** Planted (D-40): every open page re-telescoped on every pass, as before. */
  plantRetelescopeAll = false;
  private fitChunkSizes(data: any): void {
    if (!this.graph || this.plantBigChunks) return;
    // Url view's pass (an OPEN page's chunks sized and relaxed around its
    // node), never chunk view's: there every chunk has a page, so every page
    // read as open and the telescope and relaxCloud ran over all 26k chunks,
    // synchronously, on every projector update and absorb -- frames of 5-7 s,
    // 53% of the CPU (2026-10-12: "significant lag experienced here"). Chunk
    // view has its own one size and its own bounded, time-sliced relax.
    // Planted (`plantFitInChunkView`): the pass runs there too, as it did.
    if (this.level === "chunk" && !this.plantFitInChunkView) { this.fitSkipped++; return; }
    this.collideSoon();
    const relSize = this.graph.nodeRelSize(), media = this.media();
    const pages = data.nodes.filter((n: any) => !n.force && n.level === "page" && Number.isFinite(n.fitX ?? n.x));
    // A page an earlier open page had moved aside goes back to its fit.
    for (const q of pages) {
      if (q.homeFit) {
        [q.fitX, q.fitY, q.fitZ] = q.homeFit;
        if (q.homeAnchor) q.anchorPos = q.homeAnchor;
        q.homeFit = undefined; q.homeAnchor = undefined;
      }
    }
    const at = (n: any) => [n.fitX ?? n.x, n.fitY ?? n.y, n.fitZ ?? n.z ?? 0];
    // The scene's radius: the 90th percentile page distance from the pages'
    // centroid -- what an open page's telescope is allowed a share of.
    let sceneR = 0;
    if (pages.length) {
      const c = [0, 1, 2].map((k) => pages.reduce((a: number, q: any) => a + at(q)[k], 0) / pages.length);
      const ds = pages.map((q: any) => { const [x, y, z] = at(q); return Math.hypot(x - c[0], y - c[1], z - c[2]); })
        .filter(Number.isFinite).sort((a: number, b: number) => a - b);
      sceneR = ds.length ? ds[Math.min(ds.length - 1, Math.floor(ds.length * 0.9))] : 0;
    }
    const byUrl = new Map<string, any[]>();
    for (const n of data.nodes) {
      if ((n.force && !n.projected) || n.level === "page" || !n.url) continue;
      (byUrl.get(n.url) || byUrl.set(n.url, []).get(n.url)!).push(n);
    }
    // Each open page's bound, from the FIT (before anything is moved aside).
    const bounds = new Map<string, { B: number; R: number }>();
    for (const [url, chs] of byUrl) {
      const page = pages.find((p: any) => p.url === url);
      if (!page) continue;
      const [px, py, pz] = at(page);
      let nearest = Infinity;
      for (const q of pages) {
        if (q === page) continue;
        const [qx, qy, qz] = at(q);
        nearest = Math.min(nearest, Math.hypot(px - qx, py - qy, pz - qz));
      }
      if (!Number.isFinite(nearest)) {
        // A 1-page workspace has no second page to measure `nearest` against:
        // derive `nearest` from the page's own chunk cloud span so `telescope`,
        // chunk `room` sizing, and open-page `reach` sizing still run.
        const ds = chs.map((c: any) => Math.hypot((c.fitX ?? c.x ?? 0) - px, (c.fitY ?? c.y ?? 0) - py, (c.fitZ ?? c.z ?? 0) - pz))
          .filter(Number.isFinite).sort((a: number, b: number) => a - b);
        const p90 = ds.length ? ds[Math.floor(ds.length * 0.9)] : 0;
        nearest = Math.max(60, p90 / 0.45, sceneR * 0.8);
      }
      const R = 0.45 * nearest;                 // the projector's NEIGHBOURHOOD
      // The telescope's bound is the larger of that and a share of the
      // SCENE (2026-10-06, measured: on johnwick.movie the neighbourhood was
      // 37 units against a raw p90 chunk distance of 31.5, so telescoping
      // could only shrink -- k 0.65 -- and the cluster stayed a small dense
      // ball; pages sit close in the page fit, and 0.45 x the gap is little).
      bounds.set(url, { B: Math.max(R, 0.35 * sceneR), R });
    }
    // ROOM for each open page, made by moving its NEIGHBOURS, never its own
    // chunks (2026-10-10: "get umapped within their url domain node's scope";
    // "force-directed post-umap ... with the original residual coordinates as
    // phantom coordinates to keep the nodes closer to their original
    // locations while enforcing collision ... with a radius/diameter safety
    // factor on collision spheres"). Measured on Monarch_butterfly: 26 of 192
    // chunks were nearer their own url node than any other. An open page
    // claims a sphere of its bound B; a closed page inside it is pushed out
    // radially to 2B + its radius (so every chunk within B of the open page
    // is nearer it than the neighbour), two open pages until their spheres
    // part. The moved page keeps its fit as `homeFit` -- the phantom it goes
    // back to when the open page closes (the restore at the top of this pass).
    // REMOVED 2026-10-12 (the reader, asked "should the room-pass ring be
    // removed?": "Remove it"): pushed out to 2B, the closed neighbours stood
    // on a shell around every open page -- the ring. Pages stay at their fit;
    // pages moved before glide home (the restore at the top of this pass).
    // Planted (`plantRoomRing`): the push, as it was.
    if (this.plantRoomRing && !this.plantNoRoom && bounds.size) {
      const open = [...bounds.entries()].sort((a, b) => b[1].B - a[1].B);
      for (const [url, { B }] of open) {
        const page = pages.find((p: any) => p.url === url);
        if (!page) continue;
        const [px, py, pz] = at(page);
        for (const q of pages) {
          if (q === page) continue;
          const qb = bounds.get(q.url);
          const rq = qb ? qb.B : drawnRadius({ ...q, val: q.fullVal ?? q.val }, relSize, media) * COLLIDER_SAFETY;
          const want = (qb ? B + qb.B : this.roomFactor * B + rq) * 1.02;
          const [qx, qy, qz] = at(q);
          let dx = qx - px, dy = qy - py, dz = qz - pz;
          let d = Math.hypot(dx, dy, dz);
          if (d >= want) continue;
          if (d < 1e-6) { dx = 1; dy = 0; dz = 0; d = 1; }
          if (!q.homeFit) { q.homeFit = [q.fitX ?? q.x, q.fitY ?? q.y, q.fitZ ?? q.z ?? 0]; q.homeAnchor = q.anchorPos; }
          const f = want / d;
          q.fitX = px + dx * f; q.fitY = py + dy * f; q.fitZ = pz + dz * f;
          // Its territory moves with it: `contain` holds a page near its
          // anchor, and an anchor left at the fit pulled every moved page
          // straight back (Monarch, 2026-10-11: targets ~288 out, drawn at
          // 57-111). The fit's own anchor is kept in `homeAnchor`.
          if (q.anchorPos) q.anchorPos = [q.fitX, q.fitY, q.fitZ];
          q.__freeUntil = performance.now() + 3000;
          this.roomStats.moved++;
        }
      }
    }
    // Url nodes the fit put ON each other -- identical content lands at one
    // point (2026-10-11: 30 coincident pairs, all copies of a fixture page
    // from two ports; the same article on two mirrors would do it) -- and,
    // pinned at rest, the collider never parts them (`G-21`). Their targets
    // are relaxed like a page's chunks: spheres at the safety factor, each
    // anchored to its fit. Planted: left where the fit put them.
    if (!this.plantPagesTogether && pages.length > 1) {
      const ordered = (window as any).__domvecPlantNoPageDeadband
        ? pages
        : pages.slice().sort((a: any, b: any) => (String(a.id) < String(b.id) ? -1 : String(a.id) > String(b.id) ? 1 : 0));
      const rawPos = ordered.map((q: any) => at(q) as V3);
      const seedPos = ordered.map((q: any, i: number) => {
        const r = rawPos[i];
        if (!(window as any).__domvecPlantNoPageDeadband && !this.plantRoomRing && Array.isArray(q.__partedAt) && Array.isArray(q.__partedFrom)
            && Math.hypot(r[0] - q.__partedFrom[0], r[1] - q.__partedFrom[1], r[2] - q.__partedFrom[2]) < 1e-3) {
          return [q.__partedAt[0], q.__partedAt[1], q.__partedAt[2]] as V3;
        }
        return r;
      });
      const radii = ordered.map((q: any) => drawnRadius({ ...q, val: q.fullVal ?? q.val }, relSize, media));
      // No root sphere here: a root out of reach, so only the collisions act.
      const rel = relaxCloud([1e12, 1e12, 1e12], seedPos, radii, 0, Infinity, { safety: COLLIDER_SAFETY, anchor: 0 });
      ordered.forEach((q: any, i: number) => {
        const [x, y, z] = rel.pos[i];
        const r = rawPos[i];
        q.__partedFrom = [r[0], r[1], r[2]];
        q.__partedAt = [x, y, z];
        if (Math.hypot(x - r[0], y - r[1], z - r[2]) < 1e-6) return;
        if (!q.homeFit) { q.homeFit = [r[0], r[1], r[2]]; q.homeAnchor = q.anchorPos; }
        q.fitX = x; q.fitY = y; q.fitZ = z;
        if (q.anchorPos) q.anchorPos = [x, y, z];
        this.roomStats.parted++;
      });
    }
    // A page at rest is calm-pinned, and the home force does not move a pinned
    // node: a target moved aside (or back to its phantom) was never reached --
    // Monarch's 669 chunks, 48 nearer their own url node (2026-10-11). Every
    // page whose drawn place is off its target GLIDES there.
    if (!this.plantNoRoom) {
      for (const q of pages) {
        if (!Number.isFinite(q.x) || !Number.isFinite(q.fitX)) continue;
        // A DEADBAND (2026-12-01 jitter): the parting pass lands a page in one
        // of two near-identical places on alternate calls (5-14 units apart, by
        // which neighbours were relaxed last time), and each was glided to --
        // the page and its cloud flipping every capture. A page moves only when
        // its target moves by more than half its drawn radius; a real refit
        // still moves it. Planted `__domvecPlantNoPageDeadband`: any move > 1.
        const band = (window as any).__domvecPlantNoPageDeadband ? 1
          : Math.max(1, 0.5 * drawnRadius({ ...q, val: q.fullVal ?? q.val }, relSize, media));
        if (Math.hypot(q.x - q.fitX, q.y - q.fitY, (q.z || 0) - (q.fitZ || 0)) > band) {
          this.glide(q, [q.fitX, q.fitY, q.fitZ ?? 0]);
          this.roomStats.glided++;
        }
      }
    }
    for (const [url, chunks] of byUrl) {
      const page = pages.find((p: any) => p.url === url);
      if (!page) continue;
      const bd = bounds.get(url);
      if (!bd) continue;
      const R = bd.R;
      const B = bd.B;
      const [px, py, pz] = at(page);
      // No exclusion sphere around the url node (2026-10-11: "Remove the
      // repulsion sphere entirely please", then "Giant clumping problem").
      // It was a third of the distance to the nearest url node, and it WIDENED
      // the page's bound to make room outside itself -- a wider bound is a
      // wider room per chunk, so chunks were no longer shrunk and drew at full
      // size, packed into a cloud. The chunks keep clear of the url node's
      // DRAWN body only, as any two nodes do (`telescope`, `relaxCloud`).
      // **Only a cloud whose inputs moved is telescoped again.** The pass runs
      // on every projection of ANY url, and re-telescoping (and relaxing)
      // every open page each time held the main thread: 5.2 s of 40 s on the
      // Julia forum went to `relaxCloud` under `applyProjected` while one
      // page streamed, and a hover's outline waited behind it (D-40: ours
      // p95 347 ms, 2026-10-19). The targets are a function of the url
      // node's place and drawn size, the bound, the scale, and each chunk's
      // fit and size -- all in the signature, a chunk's fit by whether it
      // still holds what the last pass gave it (`__tele`). Planted
      // `plantRetelescopeAll`: every open page, every time, as before.
      let vals = 0;
      for (const c of chunks) vals += c.val ?? 0;
      const effB = (!this.plantRetelescopeAll && !(window as any).__domvecPlantNoPageDeadband && Number.isFinite(page.__teleB) && Math.abs(B - page.__teleB) <= 0.08 * page.__teleB)
        ? page.__teleB : B;
      page.__teleB = effB;
      const sig = [Math.round(effB * 10), Math.round(px * 10), Math.round(py * 10), Math.round(pz * 10), page.val, Math.round(relSize * 1000), media ? 1 : 0, chunks.length, Math.round(vals * 1000)].join("|");
      const still = chunks.every((c: any) => c.__tele && c.__tele[0] === c.fitX && c.__tele[1] === c.fitY && c.__tele[2] === c.fitZ);
      if (!this.plantRetelescopeAll && page.__teleSig === sig && still) this.teleSkipped++;
      else { this.telescope(page, chunks, effB, relSize, media); page.__teleSig = sig; this.teleRan++; }
      // A floor, so a crowded page's chunks stay visible: the fixed collider
      // margin could eat the whole room and leave specks (val ~ 0).
      const floor = 0.35 * relSize;
      const room = Math.max(floor, ((this.plantNoTelescope ? R : B) * Math.cbrt(0.6 / chunks.length) - COLLIDER_MARGIN) / COLLIDER_SAFETY);
      for (const c of chunks) {
        if (c.fullVal === undefined) c.fullVal = c.val ?? 1;
        const r = drawnRadius({ ...c, val: c.fullVal }, relSize, media);
        const was = c.val;
        // Shrunk to the room when crowded; GROWN into it when the room is
        // larger, up to 2.5x the radius (2026-10-06, measured on
        // johnwick.movie: chunks drawn at 2.7 units with 6.9 of room each --
        // an open page read as a knot of specks).
        // Growth REVERTED (2026-10-06): up to 2.5x made johnwick's picture
        // billboards overlap ("Nodes are way too closely packed together
        // now"). Shrink-to-room only, as before.
        const grow = 1;
        c.val = r > room ? c.fullVal * Math.pow(room / r, 3) : c.fullVal * Math.pow(Math.max(1, grow), 3);
        if (!(Math.abs((was ?? 0) - c.val) <= 0.05 * c.val)) c.__freeUntil = performance.now() + 3000;
      }
      // The OPEN page's own node, too: drawn at full size its billboard's
      // collider was larger than the room the fit gives its chunks, and it
      // shoved every one out to a shell beyond it -- the forum's chunks sat at
      // 299 from their page where the fit put them at 75, 5 colliders off
      // (2026-09-28, in the app). Its collider may reach at most to its
      // nearest chunk's fit position; back to full size when it collapses.
      const fitD = chunks.map((c: any) => Math.hypot((c.fitX ?? c.x) - px, (c.fitY ?? c.y) - py, (c.fitZ ?? c.z ?? 0) - pz))
        .filter(Number.isFinite).sort((a: number, b: number) => a - b);
      if (fitD.length) {
        if (page.fullVal === undefined) page.fullVal = page.val ?? 1;
        const reach = Math.max(floor, (fitD[Math.floor(fitD.length * 0.1)] - COLLIDER_MARGIN) / COLLIDER_SAFETY);
        const ps = this.plantSmallPages ? 1 : Math.min(this.pageScale, 1.4);
        const rp = drawnRadius({ ...page, val: page.fullVal }, relSize, media) * this.nodeScale * ps;
        const was = page.val;
        page.val = this.holeOn() ? page.fullVal : (rp > reach ? page.fullVal * Math.pow(reach / rp, 3) : page.fullVal);
        // 250: "giant url nodes are still a problem" -- a page is drawn at most 3x a median chunk's
        // radius (val is a volume: 27x). Planted `__domvecPlantGiantPages`: uncapped.
        if (!(window as any).__domvecPlantGiantPages) { const u = this.unitVal(); if (u > 0) page.val = Math.min(page.val, u * 27); }
        if (was && Math.abs(was - page.val) > 0.05 * page.val) this.rescaleObject(page, was);
      }
      if (this.holeOn()) this.holeRoom(page, chunks, [px, py, pz], relSize, media);
      else for (const c of chunks) {
        // The hole switched off: what it moved goes back to the fit.
        if (c.__holed && Number.isFinite(c.fitX)) { c.__holed = false; this.glide(c, [c.fitX, c.fitY, c.fitZ ?? 0]); }
      }
    }
    // A page with no chunks drawn is closed: its node back to full size.
    for (const q of pages) {
      if (byUrl.has(q.url) || q.fullVal === undefined || q.val === q.fullVal) continue;
      const was = q.val;
      q.val = q.fullVal;
      this.rescaleObject(q, was);
    }
  }

  /** A chunk whose place the hole decides (see pullDelta): placed by holeRoom alone. */
  private holeOwns(n: any): boolean {
    return !(window as any).__domvecPlantHoleTwoAuthorities && !this.plantRawMoves && !!n?.__holed && this.holeOn() && n.level !== "page";
  }

  /** Every chunk of an open page shifted out by the page's drawn radius plus its own (G-94). */
  private holeRoom(page: any, chunks: any[], at: number[], relSize: number, media: boolean): void {
    const [px, py, pz] = at;
    const rp = this.drawnRadiusOf ? this.drawnRadiusOf(page) : drawnRadius(page, relSize, media);
    // ONE shift for the whole cloud -- the page's radius plus its largest
    // chunk's -- so the order by distance is the fit's exactly (a per-chunk
    // shift swapped 9 near neighbours on Radix_tree, run 7).
    let rcMax = 0;
    for (const c of chunks) if (!c.force && c.level !== "page") rcMax = Math.max(rcMax, this.drawnRadiusOf ? this.drawnRadiusOf(c) : drawnRadius(c, relSize, media));
    const hole = rp + rcMax;
    // The page radius this hole was cut at. A chunk later found inside the
    // page's sphere names whether the page's drawn radius moved since (G-21,
    // 2026-11-22: a Thunderbirds chunk 2.35 inside its page, a few seconds
    // after a reload, gone after the next pass).
    page.__holeR = rp; page.__holeAt = performance.now();
    let n = 0, inB = 0, inA = 0;
    for (const c of chunks) {
      if (c.force || !Number.isFinite(c.fitX) || c.level === "page") continue;
      // The place the chunk is DRAWN at, carried by the fit's move since it was
      // drawn -- not the raw fit. Shifting the raw fit fought the chunk relax:
      // relax drew a chunk at x=465, this glided it to fit+hole (~300), the
      // next relax drew it at 465 again, every capture (2026-12-05, B-249 on a
      // fresh page: 128 returning nodes). The hole is a keep-out constraint
      // on that place: a chunk already outside the page's sphere stays put.
      // Planted `__domvecPlantHoleFromFit`: the raw fit, always shifted.
      const fromFit = !!(window as any).__domvecPlantHoleFromFit;
      const dA = c.drawnAt, dF = c.drawnFit;
      const carried = !fromFit && Array.isArray(dA) && Array.isArray(dF);
      const fx = carried ? dA[0] + (c.fitX - dF[0]) : c.fitX;
      const fy = carried ? dA[1] + (c.fitY - dF[1]) : c.fitY;
      const fz = carried ? dA[2] + ((c.fitZ ?? 0) - dF[2]) : (c.fitZ ?? 0);
      let dx = fx - px, dy = fy - py, dz = fz - pz;
      let r = Math.hypot(dx, dy, dz);
      if (r < 1e-9) { dx = 1; dy = 0; dz = 0; r = (window as any).__domvecPlantHoleThrow ? 1e-9 : 1; }
      const rc = this.drawnRadiusOf ? this.drawnRadiusOf(c) : drawnRadius(c, relSize, media);
      if (r < rp + rc) inB++;
      const f = carried ? (r >= rp + rc ? 1 : (rp + rc) / Math.max(r, 1e-9)) : (r + hole) / Math.max(r, 1e-9);
      const to = [px + dx * f, py + dy * f, pz + dz * f];
      if (Math.hypot(to[0] - px, to[1] - py, to[2] - pz) < rp + rc - 1e-6) inA++;
      c.__holed = true;
      if (Math.abs((c.x ?? 0) - to[0]) + Math.abs((c.y ?? 0) - to[1]) + Math.abs((c.z ?? 0) - to[2]) > 1e-6) this.glide(c, to);
      n++;
    }
    this.holeStats = { pages: this.holeStats.pages + 1, chunks: n, inside_before: inB, inside_after: inA };
  }

  /** Planted: projector moves glide to the raw fit, never re-telescoped (the drift after every update). */
  plantRawMoves = false;

  /**
   * **The map, scaled -- never pushed** (PLUGIN_GOAL 107, G-324: "too much
   * intermediate force directed motion ... umap-collision-scaled only with
   * force directed live scan diffs not yet mapped"). Every MAPPED node is
   * drawn at `mapScale` x its fit and goes there directly -- a new node
   * appears there, a moved fit glides there -- and overlaps are answered by
   * ONE factor that spreads the whole map apart, never by forces shoving
   * nodes about. Only force nodes (live-scan diffs the fit has not placed)
   * keep forces. Planted `plantForceMapped`: home/contain/collide as before.
   */
  plantForceMapped = false;
  mapScale = 1;
  scaledStats: any = { runs: 0, scale: 1, mapped: 0, overlapping_at_1: 0, left_overlapping: 0, coincident: 0, jumped: 0, glided: 0 };
  private mapScaleN = 0;
  private mapScaleSig = "";
  private mapScaleAt = 0;
  /** The scaled map is an OPTION, off (PLUGIN_GOAL 127, 2026-11-02: "nodes
   *  seem out of view with umap-only which is expected. we'll revert to our
   *  original older layout with more features"). */
  useScaledMap = false;  // OFF again 2026-11-08: ON put nodes at fit x 34..3,475, out of view ("no nodes in view anywhere") -- the scale rule needs the camera fitted to it first
  get scaledMode(): boolean { return this.useScaledMap && !this.plantForceMapped; }
  /** Where a mapped node is drawn: its fit, scaled about the map's origin --
   *  and nothing else: no node is nudged (PLUGIN_GOAL 121). */
  mapTarget(n: any): number[] {
    const s = this.mapScale;
    return [n.fitX * s, n.fitY * s, (n.fitZ ?? 0) * s];
  }
  /** One factor for the whole map, STRICT (PLUGIN_GOAL 119: "there are no
   *  overlaps because umap scaling is for collisions strictly. even if the
   *  two closest nodes are just touching at a point"): the smallest at which
   *  no two mapped nodes overlap, as drawn -- the closest pair just touching.
   *  Pairs apart at scale 1 only get further apart, so only the pairs
   *  touching at 1 are asked. No cap, and no node moved off its fit ("No
   *  nudging nodes", item 121): two nodes the fit put on ONE point cannot be
   *  parted by any scale, and are counted `coincident`, never moved. */
  private computeMapScale(nodes: any[]): number {
    const m = nodes.filter((n) => !n.force && Number.isFinite(n.fitX) && Number.isFinite(n.fitY));
    const N = m.length;
    this.mapScaleN = N;
    if (N < 2) return this.mapScale;
    const R = m.map((n) => Math.max(1e-6, this.drawnRadiusOf(n)) * COLLIDER_SAFETY + COLLIDER_MARGIN);
    const sorted = R.slice().sort((a, b) => a - b);
    const cell = Math.max(1e-3, 2 * sorted[Math.floor(0.99 * (N - 1))]);
    const key = (x: number, y: number, z: number) => x + "," + y + "," + z;
    const grid = new Map<string, number[]>();
    const P = m.map((n) => [n.fitX, n.fitY, n.fitZ ?? 0]);
    P.forEach((p, i) => {
      const k = key(Math.floor(p[0] / cell), Math.floor(p[1] / cell), Math.floor(p[2] / cell));
      const l = grid.get(k); if (l) l.push(i); else grid.set(k, [i]);
    });
    // The closest pair decides: the scale is the LARGEST need/distance over
    // every pair overlapping at 1, so at it every pair is clear and that pair
    // just touches. A pair on one point (distance 0) no scale parts: counted.
    let s = 1, overlapping = 0, coincident = 0;
    P.forEach((p, i) => {
      const cx = Math.floor(p[0] / cell), cy = Math.floor(p[1] / cell), cz = Math.floor(p[2] / cell);
      for (let ox = -1; ox <= 1; ox++) for (let oy = -1; oy <= 1; oy++) for (let oz = -1; oz <= 1; oz++) {
        for (const j of grid.get(key(cx + ox, cy + oy, cz + oz)) || []) {
          if (j <= i) continue;
          const need = R[i] + R[j];
          const d = Math.hypot(p[0] - P[j][0], p[1] - P[j][1], p[2] - P[j][2]);
          if (d >= need) continue;
          overlapping++;
          if (d <= 0) { coincident++; continue; }
          if (need / d > s) s = need / d;
        }
      }
    });
    this.scaledStats.runs++;
    this.scaledStats.mapped = N;
    this.scaledStats.overlapping_at_1 = overlapping;
    this.scaledStats.coincident = coincident;
    this.scaledStats.left_overlapping = coincident;
    this.scaledStats.scale = Math.round(s * 1e6) / 1e6;
    return s;
  }
  /** The census G-324's check reads: mapped nodes overlapping where they are
   *  DRAWN now, by the same radius rule the scale is chosen with. */
  overlapCensus(): { mapped: number; overlapping_pairs: number; coincident: number; worst: number; scale: number } {
    const nodes = ((this.graph as any)?.graphData?.().nodes || []) as any[];
    const m = nodes.filter((n) => !n.force && Number.isFinite(n.fitX) && Number.isFinite(n.x));
    const R = m.map((n) => Math.max(1e-6, this.drawnRadiusOf(n)) * COLLIDER_SAFETY + COLLIDER_MARGIN);
    const N = m.length;
    if (N < 2) return { mapped: N, overlapping_pairs: 0, coincident: 0, worst: 0, scale: this.mapScale };
    const cell = Math.max(1e-3, 2 * R.slice().sort((a, b) => a - b)[Math.floor(0.99 * (N - 1))]);
    const grid = new Map<string, number[]>();
    const key = (x: number, y: number, z: number) => x + "," + y + "," + z;
    m.forEach((n, i) => { const k = key(Math.floor(n.x / cell), Math.floor(n.y / cell), Math.floor((n.z || 0) / cell)); const l = grid.get(k); if (l) l.push(i); else grid.set(k, [i]); });
    let pairs = 0, coincident = 0, worst = 0;
    m.forEach((n, i) => {
      const cx = Math.floor(n.x / cell), cy = Math.floor(n.y / cell), cz = Math.floor((n.z || 0) / cell);
      for (let ox = -1; ox <= 1; ox++) for (let oy = -1; oy <= 1; oy++) for (let oz = -1; oz <= 1; oz++) {
        for (const j of grid.get(key(cx + ox, cy + oy, cz + oz)) || []) {
          if (j <= i) continue;
          const d = Math.hypot(n.x - m[j].x, n.y - m[j].y, (n.z || 0) - (m[j].z || 0));
          const need = R[i] + R[j];
          // A pair just touching is clear (item 119); a hair inside it is float noise.
          if (d < need * (1 - 1e-6)) { pairs++; if (d <= 0) coincident++; worst = Math.max(worst, (need - d) / need); }
        }
      }
    });
    return { mapped: N, overlapping_pairs: pairs, coincident, worst: Math.round(worst * 1000) / 1000, scale: this.mapScale };
  }
  /** Re-derive the scale when the map has grown by a sixth (or `force`).
   *  STRICT: any larger scale is adopted at once -- a smaller one only past a
   *  tenth, so the map does not breathe on every newcomer. */
  plantScaleBreathes = false;
  mapSettleMs = 2000;
  private mapPendingSig = "";
  private mapPendingAt = 0;
  private rescaleMap(force = false): void {
    if (!this.graph || !this.scaledMode) return;
    // Looked at twice a second, not every tick: the size sum is O(nodes).
    const now = performance.now();
    if (!force && now - this.mapScaleAt < 500) return;
    this.mapScaleAt = now;
    const nodes = this.graph.graphData().nodes as any[];
    // Re-derived when the mapped set OR any node's drawn size changes: page
    // and chunk sizes settle after the scale is first chosen, and a scale
    // kept from the old sizes left 6 pairs overlapping (G-324, run 45).
    let mapped = 0, reach = 0;
    for (const n of nodes) if (!n.force && Number.isFinite(n.fitX)) { mapped++; reach += this.drawnRadiusOf(n); }
    const sig = mapped + "|" + Math.round(reach * 1000);
    if (!force && this.mapScaleSig === sig) return;
    // ONE settled post-process, time-bounded (2026-11-08, 141: "a singular
    // post-process that ensures stability/convergence on constraints within a
    // limited time bound ... Shouldn't mean basically gaseous chunks moving
    // erratically forever"). Re-derived every 500 ms while a scan streamed,
    // the scale swung 34 -> 73 -> 44 -> 34 in 5 s and every mapped node jumped
    // with it (1,592 of 1,600 moved in 5 s). Now: only once the mapped set has
    // been still for `mapSettleMs`, and never smaller within a load -- a
    // monotone step, so it converges. Planted `plantScaleBreathes`.
    if (!force && !this.plantScaleBreathes) {
      if (this.mapPendingSig !== sig) { this.mapPendingSig = sig; this.mapPendingAt = now; return; }
      if (now - this.mapPendingAt < this.mapSettleMs) return;
    }
    this.mapScaleSig = sig;
    const s = this.computeMapScale(nodes);
    if (this.plantScaleBreathes) { if (force || s > this.mapScale || s < 0.9 * this.mapScale) this.mapScale = s; }
    else if (force || s > this.mapScale) { this.mapScale = s; this.scaledStats.steps = (this.scaledStats.steps || 0) + 1; }
  }
  private mapNewcomers(nodes: any[]): void {
    for (const n of nodes) {
      if (n.__mapped || n.force || n.__glide || n.__spreadHome || !Number.isFinite(n.fitX) || !Number.isFinite(n.fitY)) continue;
      const t = this.mapTarget(n);
      n.x = n.fx = t[0]; n.y = n.fy = t[1]; n.z = n.fz = t[2];
      n.vx = 0; n.vy = 0; n.vz = 0;
      n.__mapped = true; n.__calm = false;
      this.scaledStats.jumped++;
    }
  }
  /** Every mapped node held at its scaled place: a newcomer appears there, a
   *  node whose place moved glides there. No force touches a mapped node. */
  private enforceMap(nodes: any[]): void {
    for (const n of nodes) {
      if (n.force || n.__glide || n.__spreadHome || !Number.isFinite(n.fitX) || !Number.isFinite(n.fitY)) continue;
      const t = this.mapTarget(n);
      if (!n.__mapped || !Number.isFinite(n.x)) {
        n.x = n.fx = t[0]; n.y = n.fy = t[1]; n.z = n.fz = t[2];
        n.vx = 0; n.vy = 0; n.vz = 0;
        n.__mapped = true; n.__calm = false;
        this.scaledStats.jumped++;
        continue;
      }
      if (Math.abs((n.fx ?? n.x) - t[0]) + Math.abs((n.fy ?? n.y) - t[1]) + Math.abs((n.fz ?? n.z ?? 0) - t[2]) > 1e-3) {
        this.glide(n, t);
        this.scaledStats.glided++;
      } else if (n.fx == null) {
        n.fx = t[0]; n.fy = t[1]; n.fz = t[2];
      }
    }
  }
  /** Planted: the fit's raw radii (a dense core), and no relaxation (overlaps, chunks inside the url node). */
  plantNoUniform = false;
  plantNoRelax = false;
  /** Planted: open pages make no room -- their clouds reach into their neighbours (D-49). */
  plantNoRoom = false;
  plantFitInChunkView = false;
  /** Planted (G-94 with G-188): spacing measured without the node scale. */
  plantUnscaledSpacing = false;
  /** Planted (G-82): a pin on a chunk drawn through another finds no node, as before. */
  plantNoPinAlias = false;
  /** Planted (G-95): a page click unfolds step-wise and never collapses, as before. */
  plantUnfoldOnClick = false;
  fitSkipped = 0;
  /** Planted: the room pass pushes closed neighbours out to a shell -- the ring (removed 2026-10-12). */
  plantRoomRing = false;
  /** How far a closed neighbour is moved from an open page, in its bound B:
   *  2 guarantees every chunk is nearer its own url node than the neighbour. */
  roomFactor = 2;
  roomStats = { moved: 0, glided: 0, parted: 0 };

  /** Planted by the telescope's check: chunks at their raw fit (the packed ball). */
  plantNoTelescope = false;
  // ---- G-241: the code property graph's edges in the view ----------------
  /** Which code edge kinds are drawn. */
  codeEdgeKinds: Record<"CALLS" | "INHERITS", boolean> = { CALLS: true, INHERITS: true };
  static CODE_EDGE_COLOR: Record<string, string> = { CALLS: "#f5a623", INHERITS: "#7ed321" };
  /** Per open code page, its edges by node id (from `/cpg_edges`). */
  private codeEdges = new Map<string, { source: string; target: string; kind: string }[]>();
  codeEdgeStats = { pages: 0, fetched: 0, drawn: { CALLS: 0, INHERITS: 0 } as Record<string, number> };
  private codeEdgeButtons: HTMLElement[] = [];
  private showCodeButtons(on: boolean): void {
    for (const b of this.codeEdgeButtons) { const d = on ? "" : "none"; if (b.style.display !== d) b.style.display = d; }
  }
  /**
   * **Special files as nodes** (PLUGIN_GOAL 186k, 2026-10-18). A file a page
   * links to -- a model (.gguf), a table (.csv), JSON, an archive, a PDF --
   * is drawn as its own node hung from the chunk whose line links it, in its
   * kind's colour; its panel shows the file and a download field that ASKS
   * before it fetches anything ("prompt the user before applying a download
   * on-click"). Planted `plantNoFileNodes`: no file is drawn.
   */
  plantNoFileNodes = false;
  fileStats = { pages: 0, drawn: 0, downloads_asked: 0, downloads_confirmed: 0, downloads_cancelled: 0 };
  private filesLoadedAt = new Map<string, number>();
  static FILE_COLOURS: Record<string, string> = { model: "#c58af9", weights: "#c58af9", table: "#81c995",
                                                  json: "#fdd663", archive: "#f28b82", pdf: "#78d9ec" };
  private async loadFiles(url: string): Promise<void> {
    if (this.plantNoFileNodes || !url || /^(code|vault):\/\//.test(url)) return;
    const k = url.split("#")[0];
    const at = this.filesLoadedAt.get(k) || 0;
    if (performance.now() - at < 60000) return;
    this.filesLoadedAt.set(k, performance.now());
    const got: any = await this.sidecar.files(k).catch(() => null);
    const files: any[] = (got && Array.isArray(got.files)) ? got.files : [];
    if (!files.length || !this.graph) return;
    this.fileStats.pages++;
    for (const f of files) {
      this.ensureUnitNode({ id: "file:" + f.key, url: f.url, virtual: true, parentId: f.cid, name: f.name,
                            color: GraphView.FILE_COLOURS[f.kind] || "#e8eaed", fileRef: f });
      this.fileStats.drawn++;
    }
  }
  /** A file node's panel: what the file is, and a download that asks first. */
  private renderFilePanel(node: any, body: HTMLElement, addr: HTMLElement): void {
    const f = node.fileRef;
    addr.setText(`${f.url} : ${f.xpath || "/"}`);
    addr.setAttr("title", `${f.url} : ${f.xpath || "/"}`);
    const box = body.createDiv({ cls: "domvec-file" });
    box.createDiv({ cls: "domvec-file-kind", text: `${f.kind} \u00b7 ${f.ext}` });
    box.createDiv({ cls: "domvec-file-name", text: f.label && f.label !== f.name ? `${f.name} \u2014 ${f.label}` : f.name });
    const link = box.createEl("a", { cls: "domvec-file-href", text: f.href, href: f.href });
    link.setAttr("target", "_blank");
    const size = box.createDiv({ cls: "domvec-file-size", text: "size: asking the server\u2026" });
    let bytes: number | null = null;
    void this.sidecar.fileHead(f.href).then((h: any) => {
      bytes = h && typeof h.size === "number" ? h.size : null;
      size.setText(bytes !== null ? `size: ${GraphView.fmtBytes(bytes)}` : `size: unknown${h && h.error ? " (" + h.error + ")" : ""}`);
    });
    const dest = f.kind === "model" ? "the model directory (~/.cache/gpt4all), installed as a model"
      : f.kind === "pdf" ? "the workspace, then chunked into the store like a page" : "the workspace's downloads/ folder";
    const row = box.createDiv({ cls: "domvec-file-actions" });
    const field = row.createSpan({ cls: "domvec-file-dl", text: "download" });
    const status = box.createDiv({ cls: "domvec-file-status" });
    field.onpointerdown = (e: PointerEvent) => e.stopPropagation();
    field.onclick = (e: MouseEvent) => {
      e.stopPropagation();
      // ASK first: name, size, destination -- and nothing is sent until the
      // reader confirms.
      this.fileStats.downloads_asked++;
      row.empty();
      row.createSpan({ cls: "domvec-file-ask",
        text: `Download ${f.name}${bytes !== null ? " (" + GraphView.fmtBytes(bytes) + ")" : ""} to ${dest}?` });
      const yes = row.createSpan({ cls: "domvec-file-dl", text: "confirm" });
      const no = row.createSpan({ cls: "domvec-file-dl", text: "cancel" });
      for (const b of [yes, no]) b.onpointerdown = (ev: PointerEvent) => ev.stopPropagation();
      no.onclick = (ev: MouseEvent) => {
        ev.stopPropagation();
        this.fileStats.downloads_cancelled++;
        row.empty(); row.appendChild(field);
      };
      yes.onclick = async (ev: MouseEvent) => {
        ev.stopPropagation();
        this.fileStats.downloads_confirmed++;
        row.empty();
        const started: any = await this.sidecar.download(f.href, f.kind, f.name);
        if (!started || started.error) { status.setText(`not started: ${started ? started.error : "the sidecar did not answer"}`); return; }
        const tick = async () => {
          const st: any = await this.sidecar.downloadStatus(f.href);
          if (!st) return;
          if (st.state === "running") {
            status.setText(`downloading ${GraphView.fmtBytes(st.bytes || 0)}${st.total ? " of " + GraphView.fmtBytes(st.total) : ""}`);
            window.setTimeout(tick, 1000);
          } else if (st.state === "done") {
            status.setText(`saved: ${st.path}` + (st.indexed ? ` -- chunked: ${st.indexed.chunks} chunks` : ""));
          } else if (st.state === "error") {
            status.setText(`failed: ${st.error}`);
          }
        };
        void tick();
      };
    };
  }
  static fmtBytes(n: number): string {
    return n >= 1e9 ? (n / 1e9).toFixed(2) + " GB" : n >= 1e6 ? (n / 1e6).toFixed(1) + " MB" : n >= 1e3 ? (n / 1e3).toFixed(0) + " KB" : n + " B";
  }

  /**
   * **A chunk's knowledge graph, drawn** (G-264, G-260; PLUGIN_GOAL 186h,
   * 186l): its entities as small nodes hung from the chunk -- force-directed
   * about it, no embedding of their own -- and its triples as lines between
   * them (drawn, never forces, like G-241's code edges). Planted `plantNoKg`.
   */
  plantNoKg = false;
  kgStats = { asked: 0, done: 0, entities: 0, triples_drawn: 0, last_error: "", last_s: 0 };
  private kgEdges = new Map<string, { source: string; target: string; p: string }[]>();
  static KG_COLOUR = "#ffb86c";
  async chunkTriples(node: any, button?: HTMLElement): Promise<any> {
    const cid = String(node.id), url = String(node.url || "");
    this.kgStats.asked++;
    const say = (t: string) => { if (button) button.setText(t); };
    let triples: { s: string; p: string; o: string }[] = [];
    let entities: Record<string, { type: string; name: string }> = {};
    if (url.startsWith("code://")) {
      say("triples\u2026");
      const got: any = await this.sidecar.codeKg(url).catch(() => null);
      const payload: any = await this.chunkPayload(cid);
      // The chunk's SCOPE: a code chunk sits on an element under its class or
      // function (`/module/class/code`), the triples at the scope's own
      // address and below (`/module/class/function[2]`). Cut back to the last
      // module / class / function step; `[1]` dropped as the CPG spells it.
      const steps = String((payload && payload.xpath) || "").replace(/\[1\](?=\/|$)/g, "").split("/");
      while (steps.length > 1 && !/^(module|class|function)(\[\d+\])?$/.test(steps[steps.length - 1])) steps.pop();
      const xp = steps.join("/");
      const mine = ((got && got.triples) || []).filter((t: any) => {
        const at = String(t.at || "").split("|")[1] || "";
        return !xp || at === xp || at.startsWith(xp + "/");
      }).slice(0, 120);
      for (const t of mine) {
        entities[t.s] = entities[t.s] || { type: "code", name: t.s };
        entities[t.o] = entities[t.o] || { type: "code", name: t.o };
        triples.push({ s: t.s, p: t.p, o: t.o });
      }
    } else {
      say("triples: reading\u2026");
      const job: any = await this.sidecar.modelRun({ role: "triplex", cid });
      if (!job || !job.id) { this.kgStats.last_error = "not started"; say("triples: not started"); return null; }
      let st: any = null;
      for (let i = 0; i < 180; i++) {
        await new Promise((r) => window.setTimeout(r, 1000));
        st = await this.sidecar.modelJob(job.id);
        if (st && st.state !== "running") break;
        say(`triples: reading ${i + 1}s`);
      }
      const v = st && st.result && st.result.value;
      if (!v) { this.kgStats.last_error = (st && st.error) || "no answer"; say("triples: " + this.kgStats.last_error.slice(0, 40)); return st; }
      this.kgStats.last_s = st.s || 0;
      for (const [k, e] of Object.entries(v.entities || {})) entities[(e as any).name] = { type: (e as any).type, name: (e as any).name };
      triples = (v.triples || []).map((t: any) => ({ s: t.s, p: t.p, o: t.o }));
    }
    const ids: Record<string, string> = {};
    for (const [name, e] of Object.entries(entities)) {
      const id = `kg:${cid}:${name}`;
      ids[name] = id;
      this.ensureUnitNode({ id, url, virtual: true, parentId: cid, name: `${e.type}: ${name}`, color: GraphView.KG_COLOUR,
                            kgEntity: { cid, name, type: e.type, triples: triples.filter((t) => t.s === name || t.o === name) } });
    }
    this.kgEdges.set(cid, triples.filter((t) => ids[t.s] && ids[t.o] && t.s !== t.o).map((t) => ({ source: ids[t.s], target: ids[t.o], p: t.p })));
    this.kgStats.done++;
    this.kgStats.entities += Object.keys(entities).length;
    this.batchDirty = true;
    say(`triples: ${Object.keys(entities).length} entities, ${triples.length} triples`);
    return { entities: Object.keys(entities).length, triples: triples.length };
  }
  /**
   * **The signal flow, drawn** (G-292; PLUGIN_GOAL item 44: "we need to prove
   * the signal flow ... rendering works live, and that live rendering is in
   * real-time"; RESERVOIR_DESIGN §5, DM §6.6.4; UR O.16: undirected lines).
   * Every recorded run is a forward call, its inputs -> its cell note: drawn
   * as a line from each input's node (the chunk, else its page) to the cell
   * note's node, which UMAP placed (G-291). A run that just fired PULSES its
   * lines for `signalPulseMs` -- bright, fading -- so a run is seen as it
   * happens. Loaded from `/signal`; a run in this session is added at once.
   * Planted `plantNoSignal`.
   */
  signalEdges: { note: string; cid: string; url: string; at: number }[] = [];
  private signalFired = new Map<string, number>();
  /** Notes whose fired run has been DRAWN: the pulse starts when it can be seen. */
  private signalSeen = new Set<string>();
  signalPulseMs = 2000;
  signalStats = { loaded: 0, drawn: 0, pulsing: 0, fired: 0 };
  plantNoSignal = false;
  static SIGNAL_COLOUR = "#ffd27a";
  async loadSignal(): Promise<number> {
    const got = await this.sidecar.signal();
    if (!got || !Array.isArray(got.edges)) return 0;
    this.signalEdges = got.edges.map((e: any) => ({ note: String(e.note), cid: String(e.cid), url: String(e.url || ""), at: Number(e.at) || 0 }));
    this.signalStats.loaded = this.signalEdges.length;
    this.batchDirty = true;
    return this.signalEdges.length;
  }
  /** A cell just ran (main.ts): its input edges added and set pulsing. */
  signalRun(note: string, inputs: { cid: string; url: string }[]): void {
    const at = Date.now() / 1000;
    for (const i of inputs) if (i && i.cid) this.signalEdges.unshift({ note, cid: String(i.cid), url: String(i.url || ""), at });
    this.signalFired.set(note, performance.now());
    this.signalSeen.delete(note);
    this.signalStats.fired++;
    this.batchDirty = true;
  }
  /**
   * **Readouts on the perimeter, and the bisector** (G-282; RESERVOIR_DESIGN
   * §5; DM §6.6.1, §6.6.4; UR P.3-P.10). A cell note is its graph's READOUT
   * (its stored output is the terminal value): it is placed on the cloud's
   * outer shell, along its own UMAP bearing from the centre, so its angle is
   * still the fit's. Between the centroid of the run's inputs and the readout
   * stands ONE bisector node per graph; the signal flows input -> bisector ->
   * readout, a network independent of the fit. A click on the bisector opens
   * the graph in 2D (the cell note in graph form), another closes it.
   * Planted `plantNoPerimeter`, `plantNoBisector`.
   */
  plantNoPerimeter = false;
  plantNoBisector = false;
  /**
   * Rank-dominance collapse, generalised to the bisector (UR Q.3-Q.5): a
   * right-click on a bisector folds what it dominates -- its graph's input
   * and readout lines -- and leaves it standing alone, ringed; another
   * unfolds. Kept per graph. Planted `plantNoDominance`.
   */
  foldedGraphs = new Set<string>();
  plantNoDominance = false;
  toggleDominance(note: string): boolean {
    if (this.plantNoDominance) return false;
    if (this.foldedGraphs.has(note)) this.foldedGraphs.delete(note); else this.foldedGraphs.add(note);
    const b = this.bisectors.get(note);
    if (b) b.mesh.scale.setScalar(this.foldedGraphs.has(note) ? 1.8 : 1);
    this.batchDirty = true;
    return true;
  }
  perimeterStats = { readouts: 0, bisectors: 0, shell_r: 0, opened: 0, closed: 0 };
  /** Each graph's bisector: its note, its point, its mesh. */
  bisectors = new Map<string, { at: { x: number; y: number; z: number }; mesh: any }>();
  private bisectorGroup: any = null;
  private shell: { cx: number; cy: number; cz: number; r: number; at: number } | null = null;
  /** The cloud's centre and outer radius (the 98th percentile distance), every 5 s at most. */
  private shellOf(nodes: any[]): { cx: number; cy: number; cz: number; r: number } {
    const now = performance.now();
    if (this.shell && now - this.shell.at < 5000) return this.shell;
    let n = 0, cx = 0, cy = 0, cz = 0;
    const step = Math.max(1, Math.floor(nodes.length / 4000));
    for (let i = 0; i < nodes.length; i += step) {
      const q = nodes[i];
      if (q.__perim || !Number.isFinite(q.x)) continue;
      cx += q.x; cy += q.y; cz += q.z || 0; n++;
    }
    if (!n) return { cx: 0, cy: 0, cz: 0, r: 1 };
    cx /= n; cy /= n; cz /= n;
    const ds: number[] = [];
    for (let i = 0; i < nodes.length; i += step) {
      const q = nodes[i];
      if (q.__perim || !Number.isFinite(q.x)) continue;
      ds.push(Math.hypot(q.x - cx, q.y - cy, (q.z || 0) - cz));
    }
    ds.sort((a, b) => a - b);
    const r = ds[Math.floor(ds.length * 0.98)] || 1;
    this.shell = { cx, cy, cz, r, at: now };
    this.perimeterStats.shell_r = Math.round(r);
    return this.shell;
  }
  private toPerimeter(t: any, nodes: any[]): void {
    const sh = this.shellOf(nodes);
    // The bearing is the FIT's (its UMAP place), not wherever it was moved.
    const fx = Number.isFinite(t.fitX) ? t.fitX : t.x, fy = Number.isFinite(t.fitY) ? t.fitY : t.y, fz = Number.isFinite(t.fitZ) ? t.fitZ : (t.z || 0);
    let dx = fx - sh.cx, dy = fy - sh.cy, dz = fz - sh.cz;
    const d = Math.hypot(dx, dy, dz) || 1;
    dx /= d; dy /= d; dz /= d;
    const R = sh.r * 1.05;
    const x = sh.cx + dx * R, y = sh.cy + dy * R, z = sh.cz + dz * R;
    if (t.__perim && Math.abs(t.x - x) + Math.abs(t.y - y) + Math.abs((t.z || 0) - z) < 1e-3) return;
    t.x = t.fx = x; t.y = t.fy = y; t.z = t.fz = z;
    t.__perim = true;
  }
  /**
   * The flight plan DRAWN (G-275: "we can also draw flight plans for various
   * searches and anchored nodes within different modes"): a path through the
   * plan's targets in order, the leg being flown brighter. Drawn in both
   * modes; in the map view the plan holds and only the ego view flies it
   * (`UserAgent.tick`). Rebuilt only when the plan, its leg or its nodes'
   * places change -- a still plan costs a frame nothing.
   */
  /** G-205: the browser centroid node and its rays to the artifact's results. */
  browseCentroid = new BrowseCentroid(
    () => (window as any).__domvecBrowseCard?.current?.() ?? null,
    () => { (this.app as any).plugins?.getPlugin?.("domvec-bridge")?.openBrowseCard?.(); });
  /** 230 a: an ego note's orb (227) in world coordinates, or null when the
   *  craft draws no orb for it. */
  egoOrbWorld(url: string): number[] | null {
    const body: any = (this.craft as any)?.body;
    if (!body || !body.visible || !(this.craft as any)?.bodyStats?.shown) return null;
    const path = GraphView.egoPath(url);
    for (const s of body.children) {
      const n = (s as any).__orbOf;
      if (n && n.path === path) { const v = new THREE.Vector3(); s.getWorldPosition(v); return [v.x, v.y, v.z]; }
    }
    return null;
  }
  private planGroup: any = null;
  private planKey = "";
  planDrawn = { points: 0, current: -1, mode: "", rebuilt: 0 };
  /** Planted (G-275): the plan is flown but never drawn. */
  plantNoPlanDraw = false;
  private drawPlan(g: any): void {
    const a = this.agent;
    const nodes = (a.plan || []).filter((n: any) => n && Number.isFinite(n.x));
    const show = nodes.length >= 2 && !this.plantNoPlanDraw;
    if (!show) {
      if (this.planGroup) this.planGroup.visible = false;
      this.planDrawn.points = 0; this.planDrawn.current = -1; this.planDrawn.mode = a.mode;
      return;
    }
    if (!this.planGroup) {
      this.planGroup = new THREE.Group();
      const path = new THREE.Line(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: 0x8fd3ff, transparent: true, opacity: 0.6 }));
      const leg = new THREE.Line(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: 0xffffff }));
      this.planGroup.add(path, leg);
      g.scene().add(this.planGroup);
    }
    if (this.planGroup.parent !== g.scene()) g.scene().add(this.planGroup);
    this.planGroup.visible = true;
    const key = a.planAt + "|" + nodes.map((n: any) => `${Math.round(n.x)},${Math.round(n.y)},${Math.round(n.z || 0)}`).join(";");
    if (key !== this.planKey) {
      this.planKey = key;
      const pts = nodes.map((n: any) => new THREE.Vector3(n.x, n.y, n.z || 0));
      const [path, leg] = this.planGroup.children;
      path.geometry.dispose(); path.geometry = new THREE.BufferGeometry().setFromPoints(pts);
      const i = a.planAt;
      const legPts = i > 0 && i < pts.length ? [pts[i - 1], pts[i]] : [];
      leg.geometry.dispose(); leg.geometry = new THREE.BufferGeometry().setFromPoints(legPts);
      leg.visible = legPts.length === 2;
      this.planDrawn.rebuilt++;
    }
    this.planDrawn.points = nodes.length; this.planDrawn.current = a.planAt; this.planDrawn.mode = a.mode;
  }

  private bisectorMesh(note: string): any {
    const g: any = this.graph;
    if (!g) return null;
    if (!this.bisectorGroup) { this.bisectorGroup = new THREE.Group(); g.scene().add(this.bisectorGroup); }
    // A redraw builds a new scene: the bisectors rejoin it (as the craft does).
    if (this.bisectorGroup.parent !== g.scene()) g.scene().add(this.bisectorGroup);
    let b = this.bisectors.get(note);
    if (!b) {
      const mesh = new THREE.Mesh(new THREE.SphereGeometry(2.4, 16, 12), new THREE.MeshBasicMaterial({ color: GraphView.SIGNAL_COLOUR }));
      (mesh as any).__bisector = note;
      this.bisectorGroup.add(mesh);
      b = { at: { x: 0, y: 0, z: 0 }, mesh };
      this.bisectors.set(note, b);
    }
    return b;
  }
  private downAt: number[] | null = null;
  /** The bisector under a screen point, by the scene's own raycaster. */
  bisectorAt(clientX: number, clientY: number): string | null {
    const g: any = this.graph;
    if (!g || !this.bisectorGroup || !this.bisectorGroup.children.length) return null;
    const el: HTMLElement = g.renderer().domElement, r = el.getBoundingClientRect();
    const ndc = new THREE.Vector2(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1);
    const rc = new THREE.Raycaster();
    rc.setFromCamera(ndc, g.camera());
    const hits = rc.intersectObjects(this.bisectorGroup.children, false);
    return hits.length ? (hits[0].object as any).__bisector : null;
  }
  /** A click on a bisector: its graph opened in 2D, or closed if open. */
  toggleBisector(note: string): "opened" | "closed" | "none" {
    // On the 2D plane, as every panel is (PLUGIN_GOAL 65), never a split.
    const desk: any = (window as any).__domvecPlane;
    if (desk?.panelOf(note)) { desk.closePath(note); this.perimeterStats.closed++; return "closed"; }
    const leaves = this.app.workspace.getLeavesOfType("markdown").filter((l: any) => l.view?.file?.path === note);
    if (leaves.length) { for (const l of leaves) l.detach(); this.perimeterStats.closed++; return "closed"; }
    const f = this.app.vault.getAbstractFileByPath(note);
    if (!f) return "none";
    const leaf = desk && this.plane() ? desk.leaf() : this.app.workspace.getLeaf("split");
    void (leaf as any).openFile(f, { state: { mode: "source", source: false } });
    this.perimeterStats.opened++;
    return "opened";
  }

  private drawableSignalEdges(nodes: any[]): any[] {
    if (this.plantNoSignal || !this.signalEdges.length) { this.signalStats.drawn = 0; return []; }
    const byId = new Map<string, any>();
    for (const n of nodes) byId.set(String(n.id), n);
    const vault = this.app.vault.getName();
    const now = performance.now();
    const out: any[] = [];
    const seen = new Set<string>();
    let pulsing = 0;
    const graphs = new Map<string, { t: any; srcs: any[]; alpha: number }>();
    for (const e of this.signalEdges) {
      const key = e.note + "|" + e.cid;
      if (seen.has(key)) continue;
      seen.add(key);
      const t = byId.get("page:vault://" + vault + "/" + e.note);
      const src = byId.get(e.cid) || (e.url ? byId.get("page:" + e.url) : null);
      if (!src || !t || src === t) continue;
      // A cell's note reaches 3D only once its readout is stored and the note
      // re-indexed (G-291, ~8 s): the pulse starts when its lines first draw.
      if (this.signalFired.has(e.note) && !this.signalSeen.has(e.note)) { this.signalSeen.add(e.note); this.signalFired.set(e.note, now); }
      const fired = this.signalFired.get(e.note);
      const age = fired === undefined ? Infinity : now - fired;
      const pulse = age < this.signalPulseMs ? 1 - age / this.signalPulseMs : 0;
      if (pulse > 0) pulsing++;
      const alpha = 0.45 + 0.55 * pulse;
      let gr = graphs.get(e.note);
      if (!gr) { gr = { t, srcs: [], alpha }; graphs.set(e.note, gr); }
      gr.srcs.push(src);
      gr.alpha = Math.max(gr.alpha, alpha);
    }
    let readouts = 0;
    const live = new Set<string>();
    for (const [note, gr] of graphs) {
      if (!this.plantNoPerimeter) { this.toPerimeter(gr.t, nodes); readouts++; }
      if (this.plantNoBisector) {
        for (const src of gr.srcs) out.push({ source: src, target: gr.t, color: GraphView.SIGNAL_COLOUR, alpha: gr.alpha, signal: true });
        continue;
      }
      // The bisector: midway between the inputs' centroid and the readout.
      let cx = 0, cy = 0, cz = 0;
      for (const q of gr.srcs) { cx += q.x; cy += q.y; cz += q.z || 0; }
      cx /= gr.srcs.length; cy /= gr.srcs.length; cz /= gr.srcs.length;
      const b = this.bisectorMesh(note);
      if (!b) continue;
      b.at.x = (cx + gr.t.x) / 2; b.at.y = (cy + gr.t.y) / 2; b.at.z = (cz + (gr.t.z || 0)) / 2;
      b.mesh.position.set(b.at.x, b.at.y, b.at.z);
      live.add(note);
      // Folded by its dominator: the bisector stands alone.
      if (this.foldedGraphs.has(note)) continue;
      for (const src of gr.srcs) out.push({ source: src, target: b.at, color: GraphView.SIGNAL_COLOUR, alpha: gr.alpha, signal: true });
      out.push({ source: b.at, target: gr.t, color: GraphView.SIGNAL_COLOUR, alpha: gr.alpha, signal: true });
    }
    for (const [note, b] of this.bisectors) if (!live.has(note)) { b.mesh.removeFromParent(); this.bisectors.delete(note); }
    this.perimeterStats.readouts = readouts;
    this.perimeterStats.bisectors = live.size;
    this.signalStats.drawn = out.length;
    this.signalStats.pulsing = pulsing;
    // While a pulse runs, its lines are re-coloured each frame; and while a
    // fired run's lines are not drawn yet, keep looking for them.
    // Bounded: a note that never reaches 3D must not full-sync every frame.
    if (pulsing || [...this.signalFired.entries()].some(([k, t]) => !this.signalSeen.has(k) && now - t < 60000)) this.batchDirty = true;
    return out;
  }

  private drawableKgEdges(nodes: any[]): any[] {
    if (this.plantNoKg || !this.kgEdges.size) { this.kgStats.triples_drawn = 0; return []; }
    const byId = new Map<string, any>();
    for (const n of nodes) byId.set(String(n.id), n);
    const out: any[] = [];
    for (const edges of this.kgEdges.values()) {
      for (const e of edges) {
        const s = byId.get(e.source), t = byId.get(e.target);
        if (s && t) out.push({ source: s, target: t, color: GraphView.KG_COLOUR, alpha: 0.9, kg: e.p });
      }
    }
    this.kgStats.triples_drawn = out.length;
    return out;
  }
  private renderKgPanel(node: any, body: HTMLElement, addr: HTMLElement): void {
    const k = node.kgEntity;
    addr.setText(`${k.type}: ${k.name}`);
    const box = body.createDiv({ cls: "domvec-file" });
    box.createDiv({ cls: "domvec-file-kind", text: `entity \u00b7 ${k.type}` });
    box.createDiv({ cls: "domvec-file-name", text: k.name });
    if (!k.triples.length) box.createDiv({ cls: "domvec-file-status", text: "no triple names it" });
    for (const t of k.triples) box.createDiv({ cls: "domvec-file-href", text: `${t.s} \u2014 ${t.p} \u2192 ${t.o}` });
  }

  /**
   * **Panel content-completeness** (G-197, PLUGIN_GOAL 124: "a development MCP
   * tool ... to check the content-completeness on rendering to streamed
   * interactive chunk diffs"). Opens a chunk's panel, draws each form, and
   * compares it with the stored chunk: every picture the chunk's lines name --
   * rendered? loaded? broken? -- and how much of its text the form shows.
   * The MCP tool `panel_completeness` calls this. Closes what it opened.
   */
  async panelCompleteness(cid: string, url = ""): Promise<any> {
    const payload: any = await this.chunkPayload(cid);
    const lines: any[] = (payload && payload.lines) || [];
    const base = baseFor(String((payload && payload.url) || url || ""));
    const abs = (u: string) => { try { return new URL(u, base).href; } catch { return u; } };
    const tail = (u: string) => { try { const x = new URL(u); return (x.hostname + x.pathname).split("/").slice(-2).join("/").toLowerCase(); } catch { return String(u).toLowerCase(); } };
    const IMG = /!\[[^\]]*\]\(<?([^)\s>]+)>?\)/g;
    const expected = [...new Set(lines.flatMap((l: any) => [...String(l.text || "").matchAll(IMG)].map((m) => abs(m[1]))))];
    const words = lines.map((l: any) => String(l.text || "").replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/[`*_#>|]/g, " ").replace(/\s+/g, " ").trim())
      .filter((t: string) => t.length > 3);
    const had = this.billboards.get(cid);
    const node = this.graph?.graphData().nodes.find((n: any) => String(n.id) === cid)
      || { id: cid, url: (payload && payload.url) || url, level: "chunk", virtual: true, x: 0, y: 0, z: 0 };
    if (!had) await this.openBillboard(node, false, false);
    const e: any = this.billboards.get(cid);
    const out: any = { cid, url: (payload && payload.url) || url, lines: lines.length, images_expected: expected.length, forms: {} };
    if (!e) return { ...out, error: "no panel" };
    for (const form of ["markdown", "page"] as const) {
      for (let i = 0; i < 6 && e.form !== form; i++) { await this.switchForm(e, form); await new Promise((r) => window.setTimeout(r, 300)); }
      if (e.form !== form) { out.forms[form] = { drawn: false }; continue; }
      // Read a render that has FINISHED, of the stored chunk as it is now: a
      // panel that opened in this form may still be drawing an older payload
      // (a fresh capture's check saw 3 of 4 pictures that way).
      if (form === "markdown") await this.renderForm(e, "markdown", true);
      const body: HTMLElement | null = e.el.querySelector(".domvec-bb-body");
      // The page form draws its snapshot in an iframe (`domvec-snapshot`):
      // its pictures and text are in THAT document, not the panel's.
      const roots = (): HTMLElement[] => {
        const out: HTMLElement[] = body ? [body] : [];
        const frames: HTMLIFrameElement[] = body ? Array.from(body.querySelectorAll("iframe")) : [];
        for (const f of frames) {
          try { if (f.contentDocument?.body) out.push(f.contentDocument.body); } catch { /* cross-origin */ }
        }
        return out;
      };
      const imgsNow = (): HTMLImageElement[] => roots().flatMap((r) => Array.from(r.querySelectorAll("img")));
      const deadline = performance.now() + 4000;
      while (performance.now() < deadline) {
        if (imgsNow().every((im) => im.complete)) break;
        await new Promise((r) => window.setTimeout(r, 200));
      }
      const imgs = imgsNow();
      const srcs = imgs.map((im) => im.currentSrc || im.src);
      const rendered = new Set(srcs.map(tail));
      const text = roots().map((r) => r.textContent || "").join(" ").replace(/\s+/g, " ");
      const shown = words.filter((w: string) => text.includes(w.slice(0, 40))).length;
      out.forms[form] = { drawn: true, images_rendered: imgs.length,
                          images_loaded: imgs.filter((im) => im.complete && im.naturalWidth > 0).length,
                          images_broken: imgs.filter((im) => im.complete && im.naturalWidth === 0).length,
                          missing: expected.filter((u) => !rendered.has(tail(u))).slice(0, 12),
                          // A lazy loader's stand-in -- an empty SVG the size of the
                          // picture -- "loads" and shows nothing.
                          placeholders: srcs.filter((u) => /^data:image\/svg\+xml/.test(u)
                            && !/(<|%3C)(path|image|circle|ellipse|rect|polygon|polyline|line|g|text|use)\b/i.test(u)
                            && !/<(path|image|circle|ellipse|rect|polygon|polyline|line|g|text|use)\b/i.test((() => { try { return decodeURIComponent(u); } catch { return u; } })())).length,
                          text_cover: words.length ? Math.round((shown / words.length) * 1000) / 1000 : null };
    }
    if (!had) this.closeBillboard(cid);
    return out;
  }

  /** Planted: table rows of different widths share one table run, as before. */
  static plantOneTableRun = false;
  /** Planted: code edges are never fetched or drawn, as before. */
  plantNoCodeEdges = false;
  private async loadCodeEdges(url: string): Promise<void> {
    if (this.plantNoCodeEdges || !url.startsWith("code://") || this.codeEdges.has(url)) return;
    this.codeEdges.set(url, []);
    const got: any = await this.sidecar.cpgEdges(url).catch(() => null);
    const edges = (got && Array.isArray(got.edges)) ? got.edges : [];
    this.codeEdges.set(url, edges);
    this.codeEdgeStats.pages = this.codeEdges.size; this.codeEdgeStats.fetched += edges.length;
    this.batchDirty = true;
  }
  /** The code edges to DRAW now: both ends drawn, the kind switched on.
   *  Never in the graph's links -- drawn, not forces (G-241's measurement). */
  private drawableCodeEdges(nodes: any[]): any[] {
    // The switches appear while a code page's chunks are drawn.
    this.showCodeButtons(!this.plantNoCodeEdges && nodes.some((n) => n.level !== "page" && String(n.url || "").startsWith("code://")));
    if (this.plantNoCodeEdges || !this.codeEdges.size) { this.codeEdgeStats.drawn = { CALLS: 0, INHERITS: 0 }; return []; }
    const byId = new Map<string, any>();
    for (const n of nodes) byId.set(String(n.id), n);
    const out: any[] = [], drawn: Record<string, number> = { CALLS: 0, INHERITS: 0 };
    for (const [url, edges] of this.codeEdges) {
      if (!nodes.some((n) => n.url === url && n.level !== "page")) continue;      // the page is not open
      for (const e of edges) {
        if (!(this.codeEdgeKinds as any)[e.kind]) continue;
        const s = byId.get(String(e.source)), t = byId.get(String(e.target));
        if (!s || !t || s === t) continue;
        out.push({ source: s, target: t, color: GraphView.CODE_EDGE_COLOR[e.kind] || "#ffffff", alpha: 0.85, code: e.kind });
        drawn[e.kind] = (drawn[e.kind] || 0) + 1;
      }
    }
    this.codeEdgeStats.drawn = drawn;
    return out;
  }

  /** Planted (G-245): the cloud left where the rank radii put its mass, off its url node. */
  plantNoRecentre = false;
  /** Planted (G-245): a telescoped target is reached by the forces alone, as before. */
  plantTeleByForce = false;
  /** Chunks glided to a telescoped target (G-245). */
  teleGlides = 0;
  /** Per open page, what the last telescope did (for the harness). */
  teleStats = new Map<string, { n: number; raw_p90: number; bound: number; inner: number; k: number; clamped: number; centre_off?: number; relax?: any; root_r?: number; recentred?: number }>();

  /**
   * A page's chunks TELESCOPED radially about its node (2026-10-06: "the umap
   * clusters are still quite small, and still quite closely packed for each
   * URL ... a max bound distance that telescopes the chunk distances from
   * their centroid url node radially within some bounds, which still
   * preserves the UMAP geometries").
   *
   * Each chunk keeps its DIRECTION from the page node and the ORDER and RATIO
   * of its distance: d' = inner + k * d, with k chosen so the page's 90th
   * percentile chunk lands at 0.85 of the bound, and anything beyond clamped
   * at the bound -- the neighbourhood the projector gives the page (0.45 x
   * the nearest other page). Computed from the RAW fit each time, so a
   * second pass never telescopes a telescoped position; a fit that changed
   * underneath (`fitX` no longer what was written) is taken as the new raw.
   */
  /** Planted: the page button renders only the cached snapshot (the dead button). */
  plantDeadPageButton = false;
  /**
   * Streamed chunks placed by the fit before the store holds them (2026-10-10,
   * PLUGIN_GOAL 48: "so that we don't wait with grey force-directed while
   * hierarchical fits are happening"). Each takes the fit's colour and glides
   * to where the fit put it -- telescoped with its page's stored chunks, so it
   * does not jump when the stored chunk replaces it -- and the stream's spring
   * leaves it alone.
   */
  projectStats = { batches: 0, nodes: 0, provisional_pages: 0, roots_placed: 0 };
  /** Planted (item 91): projected nodes never reach the graph -- the stage clock must show the gap. */
  plantNoProjected = false;
  /**
   * **A refit does not snap the camera** (G-194, 2026-10-17: "when we
   * currently call a re-fit on the full set of UMAP chunks, our camera snaps
   * to the 're-center view'. Perhaps we could apply efficient scale-aware ICP
   * over the URL nodes so that we render the 3D coordinates from their
   * closest most previous registered camera pose"). Before a new epoch's
   * redraw the url nodes' places and the camera's pose are kept; after it,
   * the similarity carrying the new url nodes onto the old ones
   * (`similarityFit`, matched by url, so one closed-form solve) carries the
   * camera BACK into the new frame. Nothing in the cloud moves -- the camera
   * is put where it sees the new fit as it saw the old. Planted:
   * `plantSnapOnRefit` (the reframe, as before).
   */
  plantSnapOnRefit = false;
  private camSig = () => `${this.agent.placements}|${this.agent.mode}|${this.agent.stats.flights}|${this.agent.stats.keys}|${this.camMovedAt}`;
  /** A framing on its way: 34 ms a frame at most, so a frame that takes long is no jump; whoever takes the camera ends it. */
  private carry: { from: number[]; to: number[]; t: number; ms: number; at: number; sig: string } | null = null;
  private carryTick(g: any): void {
    const m = this.carry; if (!m) return;
    if (m.sig !== this.camSig()) { this.carry = null; return; }
    const now = performance.now(); m.t += Math.min(34, now - m.at); m.at = now;
    const k = Math.min(1, m.t / m.ms), e = k * k * (3 - 2 * k), v = m.from.map((x, i) => x + (m.to[i] - x) * e);
    g.camera().position.set(v[0], v[1], v[2]); g.controls().target.set(v[3], v[4], v[5]);
    if (k === 1) this.carry = null;
  }
  private drawnAsView = "";
  private priorPose: { pages: Map<string, V3>; all: Map<string, number[]>; cam: V3; target: V3; up: V3; fullViewDist: number } | null = null;
  refitStats = { captured: 0, registered: 0, reframed: 0, rejected: 0, last_rms: 0, last_matched: 0, last_scale: 0 };
  capturePose(): void {
    const g: any = this.graph;
    if (!g) return;
    const pages = new Map<string, V3>();
    const all = new Map<string, number[]>(), few = new Map<string, V3>();       // each piece where and how large it is drawn, the grey ones too
    for (const n of g.graphData().nodes) {
      if (!Number.isFinite(n.x)) continue;
      const p = placeOf(n), at: V3 = [p.x, p.y, p.z || 0];
      all.set(String(n.id), [...at, this.batch?.sizeOf(n) || 0]);
      if (n.force) continue;
      if (n.level === "page" && n.url) pages.set(String(n.url), at); else few.set(String(n.id), at);
    }
    if (pages.size < 3) for (const [id, at] of few) pages.set(id, at);       // too few pages to turn and scale by
    const c = g.camera(), t = g.controls()?.target;
    if (!c || !t) return;
    this.priorPose = { pages, all, cam: [c.position.x, c.position.y, c.position.z], target: [t.x, t.y, t.z],
                       up: [c.up.x, c.up.y, c.up.z], fullViewDist: this.fullViewDist };
    this.refitStats.captured++;
  }
  private registeredPose(): { x: number; y: number; z: number } | null {
    const prior = this.priorPose;
    this.priorPose = null;
    const g: any = this.graph;
    /** Each piece's picture starts where it was, carried into the new frame, and goes over to its new place. */
    const from = (carry: (p: number[]) => number[]) => { for (const n of g.graphData().nodes) { const o = prior!.all.get(String(n.id)); if (o && Number.isFinite(n.x)) goOver(n, n.x, n.y, n.z ?? 0, carry(o)); } };
    if (!prior || !g || this.plantSnapOnRefit) { if (prior) this.refitStats.reframed++; return null; }
    const src: V3[] = [], dst: V3[] = [];
    for (const n of g.graphData().nodes) {
      if (n.force || !Number.isFinite(n.x)) continue;
      const o = prior.pages.get(String(n.level === "page" && n.url ? n.url : n.id));
      if (o) { src.push([n.x, n.y, n.z ?? 0]); dst.push(o); }
    }
    const f = similarityFit(src, dst);
    if (!f || !(f.s > 0)) {
      // Fewer than 3 pages matched (e.g. a 1- or 2-page workspace, or chunk
      // view): preserve the reader's camera pose (translated by the mean page
      // shift if 1-2 pages matched) instead of reframing to a fixed front view.
      let dx = 0, dy = 0, dz = 0;
      if (src.length > 0 && src.length === dst.length) {
        for (let i = 0; i < src.length; i++) {
          dx += src[i][0] - dst[i][0]; dy += src[i][1] - dst[i][1]; dz += src[i][2] - dst[i][2];
        }
        dx /= src.length; dy /= src.length; dz /= src.length;
      }
      const p: V3 = [prior.cam[0] + dx, prior.cam[1] + dy, prior.cam[2] + dz];
      const t: V3 = [prior.target[0] + dx, prior.target[1] + dy, prior.target[2] + dz];
      g.camera().up.set(prior.up[0], prior.up[1], prior.up[2]);
      g.cameraPosition({ x: p[0], y: p[1], z: p[2] }, { x: t[0], y: t[1], z: t[2] }, 0);
      g.camera().updateMatrixWorld?.();
      const cov0 = this.screenCoverage ? this.screenCoverage() : null;
      if (!cov0 || Math.abs(cov0.dx) > 0.45 + cov0.w / 2 || Math.abs(cov0.dy) > 0.45 + cov0.h / 2) return null;
      if (prior.fullViewDist > 0) this.fullViewDist = prior.fullViewDist;
      from((o) => [o[0] + dx, o[1] + dy, o[2] + dz, o[3]]);
      this.refitStats.registered++;
      this.refitStats.last_matched = src.length;
      this.refitStats.last_scale = 1;
      return { x: p[0], y: p[1], z: p[2] };
    }
    const p = similarityInverse(f, prior.cam), t = similarityInverse(f, prior.target), up = rotateInverse(f, prior.up);
    // PLUGIN_GOAL 251 ("fix the camera"): a near-degenerate fit (tiny scale)
    // inverts to a camera at ~1e10 -- run 1's G-89 saw it at 1.1e10 and the
    // rescue guard pulled it back 111 times. A registered pose must stay near
    // the pages it was registered against; otherwise reframe (return null).
    // Planted `__domvecPlantRegisterAnyScale`: any fit is trusted.
    if (!(window as any).__domvecPlantRegisterAnyScale) {
      let ext = 1;
      for (const q of dst) ext = Math.max(ext, Math.abs(q[0]), Math.abs(q[1]), Math.abs(q[2]));
      const far = (v: V3) => !v.every(Number.isFinite) || Math.max(Math.abs(v[0]), Math.abs(v[1]), Math.abs(v[2])) > ext * 50 + 1e4;
      if (!(f.s > 1e-3 && f.s < 1e3) || far(p) || far(t)) { this.refitStats.rejected = (this.refitStats.rejected || 0) + 1; return null; }
    }
    g.camera().up.set(up[0], up[1], up[2]);
    g.cameraPosition({ x: p[0], y: p[1], z: p[2] }, { x: t[0], y: t[1], z: t[2] }, 0);
    g.camera().updateMatrixWorld?.();
    const cov1 = this.screenCoverage ? this.screenCoverage() : null;
    if (!cov1 || Math.abs(cov1.dx) > 0.45 + cov1.w / 2 || Math.abs(cov1.dy) > 0.45 + cov1.h / 2) return null;
    if (prior.fullViewDist > 0) this.fullViewDist = prior.fullViewDist / f.s;
    from((o) => [...similarityInverse(f, o as V3), o[3] / f.s]);
    this.refitStats.registered++;
    this.refitStats.last_rms = Math.round(f.rms * 100) / 100;
    this.refitStats.last_matched = f.n;
    this.refitStats.last_scale = Math.round(f.s * 1000) / 1000;
    return { x: p[0], y: p[1], z: p[2] };
  }

  /** Planted (G-93/G-94): the force root keeps its arbitrary birthplace. */
  plantRootUnplaced = false;
  applyProjected(url: string, got: any): void {
    if (!this.graph || !got || !got.pos || this.plantNoProjected) return;
    const data: any = this.graph.graphData();
    // **The root takes its projection, and its tree comes with it** (G-94:
    // "a root that is not yet projected is itself force-directed; when a
    // projection arrives it REPLACES the force position"). A new page's
    // force root is born at an arbitrary point -- near the origin -- while
    // its chunks' projections land where their meaning is, ~320 units away
    // on the Julia forum; every chunk then glided across the cloud and the
    // children of each collapsed parent were dragged after it: 37 of 42
    // held nodes moved 131 radii in one update (G-93 calm p90 94 radii,
    // 2026-10-17). `/project` answers with the page's position (provisional
    // for a page the fit has not met). The first time it does, the root is
    // pinned there and the part of its tree not yet projected moves with it
    // rigidly, its shape kept; everything spawned after is born there. It
    // lands within a few hundred ms of the first drain -- before any of
    // that batch is held -- so it reads as the tree appearing in its place.
    const page = got.page;
    if (!this.plantRootUnplaced && Array.isArray(page) && page.length >= 3 && page.every(Number.isFinite)) {
      const root = data.nodes.find((n: any) => n.force && n.url === url && n.level === "page");
      if (root && !root.rootPlaced && Number.isFinite(root.x)) {
        const dv = [page[0] - root.x, page[1] - root.y, page[2] - (root.z ?? 0)];
        for (const n of data.nodes) {
          if (!n.force || n.url !== url || n.projected || !Number.isFinite(n.x)) continue;
          goOver(n, n.x + dv[0], n.y + dv[1], (n.z ?? 0) + dv[2]);
          n.x += dv[0]; n.y += dv[1]; n.z = (n.z ?? 0) + dv[2];
          if (n.holdAt) n.holdAt = [n.holdAt[0] + dv[0], n.holdAt[1] + dv[1], n.holdAt[2] + dv[2]];
          // PLUGIN_GOAL 251 (returning nodes; the motion audit's writer pair,
          // run 4 G-92: applyProjected / govern, 50 of 68): the governor's speed
          // clamp measured this rigid placement from the node's previous tick and
          // pulled it back as runaway motion. The tree moved as a whole; its
          // reference point moves with it. Planted `__domvecPlantGovernRigid`.
          if (n.__px !== undefined && !(window as any).__domvecPlantGovernRigid) { n.__px += dv[0]; n.__py += dv[1]; n.__pz += dv[2]; }
        }
        root.fx = page[0]; root.fy = page[1]; root.fz = page[2];
        root.rootPlaced = true;
        this.projectStats.roots_placed++;
      }
    }
    let n0 = 0;
    const touched: any[] = [];
    for (const n of data.nodes) {
      if (!n.force || n.url !== url) continue;
      const p = got.pos[n.id];
      if (!p || !p.every(Number.isFinite)) continue;
      n.projected = true;
      n.projectedAt = performance.now();
      const hsv = got.hsv ? got.hsv[n.id] : null;
      if (hsv) { n.hsv = hsv; n.color = colourOf({ hsv } as any); }
      // Each /project answer carries the page's WHOLE set: a node already
      // projected to this same point and spaced by the relax since was glided
      // back onto its raw fit, undoing the pass (G-93, 11-30: drawn at 290 by
      // its fit 289, relaxed place 345; 37/37 touching after the pass).
      // Unchanged: left where it is. Moved: its old relaxed place is dropped
      // and the post-process spaces it again. Planted `plantReglideProjected`.
      const same = !this.plantReglideProjected && Number.isFinite(n.fitX)
        && Math.abs(n.fitX - p[0]) + Math.abs(n.fitY - p[1]) + Math.abs((n.fitZ ?? 0) - p[2]) < 1e-6;
      if (same) { n0++; continue; }
      if (!this.plantReglideProjected) { n.drawnAt = undefined; n.drawnHalf = undefined; }
      n.fitX = p[0]; n.fitY = p[1]; n.fitZ = p[2];
      n.__tele = undefined; n.__raw = undefined;
      touched.push(n);
      n0++;
    }
    if (!n0) return;
    profiler().mark(url, "projected", { nodes: n0, provisional_page: !!got.provisional_page });
    this.projectStats.batches++; this.projectStats.nodes += n0;
    if (got.provisional_page) this.projectStats.provisional_pages++;
    this.fitChunkSizes(data);
    for (const n of touched) this.glide(n, [n.fitX, n.fitY, n.fitZ ?? 0]);
    // Newly projected nodes are spaced by the ONE post-process (T-1), once
    // the stream settles -- as a projector delta schedules it.
    if (touched.length && this.umapAuthority() && !this.plantReglideProjected) {
      window.clearTimeout(this.postTimer);
      this.postTimer = window.setTimeout(() => { this.postStats.runs++; this.relaxChunkView(); }, 1500);
    }
    this.batchDirty = true;
    if (this.plantPerNode || (window as any).__domvecPlantDigestFlicker) this.graph.nodeColor(this.graph.nodeColor());
  }

  /** Planted: first paint waits for the page form, then upgrades again (the slow panel). */
  plantSerialPanel = false;
  /** Planted: telescope from the page point, as before -- the cloud off-centre. */
  plantOffCentre = false;

  /** Planted (2026-10-11): url nodes the fit put on each other stay there. */
  plantPagesTogether = false;
  /** Planted (G-94 run 130): a page's delta-sent fit leaves its parting-pass home in place. */
  plantStaleHomeFit = false;
  pageDeltaStats = { applied: 0, stale_home: 0 };
  private telescope(page: any, chunks: any[], bound: number, relSize: number, media: boolean): void {
    // T-17 (PLUGIN_GOAL 145): the per-url telescope was a second layout rule
    // fighting the first -- its radial targets were what the landing rule
    // sent back to the fit, ~650 glides a second forever. Gone under the
    // authority rule; planted `plantUmapNotAuthority` brings it back.
    if (this.plantNoTelescope || this.umapAuthority() || !chunks.length || !(bound > 0)) return;
    const px = page.fitX ?? page.x, py = page.fitY ?? page.y, pz = page.fitZ ?? page.z ?? 0;
    if (![px, py, pz].every(Number.isFinite)) return;
    const raw: V3[] = [];
    for (const c of chunks) {
      const tf = c.__tele;
      const moved = !tf || tf[0] !== c.fitX || tf[1] !== c.fitY || tf[2] !== c.fitZ;
      if (moved || !c.__raw) c.__raw = [c.fitX ?? c.x, c.fitY ?? c.y, c.fitZ ?? c.z ?? 0];
      raw.push(c.__raw);
    }
    // Centred on the chunks' own centroid (`centredTelescope`, camera.ts):
    // the forum's 186 chunks drew as a ball 95 units off their url node when
    // offsets were taken from the page point (2026-10-10).
    // The url node's drawn body, at the collider's safety -- the only room it
    // keeps; no hole beyond it (the repulsion sphere is gone, 2026-10-11).
    const rootR = drawnRadius({ ...page, val: page.val }, relSize, media) * COLLIDER_SAFETY;
    const inner = rootR;
    const t = centredTelescope([px, py, pz], raw, bound, inner, this.plantOffCentre, !this.plantNoUniform);
    // The targets RELAXED: collision spheres at the safety factor, the url
    // node's own sphere kept clear, each anchored to its fit (`relaxCloud`,
    // 2026-10-10: "the central URL node collision radius boundary was not
    // enforced" -- ko.wikipedia/물리학 drew 285 chunks with 2,069 overlapping
    // pairs and 68 inside its url node).
    let rel: any = null;
    if (!this.plantNoRelax) {
      const idx = t.pos.map((q, i) => (q ? i : -1)).filter((i) => i >= 0);
      const radii = idx.map((i) => drawnRadius(chunks[i], relSize, media));
      rel = relaxCloud([px, py, pz], idx.map((i) => t.pos[i] as V3), radii, rootR, bound, { safety: COLLIDER_SAFETY });
      idx.forEach((i, j) => { t.pos[i] = rel.pos[j]; });
    }
    // The url node AT the centroid of what is drawn (2026-10-18, PLUGIN_GOAL
    // 174; Addendum IX's "centroid computed directly from the chunk
    // coordinates that sets the url node placements"). Centring the RAW
    // cloud is not enough: the radii are equalised by rank, so a lopsided
    // fit -- a few far chunks on one side, the rest packed on the other --
    // drew its mass to one side and the url node at the edge of its own fan
    // (a new page: 0.59-0.71 of the cloud's radius off, until the projector
    // compacted the raw positions). The whole cloud is shifted by what is
    // left over; the shapes and distances among chunks are unchanged.
    // Planted `plantNoRecentre`.
    let recentred = 0;
    if (!this.plantNoRecentre) {
      const live = t.pos.filter(Boolean) as V3[];
      if (live.length >= 2) {
        const m = [0, 1, 2].map((k) => live.reduce((a, q) => a + q[k], 0) / live.length);
        const d = [px - m[0], py - m[1], pz - m[2]];
        recentred = Math.hypot(d[0], d[1], d[2]);
        if (recentred > 1e-6) t.pos = t.pos.map((q) => (q ? [q[0] + d[0], q[1] + d[1], q[2] + d[2]] as V3 : q));
      }
    }
    chunks.forEach((c, i) => {
      const p = t.pos[i];
      if (!p) return;
      const [nx, ny, nz] = p;
      if (c.fitX !== nx || c.fitY !== ny || c.fitZ !== nz) {
        c.fitX = nx; c.fitY = ny; c.fitZ = nz;
        c.__freeUntil = performance.now() + 3000;
      }
      // A chunk DRAWN far from its target glides there -- whoever set the
      // target, and whether or not it changed now. Left to the home force a
      // move is held to 2.5 units a tick under a cooling alpha, and a calm
      // pin stops it outright: a new page's chunks drew 142-184 units from
      // targets centred on their url node, pinned, for 25 s (2026-10-18,
      // PLUGIN_GOAL 174: "url node centroids seem off in many cases"). Not
      // while the hover spread holds the url apart, nor mid-glide. Planted
      // `plantTeleByForce`: left to the forces, as before.
      if (!this.plantTeleByForce && !c.__spreadHome && !c.__glide && Number.isFinite(c.x)
          && Math.hypot(c.x - nx, c.y - ny, (c.z || 0) - nz) > Math.max(2, 0.05 * bound)) {
        this.glide(c, [nx, ny, nz]);
        this.teleGlides++;
      }
      c.__tele = [nx, ny, nz];
    });
    this.teleStats.set(page.url, { n: chunks.length, raw_p90: Math.round(t.p90 * 10) / 10, bound: Math.round(bound),
                                   centre_off: Math.round(t.centreOff * 10) / 10,
                                   inner: Math.round(inner), k: Math.round(t.k * 100) / 100, clamped: t.clamped,
                                   root_r: Math.round(rootR * 10) / 10, recentred: Math.round(recentred * 10) / 10,
                                   relax: rel ? { overlaps: [rel.overlapsBefore, rel.overlapsAfter], inside_root: [rel.insideBefore, rel.insideAfter], iterations: rel.iterations } : null });
  }

  // ---- G-107: the scene batch ------------------------------------------

  /** What draws every node and edge (`scenebatch.ts`). */
  private batch: SceneBatch | null = null;
  private batchRaf = 0;
  /** Read once per draw, like the collider's: the two must agree. */
  private drawnMedia = false;
  /** Planted by G-107's check: the per-node spheres, sprites and per-link
   *  cylinders the batch replaced -- one draw call each. */
  plantPerNode = false;
  // ---- calm: what the stream is not changing holds still -------------------

  /**
   * Pages the stream is changing, until when (performance.now). The flight
   * recorder, 2026-09-29, 20 s of scrolling on the forum: 210 teleports and
   * 257 vibrating nodes, and the worst were page nodes of pages nobody was
   * touching (DuckDuckGo searches, ja.wikipedia) reversing ~18 times a second
   * with 40-46 unit jumps -- collide shoving, contain and home hauling back,
   * re-energised by the 21 reheats the drains triggered. Scrolling one page
   * must not shake the corpus.
   */
  private activeUntil = new Map<string, number>();
  /** No calm pin before this (performance.now): the first settle is free. */
  private calmFrom = 0;
  /** Planted by the calm check: nothing pinned, every node free, as before. */
  plantNoCalm = false;
  calmStats = { pinned: 0, released: 0 };

  /** Planted: collision over the whole graph on every pass, as before. */
  plantFullCollide = false;
  collideStats = { passes: 0, idle: 0, scoped: 0, whole: 0 };

  /** The nodes a collision pass must see: the free ones, and all within reach. */
  private collideScope(nodes: any[], force: any, maxRadius: number): any[] {
    const free: any[] = [];
    let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity, rFree = 0;
    const radius = force.radius();
    for (const n of nodes) {
      if (n.fx != null || n.force) continue;
      free.push(n);
      const x = n.x, y = n.y, z = n.z || 0;
      if (x < x0) x0 = x; if (x > x1) x1 = x;
      if (y < y0) y0 = y; if (y > y1) y1 = y;
      if (z < z0) z0 = z; if (z > z1) z1 = z;
      const r = +radius(n) || 0; if (r > rFree) rFree = r;
    }
    if (!free.length) return free;
    if (free.length * 2 > nodes.length) return nodes;
    // A step's worth of travel too: a free node moves before the next pass.
    const reach = rFree + maxRadius + 4;
    x0 -= reach; y0 -= reach; z0 -= reach; x1 += reach; y1 += reach; z1 += reach;
    const scope = free;
    for (const n of nodes) {
      if (n.fx == null || n.force) continue;
      const z = n.z || 0;
      if (n.x >= x0 && n.x <= x1 && n.y >= y0 && n.y <= y1 && z >= z0 && z <= z1) scope.push(n);
    }
    return scope;
  }

  /**
   * A fit move is a GLIDE, not a jump (2026-09-29, the flight recorder: 31
   * stored chunks of a page being built up moved 190-256 units in ONE frame,
   * 7 ms after a placement reported `moved: 31` -- the page's centroid shifts
   * as its chunks arrive, the online UMAP re-places it, and the node was
   * assigned its new coordinates outright). The user's step is "changing to
   * UMAP coordinates after a re-fit": a transition. 450 ms, smoothstep, driven
   * from the render loop so it finishes even when the simulation has cooled;
   * the node is held where it lands.
   */
  private glides = new Set<any>();

  /**
   * **Per-hover spread** (G-230, PLUGIN_GOAL 159): the hovered url's drawn
   * nodes are scaled out about the page so their pictures and panels do not
   * overlap; when the hover leaves the url they glide back to the place the
   * fit gave them (`__spreadHome`). Planted `plantNoHoverSpread`.
   */
  private spread: { url: string; nodes: any[]; k: number } | null = null;
  private unspreadTimer = 0;
  spreadStats = { spread: 0, restored: 0, last_k: 1, last_n: 0 };
  plantNoHoverSpread = false;
  private scheduleUnspread(): void {
    if (this.unspreadTimer) window.clearTimeout(this.unspreadTimer);
    this.unspreadTimer = window.setTimeout(() => {
      this.unspreadTimer = 0;
      this.unspread();
    }, 800);
  }
  spreadUrl(url: string): void {
    if (this.unspreadTimer) { window.clearTimeout(this.unspreadTimer); this.unspreadTimer = 0; }
    if (this.plantNoHoverSpread || !this.graph) return;
    const key = String(url || "").split("#")[0];
    if (this.spread && this.spread.url === key) return;
    this.unspread();
    if (!key) return;
    const all: any[] = (this.graph.graphData() as any).nodes;
    const page = all.find((n: any) => n.level === "page" && !n.force && String(n.url || "").split("#")[0] === key);
    const members = all.filter((n: any) => n !== page && n.level !== "page" && !n.force && !n.unit && Number.isFinite(n.x)
      && String(n.url || "").split("#")[0] === key);
    if (members.length < 2 || members.length > 400) return;
    // Under UMAP authority, once `relaxChunkView` has already separated the
    // chunk orbs (`n.drawnAt`), do not re-explode the cloud on hover.
    if (this.umapAuthority() && members.some((n: any) => Array.isArray(n.drawnAt))) return;
    const homes = members.map((n: any) =>
      n.__spreadHome || (Array.isArray(n.drawnAt) ? n.drawnAt.slice(0, 3) : [n.fitX ?? n.x, n.fitY ?? n.y, n.fitZ ?? n.z ?? 0])
    );
    // Always spread about the members' OWN centroid so a distant page node
    // never flings the chunk cloud across space.
    const C = [0, 1, 2].map((a) => homes.reduce((s: number, h: number[]) => s + h[a], 0) / homes.length);
    const relSize = this.graph.nodeRelSize();
    const one = this.level === "chunk" && !this.plantSizedInChunkView;
    const uVal = one ? this.unitVal() : 1;
    const radii = members.map((n: any) =>
      Math.max(0.1, Math.cbrt(Math.max(one ? uVal : (n.val ?? 1), 1e-9)) * relSize * this.nodeScale)
    );
    const k = adaptiveSpreadFactor(homes, radii);
    this.spreadStats.last_k = Math.round(k * 100) / 100; this.spreadStats.last_n = members.length;
    if (k <= 1.01) return;
    const dists = homes.map((h) => Math.hypot(h[0] - C[0], h[1] - C[1], h[2] - C[2])).sort((a, b) => a - b);
    const p75 = dists[Math.floor(dists.length * 0.75)] || 1;
    const sortedR = radii.slice().sort((a, b) => a - b);
    const medR = sortedR[sortedR.length >> 1] || 1;
    const maxStep = Math.max(medR * 2.5, p75 * 0.45);
    members.forEach((n: any, i: number) => {
      delete n.__unspreading;
      n.__spreadHome = homes[i];
      const dx = (homes[i][0] - C[0]) * (k - 1);
      const dy = (homes[i][1] - C[1]) * (k - 1);
      const dz = (homes[i][2] - C[2]) * (k - 1);
      const step = Math.hypot(dx, dy, dz);
      const clamp = step > maxStep && step > 1e-9 ? maxStep / step : 1;
      const to = [homes[i][0] + dx * clamp, homes[i][1] + dy * clamp, homes[i][2] + dz * clamp];
      n.__spreadTo = to;
      this.glide(n, to, 220, true);
    });
    this.spread = { url: key, nodes: members, k };
    this.spreadStats.spread++;
  }
  /** The spread url's nodes back where the fit put them. */
  unspread(): void {
    if (this.unspreadTimer) { window.clearTimeout(this.unspreadTimer); this.unspreadTimer = 0; }
    const sp = this.spread;
    if (!sp) return;
    this.spread = null;
    for (const n of sp.nodes) {
      const h = n.__spreadHome;
      delete n.__spreadTo;
      if (!h) continue;
      n.__unspreading = true;
      this.glide(n, h, 220, true);
    }
    this.spreadStats.restored++;
  }
  /** Planted by the glide check: fit moves assigned outright, as before. */
  plantTeleport = false;
  /** Planted (2026-11-08): a landing off the fit always glides to the fit -- the endless loop. */
  plantGlideToFitAlways = false;
  glideStats: { started: number; done: number; retargeted?: number } = { started: 0, done: 0 };

  /**
   * UMAP is the central authority over the chunk view's coordinates
   * (2026-11-08: "umap is the central authority over the 3D graph coordinate
   * layout. The jostling is because you try too many different and staggered
   * motion for collisions rather than one correct answer"). One answer: a
   * chunk-view node is AT its fit -- no relax pass, no glide, no stored
   * relaxed place, no reheat after a scan's delta. Planted
   * `plantUmapNotAuthority`: the staggered motions, as before.
   */
  plantUmapNotAuthority = false;
  /** Planted (G-145): reheat the simulation on every delta, as before. */
  plantReheatAlways = false;
  plantContainmentAll = false;
  containmentStats = { calls: 0, cids: 0 };
  private postTimer = 0;
  postStats = { runs: 0 };
  // Every level, scaled map or not (T-1/T-17 rulings, PLUGIN_GOAL 145): the
  // fit places a mapped node and ONE bounded spacing pass (`relaxChunkView`,
  // applied in one step) is the only thing allowed to move it after.
  umapAuthority(): boolean { return !this.plantUmapNotAuthority; }
  /** A node the halo has transported onto its cone (UR O.18) is the halo's
   *  while it lasts: a stream delta or the post-process that would place it
   *  moves its HOME instead, so a drop or the halo's end sends it to where
   *  the map has it NOW. Without this a delta arriving mid-halo (a purged
   *  note's chunks retired, a scan streaming in) put transported nodes back
   *  at their fit under the halo -- G-284's drop 826 units off, after G-282.
   *  Planted `plantHaloOverwritten`: written through, as before. */
  private haloHolds(n: any, x: number, y: number, z: number): boolean {
    if (!n?.__halo || !this.halo || this.plantHaloOverwritten) return false;
    const it = this.halo.items.find((k) => k.n === n);
    if (!it) return false;
    it.home = [x, y, z, x, y, z];
    this.haloStats.held = (this.haloStats.held || 0) + 1;
    return true;
  }
  plantHaloOverwritten = false;
  private glide(n: any, to: number[], ms = 450, smooth = false): void {
    if (!to.every(Number.isFinite)) return;
    if (this.haloHolds(n, to[0], to[1], to[2])) return;
    // While `n` is spread by hover, a background fit/telescope update moves
    // `__spreadHome` without snapping `n` out of its spread place.
    if (n.__spreadHome && !smooth) {
      n.__spreadHome = [to[0], to[1], to[2]];
      return;
    }
    // A glide to the raw fit is a glide to the SCALED place (G-324): every
    // caller that says "to its fit" means "to where the map draws it".
    if (this.scaledMode && !n.force && !n.__spreadHome && Number.isFinite(n.fitX)
        && Math.abs(to[0] - n.fitX) + Math.abs(to[1] - n.fitY) + Math.abs(to[2] - (n.fitZ ?? 0)) < 1e-6) to = this.mapTarget(n);
    // ONE place per chunk (2026-12-01 jitter: the relax pass spaced a chunk,
    // then `pullDelta` and `holeRoom` glided it back to its RAW fit, and the
    // next relax spaced it again -- 723 chunks returning in 13 s). A glide to
    // the raw fit of a chunk the relax has placed goes to that relaxed place,
    // carried by however far the fit has moved since. Planted
    // `__domvecPlantGlideRawFit`: to the raw fit, as before.
    if (!(window as any).__domvecPlantGlideRawFit && !n.force && n.level !== "page" && Array.isArray(n.drawnAt) && Array.isArray(n.drawnFit)
        && Number.isFinite(n.fitX) && Math.abs(to[0] - n.fitX) + Math.abs(to[1] - n.fitY) + Math.abs(to[2] - (n.fitZ ?? 0)) < 1e-6) {
      to = [n.drawnAt[0] + n.fitX - n.drawnFit[0], n.drawnAt[1] + n.fitY - n.drawnFit[1], n.drawnAt[2] + (n.fitZ ?? 0) - n.drawnFit[2]];
    }
    // A MAPPED node is placed, never animated (141): one answer, no staggering.
    // Live-scan diffs not yet mapped (`n.force`) keep their forces (107).
    if (this.umapAuthority() && !n.force && !smooth) {
      goOver(n, to[0], to[1], to[2]);
      n.x = n.fx = to[0]; n.y = n.fy = to[1]; n.z = n.fz = to[2];
      n.vx = n.vy = n.vz = 0; delete n.__glide; this.glides.delete(n);
      return;
    }
    if (this.plantTeleport || !Number.isFinite(n.x)) {
      n.x = to[0]; n.y = to[1]; n.z = to[2];
      if (n.__calm) { n.fx = n.x; n.fy = n.y; n.fz = n.z; n.__calmFit = [n.fitX, n.fitY, n.fitZ]; }
      return;
    }
    if (Math.hypot(to[0] - n.x, to[1] - n.y, to[2] - (n.z ?? 0)) < 1e-6) return;
    // Where "home" was when this glide began: a landing re-glides only when
    // THIS glide was going home and home has since moved (below).
    const home0 = this.scaledMode && !n.force ? this.mapTarget(n) : [n.fitX, n.fitY, n.fitZ || 0];
    const toHome = home0.every(Number.isFinite) && Math.hypot(to[0] - home0[0], to[1] - home0[1], to[2] - home0[2]) < 1e-3;
    n.__glide = { from: [n.x, n.y, n.z ?? 0], to, t0: performance.now(), ms, toHome, home0 };
    n.fx = n.x; n.fy = n.y; n.fz = n.z ?? 0; n.__calm = false;
    this.glides.add(n);
    this.glideStats.started++;
  }

  private stepGlides(): void {
    if (!this.glides.size) return;
    const now = performance.now();
    for (const n of this.glides) {
      const g = n.__glide;
      if (!g) { this.glides.delete(n); continue; }
      // A node mid-fold belongs to the fold (one animator per node).
      if (!this.plantFoldWithGlide && this.folding.has(String(n.id))) { delete n.__glide; this.glides.delete(n); continue; }
      const e = Math.min(1, (now - g.t0) / g.ms), k = e * e * (3 - 2 * e);
      n.fx = n.x = g.from[0] + (g.to[0] - g.from[0]) * k;
      n.fy = n.y = g.from[1] + (g.to[1] - g.from[1]) * k;
      n.fz = n.z = g.from[2] + (g.to[2] - g.from[2]) * k;
      n.vx = 0; n.vy = 0; n.vz = 0;
      this.posDirty = true;
      if (e >= 1) {
        delete n.__glide;
        if (n.__unspreading) { delete n.__unspreading; delete n.__spreadHome; }
        this.glides.delete(n);
        this.glideStats.done++;
        n.__calm = true; n.__calmFit = [n.fitX, n.fitY, n.fitZ];   // held where it landed
        // Its TARGET moved while it flew (a telescope pass skips a node
        // mid-glide): on to where it is wanted now, or the calm pin holds it
        // at a stale place -- a new page's chunks sat 53-80 units off their
        // centred targets 35 s after landing (2026-10-18, G-245). Not under
        // the hover spread, whose glides are to its own homes.
        const want = this.scaledMode && !n.force ? this.mapTarget(n) : [n.fitX, n.fitY, n.fitZ || 0];
        // ONLY a glide that was going home, whose home moved while it flew
        // (2026-11-08, "continuous motion ... severe lag"): the rule compared
        // the landing to the FIT, so every glide to a deliberate place -- the
        // telescope's radial spread (G-115) above all -- was sent back to the
        // fit on landing, the telescope sent it out again, and ~650 glides a
        // second ran forever (1,312 retargets in 2 s, 680 nodes always moving).
        // Planted `plantGlideToFitAlways`: any landing off the fit, as before.
        const homeMoved = g.toHome && g.home0 && Math.hypot(want[0] - g.home0[0], want[1] - g.home0[1], want[2] - g.home0[2]) > 2;
        if (!this.plantTeleByForce && !n.__spreadHome && [n.fitX, n.fitY].every(Number.isFinite)
            && (this.plantGlideToFitAlways || homeMoved)
            && Math.hypot(n.x - want[0], n.y - want[1], (n.z || 0) - want[2]) > 2) {
          this.glide(n, want);
          this.glideStats.retargeted = (this.glideStats.retargeted || 0) + 1;
        }
      }
    }
  }

  /**
   * The governor: no free node moves further than this in one tick, whatever
   * the forces add up to (2026-09-29, the flight recorder: stored chunks
   * jumped 70-90 units in a frame -- collide resolving a whole overlap at
   * once after a resize, home yanking a node 400 units from its fit back at
   * alpha * 0.55 of the distance). A glide or a pin sets its own position and
   * is not governed. Applied after the tick, so the order forces run in
   * cannot let one escape it.
   */
  static GOVERNOR = 2.5;
  /** Planted by the governor check: forces move nodes as far as they like. */
  plantNoGovernor = false;
  /** Planted: a fold moves only the pin (fx), not the node (G-108 revisit). */
  plantFoldPinOnly = false;
  /** Planted: a fold and a glide both animate the same node. */
  plantFoldWithGlide = false;
  governorStats = { clamped: 0, ticks: 0 };

  private govern(): void {
    const g: any = this.graph;
    if (!g) return;
    this.governorStats.ticks++;
    const cap = GraphView.GOVERNOR;
    for (const n of g.graphData().nodes as any[]) {
      const x = n.x, y = n.y, z = n.z ?? 0;
      if (!Number.isFinite(x)) continue;
      if (!this.plantNoGovernor && n.__px !== undefined && n.fx == null && !n.__glide) {
        const dx = x - n.__px, dy = y - n.__py, dz = z - n.__pz;
        const d = Math.hypot(dx, dy, dz);
        if (d > cap) {
          const k = cap / d;
          n.x = n.__px + dx * k; n.y = n.__py + dy * k; n.z = n.__pz + dz * k;
          n.vx = (n.vx ?? 0) * k; n.vy = (n.vy ?? 0) * k; n.vz = (n.vz ?? 0) * k;
          this.governorStats.clamped++;
        }
      }
      n.__px = n.x; n.__py = n.y; n.__pz = n.z ?? 0;
    }
  }

  private touchActive(url: string, ms = 4000): void {
    if (url) this.activeUntil.set(String(url).split("#")[0], performance.now() + ms);
  }

  /**
   * Every stored node on a page the stream is NOT changing is held where it
   * settled (fx/fy/fz); the page browsed, and any page a drain, placement,
   * fold or collapse touched in the last 4 s, stays free. A held node whose
   * own fit moves (an online UMAP update) is let go to follow it.
   */
  private calm(nodes: any[]): void {
    const now = performance.now();
    if (now < this.calmFrom) return;
    const browsing = String(this.browsingUrl ? this.browsingUrl() : "").split("#")[0];
    for (const n of nodes) {
      if (n.force || n.x === undefined || n.__glide) continue;
      const u = String(n.url || "").split("#")[0];
      // Per NODE, as Addendum IX reads: "what is drawn holds still, only the
      // newcomers settle". A stored node is free for 3 s after it is placed,
      // moved by its fit or resized -- the page it is on being streamed does
      // not free the rest of it (the first, page-level version left the
      // browsed page's own 98 nodes vibrating).
      const active = this.plantNoCalm || (n.__freeUntil || 0) > now;
      if (active) {
        if (n.__calm) { n.fx = undefined; n.fy = undefined; n.fz = undefined; n.__calm = false; }
        continue;
      }
      if (n.__calm) {
        const f = n.__calmFit;
        if (f && (n.fitX !== f[0] || n.fitY !== f[1] || n.fitZ !== f[2])) {
          n.fx = undefined; n.fy = undefined; n.fz = undefined; n.__calm = false;
          n.__freeUntil = now + 3000;
          this.calmStats.released++;
        }
        continue;
      }
      if (n.fx != null || !Number.isFinite(n.x)) continue;     // held by something else
      n.fx = n.x; n.fy = n.y; n.fz = n.z ?? 0;
      n.vx = 0; n.vy = 0; n.vz = 0;
      n.__calm = true; n.__calmFit = [n.fitX, n.fitY, n.fitZ];
      this.calmStats.pinned++;
    }
  }

  /** The 3D view's flight recorder (`motion.ts`): read by the harness. */
  motion = new MotionRecorder();
  /** Planted (2026-10-11): the simulation never stops on its own (alphaMin 0). */
  plantNoAlphaMin = false;
  /** Planted (2026-10-11): pick proxies visible to the renderer's walk. */
  plantVisibleProxies = false;
  /** Planted by G-107's check: pick proxies the raycaster cannot hit. */
  plantNoPick = false;
  /** Planted by G-81's check: chunk pictures kept on the node, never drawn. */
  plantNoPicture = false;
  /** Main-thread frame gaps (ms) and draw calls per frame, newest last. */
  private frameGaps: number[] = [];
  private callsPerFrame: number[] = [];
  private lastFrameAt = 0;
  private lastFrameNo = 0;
  /** CPU ms inside `renderer.render` per call: the draw-call cost itself,
   *  which a throttled background window does not hide (its frame GAPS read
   *  1,000 ms whatever is drawn). */
  private renderMs: number[] = [];
  private static proxyGeo: any = null;
  private static proxyMat: any = null;

  /**
   * The radius a node's pick proxy answers for: what the reader SEES, which
   * is the drawn half-extent -- not the collider's radius. For a picture the
   * collider reserves the half-DIAGONAL (the sphere a panel sweeps across an
   * orbit), and a proxy that size reached past the drawn square into its
   * neighbours: G-107 found a pointer on a fixture page's node naming the
   * B-tree page beside it, 8 of 10 picks against the per-node sprites' 10.
   */
  /** Planted: a chunk click reveals with the node's own `path` only, as before. */
  plantRevealPathOnly = false;
  revealStats = { clicks: 0, with_xpath: 0, from_payload: 0 };
  /**
   * A chunk's click takes the browser cell to the chunk: its page, scrolled to
   * the element its FIRST line draws (2026-10-12: "clicking on a node after
   * clicking on another node gives no response in the browser"). Chunk nodes
   * carry no xpath -- 7 of 22,220 did -- so a click on a chunk of the page
   * already open had nothing to scroll to. The first line's element, not the
   * chunk's root: a merged chunk is rooted at the container of its run.
   */
  private async revealChunk(n: any): Promise<void> {
    this.revealStats.clicks++;
    let xpath = n.path || "";
    if (!xpath && !this.plantRevealPathOnly) {
      const pay: any = await Promise.race([
        this.chunkPayload(String(n.id)).catch(() => null),
        new Promise((r) => setTimeout(() => r(null), 1500)),
      ]);
      const key = String(pay?.lines?.find((l: any) => l && l.key)?.key || "");
      const at = key.split("|")[1] || pay?.xpath || "";
      xpath = at.replace(/\/(text\(\)|comment\(\))(\[\d+\])?$/, "").replace(/\/@[^/]+$/, "");
      if (xpath) this.revealStats.from_payload++;
    }
    if (xpath) this.revealStats.with_xpath++;
    this.onReveal(n.url, xpath);
  }

  /** Planted: proxies keep the size they were made at, as before. */
  plantStaleProxies = false;
  proxyStats = { resized: 0 };
  /**
   * Every pick proxy at its node's DRAWN size, on each sync. A proxy was
   * sized only when made (and when a picture arrived), so a change of how a
   * node is drawn -- chunk view's one size, a reveal, a plant flipped -- left
   * invisible spheres up to 21.5x the drawn node: 21,808 of 22,229 stale, and
   * a drag on empty space grabbed a node near the camera (2026-10-12).
   */
  private fitProxyAt = 0;
  /** Planted (G-174): a proxy's world matrix follows its size only, not its position. */
  plantProxyStaleAtMove = false;
  private fitProxies(nodes: any[], rs: number, media: boolean): void {
    if (this.plantPerNode) return;
    // At most once a second: a second look pass over every node on every
    // sync was a tenth of the CPU in chunk view (2026-10-12, "significant
    // lag"), and a proxy a second stale picks within its old size, briefly.
    const now = performance.now();
    if (now - this.fitProxyAt < 1000) return;
    this.fitProxyAt = now;
    for (const n of nodes) {
      const o = n.__threeObj;
      if (!o || !o.__proxy) continue;
      const want = this.lookOf(n, rs, media).half * this.zoomScale;
      // A proxy's world matrix is written only here (its updateMatrixWorld is a
      // no-op, above), so one that MOVED without changing size kept a stale one:
      // in chunk view every proxy sat at the origin and 0 of 10 aimed picks
      // landed (G-174 run 76). Resynced on a move too. Planted `plantProxyStaleAtMove`.
      // ...and placed AT its node: in the static chunk view the force engine never
      // ticks, so nothing else moves a proxy off the origin (live: position 0,0,0
      // for a node at 46,-102,-101).
      const x = Number.isFinite(n.x) ? n.x : o.position.x, y = Number.isFinite(n.y) ? n.y : o.position.y, z = Number.isFinite(n.z) ? n.z : (o.position.z || 0);
      const moved = !this.plantProxyStaleAtMove && (o.__sx !== x || o.__sy !== y || o.__sz !== z);
      if (!moved && Math.abs(o.scale.x - want) <= 1e-6 * Math.max(1, want)) continue;
      if (moved) { o.position.set(x, y, z); o.__sx = x; o.__sy = y; o.__sz = z; }
      o.scale.setScalar(want);
      o.updateMatrix();
      if (o.parent) o.matrixWorld.multiplyMatrices(o.parent.matrixWorld, o.matrix);
      else o.matrixWorld.copy(o.matrix);
      this.proxyStats.resized++;
    }
  }

  private proxyRadius(n: any): number {
    return this.graph ? this.lookOf(n, this.graph.nodeRelSize(), this.drawnMedia).half * this.zoomScale : 1;
  }

  /**
   * A node's own three.js object, now: an invisible sphere the raycaster
   * still hits (three tests layers, not visibility) and the renderer skips
   * (an invisible material is never queued). Shared geometry and material.
   */
  private pickProxy(n: any, relSize: number, media: boolean): any {
    // For the harness: a ray cast as the pane's own picking casts it (G-174).
    (window as any).__domvecRaycaster = THREE.Raycaster;
    if (!GraphView.proxyGeo) {
      GraphView.proxyGeo = new THREE.SphereGeometry(1, 8, 6);
      GraphView.proxyMat = new THREE.MeshBasicMaterial({ visible: false });
    }
    const m = new THREE.Mesh(GraphView.proxyGeo, GraphView.proxyMat);
    // Hidden as an OBJECT, not only by its material: the renderer walked all
    // 23k proxies every frame to find each one drew nothing (0.7 s in 7).
    // Raycasting ignores `visible`, so hover, click and drag still land.
    if (!this.plantVisibleProxies) m.visible = false;
    // Its matrix is composed when it MOVES (`nodePositionUpdate`), not by the
    // renderer every frame for 23k proxies that mostly hold still.
    if (!this.plantProxyAutoMatrix) m.matrixAutoUpdate = false;
    // And its WORLD matrix is written when it moves, never by the per-frame
    // pass: three.js calls every child's updateMatrixWorld each frame, and an
    // ancestor flagged changed made all 22k proxies multiply matrices --
    // 21.7% of the CPU in chunk view with no input at all (2026-10-11).
    if (!this.plantProxyWorldPass) m.updateMatrixWorld = () => {};
    m.scale.setScalar(this.lookOf(n, relSize, media).half);
    m.updateMatrix();
    (m as any).__proxy = true;
    if (this.plantNoPick) m.raycast = () => {};
    else {
      // Exact picking for the nodes near the pointer's ray only (2026-10-11:
      // three.js's hover raycast tested all 22k proxies on every pointer move,
      // ~28% of the CPU in chunk view). `glowNear` is the per-frame ranking of
      // the nodes nearest that same ray; anything outside it cannot be under
      // the pointer, so it declines before any matrix or sphere test. Empty
      // (no ranking yet): every proxy is tested, as before. Planted: always.
      const exact = THREE.Mesh.prototype.raycast;
      m.raycast = (rc: any, out: any[]) => {
        if (!this.plantFullPick && this.pickStamp && n.__pk !== this.pickStamp) return;
        exact.call(m, rc, out);
      };
    }
    return m;
  }

  /**
   * How one node looks, for the batch -- the same choices the per-node
   * objects made: a translucent sphere while streaming (white when hovered),
   * a picture panel when media is on and it has one, a sphere otherwise.
   * READS the node; writes nothing the layout uses.
   */
  private lookOf(n: any, relSize: number, media: boolean): NodeLook {
    const base = this.baseLook(n, relSize, media);
    const st = this.searchState;
    if (!st || this.plantNoGlass) {
      // The DEFAULT look: a glowing glass orb in the node's own colour
      // (2026-10-11: "standardize the latent glowing glass orbs as the
      // default"). Pictures stay pictures; a streaming node keeps its grey
      // translucence, so streaming still reads as streaming. Planted: the old
      // opaque spheres.
      const hg = this.plantNoHoverGlow ? 0 : (n.hovered ? 1 : (this.glowNear.get(n) || 0));
      if (this.plantOpaqueOrbs) return base;
      const rest = base.picture ? base.alpha : base.translucent ? 0.4 : 1;      // (`rest`: it goes over to its light, 336)
      if (this.dimFront.has(n) && !base.picture) return { half: base.half, translucent: true, alpha: 0.12, color: base.color, glass: true, rest };
      if (n.hovered && !base.picture) return { half: base.half, translucent: true, alpha: 2.5, color: n.color || base.color, glass: true, rest };
      // A REVEALED picture is the picture alone; unrevealed, the node is its
      // orb -- the old switch between node and image (2026-10-11: "we dont need
      // spheres over images ... we can switch between node and image reveals as
      // was the same as the older functionality"). A streaming node is an orb
      // with a dimmer glow, so streaming still reads (item 99: "some nodes are
      // not the same level of glass and translucent").
      if (base.picture) { base.rest = rest; if (hg > 0) base.glow = hg; return base; }
      if (base.translucent) return { half: base.half, translucent: true, alpha: 0.4 + hg, color: base.color, glass: true, rest };
      return { half: base.half, translucent: true, alpha: 1 + 1.5 * hg, color: base.color, glass: true, rest };
    }
    const r = st.ranks.get(String(n.id));
    if (r !== undefined && r < st.shown && fade(r, st.soft) < 0.999) {
      // The frontier, part-way in: a glass orb gaining its own colour as the
      // slider passes it, then lit (2026-10-11: "smoothly brighten on soft
      // integer result nodes").
      return { half: Math.max(base.half, st.minHalf), translucent: true, alpha: fade(r, st.soft), color: base.color, glass: true };
    }
    if (r !== undefined && r < st.shown) {
      // A shown result, as itself, lit from within (item 88).
      // At least the scene's median size: a result is what the reader is
      // looking for, and chunk nodes drew as specks among the glass (seen
      // 2026-10-11).
      // A result glows as the default view glows (2026-10-17, PLUGIN_GOAL
      // 136: "the same glowing effect as the default for retrieval
      // renderings"): an orb in its own colour, brighter by its rank -- the
      // halo reads the orb's alpha. Returned opaque, a result had no glow at
      // all. Pictures stay pictures. Planted: `plantOpaqueResults`.
      const half = Math.max(base.half, st.minHalf), b = brightness(r, st.soft);
      if (base.picture || this.plantOpaqueResults) return { ...base, half, translucent: false, alpha: 1, glow: b };
      return { half, translucent: true, alpha: 1 + 1.5 * b, color: base.color, glass: true };
    }
    // Everything else: colourless glass, no picture -- a lens the results'
    // lights reflect off ("These nodes are the only nodes visible while a
    // user searches. All other nodes become *translucent-ish* ... colorless
    // but still applying a glassy lens material effect").
    // And NO LARGER THAN A RESULT (G-228, PLUGIN_GOAL 157: "some orbs are huge
    // in front of small results"): a page orb sized by its 2,000 members stood
    // 1.8-3x a result in front of it. Planted `plantSearchBigLens`: full size.
    const half = this.plantSearchBigLens ? base.half : Math.min(base.half, st.minHalf);
    return { half, translucent: true, alpha: 0, color: "#ffffff", glass: true };
  }

  /** Planted (G-199): a fold forgets the page's streamed chunks, as before. */
  plantFoldForgets = false;
  /** Planted: the opaque lit spheres the glowing orbs replaced as the default. */
  plantOpaqueOrbs = false;
  /** Planted (G-209): a search's results drawn opaque, without the glow. */
  plantOpaqueResults = false;
  /** Planted (G-228): during a search the other orbs keep their full size. */
  plantSearchBigLens = false;

  // ---- PLUGIN_GOAL 84-88, 94-97: the search field, its results, glass and light ----
  //
  // **Retrieval is a LOOK** (2026-10-11, item 96: "streaming and node layout
  // pipelines ... that work unaffected by the retrieval results (since that's
  // just a brightness and fly-to-node thing)"). A search places no node,
  // moves none and removes none: each result lights the node that stands for
  // it NOW -- its own chunk if drawn, else its page node, the fallback a hover
  // takes -- re-resolved on every draw, so a stream adding nodes is picked up
  // without the search touching it. (The first version placed undrawn
  // results and removed them on clear: the layout changed with the query.)

  searchField: SearchField | null = null;
  /** The ranked results, how many are shown, and the drawn node each resolves to. */
  searchState: { query: string; hits: FieldHit[]; shown: number; soft: number; at: number; minHalf: number;
                 ranks: Map<string, number>; targets: (any | null)[] } | null = null;
  /** The search as ONE node with its inputs and outputs as hard links
   *  (PLUGIN_GOAL 164, G-372 step 3): the retrieval cell to each shown
   *  result's node; the cockpit slate on the plane to the cell. */
  searchLinks = new SearchLinks({
    canvas: () => this.canvasEl,
    cell: () => (this.searchField && this.searchField.el.isConnected ? this.searchField.el : null),
    outputs: () => {
      const st = this.searchState;
      if (!st) return [];
      const out: { cid: string; rank: number; x: number; y: number; z: number }[] = [];
      const seen = new Set<string>();
      for (let i = 0; i < Math.min(st.shown, st.targets.length); i++) {
        const n = st.targets[i];
        if (!n || !Number.isFinite(n.x) || seen.has(String(n.id))) continue;
        seen.add(String(n.id));
        out.push({ cid: String(n.id), rank: i, x: n.x, y: n.y, z: n.z || 0 });
      }
      return out;
    },
    inputs: () => {
      const desk: any = (window as any).__domvecPlane;
      const card: HTMLElement | undefined = desk?.panelOf?.("domvec/ego.md")?.card;
      // The slate's own `search` field when it is drawn as a graph (its node
      // is the input the query comes from); the card in text form.
      const out: { key: string; el: Element }[] = [];
      if (card && card.isConnected) {
        const node = card.querySelector('circle[data-key="search"]');
        const r = node ? node.getBoundingClientRect() : null;
        out.push({ key: "cockpit", el: node && r && r.width ? node : card });
      }
      // The browser cell, while the standing query is the one it was sent.
      const st = this.searchState;
      if (st && this.webInputFor && st.query === this.webInputFor && !this.plantNoWebInput) {
        const leaf = this.app.workspace.getLeavesOfType("domvec-browser-view")
          .find((l: any) => { const r = l.view?.containerEl?.getBoundingClientRect(); return r && r.width > 0 && r.height > 0; });
        const el = (leaf?.view as any)?.containerEl;
        if (el) out.push({ key: "web", el });
      }
      return out;
    },
    // "Similar": the result the node is keyed by is an input too.
    refInput: () => {
      const ref = this.searchField?.ref;
      if (!ref || !this.graph) return null;
      // Resolved as a result is (`resolveSearch`): its chunk, else its page.
      const ns = (this.graph.graphData() as any).nodes as any[];
      const page = String(this.searchField?.refUrl || "").split("#")[0];
      const n: any = ns.find((x: any) => String(x.id) === ref)
        || (page ? ns.find((x: any) => x.level === "page" && !x.force && x.url && String(x.url).split("#")[0] === page) : null);
      return n && Number.isFinite(n.x) ? { key: "ref:" + ref, x: n.x, y: n.y, z: n.z || 0 } : null;
    },
    toScreen: (x, y, z) => (this.graph ? (this.graph as any).graph2ScreenCoords(x, y, z) : null),
  });
  /** Planted (item 88): results shown, but nothing turned to glass and no lights. */
  plantNoGlass = false;
  /** Planted (item 96): the first version -- undrawn results PLACED in the scene. */
  plantPlaceResults = false;
  searchStats = { strip_hovers: 0, asked: 0, shown: 0, lights: 0, last_ms: 0, resolved_chunk: 0, resolved_page: 0, unresolved: 0,
                  placed: 0, web_merged: 0, flown_top: 0, top_reflown: 0, web_asked: 0, reranks: 0, rerank_changed: 0, scroll_flown: 0 };
  /** The strip item the pointer is on, if any (item 31: a hover wins over the scroll). */
  private stripHovered: FieldHit | null = null;
  /** The front result the scroll last flew to, for this query. */
  private frontFlown = -1;
  /** Planted (item 31): the scroll flies nowhere -- only a hover or a new query does. */
  plantNoScrollFlight = false;

  /** Told the plugin, which tells the browser cell: search the web too (item 85). */
  /** False when no browser cell took the query. */
  onWebSearch: (query: string) => boolean | void = () => {};
  /** The query the browser cell is searching the web for, if any (G-372). */
  webInputFor = "";
  /** Planted: the web branch runs, the browser cell drawn as no input. */
  plantNoWebInput = false;
  private webTimer = 0;
  private followQuery = "";
  private followQuiet = 0;
  private followBusy = false;
  /** Planted (item 107): every typed query also goes to the web, as before. */
  plantWebOnType = false;
  /** Planted (item 106): the ranking is asked once and never again. */
  plantNoRerank = false;
  /** How often a standing query is re-ranked, and how many unchanged rounds end it. */
  rerankMs = 3000;
  rerankQuietRounds = 20;
  /**
   * While a query stands, what streams into the store -- the web half's
   * pages, any capture -- re-ranks it, applied as a DIFF (item 106): the
   * field's `update` swaps in the new order, keeps the reader's scroll, says
   * what moved; the lights follow through `onShow`. Asked every `rerankMs`
   * and at once when the store hands the view new nodes (`absorb`); it rests
   * after `rerankQuietRounds` unchanged rounds and wakes on the next write.
   */
  private followStore(query: string): void {
    if (this.plantNoRerank || !query) return;
    if (this.followQuery !== query) { window.clearInterval(this.webTimer); this.webTimer = 0; }
    this.followQuery = query;
    this.followQuiet = 0;
    if (this.webTimer) return;
    this.webTimer = window.setInterval(() => { void this.rerank(); }, this.rerankMs);
  }
  private async rerank(): Promise<void> {
    if (this.closed) { GraphView.closedTick(); window.clearInterval(this.webTimer); return; }
    const f = this.searchField;
    const q = this.followQuery;
    if (!f || !q || f.query !== q) { window.clearInterval(this.webTimer); this.webTimer = 0; return; }
    if (this.followBusy) return;
    // Nothing arrived since the last ranking, or the reader is scrolling the
    // results: no new ask (2026-11-07, the whole ranking re-ran every 3 s at
    // n = 569). Planted `plantRerankEveryAbsorb` keeps the old timing.
    if (!this.plantRerankEveryAbsorb) {
      if (this.arrivalsSinceRerank === 0 || performance.now() - (f.lastScrollAt || 0) < 1500) {
        if (++this.followQuiet >= this.rerankQuietRounds) { window.clearInterval(this.webTimer); this.webTimer = 0; }
        this.rerankStats.skipped++;
        return;
      }
    }
    this.arrivalsSinceRerank = 0;
    this.followBusy = true;
    try {
      const d = await f.update().catch(() => null);
      this.searchStats.reranks++;
      if (d && (d.added || d.removed || d.moved)) {
        this.searchStats.rerank_changed++;
        this.searchStats.web_merged += d.added;
        this.followQuiet = 0;
      } else if (++this.followQuiet >= this.rerankQuietRounds) {
        window.clearInterval(this.webTimer); this.webTimer = 0;
      }
    } finally { this.followBusy = false; }
  }

  /** One query: the store's ranking, `total` deep. Nothing in the scene changes. */
  /**
   * **The halo's cone transport** (G-284; UR O.18, O.3, V.4; RESERVOIR_DESIGN
   * §5). A field of a stuck slate, holding literal text, is the 2D query
   * element: the APEX of a cone whose axis is the camera's view line. Its
   * retrieved nodes are TRANSPORTED from their places onto that cone -- the
   * more similar, the nearer the apex, both along the axis and in radius --
   * each at the angle of its own direction about the axis. The cone is the
   * camera's, so as the camera moves the halo slides with it; when the field
   * is left, every node goes home. Planted `plantNoHaloTransport`.
   */
  plantNoHaloTransport = false;
  halo: { query: string; items: { n: any; s: number; home: number[] }[]; queue: { n: any; s: number }[]; hits?: any[] } | null = null;
  haloStats = { fired: 0, ended: 0, nodes: 0, frames: 0, dropped: 0, queued: 0, held: 0 };
  /** How many retrieved nodes the halo shows; the rest wait in its queue. */
  haloShow = 10;
  /** Planted (O.22): the halo ranks by the retrieval's own order, not the three-part score. */
  plantHaloSearchOrder = false;
  /** Planted (O.14): a dropped halo node is not replaced from the queue. */
  plantNoHaloQueue = false;
  /**
   * The three-part similarity (UR O.22; §8.1): pagerank x max(minmax(nomic
   * cosine), minmax(tf-idf cosine)), each cosine min-max normalised over the
   * halo's OWN set before the max -- raw spaces at their own scales would let
   * the wider one dominate -- and the product normalised to [0, 1] the same
   * way, so it reads as the transport's similarity.
   */
  static haloScores(hits: { semantic?: number; lexical?: number; pagerank?: number }[]): number[] {
    const mm = (xs: number[]) => { const lo = Math.min(...xs), hi = Math.max(...xs); return xs.map((x) => (hi > lo ? (x - lo) / (hi - lo) : 1)); };
    const sem = mm(hits.map((h) => Number(h.semantic) || 0)), lex = mm(hits.map((h) => Number(h.lexical) || 0));
    const raw = hits.map((h, i) => (Number(h.pagerank) || 0) * Math.max(sem[i], lex[i]));
    return mm(raw);
  }
  /** Apex distance in front of the camera, the cone's half-angle, its length. */
  haloApex = 30;
  haloHalfAngle = 0.35;
  haloLength = 240;
  private haloSeq = 0;
  async haloFor(query: string): Promise<number> {
    const q = (query || "").trim();
    if (!q || this.plantNoHaloTransport || !this.graph) { this.haloEnd(); return 0; }
    if (this.halo && this.halo.query === q) return this.halo.items.length;
    const seq = ++this.haloSeq;
    const got: any = await this.sidecar.search(q, { k: 24 });
    if (seq !== this.haloSeq || !got || !this.graph) return 0;
    this.haloEnd();
    const ns = this.graph.graphData().nodes as any[];
    const byId = new Map<string, any>(ns.map((n: any) => [String(n.id), n]));
    const seen = new Set<any>();
    const hits = (got.hits || []) as any[];
    const scores = this.plantHaloSearchOrder ? hits.map((_h: any, i: number) => (hits.length > 1 ? 1 - i / (hits.length - 1) : 1)) : GraphView.haloScores(hits);
    const ranked: { n: any; s: number }[] = [];
    hits.forEach((h: any, i: number) => {
      const n = byId.get(String(h.cid)) || (h.url ? byId.get("page:" + h.url) : null);
      if (!n || seen.has(n) || !Number.isFinite(n.x)) return;
      seen.add(n);
      ranked.push({ n, s: scores[i] });
    });
    ranked.sort((a, b) => b.s - a.s);
    const items = ranked.slice(0, this.haloShow).map((r) => ({ n: r.n, s: r.s, home: [r.n.x, r.n.y, r.n.z || 0, r.n.fx, r.n.fy, r.n.fz] }));
    this.halo = { query: q, items, queue: ranked.slice(this.haloShow), hits };
    this.haloStats.queued = this.halo.queue.length;
    this.haloStats.fired++;
    this.haloStats.nodes = items.length;
    this.placeHalo();
    return items.length;
  }
  /** A halo result deleted (UR N.13's double right-click): it goes home and
   *  the next-most-similar in the queue is transported in (UR O.14, O.18). */
  haloDrop(n: any): boolean {
    if (!this.halo) return false;
    const i = this.halo.items.findIndex((it) => it.n === n);
    if (i < 0) return false;
    const it = this.halo.items[i];
    const [x, y, z, fx, fy, fz] = it.home;
    n.x = x; n.y = y; n.z = z; n.fx = fx; n.fy = fy; n.fz = fz; n.__halo = false;
    this.halo.items.splice(i, 1);
    const next = this.plantNoHaloQueue ? undefined : this.halo.queue.shift();
    if (next) this.halo.items.push({ n: next.n, s: next.s, home: [next.n.x, next.n.y, next.n.z || 0, next.n.fx, next.n.fy, next.n.fz] });
    this.haloStats.dropped++;
    this.haloStats.queued = this.halo.queue.length;
    this.placeHalo();
    return true;
  }
  /** The halo node drawn under a screen point (its disc, as projected). */
  haloAt(clientX: number, clientY: number): any {
    const g: any = this.graph;
    if (!g || !this.halo) return null;
    const cam = g.camera(), el: HTMLElement = g.renderer().domElement, r = el.getBoundingClientRect();
    cam.updateMatrixWorld();
    let best: any = null, bd = Infinity;
    for (const it of this.halo.items) {
      const q = new THREE.Vector3(it.n.x, it.n.y, it.n.z || 0).project(cam);
      if (q.z > 1) continue;
      const sx = r.left + (q.x + 1) / 2 * r.width, sy = r.top + (1 - q.y) / 2 * r.height;
      const d = Math.hypot(sx - clientX, sy - clientY);
      if (d < bd) { bd = d; best = it.n; }
    }
    return bd <= 24 ? best : null;
  }
  private haloRightAt = 0;

  haloEnd(): void {
    if (!this.halo) return;
    for (const it of this.halo.items) {
      const [x, y, z, fx, fy, fz] = it.home;
      it.n.x = x; it.n.y = y; it.n.z = z; it.n.fx = fx; it.n.fy = fy; it.n.fz = fz;
      it.n.__halo = false;
    }
    this.halo = null;
    this.haloStats.ended++;
    this.posDirty = true;
  }
  /** Each halo node onto the camera's cone, now. */
  placeHalo(): void {
    const g: any = this.graph;
    if (!g || !this.halo || !this.halo.items.length) return;
    const cam = g.camera();
    cam.updateMatrixWorld();
    const e = cam.matrixWorld.elements;
    const P = cam.position;
    const fwd = [-e[8], -e[9], -e[10]];
    const apex = [P.x + fwd[0] * this.haloApex, P.y + fwd[1] * this.haloApex, P.z + fwd[2] * this.haloApex];
    const tanA = Math.tan(this.haloHalfAngle);
    for (const it of this.halo.items) {
      // The node's own bearing about the axis, from where it LIVES (its home),
      // so the halo does not spin on itself as it slides.
      const [hx, hy, hz] = it.home;
      let vx = hx - apex[0], vy = hy - apex[1], vz = hz - apex[2];
      const along = vx * fwd[0] + vy * fwd[1] + vz * fwd[2];
      vx -= fwd[0] * along; vy -= fwd[1] * along; vz -= fwd[2] * along;
      let vl = Math.hypot(vx, vy, vz);
      if (vl < 1e-6) { vx = e[0]; vy = e[1]; vz = e[2]; vl = 1; }
      vx /= vl; vy /= vl; vz /= vl;
      // More similar, nearer the apex: along the axis, and so in radius.
      const L = 8 + (1 - it.s) * this.haloLength;
      const rad = L * tanA;
      const x = apex[0] + fwd[0] * L + vx * rad, y = apex[1] + fwd[1] * L + vy * rad, z = apex[2] + fwd[2] * L + vz * rad;
      it.n.x = it.n.fx = x; it.n.y = it.n.fy = y; it.n.z = it.n.fz = z;
      it.n.__halo = true;
    }
    this.haloStats.frames++;
    this.posDirty = true;
  }

  /**
   * Ego or web (PLUGIN_GOAL 78): what the 3D search retrieves -- "ego" the
   * computation graph's artifacts and the chunks tagged into it, "web" the
   * world without the ego's notes, "" everything. Set from the cockpit's
   * `search/where` field. A scoped search asks one ranked list: the tiered
   * path (pages first) ranks pages, which know nothing of the ego set.
   */
  searchWhere = "";
  searchScopeStats = { changes: 0, empty: 0 };
  private tiersSaved: any = null;
  setSearchWhere(where: string): boolean {
    const w = where === "ego" || where === "web" || where === "none" ? where : "";
    if (w === this.searchWhere) return false;
    if (!this.tiersSaved && this.searchField?.tiers) this.tiersSaved = this.searchField.tiers;
    this.searchWhere = w;
    if (this.searchField) this.searchField.tiers = w ? null : this.tiersSaved;
    return true;
  }

  /** The last ref search's encoder calls, as the sidecar reported them (0 = stored rows only). */
  similarEncoderCalls = -1;
  private async searchAsk(query: string, total: number, ref?: string): Promise<FieldAnswer | null> {
    const t0 = performance.now();
    // 240: neither ego nor world on -- the db is not asked.
    const noScopes = !!(window as any).__domvecPlantNoScopes;
    if (!ref && !noScopes && this.searchWhere === "none") { this.searchScopeStats.empty++; return { hits: [], n: 0 }; }
    // Counting, store-following and the plants are the field's onAsked /
    // onAnswered now, which both of its paths call.
    const got: any = ref
      ? await this.sidecar.search("", { k: total, ref })
      : await this.sidecar.search(query, { k: total, where: noScopes || this.searchWhere === "none" ? "" : this.searchWhere });
    if (!got) return null;
    if (ref) this.similarEncoderCalls = Number(got.encoder_calls ?? -1);
    // Batch 74 (222): the repo's own docs are not ranked into the 3D world
    // either; the stream and the load already drop them. Plant `plantOwnDocs`.
    const all: FieldHit[] = (got.hits || []).map((h: any) => ({ cid: String(h.cid), url: String(h.url || "") }));
    const hits = this.plantOwnDocs ? all : all.filter((h) => !this.isOwnDoc(h.url));
    this.searchOwnDropped += all.length - hits.length;
    this.searchStats.last_ms = Math.round(performance.now() - t0);
    // G-413: the search field's view -- its query and what it shows -- to the
    // sidecar for `Search.last()`, and the cells reading it re-run.
    if (!ref) {
      void this.sidecar.searchView(query, hits.slice(0, 20)).then(() =>
        window.dispatchEvent(new CustomEvent("domvec-tool-view", { detail: { tool: "search", url: query } })));
    }
    return { hits, n: Number(got.n || hits.length) };
  }

  /** The planted first version: undrawn results placed into the scene. */
  private async placeResultsPlanted(hits: FieldHit[]): Promise<void> {
    if (!this.graph || !hits.length) return;
    const have = new Set((this.graph.graphData() as any).nodes.map((n: any) => String(n.id)));
    const missing = hits.map((h) => h.cid).filter((c) => !have.has(c));
    if (!missing.length) return;
    const got: any = await this.sidecar.place(missing).catch(() => null);
    if (got && got.nodes && got.nodes.length) {
      this.absorb(got.nodes, got.edges, undefined, { keep: new Set(missing) });
      this.searchStats.placed += got.nodes.length;
    }
  }

  /** Each result to the drawn node standing for it: its chunk, else its page. */
  private resolveSearch(): void {
    const st = this.searchState;
    if (!st || !this.graph) return;
    const byId = new Map<string, any>(), pageOf = new Map<string, any>();
    for (const n of (this.graph.graphData() as any).nodes as any[]) {
      byId.set(String(n.id), n);
      if (n.level === "page" && !n.force && n.url) pageOf.set(String(n.url).split("#")[0], n);
    }
    const ranks = new Map<string, number>();
    let chunk = 0, page = 0, none = 0;
    st.targets = st.hits.map((h, i) => {
      let n = byId.get(h.cid);
      if (n) chunk++;
      else { n = pageOf.get(String(h.url).split("#")[0]) || this.orbHit(h); if (n) page++; else none++; }
      if (n && !ranks.has(String(n.id))) ranks.set(String(n.id), i);    // the best rank wins
      return n || null;
    });
    st.ranks = ranks;
    this.searchStats.resolved_chunk = chunk; this.searchStats.resolved_page = page; this.searchStats.unresolved = none;
  }

  /** A result that is a note stands at its orb. The orbs ride with the camera, so it is lit and joined by its ray, and
   *  never flown to (`focusOn`). */
  private orbHit(h: FieldHit): any {
    if (!h.url.startsWith("vault://") || !this.egoOrbWorld(h.url)) return null;
    const at = (k: number) => ({ get: () => (this.egoOrbWorld(h.url) || [])[k] });
    return Object.defineProperties({ id: h.cid, url: h.url, level: "chunk", orb: true }, { x: at(0), y: at(1), z: at(2) });
  }

  private showSearch(hits: FieldHit[], shown: number, soft = shown): void {
    let minHalf = this.searchState ? this.searchState.minHalf : 0;
    if (!this.searchState && this.graph) {
      const ns = (this.graph.graphData() as any).nodes as any[], rs = this.graph.nodeRelSize();
      const hs: number[] = [];
      for (let i = 0; i < ns.length; i += Math.max(1, Math.floor(ns.length / 1500))) hs.push(this.baseLook(ns[i], rs, this.drawnMedia).half);
      hs.sort((a, b) => a - b);
      minHalf = hs.length ? hs[hs.length >> 1] : 0;
    }
    this.searchState = { query: this.searchField?.query || "", hits, shown, soft, minHalf,
                         ranks: new Map(), targets: [], at: performance.now() };
    this.resolveSearch();
    this.searchStats.shown = shown;
    this.updateSearchLights();
    this.searchLinks.start();
    this.batchDirty = true;
    // A NEW query's top result is flown to and, when it is a chunk, its panel
    // opened -- the hover's own path (focusOn, hoverPanel), so the same
    // persistence and time-to-live (2026-10-11: "we should also fly to the top
    // result similar to hover overlays and showing their panels and so on.
    // same link and idea").
    const q = this.searchState.query;
    const top = this.searchState.targets[0];
    // The tiered search STREAMS: pages answer one by one and the top result
    // can change while the query is still the same one. Flown once per query,
    // the flight and its panel went to whichever page answered first -- the
    // provisional top, not the result the strip ends up leading with (found
    // 2026-11-15 by G-157's trace: flown to 01bff717, top f9d1f095). A new top
    // for the same query is flown to again, and the panel the superseded
    // flight opened (only that one: never a panel the reader already had) is
    // closed. Planted `plantFirstTopOnly`: flown once, as before.
    const reflyTop = !!top && q === this.flownFor && String(top.id) !== this.flownTop && !this.plantFirstTopOnly;
    if (top && q && (q !== this.flownFor || reflyTop) && !this.plantNoTopFlight) {
      if (reflyTop) {
        const was: any = this.flightOpened ? this.billboards.get(this.flightOpened) : null;
        if (was && was.fromHover && !was.pinned) this.closeBillboard(this.flightOpened);
        this.searchStats.top_reflown++;
      } else this.searchStats.flown_top++;
      this.flownFor = q;
      this.flownTop = String(top.id);
      this.flightOpened = this.billboards.has(String(top.id)) ? "" : String(top.id);
      this.frontFlown = 0;
      this.focusOn(top);
      // with the flight, once the top holds: the pages answer one by one, and the first one's panel stood for 85 ms (330)
      if (top.level !== "page" && top.level !== "path") this.hoverPanel(top, 200);
    } else {
      this.flyToScrollFront(soft);
    }
  }
  // ---- keyword anchors (PLUGIN_GOAL 159) ---------------------------------
  //
  // "add at least some headers or local semantic keyword anchors that go along
  // with the image previews on hovered nodes ... some nodes don't display
  // enough semantic relevance". Under the header, a hovered chunk's own
  // distinctive words, read from the store's frequency checkpoint (tf-idf,
  // words more than half the chunks hold left out). Asked on the first hover
  // and cached; the tooltip is rewritten when they arrive if it still shows
  // that node. Planted `__domvecPlantNoKeywords`: no anchors.
  private kwCache = new Map<string, string[]>();
  private kwPending = new Set<string>();
  private kwLabelFor = "";
  kwStats = { asked: 0, answered: 0, shown: 0, refreshed: 0 };
  keywordLine(n: any): string {
    if ((window as any).__domvecPlantNoKeywords || !n || n.level === "path") return "";
    // A page's anchors span its chunks; a chunk's are its own.
    const page = n.level === "page" && n.url;
    const cid = page ? "url:" + String(n.url) : String(n.id || "").split("|")[0];
    if (!cid || (!page && cid.includes(":"))) return "";     // craft: and code-net ids: not chunks
    this.kwLabelFor = cid;
    const got = this.kwCache.get(cid);
    if (got) {
      if (!got.length) return "";
      this.kwStats.shown++;
      return `<br><span class="domvec-kw">${got.map((t) => escapeHtml(t)).join(" · ")}</span>`;
    }
    if (!this.kwPending.has(cid)) {
      this.kwPending.add(cid);
      this.kwStats.asked++;
      const ask = page ? this.sidecar.keywords([], 4, false, [String(n.url)]) : this.sidecar.keywords([cid], 4);
      void ask.then((m) => {
        this.kwPending.delete(cid);
        if (this.kwCache.size > 5000) this.kwCache.clear();
        this.kwCache.set(cid, (page ? m[String(n.url)] : m[cid]) || []);
        this.kwStats.answered++;
        // Still the node the tooltip shows: rewrite it with the anchors.
        if (this.kwLabelFor === cid && this.graph) {
          const tip = this.containerEl.querySelector(".float-tooltip-kap") as HTMLElement | null;
          const label = (this.graph as any).nodeLabel();
          if (tip && typeof label === "function" && tip.innerHTML) { tip.innerHTML = label(n); this.kwStats.refreshed++; }
        }
      }).catch(() => { this.kwPending.delete(cid); });
    }
    return "";
  }

  private flownFor = "";
  /** The top result this query was last flown to, and the panel that flight opened (if it opened one). */
  private flownTop = "";
  private flightOpened = "";
  /** Planted: the first top a streaming query shows is the one flown to, whatever leads after. */
  plantFirstTopOnly = false;
  plantHoverBbSticks = false;
  /**
   * With no result hovered, the camera goes to the top-most ranked result in
   * view of the scroll (2026-10-29, item 31: "the camera should fly at the
   * hovered results or default to the top-most ranked index in view of the
   * scroll"): the strip's FRONT item, where the soft index stands. Only when
   * the front moves -- the flight is selective (item 39) -- and by the hover's
   * own path (`focusOn`: dwell, id, ego flight).
   */
  private flyToScrollFront(soft: number): void {
    const st = this.searchState;
    if (!st || !st.query || this.stripHovered || this.plantNoScrollFlight) return;
    const front = Math.max(0, Math.round(soft) - 1);
    if (front === this.frontFlown) return;
    const n = st.targets[front];
    if (!n) return;
    this.frontFlown = front;
    this.searchStats.scroll_flown++;
    this.focusOn(n);
  }
  /** Planted (item 94): a query flies nowhere and opens no panel. */
  plantNoTopFlight = false;

  private clearSearch(): void {
    window.clearInterval(this.webTimer);
    this.webTimer = 0;
    this.followQuery = "";
    const answered = !!this.flightOpened && this.previewAsked === this.flightOpened.split("|")[0];
    this.flownFor = ""; this.flownTop = ""; this.flightOpened = "";
    if (answered) this.leavePreview();
    this.searchState = null;
    this.webInputFor = "";
    this.searchLinks.stop();
    this.batch?.setLights([], 1);
    this.searchStats.shown = 0; this.searchStats.lights = 0;
    this.batchDirty = true;
  }

  /** During a search an edge is drawn only between two shown results; every
   *  other edge is a trace (the glass is what stays visible, item 88). */
  private searchLineAlpha(): ((l: any) => number) | null {
    const st = this.searchState;
    if (!st || this.plantNoGlass) return null;
    const end = (x: any) => String(typeof x === "object" && x ? x.id : x);
    const shown = (id: string) => { const r = st.ranks.get(id); return r !== undefined && r < st.shown; };
    return (l: any) => (shown(end(l.source)) && shown(end(l.target)) ? 0.35 : 0.025);
  }

  /** The shown results' lights, brightest first, where their nodes ARE now. */
  private updateSearchLights(): void {
    const st = this.searchState;
    if (!st || !this.batch || !this.graph) return;
    if (this.plantNoGlass) { this.batch.setLights([], 1); this.searchStats.lights = 0; return; }
    const lights: { at: [number, number, number]; color: string; intensity: number; b: number }[] = [];
    const lit = new Set<any>();
    st.targets.slice(0, st.shown).forEach((n, i) => {
      if (!n || lit.has(n) || !Number.isFinite(n.x)) return;
      const b = brightness(i, st.soft);
      if (b <= 0) return;
      lit.add(n);
      lights.push({ at: [n.x, n.y, n.z || 0], color: n.color || "#ffffff", intensity: 0.6 + 1.6 * b, b });
    });
    lights.sort((a, b) => b.b - a.b);
    // A light falls to half over a tenth of the scene: the scene's own scale,
    // so it reads the same at every zoom of the corpus.
    const ns = (this.graph.graphData() as any).nodes as any[];
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < ns.length; i += Math.max(1, Math.floor(ns.length / 2000))) {
      const n = ns[i]; if (!Number.isFinite(n.x)) continue;
      const q = [n.x, n.y, n.z || 0];
      for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], q[k]); hi[k] = Math.max(hi[k], q[k]); }
    }
    const span = Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
    this.batch.setLights(lights, Number.isFinite(span) && span > 0 ? span * 0.1 : 60);
    this.searchStats.lights = Math.min(lights.length, 16);
  }

  private baseLook(n: any, relSize: number, media: boolean): NodeLook {
    // A PAGE (url) node is drawn `pageScale` times its size, in every view and
    // every form (2026-10-24: "the main url nodes have to be maybe twice or
    // three times as big to be seen and clickable to differentiate them from
    // their connected chunk nodes when folding and unfolding graphs"). Chunk
    // view's one size had made a page the size of each of its chunks.
    // Planted `plantSmallPages`: the old sizes.
    const ps = n.level === "page" && !this.plantSmallPages ? this.pageScale : 1;
    if (n.force) {
      // In chunk view (and in page view once chunks are placed) a chunk still
      // streaming is sized near a placed chunk: at raw STREAM.RADIUS (6) it
      // was 10-40x a settled chunk, a pile of giant orbs over the page.
      const uv = this.unitVal();
      const streaming = (!this.plantSizedInChunkView && (this.level === "chunk" || uv < 0.99))
        ? Math.min(STREAM.RADIUS, Math.max(0.35, Math.cbrt(uv) * relSize * 1.25))
        : STREAM.RADIUS;
      return { half: (n.level === "page" && !(this.level === "chunk" && !this.plantSizedInChunkView) ? streaming * 1.6 : streaming) * ps, translucent: true,
               alpha: n.hovered ? 0.9 : (n.projected ? 0.75 : STREAM.OPACITY), color: n.hovered ? "#ffffff" : (n.color || "#9aa0a6") };
    }
    const src = media && !(this.plantNoPicture && n.level !== "page") ? n.image?.src : undefined;
    // Chunk view draws every node at ONE size (2026-10-11: "I'd like
    // consistent node sizes if possible"; "why are some of the spheres like
    // GIANT?" -- the DuckDuckGo page node, 605 members, at 43x the median
    // chunk). A page there is one node among chunks, not a cluster: its
    // member count stops sizing it. Pictures keep their panel scale ("if its
    // an image size thing then okay"). Planted: sized by members, as before.
    const one = this.level === "chunk" && !this.plantSizedInChunkView;
    // ONE size is the typical chunk's: the median `val` of the chunks drawn.
    // `{ val: 1 }` drew every orb at 2.65 against a median chunk's 0.19 --
    // fourteen times too big, a pile of overlapping orbs (2026-10-12).
    const sized = one ? { val: this.unitVal() } : n;
    if (src) {
      // A REVEALED picture -- under the pointer, hovered, its panel open --
      // is presented at its own panel scale. At the one size it was half a
      // world unit, about a pixel: in chunk view a hover showed no image at
      // all (2026-10-17: "hovering over nodes shows no image overlays in the
      // chunk view"). Unrevealed, it stays the one-size orb below.
      const shown = this.detail.has(n) || n.hovered || this.billboards.has(n.id);
      const willShow = this.plantAllPictures || n.level === "page" || n.level === "path" || shown;
      // Page favicons get at most a modest boost (1.4x) rather than the full
      // sphere `pageScale`, and EVERY drawn picture is capped on screen by
      // `presentMaxPx` so distant page icons and detail images never blow up.
      const picPs = n.level === "page" && !this.plantSmallPages ? Math.min(this.pageScale, 1.4) : 1;
      let half = billboardEdge(shown && !this.plantTinyReveal ? n : sized, relSize) / 2 * this.nodeScale * picPs;
      // A picture never draws smaller than the orb it replaces (2026-12-12: "a lot of chunk nodes
      // are very small" -- revealed panels at their own val were ~4x under the one-size orbs).
      if (!this.plantTinyReveal) half = Math.max(half, Math.cbrt(Math.max(sized.val ?? 1, 1e-9)) * relSize * this.nodeScale * ps);
      if (willShow)
        return { half, translucent: false, alpha: 0.95, color: n.color || "#888888", picture: src };
      if (one) return { half: Math.cbrt(sized.val) * relSize * this.nodeScale * ps, translucent: false, alpha: 1, color: n.color || "#888888" };
      return { half, translucent: false, alpha: 1, color: n.color || "#888888" };
    }
    let half = Math.cbrt(Math.max(sized.val ?? 1, 1e-9)) * relSize * this.nodeScale * ps;
    // Bounded to the verbatim's own range (2026-10-24: "twice or three times
    // as big" as their chunks; 2026-12-05: "the large nodes are *too*
    // large", "giant url nodes are still a problem"): a page draws at most
    // 3x a unit chunk, so membership still orders pages without one
    // swallowing its neighbourhood (was up to 3.6x, 39 units). Planted
    // `__domvecPlantUncappedPages`.
    if (n.level === "page" && !(window as any).__domvecPlantUncappedPages) {
      half = Math.min(half, 3 * Math.cbrt(Math.max(this.unitVal(), 1e-9)) * relSize * this.nodeScale);
    }
    return { half, translucent: false, alpha: 1,
             color: n.hovered ? "#ffffff" : (n.color || "#9aa0a6") };
  }
  /** Planted (G-21): every revealed picture floored to a readable size, as before. */
  plantFloorAllRevealed = false;
  /** The picture nearest the pointer's ray, presented at a readable size. */
  presented: any = null;
  /** A presented picture's largest radius on screen, px. */
  presentMaxPx = 28;
  presentMinPx = 10;
  /** Planted (item 44): the hover ranking walks every node object, as before. */
  plantDetailFromNodes = false;
  /** Planted: a revealed picture at the one size (the invisible hover image). */
  plantTinyReveal = false;
  /** Spheres drawn this much larger by default (2026-10-12, PLUGIN_GOAL 115:
   *  "the nodes could be a little larger/brighter by default"). */
  nodeScale = 1.25;
  /** A page (url) node's size over its chunks' (2026-10-24: "twice or three
   *  times"; 2026-10-30, item 41: "still much larger than their chunks, since
   *  they're hard to spot and interact with when scanning/unfolded"). */
  pageScale = 2;   // 2x..3x a chunk (the cap in baseLook): 2026-10-24 "twice or three times"
  /** Planted (item 39): the agent's flight survives the reader's drag. */
  plantHoldFlight = false;
  /** Planted (items 47-48): the hover dwell dedupes by object identity. */
  plantIdentityDwell = false;
  /** Planted (item 38): no zoom floor -- the wheel goes through the node. */
  plantNoZoomFloor = false;
  zoomFloorStats = { set: 0, last: 0 };

  /**
   * The wheel's floor (2026-10-30, item 38: "zoomed nodes all-the way are out
   * of view"). TrackballControls zooms toward its target with no floor at
   * all: all the way in, the camera sat inside the node it zoomed to, and
   * the node left the view. The floor is the distance at which the node
   * flown to last just fills the view's height, while the look point is on
   * it; elsewhere, one world unit.
   */
  /** The nearest the camera may be to `n` and still see all of it: its DRAWN
   *  radius (a revealed picture is larger than its orb) over the half field
   *  of view, with a tenth to spare. The wheel's
   *  floor and the ego flight's nearest stop are both this. */
  fitDistance(n: any): number {
    const g: any = this.graph;
    if (!g || !n) return 0;
    const half = Math.tan((((g.camera()?.fov) || 50) * Math.PI) / 360);
    // At FULL size: `zoomScale` halves a node at full view and gives it back
    // as the camera closes in, so the size it has once near is the one to fit.
    return (this.lookOf(n, g.nodeRelSize(), this.drawnMedia).half / half) * 1.1;
  }

  private applyZoomFloor(g: any): void {
    const ctl: any = g.controls(), cam: any = g.camera();
    if (!ctl || !ctl.target || !cam) return;
    if (this.plantNoZoomFloor) { ctl.minDistance = 0; return; }
    let floor = 1;
    const f = this.agent.focus;
    // Not under the chase: its distance is the agent's (see UserAgent.chase).
    const chasing = this.agent.mode === "ego" && this.agent.view === "third" && !this.agent.plantFloorInChase;
    if (f && Number.isFinite(f.x) && !chasing) {
      const t = ctl.target, P = cam.position;
      const d = Math.hypot(P.x - t.x, P.y - t.y, P.z - t.z) || 1;
      const off = Math.hypot(f.x - t.x, f.y - t.y, (f.z || 0) - t.z);
      if (off < d * 0.25) {
        floor = Math.max(floor, this.fitDistance(f) + off);
      }
    }
    // PLUGIN_GOAL 251 (camera; run 5's writer: TrackballControls._checkDistances
    // tens of thousands of times a check): a camera already far gave a huge `off`,
    // a huge floor, and _checkDistances pushed it further every frame. The floor
    // is a NEAR stop; it never exceeds a quarter of the controls' far limit.
    // Planted `__domvecPlantFloorUnbounded`.
    if (!(window as any).__domvecPlantFloorUnbounded) floor = Math.min(floor, Math.max(1, (ctl.maxDistance || 50000) * 0.25));
    if (ctl.minDistance !== floor) { ctl.minDistance = floor; this.zoomFloorStats.set++; this.zoomFloorStats.last = Math.round(floor * 10) / 10; }
  }
  /** Planted: page nodes at the old sizes -- in chunk view, a chunk's. */
  plantSmallPages = false;
  /** Planted (G-4/G-21): pages exempt from the spacing pass, as before -- they overlap. */
  plantPagesOverlap = false;
  /** Planted (G-4): the page view sized to its room only when the simulation settles. */
  plantSpacingOnSettleOnly = false;
  private pointerOver = false;
  private panHeldSince = 0;
  /** One arrow step, as a share of the camera's distance to its target. */
  panStepShare = 0.006;
  panStats = { steps: 0 };
  /** The user agent: throttle, map / ego views, the slow flight (useragent.ts). */
  /**
   * The CRAFT (PLUGIN_GOAL 67-69; `craft.ts`): the ego computation graph as
   * one unit, its own group in the scene -- never nodes of the fit's graph.
   */
  craft: Craft | null = null;
  /** The craft's notes' urls (`vault://...`). */
  egoUrls = new Set<string>();
  /** Planted: any vault file -- a log, a WAL -- marks the craft dirty. */
  plantCraftAnyFile = false;
  plantEgoInWorld = false;
  /** A note, its cells and what they printed stand in the ego and nowhere else; the world is what was read from the web
   *  (item 76; 328: "the readout ... is local to the ego's projector ... while web scans pure reside" in the world).
   *  Planted `plantEgoInWorld`: in both. */
  /** What the store's stream says of a note goes to the ego: its orb is placed again by its new words. The ego was asked only
   *  when the file changed, seconds before those words had a vector. Planted `__domvecPlantNoReadoutStream`: as before. */
  private toEgo(): void { this.ownDocsDropped++; if (!(window as any).__domvecPlantNoReadoutStream) this.craft?.dirty(); }
  private isNote(url: any): boolean { return !this.plantEgoInWorld && String(url || "").startsWith("vault://"); }
  /** 222: planted -- the search ranks the repo's own docs, as before. */
  plantOwnDocs = false;
  ownDocsDropped = 0;
  /** A `vault://` note that is this repository's own documentation or check
   *  scratch (`docs/`, `domvec-checks/`, or a note at the vault root), and
   *  not one of the ego's notes. */
  searchOwnDropped = 0;
  isOwnDoc(url: string): boolean {
    if (!url.startsWith("vault://")) return false;
    const path = url.replace(/^vault:\/\/[^/]+\//, "");
    // Batch 48: the checks' own scratch notes (`g393 driver …`, `g309 a …`,
    // `pn10 notebook …`) are a check's, not the world's -- even when they sit
    // in the plane's folder and so count as ego notes. Tested BEFORE the ego
    // exemption: with it after, the verdict flipped as egoUrls filled (B-222
    // read 20 then 0).
    if (/^domvec\/graph\/(g\d+[a-z]? |pn\d+ |l2-\d|nw c)/i.test(path)) return true;
    if (this.egoUrls?.has(url)) return false;
    return /^(docs|domvec-checks)\//.test(path) || !path.includes("/");
  }
  /** Planted: no lines between the ego's notes. */
  plantNoEgoLinks = false;
  private egoLinkGroup: any = null;
  private egoRefs = new Map<string, { at: number; to: string[] }>();
  /** Ego note path -> the ego note paths it links to (by its own text). */
  plantNoEgoVarLinks = false;
  egoVarLinks = 0;
  async egoLinksOf(path: string): Promise<string[]> {
    const f: any = this.app.vault.getAbstractFileByPath(path);
    if (!f || !f.stat || this.plantNoEgoLinks) return [];
    const egoPaths = [...this.egoUrls].map((u) => GraphView.egoPath(u));
    // A variable link is a function of the OTHER notes too (CLAUDE.md 5c): the
    // cache key is the neighbourhood's mtimes, not this note's alone.
    const mt = (p: string) => { const x: any = this.app.vault.getAbstractFileByPath(p); return x?.stat ? x.stat.mtime : 0; };
    const stamp = egoPaths.reduce((a, p) => a + mt(p), 0) * 31 + f.stat.mtime;
    const hit = this.egoRefs.get(path);
    if (hit && hit.at === stamp) return hit.to;
    const text: string = await this.app.vault.cachedRead(f);
    const byBase = new Map(egoPaths.map((p) => [p.split("/").pop()!.replace(/[.]md$/, "").toLowerCase(), p]));
    const to = new Set<string>();
    // Brace-free (Item 213): only `[title](path)` and cross-notebook variables are links.
    for (const m of text.matchAll(/(?<!!)\[[^\]]*\]\(([^)\s]+)\)/g)) {
      if (/^(https?:|mailto:|code:)/i.test(m[1])) continue;
      let dec = m[1];
      try { dec = decodeURIComponent(m[1].replace(/^vault:\/\/[^/]+\//i, "")); } catch { /* keep */ }
      const p = dec.split("#")[0].replace(/^\/+/, "");
      if (egoPaths.includes(p) && p !== path) to.add(p);
    }
    // A note that calls another by its title, or reads a tool card's name, is linked to it, as on the 2D plane (324 e).
    // Planted `plantNoEgoVarLinks`.
    if (!this.plantNoEgoVarLinks) for (const q of egoPaths) {
      if (q === path || to.has(q)) continue;
      const g: any = this.app.vault.getAbstractFileByPath(q);
      if (g?.stat && callsNote(text, q, await this.app.vault.cachedRead(g))) { to.add(q); this.egoVarLinks++; }
    }
    this.egoRefs.set(path, { at: stamp, to: [...to] });
    return [...to];
  }
  /** The ego's linked notes, by path, both ends in 3D and not open on the plane. They were looked up among the world's
   *  page nodes, which the chunk view has none of, so it drew no line (2026-12-28). */
  async egoPairs(): Promise<[string, string][]> {
    if (this.plantNoEgoLinks) return [];
    const free = new Set([...this.egoUrls].filter((u) => !this.egoOnPlane(u)).map((u) => GraphView.egoPath(u)));
    const out: [string, string][] = [];
    for (const p of free) for (const q of await this.egoLinksOf(p)) if (free.has(q)) out.push([p, q]);
    return out;
  }
  /** Batch 1/68 (230 a): the pairs found every 300 ms (they read notes); the
   *  line ends placed EVERY FRAME from them, so a link never lags its orbs as
   *  the vehicle moves. Planted `__domvecPlantEgoLinksPolled`: 300 ms only. */
  private egoPairCache: [string, string][] = [];
  egoLinkStats = { edges: 0, held: 0, skipped: 0 };
  async drawEgoLinks(): Promise<void> {
    const g: any = this.graph; if (!g) return;
    this.egoPairCache = await this.egoPairs();
    this.placeEgoLinks();
  }
  egoLinkHeld = new Map<string, { pa: number[]; pb: number[]; at: number }>();
  placeEgoLinks(): void {
    const g: any = this.graph; if (!g) return;
    const pairs = this.egoPairCache;
    if (!this.egoLinkGroup) {
      const geo = new THREE.BufferGeometry();
      this.egoLinkGroup = new THREE.LineSegments(geo, new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.8 }));
      this.egoLinkGroup.name = "domvec-ego-links";
    }
    // In the craft's OWN body, beside its orbs, in the body's coordinates
    // (236 d, 2026-11-29: "links between craft notes significantly lags and is
    // not truly attached ... dragging the 3D map also jostles the craft's
    // links while the nodes stay in-place").
    const body: any = (this.craft as any)?.body;
    if (!body || !body.visible || !(this.craft as any)?.bodyStats?.shown) return;
    const orbs = new Map<string, any>();
    for (const s of body.children) { const o = (s as any).__orbOf; if (o?.path && !orbs.has(o.path)) orbs.set(o.path, s); }
    if (this.egoLinkGroup.parent !== body) { this.egoLinkGroup.parent?.remove(this.egoLinkGroup); body.add(this.egoLinkGroup); }
    this.egoLinkGroup.frustumCulled = false;
    const pos = new Float32Array(pairs.length * 6), col = new Float32Array(pairs.length * 6);
    const glow = new THREE.Color(EGO_GLOW), now = performance.now();
    // Each end in its ORB's own colour (B-238c). Planted `__domvecPlantEgoLinkWorldColour`: one colour.
    const plain = !!(window as any).__domvecPlantEgoLinkWorldColour;
    // A pair is drawn only when BOTH ends are: a missing orb read as the
    // body's origin and fanned links out of one point (236, image 1).
    let i = -1, skipped = 0;
    for (const [a, b] of pairs) {
      const oa = orbs.get(a), ob = orbs.get(b), key = a + "|" + b;
      // An end missing for a tick keeps its last drawn place (247/251: links strobing as orbs
      // blink in and out); dropped only after 2 s. Planted `__domvecPlantLinkStrobe`: dropped at once.
      const held = this.egoLinkHeld.get(key);
      let pa: number[] = oa && oa.position.toArray(), pb: number[] = ob && ob.position.toArray();
      if (pa && pb) this.egoLinkHeld.set(key, { pa, pb, at: now });
      else if (held && now - held.at < 2000 && !(window as any).__domvecPlantLinkStrobe) { pa = held.pa; pb = held.pb; this.egoLinkStats.held++; }
      if (!pa || !pb) { skipped++; continue; }
      i++;
      pos.set([...pa, ...pb], i * 6);
      const ca = (!plain && oa?.material?.color) || glow, cb = (!plain && ob?.material?.color) || glow;
      col.set([ca.r, ca.g, ca.b, cb.r, cb.g, cb.b], i * 6);
    }
    // One pair of buffers, rewritten only when a line moved. This runs every frame, and a new pair each time was never
    // deleted: freeing the thousands left over stopped the picture for 0.3-0.9 s every 15 s (2026-12-28).
    // Planted `__domvecPlantEgoLinkNewBuffers`: a new pair each time.
    const geo = this.egoLinkGroup.geometry, size = (i + 1) * 6, fresh = !!(window as any).__domvecPlantEgoLinkNewBuffers;
    const want = { position: pos.subarray(0, size), color: col.subarray(0, size) };
    if (fresh || geo.attributes.position?.array.length !== size) {
      if (!fresh) geo.dispose();
      for (const [k, a] of Object.entries(want)) geo.setAttribute(k, new THREE.BufferAttribute(a, 3));
      geo.computeBoundingSphere();
    } else for (const [k, a] of Object.entries(want)) {
      const had = geo.attributes[k];
      if (a.some((x, j) => x !== had.array[j])) { had.array.set(a); had.needsUpdate = true; if (k === "position") geo.computeBoundingSphere(); }
    }
    for (const [k, h] of this.egoLinkHeld) if (now - h.at > 2000) this.egoLinkHeld.delete(k);
    this.egoLinkStats.edges = i + 1; this.egoLinkStats.skipped = skipped;
  }
  /** `vault://<vault>/<path>` -> the note's vault path. */
  static egoPath(url: string): string { return url.replace(/^vault:\/\/[^/]+\//, ""); }
  egoOnPlane(url: string): boolean { return !!(window as any).__domvecPlane?.panelOf?.(GraphView.egoPath(url)); }
  async includeEgo(url: string): Promise<boolean> {
    const desk = (window as any).__domvecPlane, f = this.app.vault.getAbstractFileByPath(GraphView.egoPath(url));
    if (!desk || !f) return false;
    await desk.open(f);
    return true;
  }
  /** The chunks tagged into the ego (item 74b), as the store last said. */
  egoTags = new Set<string>();
  egoTagUrls: Record<string, string> = {};
  egoTagTitles: Record<string, string> = {};
  egoTagsMissing = 0;
  plantDrawMissingTags = false;
  /** The `+ ego` tag on a billboard: the chunk joins the ego set, or leaves it. */
  /**
   * A STREAMING node's id is not a chunk's: tagged as it was, the ego held a
   * tag the store never had (2026-11-14: `f:https://en.wikipedia.org/wiki/
   * Main_Page#18|/html/...`, one of two dangling tags, drawn as
   * "f:https://en.wikip"). The chunk it becomes is tagged -- waited for until
   * the store confirms it saved, up to 10 s -- and an unsaved one is refused
   * rather than tagged. Planted `plantTagForceId`: the streaming id is tagged.
   */
  plantTagForceId = false;
  tagStats = { resolved: 0, refused_unsaved: 0 };
  /** The chunk a node id names: a streaming node's saved cid, else the id itself. */
  storedCidOf(id: string): string { return this.forceSpecs.get(id)?.cid || id; }
  async tagEgo(cid: string, on: boolean): Promise<boolean> {
    if (!this.plantTagForceId && this.forceSpecs.has(cid)) {
      for (let i = 0; i < 40 && !this.forceSpecs.get(cid)?.cid; i++) await new Promise((r) => window.setTimeout(r, 250));
      const real = this.forceSpecs.get(cid)?.cid;
      if (!real) { this.tagStats.refused_unsaved++; return false; }
      cid = real; this.tagStats.resolved++;
    }
    const got = await this.sidecar.egoPost("ego/tag", { cid, on });
    if (!got || !Array.isArray(got.cids)) return false;
    this.egoTags = new Set(got.cids);
    for (const [bid, ben] of this.billboards.entries()) {
      const ch = (ben as any)?.el?.querySelector?.(".domvec-plane-maps") as HTMLElement | null;
      if (ch) {
        const isEgo = this.egoTags.has(String(bid)) || this.egoTags.has(this.storedCidOf(String(bid)));
        ch.setText(isEgo ? "ego" : "web");
        ch.toggleClass("is-ego", isEgo);
      }
    }
    this.craft?.dirty();
    return this.egoTags.has(cid) === on;
  }
  private craftFrame(): void {
    const g: any = this.graph;
    if (!g) return;
    if (!this.craft) {
      this.craft = new Craft({
        app: this.app,
        afterOrbs: () => { if (this.egoPairCache.length) this.placeEgoLinks(); this.browseCentroid.place(); this.placeCraftBox(); },
        scene: () => (this.graph as any)?.scene(),
        camera: () => (this.graph as any)?.camera(),
        canvas: () => (this.graph as any)?.renderer()?.domElement || null,
        // Third person (G-333): the craft is drawn at the vehicle even in the ego view.
        mode: () => (this.agent.mode === "ego" && this.agent.view === "third" ? "third" : this.agent.mode),
        anchor: () => this.agent.craftAt,
        planeAt: (path: string) => {
          const q = (window as any).__domvecPlane?.panelOf?.(path);
          const c = q?.card as HTMLElement | undefined;
          if (!c || !c.isConnected) return null;
          // In the PLANE's own frame: its centre 0, its half-extent 1 -- so a
          // card's node is placed by where the card is, not by where the
          // other cards are.
          const home = (c.offsetParent as HTMLElement | null) || c.parentElement;
          const W = home?.clientWidth || 1, H = home?.clientHeight || 1, half = Math.max(W, H) / 2;
          return { x: (c.offsetLeft + c.offsetWidth / 2 - W / 2) / half, y: (c.offsetTop + c.offsetHeight / 2 - H / 2) / half };
        },
        heading: () => this.agent.headingNow(),
        world: () => this.shellOf((this.graph as any)?.graphData?.().nodes || []),
        // A chunk's node, else its page's (drawn whether or not it is open).
        worldNode: (id: string) => this.craftLookup(id) || (this.egoTagUrls[id] ? this.craftLookup("page:" + this.egoTagUrls[id]) : null),
        signalEdges: () => this.signalEdges,
        isOpen: (path: string) => {
          const desk: any = (window as any).__domvecPlane;
          if (desk?.panelOf(path)) return true;
          const cp: any = (this.app as any).plugins?.getPlugin?.("domvec-bridge")?.cockpit;
          return path === "domvec/ego.md" && !!cp?.card?.isConnected && !cp.card.hasClass("is-collapsed");
        },
        liveText: (path: string) => {
          const desk: any = (window as any).__domvecPlane;
          const ed = desk?.panelOf(path)?.leaf?.view?.editor;
          return ed && typeof ed.getValue === "function" ? String(ed.getValue()) : null;
        },
        openPanel: (path: string, line: number, from?: any) => {
          const desk: any = (window as any).__domvecPlane;
          const f = this.app.vault.getAbstractFileByPath(path);
          const at = from && !this.plantPanelAtWorld ? this.craftNodePx(from) : null;
          if (path === "domvec/ego.md") {
            const cp: any = (this.app as any).plugins?.getPlugin?.("domvec-bridge")?.cockpit;
            void cp?.open().then((v: any) => {
              if (v && cp?.card?.querySelector?.(".domvec-slate-graph")) cp.flipForm(v);
              if (at && cp?.card) {
                cp.card.style.right = "auto";
                cp.card.style.left = `${Math.round(at.x + 18)}px`;
                cp.card.style.top = `${Math.round(at.y - 24)}px`;
              }
            });
            return;
          }
          if (desk && f) void desk.open(f, { line, at });
        },
        closePanel: (path: string) => {
          if (path === "domvec/ego.md") {
            const cp: any = (this.app as any).plugins?.getPlugin?.("domvec-bridge")?.cockpit;
            cp?.undock?.(true);
            return;
          }
          (window as any).__domvecPlane?.closePath(path);
        },
        postEgo: (urls: string[]) => {
          // Hidden from the world: the reader's NOTES only. The code graph's
          // modules (G-318) are the world's pages too, and stay drawn there.
          const next = new Set(urls.filter((u) => u.startsWith("vault://")));
          if (next.size !== this.egoUrls.size || urls.some((u) => !this.egoUrls.has(u))) { this.egoUrls = next; this.batchDirty = true; }
          // Sent at every rebuild: sent only when it changed, a restarted sidecar or another workspace never had it (325).
          return this.sidecar.egoPost("ego", { urls });
        },
        orbs: () => this.batch,
        egoProjection: async () => this.sidecar.egoProjection(),
        codeNet: async () => {
          const got: any = await (this.sidecar as any).get("/codegraph?top=12");
          return got && got.ready && got.net ? got.net : null;
        },
        egoTags: async () => {
          const got: any = await this.sidecar.ego();
          this.egoTags = new Set((got && got.cids) || []);
          this.egoTagUrls = (got && got.cid_urls) || {};
          this.egoTagTitles = (got && got.cid_titles) || {};
          // A tag the store holds no chunk for is not drawn -- it names nothing
          // and opens nothing (159: the "beef" node was one). Kept in the ego
          // set; counted. Planted `plantDrawMissingTags`: drawn, as before.
          const missing = new Set<string>((got && got.missing) || []);
          this.egoTagsMissing = missing.size;
          return [...this.egoTags].filter((c) => this.plantDrawMissingTags || !missing.has(c));
        },
        tagTitle: (cid: string) => this.egoTagTitles[cid] || "",
        // A tagged chunk's ego node opens the WORLD node's own panel -- placed
        // first if its page is not unfolded -- held on the plane (159: "Clicking
        // on an ego node should open the markdown or linked nodes locally";
        // the 3D world's panel is the authority for its representation).
        openChunk: async (cid: string, from?: any) => {
          const ok = await this.pinChunk(cid, from && !this.plantPanelAtWorld ? this.craftNodePx(from) : null);
          this.pinWanted.delete(cid); return ok;
        },
      });
      (window as any).__domvecCraft = this.craft;
      // Only a NOTE changes the craft: it reads markdown and nothing else.
      // The vault is the repository, so the sidecar's own request log and
      // store WAL are vault files too -- each request it answered for a
      // rebuild wrote the log, which rebuilt the craft again: 67 rebuild
      // requests in 8 s at rest. Planted `plantCraftAnyFile`: every file.
      // Nor the cockpit's own text: the craft never reads it (its node is
      // fixed), and every write-back -- the camera, the throttle, the lit key
      // -- rebuilt the craft, keeping a run's end waiting on builds (G-331).
      const md = (p: string) => /\.md$/i.test(p) && p !== "domvec/ego.md";
      const note = (f: any, old?: string) => this.plantCraftAnyFile || md(String(f?.path || "")) || md(String(old || ""));
      this.registerEvent(this.app.vault.on("modify", (f) => { if (note(f)) this.craft?.dirty(); }));
      this.registerEvent(this.app.vault.on("create", (f) => { if (note(f)) this.craft?.dirty(); }));
      this.registerEvent(this.app.vault.on("delete", (f) => { if (note(f)) this.craft?.dirty(); }));
      this.registerEvent(this.app.vault.on("rename", (f, old) => { if (note(f, old)) this.craft?.dirty(); }));
      this.registerEvent(this.app.metadataCache.on("changed", () => this.craft?.dirty()));
    }
    this.craft.frame();
    this.drawTethers();
  }
  /**
   * The event began on the 3D SCENE, not on something drawn above it -- a
   * panel on the plane, a chunk panel, the search field, any input. The
   * plane and its panels are children of the canvas element, so every
   * capture-phase gesture here saw their events first: a wheel over a panel
   * zoomed the ego or stepped the microscope instead of scrolling it, a click
   * on a panel opened the node behind it, a press on a panel dragged the ego
   * (PLUGIN_GOAL 159: "I also can't scroll when hovered over the panels";
   * "Clicking on notebook panel doesn't block clicks from reaching the 3D
   * graph editor"). Planted `plantPanelsPassThrough`: everything reaches the
   * scene, as before.
   */
  plantPanelsPassThrough = false;
  /** Planted (159): a click on a tagged web chunk's ego node opens nothing, as before. */
  plantWebNodeNoOpen = false;
  /**
   * Planted (159): a panel opened from an ego node opens where its WORLD node
   * projects, as before -- 290 px from the ego node and clipped by the pane's
   * bottom edge when measured (2026-11-15).
   */
  plantPanelAtWorld = false;
  egoPanelStats = { at_node: 0, clamped: 0 };
  /** A craft node's place on the canvas, in the billboards' own coordinates. */
  craftNodePx(cn: any): { x: number; y: number } | null {
    const g: any = this.graph;
    if (!g || !cn?.mesh) return null;
    const cam = g.camera(), el = g.renderer().domElement;
    (this.craft as any)?.group?.updateMatrixWorld?.(true);
    const p = cn.mesh.getWorldPosition(cam.position.clone()).project(cam);
    if (!(p.z > -1 && p.z < 1)) return null;
    return { x: (p.x + 1) / 2 * el.clientWidth, y: (1 - p.y) / 2 * el.clientHeight };
  }
  panelGuardStats = { kept_off: 0 };
  onScene(e: Event): boolean {
    if (this.plantPanelsPassThrough) return true;
    const t = e.target as HTMLElement | null;
    const above = !!t && typeof t.closest === "function"
      && !!t.closest(".domvec-plane *, .domvec-bb, .domvec-search3d, .domvec-file, .domvec-graph-bar, input, textarea, select, button, [contenteditable='true']");
    if (above) this.panelGuardStats.kept_off++;
    return !above;
  }
  /** The graph's node-click, callable by the fallback below. */
  clickNode: ((n: any) => void) | null = null;
  nodeClickAt = 0;
  /** Planted: a click the library's pick misses opens nothing, as before. */
  plantNoClickFallback = false;
  clickFallbackStats = { used: 0, none: 0, presented: 0, glow: 0 };
  /** Input the craft took for itself (236 c). */
  craftInputStats = { wheel: 0, turns: 0, drags: 0 };
  /** 238 f: the box over the craft's on-screen coverage -- its drag region,
   *  drawn so the reader sees where the craft's mouse ends. */
  private craftBox: HTMLElement | null = null;
  craftBoxStats = { placed: 0, last: null as null | number[] };
  private placeCraftBox(): void {
    const host = this.contentEl; const b = this.craft?.regionRect();
    // The library's own hint says the mouse orbits the world; under 238 it does not.
    const ni = host.querySelector(".scene-nav-info") as HTMLElement | null;
    const say = (window as any).__domvecPlantCraftInputToWorld ? "Left-click: rotate, Mouse-wheel/middle-click: zoom, Right-click: pan"
      : "W/A/S/D + arrows or drag: move the world · on the craft: drag a node to move it, drag off nodes to turn, right-drag to move, wheel to zoom";
    if (ni && ni.textContent !== say) ni.textContent = say;
    // 239 (1): the box is HIDDEN -- it bounds input, nothing is drawn.
    // Planted `__domvecPlantCraftBoxShown` draws it again.
    const show = !!(window as any).__domvecPlantCraftBoxShown;
    if (!b || !show) { if (this.craftBox) { this.craftBox.remove(); this.craftBox = null as any; } if (!b) return; }
    else {
      if (!this.craftBox || !this.craftBox.isConnected) this.craftBox = host.createDiv({ cls: "domvec-craft-box" });
      const r = host.getBoundingClientRect(), s = this.craftBox.style;
      s.display = ""; s.left = (b.x0 - r.left) + "px"; s.top = (b.y0 - r.top) + "px";
      s.width = (b.x1 - b.x0) + "px"; s.height = (b.y1 - b.y0) + "px";
    }
    this.craftBoxStats.placed++; this.craftBoxStats.last = [Math.round(b.x0), Math.round(b.y0), Math.round(b.x1), Math.round(b.y1)];
  }
  // ---- the 3D hover preview (PLUGIN_GOAL 192) ------------------------------
  //
  // "I should be able to view the panel billboard previews when hovering."
  // A CHUNK node under the pointer in the 3D view opens its billboard as a
  // preview, by the browser hover's own path (`hoverPanel`: the dwell, the
  // close on leaving, the panels toggle, the preview that passes the pointer
  // through, G-243). The node is the one a click would open (`nodeAtScreen`),
  // so what is previewed is what a click keeps (157). No flight: the camera
  // would move the node out from under the pointer. Reads the trie address of
  // the node drawn; writes nothing. Planted `plantNo3DHoverPanel`: no preview.
  plantNo3DHoverPanel = false;
  /** Planted (G-445): 3D hover opens billboard previews without camera flight. */
  plantNo3DHoverFly = false;
  /** Planted (G-502): scan all nodes unthrottled on every pointermove over an overlay. */
  plantUnthrottledHover3d = false;
  hover3dStats: Record<string, any> = { asked: 0, chunk: 0, page: 0, none: 0, over_panel: 0, over_fast: 0, flown: 0, panel_fly: 0, last: "" };
  private hover3dAt = 0;
  private hover3dTrail = 0;
  private hover3dOverAt = 0;
  private hover3dOverEl: Element | null = null;
  private hover3dId = "";
  private hover3dNode: any = null;
  private hover3dPanelId = "";
  private hover3dX = -1e9;
  private hover3dY = -1e9;
  private nodeIndexRef: any[] | null = null;
  private nodeIndexById = new Map<string, any>();
  private pageIndexByUrl = new Map<string, any>();
  private fastLookupNode(id: string, pageUrl = ""): any {
    const nodes = (this.graph?.graphData()?.nodes || []) as any[];
    if (this.plantUnthrottledHover3d) {
      return (id && nodes.find((nd) => String(nd.id) === id))
        || (pageUrl && nodes.find((nd) => nd.level === "page" && String(nd.url).split("#")[0] === pageUrl))
        || null;
    }
    if (this.nodeIndexRef !== nodes || this.nodeIndexById.size !== nodes.length) {
      this.nodeIndexRef = nodes;
      this.nodeIndexById.clear();
      this.pageIndexByUrl.clear();
      for (let i = 0; i < nodes.length; i++) {
        const nd = nodes[i];
        this.nodeIndexById.set(String(nd.id), nd);
        if (nd.level === "page" && nd.url) this.pageIndexByUrl.set(String(nd.url).split("#")[0], nd);
      }
    }
    return (id && this.nodeIndexById.get(id)) || (pageUrl && this.pageIndexByUrl.get(pageUrl)) || null;
  }
  private hover3d(e: PointerEvent): void {
    if (this.plantNo3DHoverPanel || e.buttons) return;
    const over = e.target as HTMLElement | null;
    const overlay = over?.closest?.(".domvec-plane-card, .domvec-bb, .domvec-graph-bar, .domvec-search3d") as HTMLElement | null;
    if (overlay) {
      this.hover3dStats.over_panel++;
      const nowOver = performance.now();
      const inFlight = !!(this.focusPending || this.focusFrame || (this.agent?.target && nowOver - this.hover3dAt < 900));
      // Only clear stationary guard once camera flight has settled so panels
      // sweeping under the pointer mid-flight cannot cause a re-pick storm (`G-502`).
      if (!inFlight || this.plantUnthrottledHover3d) {
        this.hover3dId = "";
        this.hover3dX = -1e9;
        this.hover3dY = -1e9;
      }
      if (!this.plantUnthrottledHover3d && overlay === this.hover3dOverEl && nowOver - this.hover3dOverAt < 80) {
        this.hover3dStats.over_fast = (this.hover3dStats.over_fast || 0) + 1;
        return;
      }
      this.hover3dOverEl = overlay;
      this.hover3dOverAt = nowOver;
      if (this.panelsOn === "flyto" && !this.plantNo3DHoverFly && this.graph
          && (this.plantUnthrottledHover3d || (!overlay.classList.contains("domvec-graph-bar") && !overlay.classList.contains("domvec-search3d")))) {
        const bbEl = overlay.classList.contains("domvec-bb") ? overlay : (over!.closest(".domvec-bb") as HTMLElement | null);
        const bCard = over!.closest(".domvec-browser-card") as HTMLElement | null;
        const pCard = !bCard ? (over!.closest(".domvec-panel-card") as HTMLElement | null) : null;
        let pNode: any = null;
        if (bbEl) {
          const cidAttr = String(bbEl.dataset.cid || "");
          const entry: any = (cidAttr && this.billboards.get(cidAttr)) || [...this.billboards.values()].find((en: any) => en?.el === bbEl);
          if (entry) {
            const baseId = String(entry.node?.id || cidAttr).split("|")[0];
            const bbUrl = String(entry.node?.url || "").split("#")[0];
            pNode = this.fastLookupNode(baseId, bbUrl);
          }
        } else if ((bCard || pCard) && !over!.closest("webview")) {
          const bPath = (bCard || pCard)!.dataset.path || "";
          const nbs: any[] = ((window as any).__domvecNotebookBrowsers) ? Array.from((window as any).__domvecNotebookBrowsers) : [];
          const nb = bPath ? nbs.find((x) => x && x.sourcePath === bPath) : null;
          const url = String(nb?.view?.shownUrl?.() || "").split("#")[0];
          pNode = this.fastLookupNode("", url);
        }
        if (pNode && Number.isFinite(pNode.x) && this.hover3dPanelId !== String(pNode.id)) {
          this.hover3dPanelId = String(pNode.id);
          this.hover3dStats.panel_fly = (this.hover3dStats.panel_fly || 0) + 1;
          this.ensureFlytoReady();
          this.focusOn(pNode);
        }
      }
      return;
    }
    this.hover3dOverEl = null;
    this.hover3dPanelId = "";
    const now = performance.now();
    // Trailing edge: a pointer that comes to rest inside the 60 ms window is still evaluated
    // where it rests, or hover shows the node one move behind. Planted `__domvecPlantNoHoverTrail`.
    if (now - this.hover3dAt < 60) {
      if (!(window as any).__domvecPlantNoHoverTrail) { window.clearTimeout(this.hover3dTrail); this.hover3dTrail = window.setTimeout(() => this.hover3d(e), 61 - (now - this.hover3dAt)); }
      return;
    }
    window.clearTimeout(this.hover3dTrail);
    this.hover3dAt = now;
    // Stationary-pointer guard (G-445): while flying towards `hover3dId`, camera
    // motion shifts the node on screen under an unmoving cursor. Only re-pick
    // when the reader actually moves the pointer >= 3 px.
    const movedPx = Math.hypot(e.clientX - this.hover3dX, e.clientY - this.hover3dY);
    // only while the camera is flying (G-445's case): at rest a 2 px move between close atlas nodes must re-pick.
    // Planted `__domvecPlantHoverGuardAlways`: the guard holds at rest too (hover kept a stale node, 12/20).
    const flying = !!(this.focusPending || this.focusFrame || this.agent?.target);
    // The camera flew to this node, so it left the pointer: a small move there is not a hover
    // of whatever slid underneath -- it closed the note mid-flight and flew off to a stranger
    // (314: "interrupts"). Planted `__domvecPlantFlightInterrupts`: 3 px, and only in flight.
    const flewTo = !!this.focusNode && String(this.focusNode.id) === this.hover3dId && !(window as any).__domvecPlantFlightInterrupts;
    if (this.hover3dId && flewTo && movedPx < 24) return;
    if (this.hover3dId && movedPx < 3 && (flying || (window as any).__domvecPlantHoverGuardAlways)) return;
    this.hover3dX = e.clientX;
    this.hover3dY = e.clientY;
    this.hover3dStats.asked++;
    const n = this.nodeAtScreen(e.clientX, e.clientY);
    const chunk = !!n && n.level !== "page" && n.level !== "path" && !!n.url;
    if (chunk) {
      this.hover3dStats.chunk++;
      this.hover3dStats.last = String(n.id);
      const prevId = this.hover3dId;
      this.hover3dId = String(n.id);
      this.hover3dNode = n;
      if (this.panelsOn === "flyto" && !this.plantNo3DHoverFly && prevId !== this.hover3dId) {
        this.hover3dStats.flown = (this.hover3dStats.flown || 0) + 1;
        this.ensureFlytoReady();
        this.focusOn(n);
      }
      this.hoverPanel(n);
      return;
    }
    if (n && n.level === "page" && Number.isFinite(n.x)) {
      this.hover3dStats.page++;
      const prevId = this.hover3dId;
      this.hover3dNode = n;
      if (this.panelsOn === "flyto" && !this.plantNo3DHoverFly) {
        this.hover3dId = String(n.id);
        if (prevId !== this.hover3dId) {
          this.hover3dStats.flown = (this.hover3dStats.flown || 0) + 1;
          this.ensureFlytoReady();
          this.focusOn(n);
        }
      } else if (this.hover3dId) {
        this.hover3dId = "";
      }
      if (this.hoverBb) this.hoverPanel(null);
      return;
    }
    if (n) this.hover3dStats.page++; else this.hover3dStats.none++;
    this.hover3dNode = null;
    if (this.hover3dId) { this.hover3dId = ""; this.focusOn(null); this.hoverPanel(null); }
  }
  private hover3dLeave(): void {
    this.tileAtlas?.point(null);
    this.hover3dX = -1e9;
    this.hover3dY = -1e9;
    this.hover3dPanelId = "";
    this.hover3dNode = null;
    // The glow is "within a certain region of the mouse": with no mouse here there is none. It stayed at the edge the pointer left
    // by, and a page that came in lit every link near it at once (334). Planted `__domvecPlantGlowStays`.
    if (!(window as any).__domvecPlantGlowStays) { this.pointerNdc = [99, 99]; this.detailDirty = true; }
    if (this.hover3dId) { this.hover3dId = ""; this.focusOn(null); this.hoverPanel(null); }
  }
  /**
   * The node a click at (x, y) means, as the HOVER shows it -- not as the
   * pick proxies resolve it. Measured 2026-11-14 with a trusted click on a
   * chunk node's own centre: the pane's ray hit nothing, the node's proxy is
   * 0.106 units (sub-pixel) and it was not even a pick candidate, so the
   * click opened nothing ("hovering the mouse over one of the chunk nodes ...
   * doesn't allow me to click on the hovered node"). The presented picture
   * if the pointer is on its drawn disc; else the brightest glowing node
   * whose drawn disc (at least 6 px) holds the pointer.
   */
  /** Where a node is drawn on screen, and how large; null behind the camera. */
  private discOnScreen(r: DOMRect): (n: any) => { x: number; y: number; rad: number } | null {
    const g: any = this.graph, cam = g.camera(), rs = g.nodeRelSize(), media = this.drawnMedia;
    const right = new THREE.Vector3(1, 0, 0).applyQuaternion(cam.quaternion);
    return (n) => {
      const c = new THREE.Vector3(n.x, n.y, n.z || 0);
      const a = c.clone().project(cam);
      if (a.z >= 1) return null;
      const half = this.lookOf(n, rs, media).half * this.zoomScale;
      const b = c.clone().addScaledVector(right, half).project(cam);
      return { x: r.left + (a.x + 1) / 2 * r.width, y: r.top + (1 - a.y) / 2 * r.height,
               rad: Math.max(6, Math.hypot((b.x - a.x) * r.width / 2, (b.y - a.y) * r.height / 2)) };
    };
  }
  nodeAtScreen(x: number, y: number): any {
    const g = this.graph;
    if (!g) return null;
    const cam = g.camera(), el = g.renderer().domElement, r = el.getBoundingClientRect();
    const at = this.discOnScreen(r);
    const disc = (n: any) => { const q = at(n); return q && { d: Math.hypot(q.x - x, q.y - y), rad: q.rad }; };
    const P = this.presented;
    if (P && Number.isFinite(P.x)) { const q = disc(P); if (q && q.d <= q.rad) { this.clickFallbackStats.presented++; return P; } }
    let best: any = null, bestGlow = -1, bestD = Infinity;
    for (const [n, glow] of this.glowNear) {
      if (!Number.isFinite(n.x)) continue;
      const q = disc(n);
      if (!q || q.d > q.rad) continue;
      if (glow > bestGlow + 1e-9 || (Math.abs(glow - bestGlow) <= 1e-9 && q.d < bestD)) { best = n; bestGlow = glow; bestD = q.d; }
    }
    if (best) { this.clickFallbackStats.glow++; return best; }
    // The glow list can be a frame stale (or the node outside its cylinder):
    // one direct screen-space pass over every node, the nearest whose drawn
    // disc holds the pointer, nearer the camera on a tie. Once per click.
    let near: any = null, nearD = Infinity, nearZ = Infinity;
    const v3 = new THREE.Vector3();
    for (const n of g.graphData().nodes) {
      if (!Number.isFinite(n.x)) continue;
      v3.set(n.x, n.y, n.z || 0).project(cam);
      if (v3.z >= 1 || v3.z <= -1) continue;
      const px = r.left + (v3.x + 1) / 2 * r.width, py = r.top + (1 - v3.y) / 2 * r.height;
      const d = Math.hypot(px - x, py - y);
      if (d > 24) continue;
      const q = disc(n);
      if (!q || q.d > q.rad) continue;
      if (q.d < nearD - 1e-6 || (Math.abs(q.d - nearD) <= 1e-6 && v3.z < nearZ)) { near = n; nearD = q.d; nearZ = v3.z; }
    }
    if (near) (this.clickFallbackStats as any).scan = ((this.clickFallbackStats as any).scan || 0) + 1;
    return near;
  }
  /** Planted: pinch / shift+scroll zoom the 3D view, as before 158. */
  plantPlaneZoomIs3D = false;
  /** Planted: a press on a craft node orbits the camera, as before. */
  plantNoCraftDrag = false;
  /** Planted (item 97): the wheel over a craft node zooms as anywhere else. */
  plantNoMicroscope = false;
  microscopeStats = { steps: 0, entered: 0, last: "", d: 0 };
  /** One wheel step into a craft node: the camera 30% nearer, aimed at it;
   *  inside a fifth of the craft's radius, its panel opens on the plane. */
  /** A craft node's drawn radius on screen, in pixels. */
  nodePx(n: any): number {
    const g: any = this.graph, cam = g?.camera(), el = g?.renderer?.().domElement;
    if (!cam || !el || !n?.mesh) return 0;
    const geo = n.mesh.geometry; if (!geo.boundingSphere) geo.computeBoundingSphere();
    const rad = (geo.boundingSphere?.radius || 1) * (n.mesh.scale?.x || 1);
    const w = n.mesh.position.clone().setFromMatrixPosition(n.mesh.matrixWorld);
    const dist = Math.max(1e-6, cam.position.distanceTo(w));
    return rad / dist / Math.tan(((cam.fov || 50) * Math.PI) / 360) * (el.clientHeight / 2);
  }
  /** Planted (G-320): on the camera the step dollies the camera as before -- which carries the plane with it. */
  plantMicroscopeDolly = false;
  /** Drawn this large (px radius) the zoom passes through the node. */
  microscopeEnterPx = 40;
  microscopeStep(n: any): boolean {
    const g: any = this.graph;
    if (!g || !this.craft) return false;
    // The 2D plane is ON THE CAMERA (PLUGIN_GOAL 159), placed from it every
    // frame: a camera step toward a node carries the node along, so the
    // distance never fell (G-320 read 24, 36, 51 -- the same over 30 steps)
    // and the zoom never passed through. On the camera, "nearer" is the
    // plane scaled about that node -- 1/0.7 a step, the old 30% -- and
    // shifted so the node comes 30% of the way to the centre; drawn
    // `microscopeEnterPx` large, it opens. (My reading of "zoom to pass into
    // the microscope of the ego" for a plane that lives on the lens.)
    if (this.craft.onCamera() && !this.plantMicroscopeDolly) {
      const cam = g.camera(), c: any = this.craft;
      const w = n.mesh.position.clone().setFromMatrixPosition(n.mesh.matrixWorld).project(cam);
      const s = c.planeShift, f = 1 / 0.7;
      const scale0 = c.planeScale, scale1 = c.zoomPlane(f), k = scale1 / scale0;
      // The node's offset from the plane's centre, in the same half-extents.
      const o = { x: w.x - s.x, y: w.y - s.y };
      s.x = Math.max(-4, Math.min(4, 0.7 * w.x - o.x * k));
      s.y = Math.max(-4, Math.min(4, 0.7 * w.y - o.y * k));
      c.key = "";
      const px = this.nodePx(n) * k;
      this.microscopeStats.steps++; this.microscopeStats.d = Math.round(px);
      (this.microscopeStats as any).on_camera = ((this.microscopeStats as any).on_camera || 0) + 1;
      if (px >= this.microscopeEnterPx || (k <= 1.0001 && scale1 >= 6)) {
        this.craft.click(n);
        this.microscopeStats.entered++; this.microscopeStats.last = n.id;
        return true;
      }
      return false;
    }
    const cam = g.camera(), ctl = g.controls(), q = n.mesh.position;
    const p = cam.position;
    p.set(q.x + (p.x - q.x) * 0.7, q.y + (p.y - q.y) * 0.7, q.z + (p.z - q.z) * 0.7);
    ctl.target.set(q.x, q.y, q.z);
    ctl.update?.();
    const d = Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z);
    this.microscopeStats.steps++; this.microscopeStats.d = Math.round(d);
    if (d < (this.craft.stats.radius || 10) * 0.2) {
      this.craft.click(n);
      this.microscopeStats.entered++; this.microscopeStats.last = n.id;
      return true;
    }
    return false;
  }

  /** A world node by id, for the craft's I/O lines; the map rebuilt at most once a second. */
  private craftIds: Map<string, any> | null = null;
  private craftIdsAt = 0;
  private craftLookup(id: string): any {
    const now = performance.now();
    if (!this.craftIds || now - this.craftIdsAt > 1000) {
      this.craftIds = new Map();
      for (const n of ((this.graph as any)?.graphData?.().nodes || [])) this.craftIds.set(String(n.id), n);
      this.craftIdsAt = now;
    }
    return this.craftIds.get(id) || null;
  }

  /** Planted (G-311): the recentre's second framing takes the camera even after the agent took it. */
  plantLateTighten = false;
  reframeStats = { tighten_yielded: 0 };
  agent: UserAgent = new UserAgent({
    camera: () => (this.graph as any)?.camera(),
    controls: () => (this.graph as any)?.controls(),
    recentre: () => this.reframe?.(),
    // A camera tween in flight (the recentre's 400 ms) writes the camera every
    // frame until it ends: a placement inside it was overwritten (G-311, a
    // chase sample at 1,939). The library ends the running tween when a new
    // position is set, so the camera is set where it already is.
    haltTween: () => {
      const g: any = this.graph, cam = g?.camera(), ctl = g?.controls();
      if (!cam || !g?.cameraPosition) return;
      const p = { x: cam.position.x, y: cam.position.y, z: cam.position.z };
      const t = ctl?.target ? { x: ctl.target.x, y: ctl.target.y, z: ctl.target.z } : undefined;
      g.cameraPosition(p, t, 0);
    },
    fit: (n: any) => this.fitDistance(n),
    touched: (what: string, trusted = true) => {
      const by: Record<string, number> = ((window as any).__domvecReaderBy = (window as any).__domvecReaderBy || {});
      // A synthetic key is a check's, not the reader's (see main.ts).
      if (!trusted && !(window as any).__domvecPlantSyntheticReader) { by["synthetic:" + what] = (by["synthetic:" + what] || 0) + 1; return; }
      (window as any).__domvecReaderAt = Date.now();
      by[what] = (by[what] || 0) + 1;
    },
  });
  private agentAt = 0; private agentGap = 0;
  /** Planted (2026-10-29): arrows translate the view, as from 2026-10-12. */
  plantArrowPan = false;
  /** Planted (G-222): a strip item's hover flies nowhere. */
  plantStripNoFlight = false;
  /** Planted (G-311): the wheel never passes through the cockpit. */
  plantNoZoomThrough = false;
  /** Planted (G-334): keys typed into text drive the vehicle too. */
  plantKeysThroughText = false;
  keyStats = { refused_typing: 0 };
  agentKey(e: KeyboardEvent): boolean {
    if (!this.graph || !this.pointerOver) return false;
    const typing = (el: HTMLElement | null) => !!el && (/^(INPUT|TEXTAREA|SELECT|IFRAME)$/.test(el.tagName) || el.isContentEditable);
    // G-334: a key typed into a markdown editor, an input or any text field
    // never drives the vehicle. Planted `plantKeysThroughText`: it does.
    if (!this.plantKeysThroughText && (typing(e.target as HTMLElement | null) || typing(document.activeElement as HTMLElement | null))) {
      this.keyStats.refused_typing++;
      return false;
    }
    if (!this.agent.key(e)) return false;
    e.preventDefault();
    e.stopPropagation();
    this.detailDirty = true;
    return true;
  }

  arrowPan(e: KeyboardEvent): boolean {
    const dir = ({ ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] } as any)[e.key];
    if (!dir || !this.graph || !this.pointerOver) return false;
    const t = e.target as HTMLElement | null;
    const a = document.activeElement as HTMLElement | null;
    const typing = (el: HTMLElement | null) => !!el && (/^(INPUT|TEXTAREA|SELECT|IFRAME)$/.test(el.tagName) || el.isContentEditable);
    if (typing(t) || typing(a)) return false;
    e.preventDefault();
    e.stopPropagation();
    const now = performance.now();
    if (!e.repeat || !this.panHeldSince) this.panHeldSince = now;
    const g: any = this.graph, cam = g.camera(), ctl = g.controls();
    const tgt = ctl && ctl.target ? ctl.target : new THREE.Vector3();
    const dist = cam.position.distanceTo(tgt);
    // Capped well below the fields' 100: a pan that runs away is not precise.
    const k = Math.min(12, holdStep(now - this.panHeldSince)) * this.panStepShare * dist;
    cam.updateMatrixWorld();
    const right = new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld, 0).multiplyScalar(dir[0] * k);
    const up = new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld, 1).multiplyScalar(dir[1] * k);
    const move = right.add(up);
    cam.position.add(move);
    tgt.add(move);
    ctl?.update?.();
    // The reader acted: the idle turn stops, as for any input.
    (window as any).__domvecReaderAt = Date.now();
    const by: Record<string, number> = ((window as any).__domvecReaderBy = (window as any).__domvecReaderBy || {});
    by["arrow-pan"] = (by["arrow-pan"] || 0) + 1;
    this.detailDirty = true;
    this.panStats.steps++;
    return true;
  }
  /** Planted: chunk view sizes nodes by their member count, as before. */
  plantSizedInChunkView = false;
  private unitValAt = { n: -1, v: 1, at: 0 };
  /**
   * Chunk view's ONE size, as a `val`: from the UMAP FIT, never from what is
   * drawn. 45% of the median nearest-neighbour distance between chunks at
   * their fit points -- the room the spacing rule gives a typical node -- so
   * the size cannot feed on a layout spaced for an earlier size. Read from
   * the drawn `val`s it did exactly that: places relaxed for orbs 14x too
   * big left room for orbs 14x too big, and the median came back 1
   * (2026-10-12). Re-read when the node count changes by a tenth.
   */
  unitVal(): number {
    const g: any = this.graph;
    const ns = g ? (g.graphData().nodes as any[]) : [];
    if (this.unitValAt.n > 8 && Math.abs(ns.length - this.unitValAt.n) < Math.max(8, this.unitValAt.n * 0.1)) return this.unitValAt.v;
    const pts: number[][] = [];
    for (const n of ns) if (n.level !== "page" && n.level !== "path" && !n.force && Number.isFinite(n.fitX)) pts.push([n.fitX, n.fitY, n.fitZ ?? 0]);
    let v = 1;
    if (pts.length > 8 && g) {
      // A grid at a cell the size of the typical spacing: estimated from the
      // cloud's extent and count, then each sampled point's nearest within
      // its 27 cells.
      let lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
      for (const q of pts) for (let a = 0; a < 3; a++) { lo[a] = Math.min(lo[a], q[a]); hi[a] = Math.max(hi[a], q[a]); }
      const vol = Math.max(1e-9, (hi[0] - lo[0]) * (hi[1] - lo[1]) * Math.max(hi[2] - lo[2], 1e-3));
      const cell = Math.max(1e-6, 2 * Math.cbrt(vol / pts.length));
      // Cells by number, one row and layer wider than the cloud so a neighbour never wraps: as text, 81,000 keys took 170 ms (2026-12-28).
      const at = (v: number, a: number) => Math.floor((v - lo[a]) / cell) + 1, W = at(hi[0], 0) + 2, H = at(hi[1], 1) + 2;
      const grid = new Map<number, number[]>();
      pts.forEach((q, i) => { const k = at(q[0], 0) + W * (at(q[1], 1) + H * at(q[2], 2)); const l = grid.get(k); if (l) l.push(i); else grid.set(k, [i]); });
      const nn: number[] = [];
      const step = Math.max(1, Math.floor(pts.length / 3000));
      for (let i = 0; i < pts.length; i += step) {
        const [x, y, z] = pts[i]; let best = Infinity;
        const cx = at(x, 0), cy = at(y, 1), cz = at(z, 2);
        for (let ox = -1; ox <= 1; ox++) for (let oy = -1; oy <= 1; oy++) for (let oz = -1; oz <= 1; oz++) {
          for (const j of grid.get(cx + ox + W * (cy + oy + H * (cz + oz))) || []) {
            if (j === i) continue;
            const q = pts[j], dx = q[0] - x, dy = q[1] - y, dz = q[2] - z, d = dx * dx + dy * dy + dz * dz;
            if (d > 1e-18 && d < best) best = d;
          }
        }
        if (Number.isFinite(best)) nn.push(Math.sqrt(best));
      }
      nn.sort((a, b) => a - b);
      const rs = g.nodeRelSize ? g.nodeRelSize() : 1;
      if (nn.length) { const half = 0.45 * nn[nn.length >> 1]; v = Math.max(1e-6, Math.pow(half / rs, 3)); }
    }
    if (v !== this.unitValAt.v) this.batchDirty = true;
    this.unitValAt = { n: ns.length, v, at: performance.now() };
    return v;
  }


  /**
   * A picture decoded for the atlas, through the same CORS-free fetch.
   *
   * The bytes go to `createImageBitmap` as a Blob: decoded off the main
   * thread and already scaled toward the atlas cell. It used to be a data
   * url -- the bytes walked into a string one character at a time, base64'd,
   * then parsed again by an `<img>` -- 2.8 s of every 11 s on the main
   * thread with 23k nodes on screen, and Obsidian froze (2026-10-11). SVG,
   * which the bitmap decoder refuses, still goes through an `<img>`, on a
   * blob url rather than a data url. Planted: the old data-url path.
   */
  private async decoded(src: string): Promise<Picture | null> {
    if (this.plantDataUrlDecode) return this.decodedViaDataUrl(src);
    const got = await this.pictureBytes(src);
    if (!got) return null;
    const blob = new Blob([got.bytes as any], { type: got.type });
    if (got.type !== "image/svg+xml") {
      try { return await createImageBitmap(blob, { resizeWidth: 128, resizeQuality: "medium" }); }
      catch { /* a format the bitmap decoder refuses: try an <img> */ }
    }
    const url = URL.createObjectURL(blob);
    try {
      return await new Promise<HTMLImageElement | null>((resolve) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => resolve(null);
        img.src = url;
      });
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  /** Planted: the data-url decode the bitmap path replaced. */
  plantDataUrlDecode = false;

  private decodedViaDataUrl(src: string): Promise<HTMLImageElement | null> {
    return this.texture(src).then((url) => new Promise<HTMLImageElement | null>((resolve) => {
      if (!url) { resolve(null); return; }
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => resolve(null);
      img.src = url;
    }), () => null);
  }

  /** A picture's bytes and type, or null; refusals remembered (`textures`). */
  /** Planted (G-100): pictures from the web every load, as before -- no workspace store. */
  plantNoMediaCache = !!(window as any).__domvecPlantNoMediaCache;   // set before a load, for its check
  mediaStats = { from_store: 0, from_web: 0, saved: 0, failed: 0 };
  private async pictureBytes(src: string): Promise<{ bytes: Uint8Array; type: string } | null> {
    if (GraphView.textures.get(src) === null) return null;
    // The workspace's media store first (G-100: "re-fetches aren't required
    // by locally saving the media in a workspace cache"): a picture fetched
    // once is read from the workspace on every later load, and saved there
    // the first time it is fetched. Keyed as `snapshots.media_key`: sha1(url).
    let key = "";
    if (!this.plantNoMediaCache && /^https?:/i.test(src)) {
      try {
        const d = await crypto.subtle.digest("SHA-1", new TextEncoder().encode(src));
        key = [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
        const held = await this.sidecar.media(key);
        if (held && held.bytes.byteLength) {
          this.mediaStats.from_store++;
          return { bytes: held.bytes, type: held.type || guessType(src) || "image/png" };
        }
      } catch { /* the web, below */ }
    }
    try {
      const res = await requestUrl({ url: src, method: "GET", throw: false } as any);
      if (res.status && (res.status < 200 || res.status >= 300)) { GraphView.textures.set(src, null); return null; }
      const bytes = new Uint8Array(res.arrayBuffer);
      if (!bytes.byteLength || bytes.byteLength > MAX_TEXTURE_BYTES) { GraphView.textures.set(src, null); return null; }
      let type = (res.headers?.["content-type"] || "").split(";")[0] || guessType(src);
      if (/\.svg($|\?)/i.test(src)) type = "image/svg+xml";
      // A page where a picture should be (a missing favicon answered with
      // HTML) is no picture: remembered as such, never decoded.
      if (/^text\//i.test(type || "")) { GraphView.textures.set(src, null); this.mediaStats.failed++; return null; }
      this.mediaStats.from_web++;
      if (key && !this.plantNoMediaCache) {
        void this.sidecar.saveMedia(src, bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
                                    type || "image/png").then((got: any) => { if (got && got.saved) this.mediaStats.saved++; });
      }
      return { bytes, type: type || "image/png" };
    } catch {
      GraphView.textures.set(src, null);
      return null;
    }
  }

  /**
   * Pictures for the nodes nearest the pointer's RAY (2026-10-11: "render
   * images within closest distance to the ray normal projection of the mouse
   * proximity at a time for efficient details while staying fast"). The ray
   * is cast from the camera through the mouse; a node's distance is the
   * length of the normal from it to that ray. The `DETAIL_PICTURES` nearest,
   * in front of the camera, draw their pictures; the rest draw as spheres of
   * the same size. Recomputed when the pointer or the camera moves, at most
   * every 80 ms. Planted: every picture, everywhere, as before.
   */
  private detail = new Set<any>();
  /** Nodes near the pointer's ray and how much they glow, 0..1 (item 102). */
  glowNear = new Map<any, number>();
  /** Nodes between the camera and the presented picture, drawn dark. */
  dimFront = new Set<any>();
  plantNoFrontDim = false;
  /** Planted (2026-10-29): the old dim -- every picture-less node in the
   *  hover cylinder nearer than the picture, the aimed-at one included. */
  plantDimByRay = false;
  dimStats: { focus_in_front?: number; dimmed?: number } = {};
  /** Planted (item 102): no hover glow. */
  plantNoHoverGlow = false;
  /** Planted (2026-10-11): the slow glow -- an 80 ms throttle and a full re-sync per change. */
  plantSlowGlow = false;
  /** Planted (2026-10-11): every pick proxy raycast on every pointer move. */
  plantFullPick = false;
  /** Nodes whose drawn disc covers the pointer's ray: always pickable. */
  pickNear = new Set<any>();
  /** The ranking's generation; a proxy is tested when its node carries it. */
  pickStamp = 0;
  private lastRevealed = new Set<any>();
  /** Pointer move -> its glow written, ms, last 300 (item 104). */
  glowLatency: number[] = [];
  private pointerAt = 0;
  lastPointerEvent: PointerEvent | null = null;
  /** 255 (2026-12-11): a hovered node shows Obsidian's OWN page preview of its chunk
   *  note -- the same preview an in-text link shows -- not a panel of ours.
   *  Planted `plantHoverBillboard`: the old hover billboard. */
  plantHoverBillboard = false;
  hoverPreviewStats: any = { shown: 0, notes_made: 0, tools: 0, left: 0 };
  async chunkNotePath(cid: string, fallback = ""): Promise<string> {
    return ensureChunkNote(this.app, cid, () => this.chunkPayload(cid), fallback, () => this.hoverPreviewStats.notes_made++);
  }
  /** 285 h: an atlas cell's own multimodal note -- its strongest samples of every kind (the
   *  picture crop with its patch outlined, the sentence, the recording), each linking to the web
   *  chunk note it came from, so Obsidian's own nested hover previews the originating chunks
   *  beside it. Written once per cell, when first hovered, as chunk notes are. Planted
   *  `__domvecPlantNoCellNote`: no note, the hover falls back to the single sample's chunk. */
  async atlasCellNotePath(cell: any, base: string): Promise<string | null> {
    const ms: any[] = cell?.members || [];
    if (!ms.length || (window as any).__domvecPlantNoCellNote) return null;
    const key = String(cell.tile || "").replace(/\.png$/, "").replace(/[^\w.-]+/g, "_");
    const folder = "domvec/atlas", path = `${folder}/${key}.md`;
    const vault = this.app.vault;
    if (!vault.getAbstractFileByPath(folder)) await vault.createFolder(folder).catch(() => undefined);
    const lines: string[] = [`# atlas cell ${key}`, ""];
    for (const e of ms) {
      if (e.img) lines.push(`![](${base}/${e.img})`);
      if (e.text) lines.push(`> ${String(e.text).replace(/\n+/g, " ")}`);
      if (e.sound) lines.push(`<audio controls src="${base}/${e.sound}"></audio>`);
      if (e.cid) {
        // The link's path is known without the note existing: write the cell note NOW and make the
        // chunk notes behind it. Awaiting each (a sidecar call per member) took >5 s a cell, and the
        // previews arrived late for cells already left -- the flicker. Planted `__domvecPlantSlowCellNote`.
        const note = (window as any).__domvecPlantSlowCellNote ? await this.chunkNotePath(String(e.cid), String(e.text || ""))
          : `domvec/chunks/${String(e.cid).replace(/[^\w.-]+/g, "_")}.md`;
        if (!(window as any).__domvecPlantSlowCellNote) void this.chunkNotePath(String(e.cid), String(e.text || ""));
        let host = ""; try { host = new URL(String(e.url || "")).hostname; } catch { /* no url */ }
        lines.push(`from [[${note.replace(/\.md$/, "")}|${host || e.cid}]]`);
      }
      lines.push("");
    }
    // 289: a rebuild re-uses cell keys for different samples -- an existing note is REWRITTEN
    // when its text differs, never served stale. No wait on the metadata cache: the popover
    // resolves the path itself, and the wait put ~1.7 s between dwell and preview.
    const text = lines.join("\n"), f: any = vault.getAbstractFileByPath(path);
    if (!f) await vault.create(path, text).catch(() => undefined);
    else if ((await vault.cachedRead(f)) !== text) await vault.modify(f, text);
    else return path;
    this.hoverPreviewStats.cell_notes = (this.hoverPreviewStats.cell_notes || 0) + 1;
    return path;
  }
  /** 285 h: the cell note's originating chunk notes, shown AROUND it as small linked previews --
   *  a preview-only graph (lines from the cell to each source). They close with the cell's
   *  popover; nothing persists unless the reader presses keep. Planted
   *  `__domvecPlantNoPeripheral`: no ring. */
  peripheralStats = { rings: 0, cards: 0, kept: 0 };
  private async peripheralPreviews(hel: HTMLElement, cellPath: string): Promise<void> {
    if ((window as any).__domvecPlantNoPeripheral) return;
    const f: any = this.app.vault.getAbstractFileByPath(cellPath);
    if (!f) return;
    const links = [...new Set([...(await this.app.vault.cachedRead(f)).matchAll(/\[\[([^|\]]+)/g)].map((m) => m[1] + ".md"))].slice(0, 6);
    if (!links.length) return;
    const ring = document.body.createDiv({ cls: "domvec-peri-ring" });
    ring.style.cssText = "position:fixed;inset:0;pointer-events:none;z-index:var(--layer-popover)";
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("style", "position:absolute;inset:0;width:100%;height:100%;overflow:visible");
    ring.appendChild(svg);
    const cards: HTMLElement[] = [];
    for (const p of links) {
      const nf: any = this.app.vault.getAbstractFileByPath(p);
      if (!nf) continue;
      const card = ring.createDiv({ cls: "domvec-peri-card popover hover-popover" });
      card.style.cssText = "position:absolute;width:240px;max-height:150px;overflow:hidden;padding:6px 10px;font-size:11px;pointer-events:auto;cursor:pointer;opacity:0.94";
      card.dataset.path = p;
      card.createDiv({ cls: "domvec-peri-title", text: nf.basename }).style.cssText = "font-weight:600;margin-bottom:3px;opacity:0.7";
      const body = card.createDiv();
      await MarkdownRenderer.render(this.app, (await this.app.vault.cachedRead(nf)).slice(0, 700), body, p, this);
      card.onclick = () => void this.app.workspace.openLinkText(p, cellPath, "tab");
      cards.push(card);
    }
    this.peripheralStats.rings++; this.peripheralStats.cards += cards.length;
    const place = () => {
      if (!hel.isConnected) { ring.remove(); return false; }
      const r = hel.getBoundingClientRect(), cx = r.left + r.width / 2, cy = r.top + r.height / 2;
      const rx = r.width / 2 + 150, ry = r.height / 2 + 95;
      svg.replaceChildren();
      cards.forEach((c, i) => {
        const a = -Math.PI / 2 + (i * 2 * Math.PI) / cards.length;
        const x = Math.min(innerWidth - 250, Math.max(10, cx + rx * Math.cos(a) - 120));
        const y = Math.min(innerHeight - 160, Math.max(10, cy + ry * Math.sin(a) - 75));
        c.style.left = `${x}px`; c.style.top = `${y}px`;
        const ln = document.createElementNS("http://www.w3.org/2000/svg", "line");
        ln.setAttribute("x1", String(cx)); ln.setAttribute("y1", String(cy));
        ln.setAttribute("x2", String(x + 120)); ln.setAttribute("y2", String(y + 75));
        ln.setAttribute("stroke", "var(--text-faint)"); ln.setAttribute("stroke-width", "1");
        svg.appendChild(ln);
      });
      return true;
    };
    place();
    // Follows the cell popover when it is dragged; leaves with it.
    const tick = window.setInterval(() => { if (!place()) window.clearInterval(tick); }, 120);
    this.register(() => { window.clearInterval(tick); ring.remove(); });
  }
  /** The atlas never stays empty (user 2026-12-13, 'empty atlas', 'all glitches still persist'):
   *  the projector refit, the view's own placement and browse flights all move the camera, and
   *  gating each one missed the next. One guard: atlas on, no tile in view for ~1 s and the reader
   *  idle 2 s -> re-frame. Deliberate navigation is never fought. Planted `__domvecPlantNoHold`. */
  atlasHold = { emptySince: 0, reframed: 0, frame: 0 };
  holdAtlas(): void {
    if ((window as any).__domvecPlantNoHold || !this.tileAtlas?.stats.tiles || ++this.atlasHold.frame % 15) return;
    const cam = this.graph?.camera(); if (!cam) return;
    cam.updateMatrixWorld();
    const L = this.tileAtlas.levels[Math.max(0, this.tileAtlas.active)], v = new THREE.Vector3();
    const kids = L?.group.children || [], step = Math.max(1, Math.floor(kids.length / 200));
    for (let i = 0; i < kids.length; i += step) {
      v.copy(kids[i].position).project(cam);
      if (v.z < 1 && Math.abs(v.x) < 1 && Math.abs(v.y) < 1) { this.atlasHold.emptySince = 0; return; }
    }
    const now = performance.now();
    if (!this.atlasHold.emptySince) { this.atlasHold.emptySince = now; return; }
    const idle = Date.now() - ((window as any).__domvecReaderAt || 0);
    if (now - this.atlasHold.emptySince > 1000 && idle > 2000 && this.frameAtlas()) { this.atlasHold.reframed++; this.atlasHold.emptySince = 0; }
  }
  /** The world likewise (333): while pages came in it outgrew the view and left it, and 80 s of a film showed a black sky over 600
   *  pieces. No piece in view for 1 s and the reader idle 2 s -> the whole world in view, as the button does. A view with a piece
   *  in it is the reader's. Planted `__domvecPlantNoWorldHold`. */
  worldHold = { emptySince: 0, reframed: 0, frame: 0 };
  private holdWorld(g: any): void {
    const w = window as any, h = this.worldHold;
    if (this.atlasOn || (this.agent.mode === "ego" && (this.agent.view === "third" || this.agent.playing)) || w.__domvecPlantNoWorldHold || w.__domvecPlantLostCamera || ++h.frame % 15) return;
    const nodes = g.graphData().nodes as any[], step = Math.max(1, Math.floor(nodes.length / 200)), cam = g.camera(), v = new THREE.Vector3(), now = performance.now();
    if (!nodes.length || !cam) return;
    cam.updateMatrixWorld();
    for (let i = 0; i < nodes.length; i += step) {
      v.set(nodes[i].x || 0, nodes[i].y || 0, nodes[i].z || 0).project(cam);
      if (v.z < 1 && Math.abs(v.x) < 1 && Math.abs(v.y) < 1) { h.emptySince = 0; return; }
    }
    if (!h.emptySince) h.emptySince = now;
    else if (now - h.emptySince > 1000 && Date.now() - (w.__domvecReaderAt || 0) > 2000) { h.emptySince = 0; h.reframed++; this.reframe?.(); }
  }
  /** Flicker (user 2026-12-13: 'hovering on activations flickers several different previews at a
   *  time'): every tile the pointer crossed wrote its note (159 in one sweep) and previewed it when
   *  the write finished -- late, for a tile long left. Now a cell is previewed only after the
   *  pointer rests on it ATLAS_DWELL ms, and a result that comes back for a tile no longer under
   *  the pointer is dropped. Planted `__domvecPlantPreviewEveryTile`: the old path. */
  private atlasDwell = 0;
  atlasPreviewStats = { asked: 0, shown: 0, dropped_stale: 0 };
  /** The projector pad's counters, for the harness: under the atlas it must not sound. */
  padStats = padStats;
  private atlasPreviewSoon(t: any, key: string): void {
    const go = async () => {
      if (this.atlasHover !== key) return;
      this.atlasPreviewStats.asked++;
      const notePath = await this.atlasCellNotePath(t, (this.tileAtlas as any).base);
      if (this.atlasHover !== key && !(window as any).__domvecPlantPreviewEveryTile) { this.atlasPreviewStats.dropped_stale++; return; }
      this.atlasPreviewStats.shown++;
      await this.previewNode(notePath ? { id: key, notePath } : { id: (t.cid && !(window as any).__domvecPlantTilePreview) ? t.cid : key, url: t.url, text: t.text });
    };
    window.clearTimeout(this.atlasDwell);
    if ((window as any).__domvecPlantPreviewEveryTile) { void go(); return; }
    this.atlasDwell = window.setTimeout(() => void go(), ATLAS_DWELL);
  }
  /** keep: the preview graph made real -- an Obsidian canvas of the cell note and its sources. */
  async keepCellGraph(cellPath: string): Promise<string | null> {
    const f: any = this.app.vault.getAbstractFileByPath(cellPath);
    if (!f) return null;
    const links = [...new Set([...(await this.app.vault.cachedRead(f)).matchAll(/\[\[([^|\]]+)/g)].map((m) => m[1] + ".md"))].slice(0, 6);
    const nodes: any[] = [{ id: "cell", type: "file", file: cellPath, x: 0, y: 0, width: 420, height: 400 }];
    const edges: any[] = [];
    links.forEach((p, i) => {
      const a = -Math.PI / 2 + (i * 2 * Math.PI) / Math.max(1, links.length);
      nodes.push({ id: `src${i}`, type: "file", file: p, x: Math.round(Math.cos(a) * 620 + 90), y: Math.round(Math.sin(a) * 480 + 100), width: 320, height: 240 });
      edges.push({ id: `e${i}`, fromNode: "cell", fromSide: "right", toNode: `src${i}`, toSide: "left" });
    });
    const path = cellPath.replace(/\.md$/, ".canvas");
    const text = JSON.stringify({ nodes, edges }, null, 1);
    const had: any = this.app.vault.getAbstractFileByPath(path);
    if (had) await this.app.vault.modify(had, text); else await this.app.vault.create(path, text);
    this.peripheralStats.kept++;
    await this.app.workspace.openLinkText(path, "", "tab");
    return path;
  }
  /** Set by Obsidian: the popover a hover-link opened with this view as its parent. */
  hoverPopover: any = null;
  plantPopNoDrag = false;
  previewCid = "";
  atlasLayer: AtlasLayer | null = null;
  atlasHover = "";
  /** The atlas patches, drawn over the world's extent (the largest |coordinate| drawn). */
  /** 261: the atlas rock or the UMAP chunk view -- one at a time, like pages vs chunks. */
  tileAtlas: TileAtlas | null = null;
  atlasOn = !ATLAS_PARKED && chosen().atlas;
  setAtlasOn(on: boolean): void {
    this.atlasOn = on;
    this.showSwitches();
    this.atlasLayer?.setVisible(on && !this.tileAtlas?.stats.tiles);
    this.tileAtlas?.setVisible(on);
    // The load at view open can meet a sidecar still starting: an empty atlas reloads when shown.
    if (on && this.atlasLayer && !this.atlasLayer.stats.cells) void this.loadAtlas().then(() => this.atlasLayer?.setVisible(this.atlasOn && !this.tileAtlas?.stats.tiles));
    if (on && !(window as any).__domvecPlantPadUnderAtlas) padStop();  // 'arps are still present' (user 2026-12-13)
    // A hover flight already under way kept steering the camera off the atlas, fighting the
    // hold (5 re-frames in 2.5 s, never in view). Keys still fly. Planted `__domvecPlantFlyUnderAtlas`.
    if (on && !(window as any).__domvecPlantFlyUnderAtlas) { this.agent.target = null; (this.agent as any).focus = null; }
    if (on) { this.focusNode = null; this.focusPending = null; window.clearTimeout(this.focusTimer); this.hideUnderAtlas(); this.frameAtlas(true); void this.craftIntoAtlas(); void this.chunksIntoAtlas(); }
    else { for (const o of this.underAtlas) { o.visible = true; (o as any).matrixWorldAutoUpdate = true; } this.underAtlas.clear(); this.restoreChunkPlaces(); this.batchDirty = true; }
    (window as any).__domvecAtlasOn = on;
    if (!on && this.atlasHover) { this.atlasHover = ""; this.leavePreview(); }
    if (!on) (this.craft as any)?.setAtlasPlaces?.(null);
  }
  /** The atlas sits around the origin; a camera left facing a page's chunks out at y~800 had
   *  all 606 tiles BEHIND it (user screenshot: "invisible atlases"). If no tile is in front of
   *  the camera, fly to face the atlas from where the camera is. Planted `__domvecPlantNoAtlasFrame`. */
  frameAtlas(force = false): boolean {
    const T = this.tileAtlas, g = this.graph;
    if (!T || !g || (window as any).__domvecPlantNoAtlasFrame) return false;
    // The laminar field's splats, or the tiles where a level still has them: the splats replaced
    // the tiles, and a tiles-only guard left the field behind the camera (user 2026-12-19 "atlas still missing").
    const P: THREE.Vector3[] = [];
    for (const L of T.levels) for (const s of L.group.children) if ((s as any).userData?.tile) P.push(s.position);
    for (const o of (T as any).field?.children || []) { const a = o.geometry?.attributes?.position; if (a) for (let i = 0; i < a.count; i += 8) P.push(new THREE.Vector3(a.getX(i), a.getY(i), a.getZ(i))); }
    if (!P.length) return false;
    const cam = g.camera(); cam.updateMatrixWorld();
    const v = new THREE.Vector3(), box = new THREE.Box3();
    let seen = false;
    for (const q of P) {
      box.expandByPoint(q);
      v.copy(q).project(cam);
      if (v.z < 1 && Math.abs(v.x) < 1 && Math.abs(v.y) < 1) seen = true;
    }
    if (seen && !force) return false;  // some tile already in view
    // Fit the tiles' own bounding sphere to the view: a fixed 2.4 R left the atlas a
    // small block at the bottom of the screen when the tiles sit off-centre.
    // The bulk, not the outliers: a few far tiles set the bounding sphere and drew the rest small
    // (screenshot 2026-12-13). Centre = median, radius = 90th-percentile distance.
    // Planted `__domvecPlantFrameOutliers`: the full bounding sphere, as before.
    const med = (a: number[]) => a.sort((x, y) => x - y)[a.length >> 1];
    const c = (window as any).__domvecPlantFrameOutliers ? box.getBoundingSphere(new THREE.Sphere()).center
      : new THREE.Vector3(med(P.map((p) => p.x)), med(P.map((p) => p.y)), med(P.map((p) => p.z)));
    const ds = P.map((p) => p.distanceTo(c)).sort((x, y) => x - y);
    const sph = { center: c, radius: (window as any).__domvecPlantFrameOutliers ? box.getBoundingSphere(new THREE.Sphere()).radius : ds[Math.floor(ds.length * 0.9)] || 1 };
    const fov = ((cam as any).fov || 50) * Math.PI / 360;
    const p = cam.position.clone().sub(c), d = p.length() > 1 ? p.normalize() : new THREE.Vector3(0, 0, 1);
    d.multiplyScalar(sph.radius / Math.sin(fov) * 1.05).add(c);
    g.cameraPosition({ x: d.x, y: d.y, z: d.z }, { x: c.x, y: c.y, z: c.z }, 0);
    (g.controls() as any)?.target?.copy?.(c);
    return true;
  }
  /** 261: the atlas is toggled AGAINST the UMAP view. Everything drawn in the scene but
   *  the atlas and the ego craft is hidden -- re-applied every atlas frame, because the
   *  batch rebuilds its meshes as new objects. Lights stay. Planted
   *  `__domvecPlantAtlasOverlay`: the reported defect, UMAP orbs drawn over the atlas. */
  private underAtlas = new Set<any>();
  private periFor: { hel: HTMLElement; path: string } | null = null;
  selectStats = { selected: 0, rings: 0 };
  selectAtlasCell(): void {
    const f = this.periFor;
    if (!f || !f.hel.isConnected || document.querySelector(".domvec-peri-ring")) return;
    this.selectStats.selected++;
    void this.peripheralPreviews(f.hel, f.path).then(() => { this.selectStats.rings++; });
  }
  /** 291 a: the craft is an atlas too. Under the atlas its glass orbs are not drawn; each ego
   *  note is read out by the model (the stream server's add_text), streamed into the atlas as a
   *  sample, and its cell is marked -- the craft drawn in the atlas's own form. A note already
   *  placed is not re-read. Planted `__domvecPlantCraftOrbs`: the orbs stay, nothing is placed. */
  craftAtlasStats = { asked: 0, placed: 0, failed: 0, captureMs: [] as number[] };
  private craftPlaced = new Set<string>();
  private craftAtlasPlaces: Record<string, number[]> = {};
  /** 297 foreground: the SAME chunk nodes as the UMAP view (same hover, same notes), drawn at their
   *  place in the activation atlas while it is on. Each chunk is read out once by the atlas server and
   *  arrives as ONE diff (its coordinates and most-unique activated tokens), then its matched image crop. */
  chunkAtlas = new Map<string, number[]>();
  private chunkAsked = new Set<string>();
  private previewNodeCount = -1;
  /** ids in the graph, refreshed with the prune: a streamed preview for a chunk not in it is dropped on arrival */
  private graphIds: Set<string> | null = null;
  private previewAtlas: unknown = null;
  chunkAtlasStats: any = { asked: 0, placed: 0, images: 0, failed: 0, moves: 0 };
  chunkDiff(d: any): void {
    if (this.graphIds && !this.graphIds.has(String(d.cid)) && !(window as any).__domvecPlantKeepOrphanPreviews) return;
    if (d.kind === "chunk") {
      if (Array.isArray(d.y)) { this.chunkAtlas.set(d.cid, d.y); this.chunkAtlasStats.placed = this.chunkAtlas.size; }
      this.tileAtlas?.setChunkPreview(d.cid, d.tokens || []);
    } else if (d.kind === "chunk_move") {  // 297 b: gridless diffusion settling the chunk's placement, a step at a time
      if (Array.isArray(d.y)) { this.chunkAtlas.set(d.cid, d.y); this.chunkAtlasStats.moves = (this.chunkAtlasStats.moves || 0) + 1; }
    } else if (d.kind === "chunk_image") { this.chunkAtlasStats.images++; this.tileAtlas?.setChunkPreview(d.cid, undefined, d.png_b64, d.match ?? 0); }
  }
  async chunksIntoAtlas(): Promise<void> {
    const T = this.tileAtlas; if (!T || !this.graph) return;
    if ((window as any).__domvecSession?.kind === "empty" && !(window as any).__domvecAtlasInThrowaway) return;   // a throwaway workspace never writes into the reader's atlas (the flag: a test that restarts the server after)
    for (const n of this.graph.graphData().nodes as any[]) {
      if (n.force || this.chunkAsked.has(n.id)) continue;
      this.chunkAsked.add(n.id); this.chunkAtlasStats.asked++;
      try {
        // a chunk is read out from its own lines; a page or a path (no lines of its own) from its name and address
        const c: any = n.level === "chunk" ? await this.sidecar.chunk(n.id) : null;
        const text = ((c?.lines || []).map((l: any) => l.text || "").join(" ").slice(0, 600) || `${n.name || ""} ${n.url || n.path || ""}`).trim();
        const r = await fetch(`${T.base}/chunk`, { method: "POST", headers: { "Content-Type": "application/json" },
          // every image the chunk holds, not only its thumbnail: each one's most-activated region is shown
          body: JSON.stringify({ cid: n.id, text, url: n.url || "", image: n.image?.src || "",
            images: (c?.media || []).map((m: any) => (typeof m === "string" ? m : m?.src)).filter(Boolean) }) }).then((x) => x.json());
        if (r?.error) this.chunkAtlasStats.failed++;
        else if (r?.cached) { this.chunkDiff(r); for (const im of r.images || []) this.chunkDiff({ kind: "chunk_image", cid: n.id, png_b64: im.png_b64, match: im.match }); }  // streamed before this view opened
      } catch { this.chunkAtlasStats.failed++; }
    }
  }
  /** Each atlas frame: a placed chunk node is drawn at its atlas place (its data keeps its UMAP place,
   *  restored when the atlas turns off). Planted `__domvecPlantChunkUmap`: nodes stay where UMAP put them. */
  placeChunksInAtlas(): void {
    const T = this.tileAtlas, g = this.graph; if (!T || !g) return;
    if ((window as any).__domvecPlantChunkUmap) return;
    const nodes = g.graphData().nodes as any[], sum = new Map<string, number[]>();
    // A preview lives only while its node is in the graph (298 g: one set of substance, no orphans piled
    // up by a level switch). Re-checked twice a second. Planted `__domvecPlantKeepOrphanPreviews`.
    // every 500 ms: the stream keeps delivering previews for chunks that already left
    if (performance.now() - this.previewNodeCount > 500 && !(window as any).__domvecPlantKeepOrphanPreviews) {
      this.previewNodeCount = performance.now();
      this.graphIds = new Set(nodes.map((n) => String(n.id)));
      for (const id of T.keepPreviews(this.graphIds)) { this.chunkAsked.delete(id); this.chunkAtlas.delete(id); }
      // a rebuilt atlas holds no previews: forget what the old one was asked, and ask for what is missing
      if (this.previewAtlas !== T) { this.previewAtlas = T; this.chunkAsked.clear(); }
      void this.chunksIntoAtlas();
    }
    let moved = false;
    const pin = (n: any, p: number[]) => {
      if (!n.__umapAt) n.__umapAt = [n.x, n.y, n.z ?? 0, n.fx, n.fy, n.fz];
      if (n.fx === p[0] && n.fy === p[1] && n.fz === p[2]) return;
      n.x = n.fx = p[0]; n.y = n.fy = p[1]; n.z = n.fz = p[2]; n.vx = n.vy = n.vz = 0; moved = true;
    };
    for (const n of nodes) {
      const y = this.chunkAtlas.get(n.id); if (!y || n.level !== "chunk") continue;
      const p = T.toWorld(y); pin(n, p);
      for (const k of [n.url, n.path]) if (k) { const a = sum.get(k) || [0, 0, 0, 0]; a[0] += p[0]; a[1] += p[1]; a[2] += p[2]; a[3]++; sum.set(k, a); }
      T.placePreview(n.id, new THREE.Vector3(p[0], p[1] + (n.__threeObj?.scale?.y || 8), p[2]));
    }
    // a page or path follows the mean of its chunks' atlas places, so its links stay short
    for (const n of nodes) {
      if (n.level !== "page" && n.level !== "path") continue;
      const a = sum.get(n.level === "page" ? n.url : n.path), own = this.chunkAtlas.get(n.id);
      if (a) pin(n, [a[0] / a[3], a[1] / a[3], a[2] / a[3]]);
      else if (own) pin(n, T.toWorld(own));  // no opened chunks: the page's own readout places it
      if (own) T.placePreview(n.id, new THREE.Vector3(n.x, n.y + (n.__threeObj?.scale?.y || 8), n.z));
    }
    if (moved) { this.posDirty = true; this.batch?.positions(nodes); this.batchDirty = true; }
  }
  restoreChunkPlaces(): void {
    for (const n of (this.graph?.graphData().nodes || []) as any[]) {
      const u = n.__umapAt; if (!u) continue;
      n.x = u[0]; n.y = u[1]; n.z = u[2]; n.fx = u[3]; n.fy = u[4]; n.fz = u[5]; n.__umapAt = undefined;
    }
    this.posDirty = true; this.batch?.positions(this.graph?.graphData().nodes || []); this.batchDirty = true;
  }
  async craftIntoAtlas(): Promise<void> {
    const C: any = this.craft, T = this.tileAtlas;
    if (!C || !T || (window as any).__domvecPlantCraftOrbs) return;
    const vault = this.app.vault;
    for (const n of C.nodes || []) {
      if (n.kind !== "note" && n.kind !== "ego" && n.kind !== "web") continue;
      if (this.craftPlaced.has(n.id)) continue;
      this.craftPlaced.add(n.id);
      let text = "", cid = "";
      if (n.kind === "web") { cid = n.id.slice("craft:web:".length); const w: any = C.host?.worldNode?.(cid); text = String(w?.text || w?.preview || w?.name || n.label || ""); }
      else { const f: any = vault.getAbstractFileByPath(n.path); text = f ? (await vault.cachedRead(f)).replace(/^---[\s\S]*?---/, "").slice(0, 600) : String(n.label || ""); }
      this.craftAtlasStats.asked++;
      try {
        const r = await fetch(`${T.base}/add_text`, { method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text, cid, url: n.path ? `vault://${vault.getName()}/${n.path}` : "", family: "ego", note: n.path || "" }) }).then((x) => x.json());
        if (!r?.ijk) { this.craftAtlasStats.failed++; continue; }
        this.craftAtlasStats.placed++; if (r.ms?.capture) this.craftAtlasStats.captureMs.push(r.ms.capture);
        const key = n.kind === "web" ? cid : `vault://${vault.getName()}/${n.path}`;
        if (Array.isArray(r.y)) this.craftAtlasPlaces[key] = r.y;
      } catch { this.craftAtlasStats.failed++; }
    }
    if (this.atlasOn && Object.keys(this.craftAtlasPlaces).length) C.setAtlasPlaces?.({ ...this.craftAtlasPlaces });
  }
  hideUnderAtlas(): void {
    if ((window as any).__domvecPlantAtlasOverlay) return;
    // 297: the graph IS the atlas's foreground -- its nodes are moved to their atlas places and stay
    // drawn by the graph's own code. Planted `__domvecPlantHideGraphUnderAtlas`: hidden, as before 297.
    if (!(window as any).__domvecPlantHideGraphUnderAtlas) return;
    for (const o of this.graph?.scene()?.children || []) {
      if (!o.visible || o.name === "domvec-atlas" || o.name === "domvec-craft" || (o as any).isLight) continue;
      let draws = false;
      o.traverse((x: any) => { if (x.isMesh || x.isPoints || x.isLine || x.isSprite) draws = true; });
      if (draws) { o.visible = false; (o as any).matrixWorldAutoUpdate = false; this.underAtlas.add(o); }
    }
  }
  async loadAtlas(): Promise<void> {
    const data = await this.sidecar.atlasCells().catch(() => null);
    // 261: object-permanent -- the atlas has its own fixed frame and size, not the
    // momentary spread of the graph's nodes (20 units right after a reload drew it as a dot).
    this.atlasLayer?.show(data, ATLAS_RADIUS);
    const paths = await this.sidecar.atlasPaths().catch(() => null);
    this.atlasLayer?.showTrails(paths?.paths || [], Number(data?.extent) || 300);
  }
  private previewAnchor: HTMLElement | null = null;
  /** The one hover preview, for world nodes and ego orbs alike: moving to another node
   *  REPLACES the popover (it used to stay on the first), and the popover carries the
   *  node's tools -- close, minimise, similar, ego. Planted `plantPreviewSticks`: the old
   *  behaviour, first popover kept. */
  plantPreviewSticks = false;
  async previewNode(target: any): Promise<void> {
    const cid = String(target.id).split("|")[0];
    if (cid.startsWith("f:")) return;
    if (cid === this.previewCid && this.hoverPopover?.hoverEl?.isConnected) { this.previewSeq++; this.previewAsked = cid; return; }   // and one on its way in its place is not wanted
    // Planted: the reported defect -- a second hover while a preview is open changes nothing.
    if (this.plantPreviewSticks && this.hoverPopover?.hoverEl?.isConnected) return;
    const seq = ++this.previewSeq, t0 = performance.now();
    this.previewAsked = cid;
    // A stored chunk is drawn here, from what is stored: no note written, no page preview of Obsidian's waited for, no
    // browser asked for a picture (326: "showing just the web chunk without needing a browser ... much lower latency").
    // Planted `__domvecPlantPreviewByNote`: through the chunk's note, as from 2026-12-11.
    const drawn = target.notePath || (window as any).__domvecPlantPreviewByNote ? null : await this.drawPreview(cid, String(target.url || ""));
    if (seq !== this.previewSeq) { drawn?.remove(); return; }
    const path = drawn ? "" : target.notePath || await this.chunkNotePath(cid, String(target.text || ""));
    if (seq !== this.previewSeq) return;   // the pointer moved on while the note was being made
    // The one before stands until this one can take its place: closed first, every change of node blinked (330).
    if (!this.plantPreviewSticks) { try { this.hoverPopover?.hide?.(); } catch { /* gone */ } this.hoverPopover = null; }
    // A chunk hovered in the browser may come before any pointer over the graph.
    const ev = this.lastPointerEvent || new PointerEvent("pointermove", { pointerType: "mouse", clientX: window.innerWidth / 2, clientY: window.innerHeight / 2 });
    // Obsidian places the popover beside `targetEl`: the whole canvas put it at the
    // canvas edge, clipped (2026-12-12). A 1 px anchor at the pointer puts it by the node.
    if (!this.previewAnchor) { this.previewAnchor = document.body.createDiv({ cls: "domvec-preview-anchor" }); this.register(() => this.previewAnchor?.remove()); }
    const el = this.previewAnchor;
    el.style.left = `${ev?.clientX ?? 0}px`; el.style.top = `${ev?.clientY ?? 0}px`;
    this.previewCid = cid;
    // 289: Obsidian hides a popover ~0.8 s after the pointer is on neither its target nor it, and
    // the 1 px anchor can never be under the pointer -- every preview closed itself.
    // Planted `__domvecPlantAnchorTarget`: the 1 px anchor as target, the reported defect.
    // The target is the whole window (314): with the canvas, crossing a caption or panel over it closed
    // the note, and a chunk hovered in the BROWSER opened none, the pointer not being on the canvas.
    // When it closes is ours to say (`leavePreview`); where it stands too (`keepPreviewBy`).
    // Planted `__domvecPlantPreviewAtPointer`: the canvas.
    const canvasEl: HTMLElement | undefined = (this.graph as any)?.renderer?.()?.domElement;
    const tgt = (window as any).__domvecPlantAnchorTarget ? el : (window as any).__domvecPlantPreviewAtPointer && canvasEl ? canvasEl : document.body;
    if (drawn) { document.body.append(drawn); this.hoverPopover = { hoverEl: drawn, hide: () => drawn.remove() } as any; }
    else this.app.workspace.trigger("hover-link", { event: ev, source: "domvec-graph", hoverParent: this, targetEl: tgt, linktext: path, sourcePath: "" });
    this.hoverPreviewStats.shown++;
    if (drawn) this.hoverPreviewStats.drawn_ms = Math.round(performance.now() - t0);
    // Obsidian opens the popover after its own delay and sets `hoverPopover` on us.
    // Looked for every frame, so it is placed before it is first painted.
    for (const until = performance.now() + 4500; seq === this.previewSeq && performance.now() < until && !this.hoverPopover?.hoverEl?.isConnected;) {
      await new Promise((r) => { window.requestAnimationFrame(r); window.setTimeout(r, 75); });
    }
    if (seq !== this.previewSeq) return;
    const pop = this.hoverPopover, hel: HTMLElement | undefined = pop?.hoverEl;
    if (hel && tgt !== el) {
      this.keepPreviewBy(hel, target.notePath ? null : target, ev);
      hel.addEventListener("mouseleave", () => { if (!hel.dataset.held) this.leavePreview(); });
    }
    if (!hel || hel.querySelector(".domvec-pop-tools") || this.previewCid !== cid) return;
    const bar = createDiv({ cls: "domvec-pop-tools" });
    hel.prepend(bar);
    const btn = (text: string, title: string, fn: () => void) => {
      const b = bar.createSpan({ cls: "domvec-pop-tool", text }); b.title = title;
      b.onpointerdown = (e) => e.stopPropagation();
      b.onclick = (e) => { e.stopPropagation(); fn(); };
      return b;
    };
    const stored = this.storedCidOf(cid);
    if (!target.notePath) {
      btn("similar", "find chunks and notes similar to this one", () =>
        this.searchField?.similar({ cid: stored, url: String(target.url || ""), preview: String(target.name || cid) }));
      const ego = btn(this.egoTags?.has(stored) ? "ego ✓" : "ego", "tag this chunk into the ego", async () => {
        const on = !this.egoTags?.has(stored);
        if (await this.tagEgo(stored, on)) ego.setText(on ? "ego ✓" : "ego");
      });
    }
    bar.createSpan({ cls: "domvec-pop-spacer" });
    // Drag the preview by anything that is not text (2026-12-12: "can't click and drag
    // at the cursor ... even grabbing the background of the interactive fence and above
    // the title"): the bar, the spacer, the popover's margins, a fence's background.
    // Text stays selectable; links, inputs, buttons and frames keep their clicks.
    // Planted `plantPopNoDrag`: no drag, the reported defect.
    if (!this.plantPopNoDrag) hel.addEventListener("pointerdown", (e: PointerEvent) => {
      const t = e.target as HTMLElement;
      if (e.button !== 0 || !t || t.closest("a, button, input, textarea, select, iframe, webview, canvas, .domvec-pop-tool, .cm-editor, [contenteditable=true]")) return;
      if (Array.from(t.childNodes).some((n) => n.nodeType === 3 && (n.textContent || "").trim())) return;
      e.preventDefault();
      const r = hel.getBoundingClientRect(), dx = e.clientX - r.left, dy = e.clientY - r.top;
      hel.dataset.held = "1";   // put here by the reader: it follows its node no more
      hel.removeClass("domvec-by-node");
      Object.assign(hel.style, { transform: "none", left: `${r.left}px`, top: `${r.top}px`, bottom: "auto", right: "auto" });
      const move = (m: PointerEvent) => { hel.style.left = `${m.clientX - dx}px`; hel.style.top = `${m.clientY - dy}px`; };
      const up = () => { window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up); };
      window.addEventListener("pointermove", move); window.addEventListener("pointerup", up);
      this.hoverPreviewStats.dragged = (this.hoverPreviewStats.dragged || 0) + 1;
    });
    if (String(target.notePath || "").startsWith("domvec/atlas/")) {
      btn("keep", "keep this cell and its source chunks as a graph (a canvas)", () => void this.keepCellGraph(String(target.notePath)));
      // 291 c: hover shows the ONE cell note; its chunk links come only when the cell is
      // selected (a click, below). Planted `__domvecPlantPeriOnHover`: drawn on hover, as before.
      this.periFor = { hel, path: String(target.notePath) };
      if ((window as any).__domvecPlantPeriOnHover) void this.peripheralPreviews(hel, String(target.notePath));
    }
    btn("–", "minimise", () => hel.toggleClass("is-minimised", !hel.hasClass("is-minimised")));
    btn("×", "close", () => { pop.hide?.(); if (this.hoverPopover === pop) { this.hoverPopover = null; this.previewCid = ""; } });
    this.hoverPreviewStats.tools = (this.hoverPreviewStats.tools || 0) + 1;
  }
  /** A chunk's preview window, drawn and not yet on the page; null when the store holds nothing of it. */
  private async drawPreview(cid: string, url: string): Promise<HTMLElement | null> {
    const el = createDiv({ cls: "popover hover-popover domvec-pop-chunk" }), body = el.createDiv({ cls: "domvec-pop-body" });
    body.dataset.path = `domvec/chunks/${cid}.md`;
    return await this.drawChunkForms(body, cid, url, false).catch(() => "") ? el : null;
  }
  /** The newest preview asked for: an older one still being made is dropped. */
  private previewSeq = 0;
  previewPlace = { moves: 0, by: "" };
  /**
   * The note stands beside its NODE, in the graph's pane, for as long as it is open (314:
   * "poorly placed chunk previews"). It was put once, at the pointer's last place over the
   * graph: a chunk hovered in the browser opened it wherever the pointer had left the graph,
   * and a flight carried the node away from it. While the camera flies it goes along; at rest
   * the forces' wobble is smoothed away. Held still under the
   * pointer or once dragged. An ego orb or atlas cell has no graph node: by the pointer.
   * Planted `__domvecPlantPreviewAtPointer`: once, at the pointer.
   * Its edge beside the node stays put while its text and pictures come in, and it glides (330: "a lot of jagged snapping"):
   * it stood centred on the node, so a picture arriving threw it 45 to 100 px in one frame, and it went after a drifting node in
   * steps of 3 px. Planted `__domvecPlantPreviewJumps`: as it was.
   */
  private keepPreviewBy(hel: HTMLElement, target: any, ev: PointerEvent | null): void {
    const pane = this.canvasEl || this.contentEl;
    let w = 0, h = 0, px = NaN, py = NaN, X = NaN, Y = NaN, was = 0, side = 0, foot: boolean | null = null, put = "";
    const old = !!(window as any).__domvecPlantPreviewAtPointer, jumps = old || !!(window as any).__domvecPlantPreviewJumps;
    const size = new ResizeObserver(() => { w = hel.offsetWidth; h = hel.offsetHeight; px = NaN; });
    size.observe(hel);
    // The class pins it to the corner whatever Obsidian writes: it places the note again when its text
    // arrives, and pins the foot too, which stretched it.
    if (!old) hel.addClass("domvec-by-node");
    w = hel.offsetWidth; h = hel.offsetHeight;
    const id = target ? String(target.id).split("|")[0] : "", asks = this.contentEl.querySelector(".domvec-search3d.is-panel");
    const step = () => {
      if (this.closed || !hel.isConnected || this.hoverPopover?.hoverEl !== hel || hel.dataset.held) { size.disconnect(); return; }
      const r = pane.getBoundingClientRect();
      if (!r.width && !(window as any).__domvecPlantPreviewStays) { this.dropPreview(); return; }   // the graph went behind another tab
      if (!old) window.requestAnimationFrame(step);
      if (!Number.isNaN(px) && hel.matches(":hover")) return;
      const live = id && !old ? this.fastLookupNode(id) || target.base || target : null;
      const n = live && Number.isFinite(live.x) ? live : null;
      const inPane = !!ev && ev.clientX >= r.left && ev.clientX <= r.right && ev.clientY >= r.top && ev.clientY <= r.bottom;
      // Behind the camera, the flight will bring it to the middle.
      const at = n ? this.discOnScreen(r)(n) : null;
      const q = at || (n || (!inPane && !old) || !ev ? { x: r.left + r.width / 2, y: r.top + r.height / 2, rad: 6 } : { x: ev.clientX, y: ev.clientY, rad: 6 });
      if (jumps && Math.hypot(q.x - px, q.y - py) < (this.agent?.target ? 0.5 : 3)) return;
      px = q.x; py = q.y;
      const fits = r.width >= w + 8 && !old, L = fits ? r.left : 0, R = fits ? r.right : window.innerWidth;
      const T = fits ? Math.max(0, r.top) : 0, B = fits ? Math.min(r.bottom, window.innerHeight) : window.innerHeight;
      const gap = Math.min(q.rad, 120) + 18;
      // In the pane's upper half it hangs from its top edge, in the lower it stands on its foot, with room for all it can grow to (400 px).
      foot ??= q.y > (T + B) / 2;
      const H = Math.min(400, B - T - 8), clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
      const y = jumps ? Math.max(T + 4, Math.min(B - h - 4, q.y - h / 2)) : foot ? clamp(q.y + 40, T + 4 + H, B - 4) : clamp(q.y - 40, T + 4, B - 4 - H);
      // The side it opened on is kept while it fits there: at the pane's edge it changed sides at every pixel. Beside the open search
      // panel, not over it: an answer stood on the words that asked for it (330). On a flight it is chosen for the middle, where the node will be.
      const flown = !!id && [this.agent?.target, this.focusPending].some((t: any) => t && String(t.id).split("|")[0] === id), mid = flown ? (r.left + r.right) / 2 : q.x;
      const S = jumps ? null : asks?.getBoundingClientRect(), top = foot ? y - H : y;
      const free = (a: number) => a >= L + 4 && a + w <= R - 4 && !(S && S.width && a < S.right && a + w > S.left && top < S.bottom && top + H > S.top);
      const okR = free(mid + gap), okL = free(mid - gap - w);
      if (jumps || !side || (side > 0 ? !okR && okL : !okL && okR)) side = okR ? 1 : okL ? -1 : S?.width && S.left > (L + R) / 2 ? -1 : 1;
      const x = Math.max(L + 4, Math.min(R - w - 4, side > 0 ? q.x + gap : q.x - gap - w));
      const now = performance.now(), k = jumps || Number.isNaN(X) ? 1 : 1 - Math.exp((was - now) / 90), dot = jumps ? 1 : window.devicePixelRatio || 1;
      X = k === 1 ? x : X + (x - X) * k; Y = k === 1 ? y : Y + (y - Y) * k; was = now;
      const at2 = [X, Y].map((v) => `${Math.round(v * dot) / dot}px`), said = at2.join() + foot;
      if (said === put) return;
      put = said;
      // By transform: moved by left/top, the note was laid out and painted again every frame of a flight.
      if (old) Object.assign(hel.style, { left: at2[0], top: at2[1] });
      else hel.style.transform = jumps || !foot ? `translate(${at2[0]}, ${at2[1]})` : `translate(${at2[0]}, calc(${at2[1]} - 100%))`;
      this.previewPlace.moves++; this.previewPlace.by = at ? "node" : n ? "middle" : "pointer";
    };
    step();
  }
  /** The preview goes with its graph: one left by a closed view, or by a graph behind another tab, stood over the reader's note (2026-12-29). */
  private dropPreview(): void {
    this.previewSeq++;
    try { this.hoverPopover?.hide?.(); } catch { /* gone */ }
    this.hoverPopover = null; this.previewCid = "";
  }
  /** Hover-off: the preview closes after a short grace unless the pointer is on it, or on its way to it. */
  private leavePreview(): void {
    window.clearTimeout(this.previewLeaveTimer);
    const away = () => {
      const b = this.hoverPopover?.hoverEl?.getBoundingClientRect?.(), e = this.lastPointerEvent;
      return b && e ? Math.hypot(Math.max(b.left - e.clientX, 0, e.clientX - b.right), Math.max(b.top - e.clientY, 0, e.clientY - b.bottom)) : 0;
    };
    const from = away(), at = this.lastPointerEvent;
    this.previewLeaveTimer = window.setTimeout(() => {
      // A search's answer stays to be read (157): it goes for another node, another search or its ×, not for a moved pointer.
      // Planted `__domvecPlantAnswerCloses`: the pointer moving after Enter closed it.
      if (this.flightOpened && this.previewAsked === this.flightOpened.split("|")[0] && !(window as any).__domvecPlantAnswerCloses) return;
      this.previewSeq++;   // one still being made is not wanted either
      const pop = this.hoverPopover, hel: HTMLElement | undefined = pop?.hoverEl;
      if (!pop || !hel || hel.matches(":hover") || hel.hasClass("is-minimised")) return;
      if (at !== this.lastPointerEvent && away() < from - 24) { this.leavePreview(); return; }   // the pointer came nearer, not the panel
      pop.hide?.(); this.hoverPopover = null; this.previewCid = "";
      this.hoverPreviewStats.left = (this.hoverPreviewStats.left || 0) + 1;
    }, 400);
  }
  private previewLeaveTimer = 0;
  private previewAsked = "";
  /** Planted (G-174): the pointer glow runs only with remote media on, as before. */
  plantGlowNeedsMedia = false;
  plantAllPictures = false;
  detailStats = { computes: 0, last_ms: 0, size: 0, candidates: 0 };
  /** Where the pointer is in the view, -1 to 1; far outside while it is not over it. */
  private pointerNdc: [number, number] = [99, 99];
  private detailDirty = true;
  private detailAt = 0;
  private detailCam = "";

  /** Planted (item 112): the K nearest the ray, anywhere -- no bound. */
  plantUnboundedReveal = false;
  /** The cylinder's radius as a share of the cloud's size; 0 < f. */
  // ~40 px at the usual zoom. 0.12 spanned too far ("the ray projections
  // still span too far", 2026-10-12); the reader chose the tight circle with
  // the glow kept in it -- graded by distance, so a lone node under the
  // pointer glows fully (it vanished when graded by rank).
  revealShare = 0.04;
  private revealR = { at: 0, r: 0, want: 0, t: 0 };
  /** The reveal cylinder's radius, world units: `revealShare` of the cloud's
   *  extent (its p5-p95 span), re-measured at most every 2 s, and gone over to in about a second: a page that came in
   *  tripled it between two frames, and the links and pictures round the pointer came on together (334). */
  revealRadius(g: any): number {
    const now = performance.now();
    const over = () => { const q = this.revealR; q.r = q.r > 0 && !(window as any).__domvecPlantSizeCut ? q.r * (q.want / q.r) ** (1 - Math.exp(-Math.min(100, now - q.t) / 300)) : q.want; q.t = now; return q.r; };
    if (this.revealR.want > 0 && now - this.revealR.at < 2000) return over();
    const ns = g.graphData().nodes as any[];
    const step = Math.max(1, Math.floor(ns.length / 2000));
    const xs: number[] = [], ys: number[] = [], zs: number[] = [];
    for (let i = 0; i < ns.length; i += step) {
      const n = ns[i]; if (!Number.isFinite(n.x)) continue;
      xs.push(n.x); ys.push(n.y); zs.push(n.z || 0);
    }
    const span = (a: number[]) => { if (a.length < 2) return 0; a.sort((x, y) => x - y); return a[Math.floor(a.length * 0.95)] - a[Math.floor(a.length * 0.05)]; };
    const ext = Math.max(span(xs), span(ys), span(zs), 1e-6);
    this.revealR.at = now; this.revealR.want = ext * this.revealShare;
    return over();
  }

  private refreshDetail(g: any): void {
    const now = performance.now();
    const cam = g.camera();
    const p = cam.position, q = cam.quaternion;
    const camKey = `${p.x.toFixed(1)},${p.y.toFixed(1)},${p.z.toFixed(1)},${q.x.toFixed(3)},${q.y.toFixed(3)},${q.z.toFixed(3)}`;
    if (camKey !== this.detailCam) { this.detailCam = camKey; this.detailDirty = true; }
    // Once a frame at most: the ranking costs ~3.5 ms over 22k nodes, and the
    // 80 ms this used to wait was most of a hover's latency (2026-10-11).
    if (!this.detailDirty || now - this.detailAt < (this.plantSlowGlow ? 80 : 16)) return;
    this.detailDirty = false;
    this.detailAt = now;
    const t0 = now;
    cam.updateMatrixWorld();
    const dir = new THREE.Vector3(this.pointerNdc[0], this.pointerNdc[1], 0.5).unproject(cam).sub(p).normalize();
    const ox = p.x, oy = p.y, oz = p.z, dx = dir.x, dy = dir.y, dz = dir.z;
    const K = DETAIL_PICTURES;
    const best: any[] = [], dist: number[] = [];
    // The glow's own ranking, over EVERY node, by the same nearness (2026-10-11:
    // "nodes glow the same way as image billboards are revealed for their
    // hovered nodes within a certain region of the mouse on the camera normal").
    const gBest: any[] = [], gDist: number[] = [], gN: number[] = [];
    let gWorst = -1;
    // And every node whose drawn disc covers the ray, however far its centre:
    // a big node under the pointer must stay pickable (the raycast gate).
    const covers = new Set<any>();
    const rs = g.nodeRelSize();
    let worst = -1, candidates = 0;
    // The region is a CYLINDER about the ray (item 112, 2026-10-11: "the mouse
    // was in the top right corner of the screen ... the images from a far-away
    // url would still reveal"): a node further than `revealRadius` from the
    // ray -- in world units, the normal's own length -- is outside it, however
    // few are inside. The K nearest took whatever was nearest, anywhere.
    // The idle drift turns the world under a pointer that points at nothing new: what is lit stays so until it is twice as far away,
    // and nothing is added. Ranked again in every frame, 12 pictures a second came and went (336). What is lit also keeps its place
    // before one that is only a little nearer. Planted `__domvecPlantDriftRanks`.
    const ranks = !!(window as any).__domvecPlantDriftRanks, still = !ranks && this.driftStats.active && this.glowNear.size > 0;
    const R = this.revealRadius(g), R2 = R * R * (still ? 4 : 1);
    // **Over the batch's typed arrays, not the node objects** (2026-10-30,
    // item 44). Read off 60k megamorphic node objects every frame of the idle
    // turn, each coordinate came back a boxed double: 34.7 MB allocated in 12
    // idle frames (a heap sampling profile), ~3 MB a frame -- the garbage the
    // collector then paused for. The batch already holds every DRAWN node's
    // position and drawn half-size in slot order; a node object is touched
    // only once it is inside the cylinder or covers the ray. Planted
    // `plantDetailFromNodes`: the per-node walk, as before.
    const zs = this.zoomScale;
    const scan = this.batch && !this.plantDetailFromNodes && !this.plantStaleProxies ? this.batch.scanSource() : null;
    const visit = (n: any, x: number, y: number, z: number, hrIn: number): void => {
      const vx = x - ox, vy = y - oy, vz = z - oz;
      const t = vx * dx + vy * dy + vz * dz;
      if (t <= 0) return;                           // behind the camera
      // The normal to the ray, per unit of depth along it: nearness to the
      // mouse ON SCREEN. The raw normal let nodes far down the ray -- specks --
      // take every slot from the ones under the cursor.
      const n2 = vx * vx + vy * vy + vz * vz - t * t;
      // The node's DRAWN radius (its proxy's): sized by `val` this was up to
      // 19 world units for a page node drawn at chunk size, so the ray
      // "covered" nodes far from the pointer near the camera (2026-10-12).
      const hr = hrIn >= 0 ? hrIn : this.plantStaleProxies ? Math.cbrt(Math.max(n.val ?? 1, 1e-9)) * rs * 1.75 * 1.4142
        : (n.__threeObj && n.__threeObj.__proxy ? n.__threeObj.scale.x : Math.cbrt(Math.max(n.val ?? 1, 1e-9)) * rs);
      if (n2 < hr * hr) covers.add(n);
      if (!this.plantUnboundedReveal && n2 > R2) return;
      const lit = this.glowNear.has(n);
      if (still && !lit) return;
      rank(n, n2, n2 / (t * t) * (lit && !ranks ? 0.6 : 1));
    };
    const rank = (n: any, n2: number, d2: number): void => {
      if (gBest.length < K) {
        gBest.push(n); gDist.push(d2); gN.push(n2);
        if (gBest.length === K) { gWorst = 0; for (let i = 1; i < K; i++) if (gDist[i] > gDist[gWorst]) gWorst = i; }
      } else if (d2 < gDist[gWorst]) {
        gBest[gWorst] = n; gDist[gWorst] = d2; gN[gWorst] = n2;
        gWorst = 0; for (let i = 1; i < K; i++) if (gDist[i] > gDist[gWorst]) gWorst = i;
      }
      if (!n.image?.src || n.level === "page" || n.level === "path") return;
      candidates++;
      if (n === this.presented && !ranks) d2 *= 0.6;
      if (best.length < K) {
        best.push(n); dist.push(d2);
        if (best.length === K) { worst = 0; for (let i = 1; i < K; i++) if (dist[i] > dist[worst]) worst = i; }
      } else if (d2 < dist[worst]) {
        best[worst] = n; dist[worst] = d2;
        worst = 0; for (let i = 1; i < K; i++) if (dist[i] > dist[worst]) worst = i;
      }
    };
    if (scan) {
      for (const m of scan) {
        const off = m.off, size = m.size, slots = m.slots;
        for (let i = 0; i < m.count; i++) {
          const o = i * 3;
          const vx = off[o] - ox, vy = off[o + 1] - oy, vz = off[o + 2] - oz;
          const t = vx * dx + vy * dy + vz * dz;
          if (t <= 0) continue;
          const n2 = vx * vx + vy * vy + vz * vz - t * t;
          const hr = size[i] * zs;
          // Only what is near the ray reaches a node object.
          if (n2 >= hr * hr && (!this.plantUnboundedReveal && n2 > R2)) continue;
          const n = slots[i];
          if (n) visit(n, off[o], off[o + 1], off[o + 2], hr);
        }
      }
    } else {
      for (const n of g.graphData().nodes) {
        if (!Number.isFinite(n.x)) continue;
        visit(n, n.x, n.y, n.z || 0, -1);
      }
    }
    const pictures = new Set(best);
    // **What stands in front of the presented picture is darkened** (2026-10-17:
    // "we should also darken nodes in front of the hovered node images (if
    // they are present ...)"). The picture nearest the ray is the one being
    // presented; every other node in the cylinder nearer the camera than it
    // is dimmed, its glow with it. Planted: `plantNoFrontDim`.
    const wasDim = this.dimFront, stays = still && pictures.has(this.presented);
    if (!stays) this.dimFront = new Set<any>();
    // The picture being PRESENTED -- the one nearest the ray -- is what the
    // reader points at; it alone is floored to a readable size (G-208), the
    // rest of the reveal keeps its room (G-21).
    if (!stays) { let k = -1; for (let i = 0; i < best.length; i++) if (k < 0 || dist[i] < dist[k]) k = i; this.presented = k >= 0 ? best[k] : null; }
    if (best.length && !this.plantNoFrontDim && !stays) {
      let k = 0;
      for (let i = 1; i < best.length; i++) if (dist[i] < dist[k]) k = i;
      const P = best[k];
      const tP = (P.x - ox) * dx + (P.y - oy) * dy + ((P.z || 0) - oz) * dz;
      // **The aimed-at node is never dimmed, and only what COVERS the picture
      // is** (2026-10-29: "hovering over nodes without images simply
      // disappear them instead of their default views. So the hover radius
      // should be connected to the image renderings"). The dim reached every
      // picture-less node in the hover cylinder nearer than ANY picture behind
      // it -- so the orb under the pointer, in front of a picture far behind,
      // vanished. Now: the node nearest the ray is the focus; a picture-less
      // focus in front of the picture means the reader is aiming at IT, and
      // nothing dims. Otherwise a node in front dims only within the
      // picture's own drawn radius about the ray. Planted `plantDimByRay`.
      // The focus is what the pointer is ON: the front-most node whose drawn
      // disc covers the ray, as picking resolves it; failing that, the node
      // nearest the ray.
      const tOf = (n: any) => (n.x - ox) * dx + (n.y - oy) * dy + ((n.z || 0) - oz) * dz;
      let F: any = null;
      for (const n of covers) { const tn = tOf(n); if (tn > 0 && (!F || tn < tOf(F))) F = n; }
      if (!F) {
        let f = 0;
        for (let i = 1; i < gBest.length; i++) if (gDist[i] < gDist[f]) f = i;
        F = gBest[f];
      }
      const tF = F ? tOf(F) : Infinity;
      const aimingInFront = !!F && !pictures.has(F) && tF > 0 && tF < tP;
      const rP = P.__threeObj && P.__threeObj.__proxy ? P.__threeObj.scale.x : Math.cbrt(Math.max(P.val ?? 1, 1e-9)) * rs;
      if (this.plantDimByRay || !aimingInFront) {
        for (const n of [...gBest, ...covers]) {
          if (pictures.has(n)) continue;
          if (!this.plantDimByRay && n === F) continue;
          const vx = n.x - ox, vy = n.y - oy, vz = (n.z || 0) - oz;
          const t = vx * dx + vy * dy + vz * dz;
          if (!(t > 0 && t < tP)) continue;
          if (!this.plantDimByRay && vx * vx + vy * vy + vz * vz - t * t > rP * rP) continue;
          this.dimFront.add(n);
        }
      }
      this.dimStats.focus_in_front = aimingInFront ? (this.dimStats.focus_in_front || 0) + 1 : (this.dimStats.focus_in_front || 0);
      this.dimStats.dimmed = this.dimFront.size;
    }
    const picturesChanged = pictures.size !== this.detail.size || [...pictures].some((n) => !this.detail.has(n));
    this.lastRevealed = this.detail;
    this.detail = pictures;
    // Graded: 1 for the node nearest the pointer, falling to 0.25 at the edge
    // of the region.
    const near = gDist.length ? Math.sqrt(Math.min(...gDist)) : 0, far = gDist.length ? Math.sqrt(Math.max(...gDist)) : 0;
    const span = Math.max(1e-9, far - near);
    const was = this.glowNear;
    this.pickNear = covers;
    // One number per candidate, compared per proxy: a Set lookup per proxy per
    // raycast was itself 7% of the CPU at 22k nodes.
    const stamp = ++this.pickStamp;
    for (const n of gBest) n.__pk = stamp;
    for (const n of covers) n.__pk = stamp;
    // Graded by the distance to the ray against the cylinder's radius: 1 on
    // the ray, 0.25 at the cylinder's wall -- so a lone node near the pointer
    // glows as brightly as one in a crowd (item 112). Planted (unbounded): by
    // rank among the K, as before.
    this.glowNear = new Map(gBest.map((n, i) => [n, this.plantUnboundedReveal
      ? 1 - 0.75 * (Math.sqrt(gDist[i]) - near) / span
      : 1 - 0.75 * Math.min(1, Math.sqrt(Math.max(0, gN[i])) / Math.max(R, 1e-9))]));
    // Only the nodes whose glow changed are rewritten, in place; a change of
    // which pictures are revealed changes what is drawn, and takes a full sync.
    if (this.plantSlowGlow || !this.batch) this.batchDirty = true;
    else {
      // The revealed pictures that changed move between meshes in place too.
      const changed = new Set<any>([...was.keys(), ...this.glowNear.keys(), ...wasDim, ...this.dimFront]);
      if (picturesChanged) for (const n of pictures) changed.add(n);
      for (const n of this.lastRevealed) if (!pictures.has(n)) changed.add(n);
      const rs = g.nodeRelSize(), media = this.drawnMedia;
      if (this.batch.patch(changed, (n) => this.lookOf(n, rs, media)) > 0) this.batchDirty = true;
      else if (changed.size) this.batch.drawLinkStrength();
    }
    // The pointer move this frame answers, to the moment its glow is written:
    // the hover latency the reader sees, minus the frame that draws it.
    if (this.pointerAt) {
      this.glowLatency.push(Math.round((performance.now() - this.pointerAt) * 10) / 10);
      if (this.glowLatency.length > 300) this.glowLatency.shift();
      this.pointerAt = 0;
    }
    this.detailStats = { computes: this.detailStats.computes + 1, last_ms: Math.round((performance.now() - t0) * 100) / 100,
                         size: best.length, candidates };
  }

  private startBatch(graph: any, media: boolean): void {
    this.stopBatch();
    // On the pane, not the canvas: the panel and caption layers sit above the
    // canvas and took the canvas's pointer moves.
    const el: HTMLElement = graph.renderer().domElement;
    const host: HTMLElement = this.canvasEl || this.contentEl;
    host.addEventListener("pointermove", (e: PointerEvent) => {
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height) return;
      this.pointerNdc = [((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1];
      this.lastPointerEvent = e;
      this.detailDirty = true;
      if (!this.pointerAt) this.pointerAt = e.timeStamp || performance.now();
      // Not a full re-sync per pointer move: the glow pass patches what changed
      // and asks for a sync only when the revealed pictures change.
      if (this.plantSlowGlow) this.batchDirty = true;
      this.hover3d(e);
    }, { passive: true });
    host.addEventListener("pointerleave", () => this.hover3dLeave(), { passive: true });
    this.batch = new SceneBatch(graph.scene(), graph.renderer(), (src) => this.decoded(src));
    if (this.lastGlow) this.batch.haloCrowd = this.lastGlow;     // the sky is as bright as it was before it was drawn anew
    this.unitLayer = new UnitPointLayer(graph.scene());   // 259: atlas token / patch points
    // 260: the activation atlas as patches; a patch shows its nearest chunks as previews.
    // Planted `__domvecPlantNoAtlas`: no atlas layer.
    if (!ATLAS_PARKED && !(window as any).__domvecPlantNoAtlas) {
      this.atlasLayer = new AtlasLayer(graph.scene(), { sidecarBase: (this.sidecar as any).base() });
      this.tileAtlas = new TileAtlas(graph.scene());
      this.tileAtlas.onChunk = (d) => this.chunkDiff(d);
      // the page's words, without its link targets: [words](address) reads as the words
      this.tileAtlas.textOf = async (cid) => ((await this.sidecar.chunk(cid) as any)?.lines || []).map((l: any) => l.text || "").join(" ").replace(/]\([^)]*\)/g, " ").replace(/\S*:\/\/\S+/g, " ").replace(/[\[\]()#*_`]+/g, " ");
      this.tileAtlas.noteOpen = () => !!this.hover3dId || Array.from(document.querySelectorAll<HTMLElement>(".hover-popover")).some((x) => x.offsetWidth > 0);
      void this.tileAtlas.load(ATLAS_RADIUS).then(async () => { await this.tileAtlas?.loadFeatures(); this.setAtlasOn(this.atlasOn); this.tileAtlas?.stream(ATLAS_RADIUS); });  // 289 c: diffs, not reloads
      { const sc: any = graph.scene(), prev = sc.onBeforeRender;   // three calls it every render
        sc.onBeforeRender = (...a: any[]) => { prev?.apply(sc, a); if (this.atlasOn) { this.hideUnderAtlas(); this.placeChunksInAtlas(); this.atlasLayer?.updateLod(graph.camera()); this.tileAtlas?.updateLod(graph.camera(), ATLAS_RADIUS); this.tileAtlas?.cullFeatures(graph.camera(), el); this.tileAtlas?.renderWords(graph.camera(), el); this.holdAtlas(); } else this.tileAtlas?.clearLabels(); }; }
      // Only when it is the view shown (314): the graph starts on umap, and this held the sidecar 2 to 4 s at
      // every start and view switch. `setAtlasOn` loads it when it is first shown.
      if (this.atlasOn || (window as any).__domvecPlantAtlasAlways) void this.loadAtlas().then(() => this.setAtlasOn(this.atlasOn));
      // 291 c: selecting the hovered cell (a click with no drag) opens its chunk links around the preview.
      let downAt: [number, number] | null = null;
      host.addEventListener("pointerdown", (e: PointerEvent) => { downAt = [e.clientX, e.clientY]; });
      host.addEventListener("pointerup", (e: PointerEvent) => {
        const moved = downAt ? Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]) : 99; downAt = null;
        if (!this.atlasOn || moved > 4 || !this.atlasHover) return;
        this.selectAtlasCell();
      });
      host.addEventListener("pointermove", (e: PointerEvent) => {
        if (!this.atlasLayer || !this.atlasOn) return;
        this.tileAtlas?.point({ x: e.clientX, y: e.clientY }, graph.camera(), el);
        if (this.tileAtlas?.stats.tiles) {
          const t = this.tileAtlas.pick(e.clientX, e.clientY, graph.camera(), el), key = t ? t.tile : "";
          if (key !== this.atlasHover) { this.atlasHover = key; if (t) { this.tileAtlas.play(t); window.clearTimeout(this.previewLeaveTimer); this.atlasPreviewSoon(t, key); }  /* 285 h: the sample's own web chunk */ else this.leavePreview(); }
          return;
        }
        const p = this.atlasLayer.pointAt(e.clientX, e.clientY, graph.camera(), el);
        if (p) { if (p.cid !== this.atlasHover) { this.atlasHover = p.cid; if ((window as any).__domvecPlantPadUnderAtlas) this.atlasLayer.sound(p);  /* no synthesized tone under the atlas (285) */ window.clearTimeout(this.previewLeaveTimer); void this.previewNode({ id: p.cid, url: "", text: p.preview || p.text || "" }); } }
        else if (this.atlasHover) { this.atlasHover = ""; this.leavePreview(); }
      }, { passive: true });
    }
    this.batch.glowOf = (n: any) => (n && n.hovered ? 1 : (this.glowNear.get(n) || 0));
    this.frameGaps = [];
    this.callsPerFrame = [];
    this.lastFrameAt = 0;
    const info = graph.renderer().info;
    // Counted across the whole frame, however many passes it takes.
    info.autoReset = false;
    info.reset();
    this.lastFrameNo = info.render.frame;
    this.renderMs = [];
    const renderer: any = graph.renderer();
    if (!renderer.__domvecTimed) {
      const draw = renderer.render.bind(renderer);
      renderer.__domvecDraw = draw;
      renderer.render = (scene: any, camera: any) => {
        const t = performance.now();
        draw(scene, camera);
        this.renderMs.push(performance.now() - t);
        if (this.renderMs.length > 600) this.renderMs.splice(0, 100);
      };
      renderer.__domvecTimed = true;
    }
    // Every graphData swap and reheat on the recorder's clock.
    const gd = graph.graphData.bind(graph), reheat = graph.d3ReheatSimulation?.bind(graph);
    graph.graphData = (...a: any[]) => {
      if (a.length) { this.motion.event("graphData", { nodes: a[0]?.nodes?.length, links: a[0]?.links?.length }); this.batchDirty = true; }
      if (a.length && !this.plantSlowRemove) this.detachLeaving(gd().nodes, a[0]?.nodes || []);
      return gd(...a);
    };
    for (const k of ["nodeVal", "nodeColor"]) {
      const f = graph[k].bind(graph);
      graph[k] = (...a: any[]) => { if (a.length) this.batchDirty = true; return f(...a); };
    }
    // A picture landing in the atlas re-draws the nodes that show it, in
    // place, once a frame -- not a full sync of every node per picture
    // (2026-10-30, item 44: 57.8 ms at 59,941 nodes, once per picture while
    // 67k pictured chunks streamed). Planted `plantSyncPerPicture`: as before.
    this.batch.onPlaced = (src: string) => { if (this.plantSyncPerPicture) this.batchDirty = true; else this.placedSrcs.add(src); };
    // The scene and the graph's root group never move, but each recomposed
    // its matrix every frame -- and three.js then re-multiplies every child's
    // world matrix: 23k proxies, 2.8 s of every 6 s in chunk view (2026-10-11).
    // Composed once and left; the proxies compose theirs when they move.
    // Planted with the proxies' (`plantProxyAutoMatrix`).
    // Checked every frame, not once: the library adds its root group to the
    // scene on a later tick than this, and a one-time pass missed it.
    const freezeStatic = () => {
      if (this.plantProxyAutoMatrix) return;
      const freeze = (o: any) => { if (o && o.matrixAutoUpdate) { o.updateMatrix(); o.matrixAutoUpdate = false; o.updateMatrixWorld(true); this.frozenAncestors++; } };
      const sc: any = graph.scene();
      freeze(sc);
      for (const c of sc.children || []) if (!c.isCamera && !c.isLight && (c.isGroup || c.type === "Object3D")) freeze(c);
    };
    if (reheat) graph.d3ReheatSimulation = (...a: any[]) => { this.motion.event("reheat"); return reheat(...a); };
    const V3 = new THREE.Vector3();
    const tick = (t: number) => {
      this.batchRaf = requestAnimationFrame(tick);
      // **A view from an earlier load of the plugin stops itself.** One that
      // was never closed kept its graph and this loop after reloads: a chunk
      // view of 96k nodes from a load hours old synced every node every 2 s,
      // 230-300 ms each time, in the window the reader's page and the new
      // load share -- and every hover from the page waited behind it
      // (2026-10-24, D-40: the crossing p95 228-460 ms). Planted
      // `__domvecPlantOrphanLoop`: the loop runs on.
      // Counted per frame when planted, so the probe sees the loop it let run
      // (a script id cannot tell two loads of one build apart: V8 reuses it).
      if (this.loadGen !== ((window as any).__domvecLoadGen || 0) && (window as any).__domvecPlantOrphanLoop) {
        (window as any).__domvecOldGenFrames = ((window as any).__domvecOldGenFrames || 0) + 1;
      } else if (this.loadGen !== ((window as any).__domvecLoadGen || 0)) {
        (window as any).__domvecOrphanStops = ((window as any).__domvecOrphanStops || 0) + 1;
        this.stopBatch();
        this.closed = true;
        this.dropPreview();
        try { this.graph?._destructor?.(); } catch { /* already gone */ }
        this.graph = null;
        return;
      }
      const g: any = this.graph;
      if (!g || !this.batch) return;
      // 2026-12-05 ("Empty embedding projector might be a bug?"): the camera
      // and its target were found at x = 1.7e11 with every node within 7e3,
      // an empty view under a full node count. Whatever threw it there, a
      // camera that far outside the world is never the reader's choice:
      // reframe, and count it so the source can be traced.
      // Planted `__domvecPlantLostCamera`: no rescue.
      if (!(window as any).__domvecPlantLostCamera) {
        const cp = g.camera?.()?.position, ct = g.controls?.()?.target;
        const far = (v: any) => !!v && (!Number.isFinite(v.x + v.y + v.z) || Math.max(Math.abs(v.x), Math.abs(v.y), Math.abs(v.z)) > 1e6);
        if ((far(cp) || far(ct)) && this.reframe) {
          (this.cameraRescues as any).hist = [...((this.cameraRescues as any).hist || []).slice(-5), [Math.round(performance.now()), cp ? Math.round(cp.x) : null, ct ? Math.round(ct.x) : null, (this as any).agent?.mode ?? null]];
          this.cameraRescues = { ...(this.cameraRescues as any), n: this.cameraRescues.n + 1, last: { at: Date.now(), cam: cp ? [cp.x, cp.y, cp.z] : null, target: ct ? [ct.x, ct.y, ct.z] : null, craftR: (this.craft as any)?.heldR ?? null, craftAnchor: (this.craft as any)?.stats?.anchor ?? null, worldR: (() => { try { return this.shellOf(g.graphData().nodes).r; } catch { return null; } })(), mode: (this as any).agent?.mode ?? null, focus: this.focusNode ? String(this.focusNode.id) : null } };
          // SNAPPED inside the world first, then framed: the reframe's flight
          // is animated, and a camera still far on the next frame was rescued
          // again -- 111 rescues in one second, the camera flickering.
          try {
            const sh = this.shellOf(g.graphData().nodes);
            const d = 3 * Math.max(sh.r || 0, 50);
            ct?.set(sh.cx, sh.cy, sh.cz); cp?.set(sh.cx, sh.cy, sh.cz + d); g.controls?.()?.update?.();
          } catch { /* the reframe below still runs */ }
          this.reframe();
        }
      }
      this.holdWorld(g);
      this.stepGlides();
      if (goOn()) this.posDirty = true;
      // A mapped newcomer appears AT its scaled place, every frame and in both
      // views -- a cool simulation does not tick, and the chunk view runs none.
      if (this.scaledMode) this.mapNewcomers(g.graphData().nodes as any[]);
      {
        // Real time, capped at half a second: an unfocused window draws a few
        // frames a second, and a 0.1 s cap ran the flight 10x slow there.
        const gap = this.agentAt ? Math.min(0.5, (t - this.agentAt) / 1000) : 0, dt = Math.min(gap, 2 * this.agentGap + 0.017);
        this.agentAt = t; this.agentGap = gap;
        if (dt > 0) this.agent.tick(dt);
        this.drawPlan(g);
        // G-205: the retrieval artifact's handle in the world.
        if (!this.browseCentroid.orbAt) this.browseCentroid.orbAt = (u: string) => this.egoOrbWorld(u);
      if (this.egoPairCache.length && !(window as any).__domvecPlantEgoLinksPolled) this.placeEgoLinks();
      this.browseCentroid.frame(g);
        // The craft: the ego computation graph as one unit (items 67-69).
        this.craftFrame();
        // Batch 95: orbs held to a screen size whatever the camera's distance.
        try { (this.craft as any)?.capOrbs?.(g.camera(), g.renderer().domElement.clientHeight); } catch { /* no craft yet */ }
        // No long links (137/138): 10% of the cloud's radius, refreshed twice a second.
        if (this.batch && t - this.linkCapAt > 500) {
          this.linkCapAt = t;
          const sh = this.shellOf(g.graphData().nodes);
          // The cap moves slowly (a fifth of the way each refresh), so a
          // breathing cloud does not sweep links across it.
          // OVERRULED 2026-12-05 (verbatim 249, on 137/138): "full trie. as
          // in all links are things we see, with the color interpolation and
          // everything". The cap hid 111 of 119 trie edges and strobed the
          // rest at its edge; every link is drawn, at every length.
          // Planted `__domvecPlantLinkCap`: the 10%-of-radius cap, as before.
          const capped = !!(window as any).__domvecPlantLinkCap && !this.plantLongLinks;
          const want = !capped || !(sh.r > 0) ? Infinity : Math.max(4, sh.r * this.linkCapShare);
          const was = this.batch.maxLinkLen;
          this.batch.maxLinkLen = !Number.isFinite(was) || !Number.isFinite(want) ? want : was + (want - was) * 0.2;
        }
        this.applyZoomFloor(g);
        // The halo rides the camera's cone (G-284).
        if (this.halo) this.placeHalo();
      }
      freezeStatic();
      if (this.motion.recording) {
        const cam = g.camera(), el = g.renderer().domElement;
        const W = el.clientWidth || 1, H = el.clientHeight || 1;
        this.motion.box = { w: W, h: H };
        cam.updateMatrixWorld();
        const tanHalf = Math.tan(((cam.fov || 50) * Math.PI) / 360);
        const rs0 = g.nodeRelSize();
        const cp = cam.position, cq = cam.quaternion;
        this.motion.camera([cp.x, cp.y, cp.z, cq.x, cq.y, cq.z, cq.w]);
        this.motion.linksNow = () => g.graphData().links;
        this.motion.frame(g.graphData().nodes,
          (x, y, z) => {
            V3.set(x, y, z).applyMatrix4(cam.matrixWorldInverse);
            const depth = -V3.z;
            V3.set(x, y, z).project(cam);
            return [(V3.x + 1) / 2 * W, (1 - V3.y) / 2 * H, depth];
          },
          (n) => this.lookOf(n, rs0, media).half,
          (depth) => (H / 2) / (depth * tanHalf));
      }
      if (this.lastFrameAt) {
        this.frameGaps.push(t - this.lastFrameAt);
        if (this.frameGaps.length > 600) this.frameGaps.splice(0, 100);
        this.adaptPixelRatio(g, t);
      }
      this.lastFrameAt = t;
      const frames = info.render.frame - this.lastFrameNo;
      if (frames > 0) {
        this.callsPerFrame.push(info.render.calls / frames);
        if (this.callsPerFrame.length > 600) this.callsPerFrame.splice(0, 100);
        this.lastFrameNo = info.render.frame;
        info.reset();
      }
      this.batch.setVisible(!this.plantPerNode);
      if (this.plantPerNode) return;
      // 2026-12-13 'significant lag': under the atlas the UMAP graph is hidden, yet its batch
      // re-read every look per frame (rebuildUnits/lookOf/projectedPage were most of the frame).
      // Paused while the atlas covers it; one full sync when it is shown again.
      if (this.atlasOn && !(window as any).__domvecPlantGraphUnderAtlas) { this.batchDirty = true; return; }
      this.idleDrift(g, t);
      this.carryTick(g);
      this.sizeTick(g);
      this.zoomTick(g);
      // The pointer's glow (item 112) is not a picture: it runs with remote media
      // OFF too, where no picture is drawn anyway (lookOf gets media=false). Gated
      // on media, the glow never ran for a reader with media off -- G-174 run 72:
      // 0 latencies, detail computes stuck at 2. Planted `plantGlowNeedsMedia`.
      if ((media || !this.plantGlowNeedsMedia) && !this.plantAllPictures) this.refreshDetail(g);
      if (this.batch.lits.size) {
        const rs = g.nodeRelSize();
        if (this.batch.patch([...this.batch.lits], (n) => this.lookOf(n, rs, media)) > 0) this.batchDirty = true;
        this.batch.drawLinkStrength();
      }
      // Only when something drawn has changed (2026-10-11, measured in chunk
      // view: 4.7 s of every 5 s of script at 22.8k nodes, with nothing on
      // screen moving -- the batch rewrote and re-uploaded every node every
      // frame). Changes mark it dirty: the engine ticking, a glide, a new node
      // set, sizes or colours re-read, a hover, a picture landing, a panel.
      // And every 250 ms regardless, so a change nothing marked is drawn a
      // quarter-second late rather than never. Planted: every frame.
      const now = performance.now();
      // The safety net for a change nothing marked: every 250 ms on a small
      // graph, every 2 s on a large one -- a full sync of 22k nodes is ~25 ms,
      // and four a second were a tenth of every second (2026-10-11).
      const big = g.graphData().nodes.length > 5000;
      const net = big && !this.plantSyncEveryFrame ? 2000 : 250;
      // On a large graph the net ROLLS (2026-10-30, item 44): each frame
      // re-reads the looks of a slice sized so a whole pass still takes `net`,
      // patched in place -- a full sync there was 57.8 ms every 2 s at 60k
      // nodes, a hitch the reader sees as a stutter. A slot the patch cannot
      // settle falls back to the full sync. Planted `plantNetFullSync`.
      const rolling = big && !this.plantNetFullSync && !!this.batchSyncedAt;
      const glideForcesSync = !!(window as any).__domvecPlantDigestFlicker && this.glides.size > 0;
      if (!this.plantSyncEveryFrame && !this.batchDirty && !glideForcesSync && (rolling || now - this.batchSyncedAt < net)) {
        if (rolling) {
          const ns = g.graphData().nodes;
          const dtf = this.netAt ? Math.min(500, now - this.netAt) : 16;
          this.netAt = now;
          // A whole pass every `rollMs` (6 s), not every 2: the net is for a
          // change nothing marked, and a pass a 2 s was a full sync's garbage
          // every 2 s (2026-10-30 heap profile).
          const take = Math.min(ns.length, Math.ceil(ns.length * dtf / (this.plantNetFullSync ? net : this.rollMs)));
          if (this.netCursor >= ns.length) this.netCursor = 0;
          const slice = ns.slice(this.netCursor, this.netCursor + take);
          this.netCursor += take;
          const rs = g.nodeRelSize();
          if (slice.length && this.batch.patch(slice, (n) => this.lookOf(n, rs, media)) > 0) { this.batchDirty = true; return; }
          this.batchStats.rolled = (this.batchStats.rolled || 0) + slice.length;
        }
        if (this.placedSrcs.size) {
          const srcs = this.placedSrcs; this.placedSrcs = new Set();
          const hit = g.graphData().nodes.filter((n: any) => n.image && srcs.has(n.image.src));
          const rs = g.nodeRelSize();
          if (hit.length && this.batch.patch(hit, (n) => this.lookOf(n, rs, media)) > 0) { this.batchDirty = true; return; }
          this.batchStats.pictures = (this.batchStats.pictures || 0) + hit.length;
        }
        if (this.posDirty) {
          this.posDirty = false;
          if (!this.batch.positions(g.graphData().nodes)) { this.batchDirty = true; return; }
          this.batchStats.moved = (this.batchStats.moved || 0) + 1;
        }
        if (this.unitLayer && (!big || now - this.unitsAt >= 120)) {
          const cam: any = g.camera(); const key = cam ? cam.position.x.toFixed(1) + "," + cam.position.y.toFixed(1) + "," + cam.position.z.toFixed(1) + "," + cam.quaternion.w.toFixed(4) : "";
          if (cam && (key !== this.unitsKey || this.unitLayer.dirty)) { this.unitsKey = key; this.unitsAt = now; this.rebuildUnits(cam); }
        }
        this.batchStats.skipped++;
        return;
      }
      this.posDirty = false;
      this.placedSrcs.clear();
      this.batchDirty = false;
      this.batchSyncedAt = now;
      this.batchStats.synced++; this.unitsKey = "";
      const d = g.graphData();
      const rs = g.nodeRelSize();
      if (this.searchState) { this.resolveSearch(); this.updateSearchLights(); }
      this.batch.sync(d.nodes, d.links.concat(this.drawableCodeEdges(d.nodes), this.drawableKgEdges(d.nodes), this.drawableSignalEdges(d.nodes)), (n) => this.lookOf(n, rs, media), this.searchLineAlpha());
      if (!this.plantStaleProxies) this.fitProxies(d.nodes, rs, media);
    };
    this.batchRaf = requestAnimationFrame(tick);
  }

  private inspectRT: any = null;
  private inspectCanvas: HTMLCanvasElement | null = null;

  /**
   * A second camera on ONE page, rendered off-screen: what the reader would
   * see zoomed onto it, without moving the reader's camera (2026-09-29: the
   * glitches live at the page's scale, and at the default zoom an open page's
   * 1,109 chunks are a 9-pixel dot). Same scene, same batch, the reader's
   * viewing direction; framed on the page's nodes. Returns a PNG data URL.
   */
  inspect(url = "", size = 480, pad = 1.25): any {
    const g: any = this.graph;
    if (!g) return { error: "no graph" };
    const d = g.graphData();
    const u = url || (this.browsingUrl ? this.browsingUrl() : "");
    const members = d.nodes.filter((n: any) => n.url === u && Number.isFinite(n.x));
    if (!members.length) return { error: "nothing drawn for " + u };
    const c = [0, 0, 0];
    for (const n of members) { c[0] += n.x; c[1] += n.y; c[2] += n.z || 0; }
    c[0] /= members.length; c[1] /= members.length; c[2] /= members.length;
    const dist = members.map((n: any) => Math.hypot(n.x - c[0], n.y - c[1], (n.z || 0) - c[2])).sort((a: number, b: number) => a - b);
    const r = Math.max(1, dist[Math.floor(0.95 * (dist.length - 1))]);
    const main = g.camera();
    const back0 = pad * r / Math.tan((20 * Math.PI) / 180);
    // The near plane just in front of the page: a node between this camera
    // and the page (another page's, say) otherwise fills the frame -- the
    // first inspection film was dominated by exactly that.
    const cam = new THREE.PerspectiveCamera(40, 1, Math.max(r / 200, back0 - 1.3 * r), back0 + 1.3 * r);
    cam.quaternion.copy(main.quaternion);
    const back = new THREE.Vector3(0, 0, 1).applyQuaternion(main.quaternion).multiplyScalar(back0);
    cam.position.set(c[0], c[1], c[2]).add(back);
    cam.updateMatrixWorld();
    const renderer: any = g.renderer();
    if (!this.inspectRT || this.inspectRT.width !== size) {
      this.inspectRT?.dispose();
      this.inspectRT = new THREE.WebGLRenderTarget(size, size);
      this.inspectRT.texture.colorSpace = THREE.SRGBColorSpace;
    }
    const prevTarget = renderer.getRenderTarget();
    const prevColor = new THREE.Color(); renderer.getClearColor(prevColor);
    const prevAlpha = renderer.getClearAlpha();
    renderer.setRenderTarget(this.inspectRT);
    renderer.setClearColor(this.plantGreyBackground ? 0x1e1e1e : 0x000000, 1);   // as the pane draws it
    renderer.clear();
    (renderer.__domvecDraw || renderer.render.bind(renderer))(g.scene(), cam);
    const px = new Uint8Array(size * size * 4);
    renderer.readRenderTargetPixels(this.inspectRT, 0, 0, size, size, px);
    renderer.setRenderTarget(prevTarget);
    renderer.setClearColor(prevColor, prevAlpha);
    if (!this.inspectCanvas) this.inspectCanvas = document.createElement("canvas");
    const cv = this.inspectCanvas;
    cv.width = size; cv.height = size;
    const ctx = cv.getContext("2d")!;
    const img = ctx.createImageData(size, size);
    for (let y = 0; y < size; y++) img.data.set(px.subarray((size - 1 - y) * size * 4, (size - y) * size * 4), y * size * 4);
    ctx.putImageData(img, 0, 0);
    // Where each node of the page lands in THIS image, for annotation.
    const at = (n: any) => { const v = new THREE.Vector3(n.x, n.y, n.z || 0).project(cam); return [Math.round((v.x + 1) / 2 * size), Math.round((1 - v.y) / 2 * size)]; };
    return { png: cv.toDataURL("image/png"), url: u, nodes: members.length, radius: Math.round(r * 100) / 100,
             center: c.map((v) => Math.round(v * 100) / 100), at_ms: Math.round(performance.now()),
             streaming: members.filter((n: any) => n.force).length,
             points: members.slice(0, 1500).map((n: any) => [String(n.id).slice(0, 24), n.force ? 1 : 0, ...at(n)]) };
  }

  /** One sync now, outside the frame loop: a check reads the stats and the
   *  graph in the same turn, so neither is a frame older than the other. */
  batchSync(): any {
    const g: any = this.graph;
    if (!g || !this.batch || this.plantPerNode) return null;
    const d = g.graphData(), rs = g.nodeRelSize();
    this.batch.sync(d.nodes, d.links.concat(this.drawableCodeEdges(d.nodes), this.drawableKgEdges(d.nodes), this.drawableSignalEdges(d.nodes)), (n) => this.lookOf(n, rs, this.drawnMedia));
    return { ...this.batch.lastStats };
  }

  /**
   * **The nodes a data swap drops, detached from the scene in ONE pass.**
   * The graph library removes each leaving node's object with three.js's
   * `Object3D.remove` -- an `indexOf` and a `splice` on a parent holding every
   * node -- so leaving chunk view (97k proxies) froze the window 8.2 s after
   * the page view had already arrived (2026-10-24, G-254). Filtered out here,
   * each later `remove` finds nothing and returns. Planted `plantSlowRemove`.
   */
  plantSlowRemove = false;
  detachStats = { swaps: 0, detached: 0, ms: 0 };
  private detachLeaving(cur: any[], next: any[]): void {
    if (cur.length < 5000) return;
    const t0 = performance.now();
    const stay = new Set(next);
    const leaving = new Set<any>();
    let parent: any = null;
    for (const n of cur) {
      const o = n && n.__threeObj;
      if (!o || stay.has(n) || !o.parent) continue;
      if (parent === null) parent = o.parent;
      if (o.parent === parent) leaving.add(o);
    }
    if (!parent || leaving.size < 2000) return;
    parent.children = parent.children.filter((c: any) => !leaving.has(c));
    for (const o of leaving) o.parent = null;
    this.detachStats.swaps++;
    this.detachStats.detached += leaving.size;
    this.detachStats.ms = Math.round((performance.now() - t0) * 10) / 10;
  }

  private lastGlow: SceneBatch["haloCrowd"] | null = null;
  private stopBatch(): void {
    if (this.batchRaf) cancelAnimationFrame(this.batchRaf);
    this.batchRaf = 0;
    if (this.batch) this.lastGlow = this.batch.haloCrowd;
    this.batch?.dispose();
    this.batch = null;
    this.unitLayer?.dispose();
    this.atlasLayer?.dispose(); this.atlasLayer = null;
    this.unitLayer = null;
  }
  unitLayer: UnitPointLayer | null = null;
  private rebuildUnits(cam: any): void {
    const byId = new Map<string, any>((this.graph?.graphData() as any)?.nodes.map((n: any) => [String(n.id), n]) || []);
    const first = [String(this.hover3dId || ""), String((this as any).focusNode?.id || "")].filter(Boolean);
    this.unitLayer!.rebuild(cam, first, (c) => { const n = byId.get(c); return n && Number.isFinite(n.x) ? [n.x, n.y, n.z || 0] : null; });
  }
  /** Route an atlas child (`<cid>|t<i>`, `<cid>|p<i>`) to the point layer; true when it was one. */
  private takeUnit(id: string, pos: any, hsv: any): boolean {
    if (!parseUnitId(id)) return false;
    if (this.unitLayer && Array.isArray(pos)) this.unitLayer.upsert(id, [pos[0], pos[1], (pos[2] || 0) * DEPTH], hsv);
    return true;
  }

  /** G-107's plant: the per-node objects and per-link cylinders, or the batch. */
  setPerNode(on: boolean): void {
    const leaving = this.plantPerNode && !on;
    this.plantPerNode = on;
    const g: any = this.graph;
    if (!g) return;
    // Leaving the planted arm frees its pictures. 3d-force-graph disposes a
    // replaced object's material but not the material's TEXTURE, and three
    // keeps every undisposed texture's source image referenced -- so each
    // per-node arm left one decoded picture per node in this renderer and
    // one GL texture in the GPU process. Two arms in the working store
    // (2,283 and 1,805 textures) were followed by "Renderer process oom".
    const maps: any[] = leaving ? g.graphData().nodes
      .map((n: any) => n.__threeObj?.material?.map).filter(Boolean) : [];
    g.linkVisibility(on);
    g.nodeThreeObject(g.nodeThreeObject());
    for (const m of new Set(maps)) { try { m.dispose(); } catch { /* already gone */ } }
    this.frameGaps = [];
    this.callsPerFrame = [];
    this.renderMs = [];
  }

  /** How a node is drawn right now -- checks ask this, never the objects. */
  drawnAs(n: any): { batched: boolean; kind: "picture" | "sphere"; translucent: boolean; alpha: number; half: number } {
    if (this.plantPerNode || !this.graph) {
      const o: any = n.__threeObj, mat: any = o?.material;
      const sprite = o?.type === "Sprite";
      return { batched: false, kind: sprite ? "picture" : "sphere",
               translucent: !!mat?.transparent, alpha: mat?.opacity ?? 1,
               half: sprite ? o.scale.x / 2 : (o?.scale?.x ?? 0) };
    }
    const lk = this.lookOf(n, this.graph.nodeRelSize(), this.drawnMedia);
    return { batched: true, kind: lk.picture ? "picture" : "sphere", translucent: lk.translucent,
             alpha: lk.alpha, half: lk.half };
  }

  /** The render stage, for the harness: draw calls and frame gaps, measured. */
  renderStats(): any {
    const g: any = this.graph;
    if (!g) return null;
    const q = (xs: number[], p: number) => {
      if (!xs.length) return null;
      const s = [...xs].sort((a, b) => a - b);
      return Math.round(s[Math.min(s.length - 1, Math.floor(p * s.length))] * 10) / 10;
    };
    const info = g.renderer().info, d = g.graphData();
    return {
      mode: this.plantPerNode ? "per-node" : "batch",
      nodes: d.nodes.length, links: d.links.length,
      draw_calls_p50: q(this.callsPerFrame, 0.5), draw_calls_max: q(this.callsPerFrame, 1),
      frame_gap_p50: q(this.frameGaps, 0.5), frame_gap_p95: q(this.frameGaps, 0.95),
      frames: this.frameGaps.length,
      render_ms_p50: q(this.renderMs, 0.5), render_ms_p95: q(this.renderMs, 0.95), renders: this.renderMs.length,
      loop_revives: this.loopRevives, orb_clicks: this.orbClicks, hover_reopen_held: this.flickerStats.held_back, own_docs_dropped: this.ownDocsDropped,
      hidden: document.hidden,
      textures: info.memory.textures, geometries: info.memory.geometries,
      batch: this.batch ? { ...this.batch.lastStats } : null,
      units: this.unitLayer ? { ...this.unitLayer.lastStats } : null,
    };
  }

  /**
   * A node's size changed after its object was built: scale THAT object by
   * the drawn radius's ratio (cbrt of val). Rebuilding every object for one
   * page re-uploaded every picture's texture (0.4 s of a 13 s profile).
   */
  private rescaleObject(n: any, wasVal: number): void {
    const obj = n.__threeObj;
    if (!obj || !(wasVal > 0) || !(n.val > 0)) return;
    obj.scale.multiplyScalar(Math.cbrt(n.val / wasVal));
    if (!obj.matrixAutoUpdate) obj.updateMatrix();
  }

  /**
   * Chunks get their most relevant picture (largest rendered in the page):
   * set on the nodes drawn now; later redraws read it back from the table.
   */
  setPictures(byCid: Record<string, string>): void {
    if (!this.graph) return;
    let any = false;
    for (const n of this.graph.graphData().nodes as any[]) {
      const src = byCid[n.id];
      if (!src || n.force || (n.image && n.image.src === src)) continue;
      n.image = { src, alt: "" };
      this.batchDirty = true;
      n.imgLoaded = false;
      any = true;
      // A picture changes what the node occupies (a panel's half-diagonal):
      // the proxy follows. The batch reads `n.image` on its next frame.
      if (!this.plantPerNode) { const o = (n as any).__threeObj; if (o) { o.scale.setScalar(this.proxyRadius(n)); if (!o.matrixAutoUpdate) o.updateMatrix(); } }
    }
    if (any && this.plantPerNode) this.graph.nodeThreeObject(this.graph.nodeThreeObject());
  }

  /** Planted by G-81's check: page nodes get no favicon. */
  plantNoIcons = false;

  /** Planted by G-94's check: chunks drawn at full size, whatever the room. */
  plantBigChunks = false;

  /** The radius a node is DRAWN at, the pane's own number, for checks. */
  /**
   * The radius a node is DRAWN at -- the batch's own `lookOf`, so `nodeScale`
   * and a page's `pageScale` are in it (2026-10-30). This was `drawnRadius`,
   * which predates both: a page node drawn at 6.25x the radius reported here
   * (1.25 x 5), and the collider spacing pages by the smaller one -- G-107
   * read 800 of 800 nodes off their collider size, and G-21 and G-4, scoring
   * overlap at this radius, could not see pages overlapping. A picture's
   * radius is its billboard's half-diagonal.
   */
  drawnRadiusOf(n: any): number {
    if (!this.graph) return 0;
    if (this.plantColliderUndrawn) return drawnRadius(n, this.graph.nodeRelSize(), this.media());
    const lk = this.lookOf(n, this.graph.nodeRelSize(), this.drawnMedia);
    return lk.picture ? lk.half * Math.SQRT2 : lk.half;
  }
  /** Planted (G-107): the collider and `drawnRadiusOf` at the unscaled radius, as before. */
  plantColliderUndrawn = false;


  /** Planted by G-94's check: no collision room for projected nodes. */
  plantNoCollide = false;
  /** The collider's parameters, for checks that must use the pane's own numbers. */
  collider = { safety: COLLIDER_SAFETY, margin: COLLIDER_MARGIN };

  /**
   * The collapsed picture AS SEEN (G-94): every drawn node projected to the
   * screen with its drawn radius in pixels, and how much of it other nodes
   * cover. What "jumbled" means to a reader -- discs on top of discs --
   * rather than distances in the fit's own space.
   */
  seenLayout(): any {
    const g: any = this.graph;
    if (!g) return null;
    const cam = g.camera();
    const e = cam.matrixWorld.elements;          // column 0: the camera's right
    const right = [e[0], e[1], e[2]];
    const relSize = g.nodeRelSize(), media = this.media();
    const w = this.canvasEl ? this.canvasEl.clientWidth : 0, h = this.canvasEl ? this.canvasEl.clientHeight : 0;
    const drawn: any[] = [];
    for (const n of g.graphData().nodes) {
      if (n.force || typeof n.x !== "number") continue;
      // AS DRAWN: the batch's own size (nodeScale, one size in chunk view)
      // times the zoom factor (G-206) -- `drawnRadius` left both out.
      const r = this.lookOf(n, relSize, media).half * this.zoomScale;
      const c = g.graph2ScreenCoords(n.x, n.y, n.z || 0);
      const q = g.graph2ScreenCoords(n.x + right[0] * r, n.y + right[1] * r, (n.z || 0) + right[2] * r);
      const rp = Math.hypot(q.x - c.x, q.y - c.y);
      if (c.x < -rp || c.y < -rp || c.x > w + rp || c.y > h + rp) continue;
      drawn.push({ id: n.id, level: n.level, x: c.x, y: c.y, r: Math.max(0.5, rp) });
    }
    // Nearest neighbour in units of "touching" (r_a + r_b): < 1 overlaps.
    const cell = 40, grid = new Map<string, any[]>();
    for (const d of drawn) {
      const k = `${Math.floor(d.x / cell)},${Math.floor(d.y / cell)}`;
      (grid.get(k) || grid.set(k, []).get(k)!).push(d);
    }
    const ratio: number[] = [];
    for (const a of drawn) {
      let best = Infinity;
      const cx = Math.floor(a.x / cell), cy = Math.floor(a.y / cell);
      const reach = Math.ceil((a.r * 4) / cell) + 1;
      for (let ox = -reach; ox <= reach; ox++) for (let oy = -reach; oy <= reach; oy++) {
        for (const b of grid.get(`${cx + ox},${cy + oy}`) || []) {
          if (b === a) continue;
          best = Math.min(best, Math.hypot(a.x - b.x, a.y - b.y) / (a.r + b.r));
        }
      }
      ratio.push(best);
    }
    const sorted = ratio.filter(Number.isFinite).sort((x, y) => x - y);
    const q = (p: number) => sorted.length ? Math.round(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] * 100) / 100 : null;
    return {
      drawn: drawn.length, pages: drawn.filter((d) => d.level === "page").length,
      overlapping: ratio.filter((x) => x < 1).length,
      buried: ratio.filter((x) => x < 0.5).length,
      nn_touch_p10: q(0.1), nn_touch_p50: q(0.5),
      radius_px_p50: drawn.length ? Math.round(drawn.map((d) => d.r).sort((x, y) => x - y)[Math.floor(drawn.length / 2)] * 10) / 10 : null,
      canvas: [w, h],
    };
  }

  /** The streaming layout's parameters, live -- a check plants the old ones (G-93). */
  streamParams = STREAM;

  /** Asks the browser cell for a chunk's page snapshot (set by the plugin). */
  snapshotFor: ((cid: string, url: string, again?: boolean) => Promise<boolean>) | null = null;

  /** Where a link clicked inside a billboard's snapshot goes: the browser cell. */
  onNavigate: (href: string) => void = () => {};

  /**
   * A gesture on a control in a billboard's snapshot (`G-111`): carried out in
   * the browser cell on the live page, which then re-reads the chunk. Brokered
   * by the plugin like `onNavigate`; null (no cell) leaves the controls inert.
   */
  onAct: (cid: string, rec: ActRecord) => Promise<ActResult | null> = async () => null;

  /**
   * Mount the page-faithful snapshot of a chunk into a billboard body, with a
   * toggle to the distilled form. False when there is none to show.
   */
  private mountSnapshot(entry: any, body: HTMLElement): boolean {
    const snap = getSnapshot(entry.node.id);
    if (!snap) return false;
    body.empty();
    entry.snapshot = true;
    renderSnapshot(body, snap, {
      maxHeight: 420, onLink: (h) => this.onNavigate(h), cid: entry.node.id,
      onAct: (rec) => this.onAct(entry.node.id, rec),
      onFieldDone: () => this.releaseHeld(entry),
    });
    const toggle = entry.el.querySelector(".domvec-bb-head") as HTMLElement | null;
    if (this.plantLegacyFlipButton && toggle && !toggle.querySelector(".domvec-bb-form")) {
      const t = toggle.createSpan({ cls: "domvec-bb-form", text: "md" });
      t.setAttr("aria-label", "distilled form");
      t.onpointerdown = (e: PointerEvent) => e.stopPropagation();
      t.onclick = (e: MouseEvent) => {
        e.stopPropagation();
        const b = entry.el.querySelector(".domvec-bb-body") as HTMLElement;
        if (entry.snapshot) {
          b.empty();
          entry.snapshot = false;
          entry.surface = new ChunkSurface(b, entry.node.id, this.surfaceHost, { interactive: true });
          this.addChild(entry.surface);
          t.setText("page");
        } else {
          if (entry.surface) { this.removeChild(entry.surface); entry.surface = null; }
          this.mountSnapshot(entry, b);
          t.setText("md");
        }
      };
    }
    return true;
  }

  /**
   * A capture rewrote some chunks: redraw the billboards showing them, so an
   * open shadow-DOM form never shows what the page used to say (`S-12`; it
   * was the chunk pane's `refreshIf`, and the pane is gone).
   */
  /** Planted (item 111): a panel redraws even while the reader types in it. */
  plantRedrawWhileTyping = false;
  panelStats = { held: 0, released: 0 };
  private typingIn(body: HTMLElement): boolean {
    const f = body.querySelector("iframe") as any;
    try { return !!(f && typeof f.domvecTyping === "function" && f.domvecTyping()); } catch { return false; }
  }
  private releaseHeld(entry: any): void {
    if (!entry || !entry.heldRefresh) return;
    entry.heldRefresh = false;
    this.panelStats.released++;
    this.refreshBillboards([entry.node.id]);
  }

  refreshBillboards(cids: string[]): void {
    const changed = new Set(cids);
    for (const c of cids) this.payloadCache.delete(c);   // its payload is stale now
    for (const [id, entry] of this.billboards.entries() as any) {
      if (!changed.has(id)) continue;
      const body = entry.el.querySelector(".domvec-bb-body") as HTMLElement | null;
      if (!body) continue;
      // The reader is typing in this panel: its redraw waits until they
      // leave the field (PLUGIN_GOAL 111) -- re-mounting replaced the field
      // under their fingers on every capture of a streaming page.
      if (!this.plantRedrawWhileTyping && this.typingIn(body)) {
        entry.heldRefresh = true;
        this.panelStats.held++;
        continue;
      }
      // The diff rewrote this chunk: its form is drawn again from the PAGE
      // (re-read) or the store, never from what was held.
      if (entry.form) { void this.renderForm(entry, entry.form, true); continue; }
      if (!entry.surface) continue;
      this.removeChild(entry.surface);
      body.empty();
      entry.surface = new ChunkSurface(body, id, this.surfaceHost,
                                       { interactive: true });
      this.addChild(entry.surface);
    }
  }

  /** Collapse a billboard to its title bar, or open it back up. */
  private setMinimized(entry: any, on: boolean): void {
    entry.minimized = on;
    entry.el.toggleClass("is-min", on);
  }

  /** Close one billboard and release its surface. */
  closeBillboard(id: string): void {
    this.batchDirty = true;
    const entry: any = this.billboards.get(id);
    if (!entry) return;
    if (entry.surface) this.removeChild(entry.surface);
    if (entry.cellLeaf) { try { entry.cellLeaf.detach(); } catch { /* gone */ } entry.cellLeaf = null; }
    entry.el.remove();
    this.billboards.delete(id);
    // The hover panel closed is no longer the hover panel: `hoverPanel`
    // skipped any target equal to `hoverBb`, so a chunk whose panel the
    // reader closed could not be reopened by a hover or a search's top-result
    // flight until another chunk was hovered (found 2026-11-14 by G-157).
    // Planted `plantHoverBbSticks`: kept, as before.
    if (id === this.hoverBb && !this.plantHoverBbSticks) this.hoverBb = "";
    this.stopBillboardLoop();
    // A unit node exists for its panel: it goes with it (G-251). Kept, they
    // stood as grey nodes no projection would ever place -- read as scans
    // left unprojected (2026-10-18: "a lot of diff scans not yet at least
    // projected after vectorization"). Planted `plantKeepUnits`.
    if (this.unitNodes.has(id) && !this.plantKeepUnits && !id.startsWith("file:") && !id.startsWith("kg:")) this.dropUnitNode(id);
  }
  /** Planted: a unit node outlives its panel (grey until the cap), as before. */
  plantKeepUnits = false;
  private dropUnitNode(id: string): void {
    this.unitNodes.delete(id);
    if (!this.graph) return;
    const data: any = this.graph.graphData();
    if (!data.nodes.some((n: any) => String(n.id) === id && n.unit)) return;
    const end = (x: any) => String(typeof x === "object" && x ? x.id : x);
    this.graph.graphData({ nodes: data.nodes.filter((n: any) => !(n.unit && String(n.id) === id)),
                           links: data.links.filter((l: any) => end(l.source) !== id && end(l.target) !== id) });
    this.unitStats.dropped++;
    this.batchDirty = true;
  }

  /** Told when the reader closes a billboard with its x, so the browser can
   *  drop the matching pin and markdown (`G-78`). Assigned by the plugin. */
  onBillboardClosed: (id: string) => void = () => {};

  /**
   * Open a chunk's billboard because the browser pinned it (`G-78`).
   *
   * Placed first if the graph does not draw it yet -- a right-click on a
   * page whose chunks are not in the picture still gets its billboard.
   */
  /** Chunks the browser holds pinned, so a deferred placement knows it is still wanted. */
  private pinWanted = new Set<string>();
  /** Planted: an unknown cid is retried like an unembedded one (the 25 s wait). */
  plantWaitUnknown = false;

  async pinChunk(cid: string, at: { x: number; y: number } | null = null): Promise<boolean> {
    if (!this.graph || !cid) return false;
    this.pinWanted.add(cid);
    let node = this.graph.graphData().nodes.find((n: any) => n.id === cid);
    // A chunk pinned moments after its page landed is in the store but not
    // yet VECTORISED -- embedding runs off the capture path by design -- so
    // placement has nothing to put it at. Asking once left the pin with no
    // billboard (D-36, 2026-10-07: 1 pin, 0 billboards on a fresh page). It
    // is asked again until the vector arrives, for as long as it is pinned.
    let drawnAs = cid;
    for (let i = 0; !node && i < 40 && this.pinWanted.has(cid); i++) {
      const got: any = await this.sidecar.place([cid]).catch(() => null);
      // A PIN is drawn whatever page holds it: its duplicate's copy can sit on
      // a page the reader never opened, which `absorb` folds away -- the pin
      // then waited 20 s for a node that never came (D-36, 2026-11-07: the
      // Radix_tree paragraph drawn by Patricia_tree's copy). Planted
      // `plantPinFolded`: folded like any placement, as before.
      const keep = this.plantPinFolded ? undefined : new Set<string>([cid, ...Object.values(got?.aliases || {}).map(String)]);
      if (got?.nodes?.length) this.absorb(got.nodes, got.edges, undefined, keep ? { keep } : {});
      // A duplicate or a merge group's member is drawn by ANOTHER chunk: the
      // pin's billboard opens on that one (G-82, 2026-10-12).
      // ...but never a lead on ANOTHER page (PLUGIN_GOAL 162, as for the
      // hover): the reader pinned what this page shows, and only this page's
      // copy can be drawn live from it. D-36, run 110: the pin's copy was
      // aliased to a lead on an earlier visit's page; the panel opened on
      // that lead, whose page was not open, and fell back to the distilled
      // card (frame false). This page's copy hangs from its own unit node
      // under the page being browsed. Planted `plantPinFollowsForeignLead`.
      const leadId = got?.aliases?.[cid] ? String(got.aliases[cid]) : "";
      if (leadId && !this.plantNoPinAlias && !this.plantPinFollowsForeignLead) {
        const here = this.browsingUrl ? String(this.browsingUrl() || "") : "";
        const ln = (got.nodes || []).find((x: any) => String(x.cid ?? x.id) === leadId)
          || this.graph.graphData().nodes.find((x: any) => x.id === leadId);
        const docOf = (u: string) => String(u || "").split("#")[0];
        if (here && ln && ln.url && docOf(ln.url) !== docOf(here)) {
          this.pinForeignLeadSkipped++;
          node = this.ensureUnitNode({ id: cid, url: here, virtual: true, name: cid });
          drawnAs = cid;
          break;
        }
      }
      if (leadId && !this.plantNoPinAlias) drawnAs = leadId;
      // The store has no such chunk: no vector is coming, so stop asking and
      // let the browser re-anchor the pin by its address (G-82).
      else if (got?.unknown?.includes(cid) && !this.plantWaitUnknown) break;
      node = this.graph.graphData().nodes.find((n: any) => n.id === drawnAs);
      // UNPLACED (no position yet -- the duplicate it is drawn by has no
      // vector): after ~3 s the pin's panel hangs from its own grey node under
      // the page being browsed, rather than never opening (D-36, 2026-11-07:
      // 0 boards in 25 s). Planted `plantPinWaitsForPlace`: it waits, as before.
      if (!node && i >= 5 && !this.plantPinWaitsForPlace
          && (got?.unplaced || []).some((u: string) => u === drawnAs || u === cid)) {
        const url = this.browsingUrl ? this.browsingUrl() : "";
        node = this.ensureUnitNode({ id: cid, url, virtual: true, name: cid });
        drawnAs = cid; this.pinUnplacedOpened++;
        break;
      }
      if (!node) await new Promise((r) => window.setTimeout(r, 500));
    }
    if (!node || !this.pinWanted.has(cid)) return false;
    // Direct 3D ego graph addition (`G-501`): pinned chunks join `EGO["cids"]`
    // directly so ego craft orbs and ego-scoped searches surface diverse chunks.
    if (!(window as any).__domvecPlantPinNotInEgo && !String(cid).startsWith("f:")) {
      void this.tagEgo(this.storedCidOf(drawnAs) || cid, true);
    }
    await this.openBillboard(node, true);
    // STUCK on the 2D plane (PLUGIN_GOAL 133, 247): unified cursor-fence slate
    // chunk card -- cursor outside ` ```chunk ` renders the page/HTML chunk,
    // cursor inside ` ```chunk ` renders the markdown + affordances (`G-500`).
    const stuck: any = this.billboards.get(drawnAs);
    if (stuck && !this.plantPinFollows) {
      stuck.pinned = true; stuck.el.addClass("is-stuck"); stuck.el.removeClass("is-preview"); this.stuckPins++;
      if (stuck.pageAttempt && !this.plantPanelRace) await Promise.race([Promise.resolve(stuck.pageAttempt).catch(() => false), new Promise((r) => window.setTimeout(r, 3000))]);
      if (stuck.form !== "page") {
        // Fast initial paint while cursor is outside the panel (zero cold WorkspaceLeaf hitch).
        const wasStatic = this.plantHoverStatic;
        this.plantHoverStatic = true;
        try { await this.renderForm(stuck, "markdown", true, !this.plantPanelRace).catch(() => false); }
        finally { this.plantHoverStatic = wasStatic; }
      }
      // Lazy cursor-fence editor mount (`G-500`, `G-502`): while the cursor is
      // outside the stuck card, the visual page/HTML form shows immediately with
      // zero 900 ms CodeMirror leaf hitch; clicking inside the card body mounts
      // the ` ```chunk ` fence note with cursor inside so Live Preview shows its
      // markdown + affordance tools (and moving cursor to line 0 shows the page).
      const bodyEl = stuck.el.querySelector(".domvec-bb-body") as HTMLElement | null;
      if (bodyEl && !stuck.__lazyFenceWired) {
        stuck.__lazyFenceWired = true;
        bodyEl.addEventListener("pointerdown", (ev: PointerEvent) => {
          if (this.plantLegacyFlipButton || this.plantStaticMarkdown || (window as any).__domvecPlantChunkPlainNote) return;
          if (stuck.cellLeaf || stuck.__mountingFence) return;
          const tg = ev.target as HTMLElement | null;
          if (tg?.closest?.("a, button, input, select, textarea, [data-domvec-address]")) return;
          stuck.__mountingFence = true;
          void (async () => {
            try {
              stuck.payload = stuck.payload || (await this.chunkPayload(drawnAs).catch(() => null));
              const cellMd = this.chunkMarkdown(stuck.payload);
              const okCell = await this.mountCell(stuck, bodyEl, cellMd, true);
              if (okCell && bodyEl.isConnected) {
                bodyEl.querySelectorAll(":scope > :not(.domvec-bb-cell)").forEach((ch) => ch.remove());
                const cBox = bodyEl.querySelector(".domvec-bb-cell") as HTMLElement | null;
                if (cBox) cBox.style.display = "";
                const ed = (stuck.cellLeaf?.view as any)?.editor;
                if (ed) { ed.focus(); ed.setCursor({ line: 3, ch: 0 }); }
              }
            } finally {
              stuck.__mountingFence = false;
            }
          })();
        });
      }
      if (at) this.placeInPane(stuck.el, at.x + 14, at.y - 18);
    }
    if (drawnAs !== cid) {
      this.pinAlias.set(cid, drawnAs);
      const entry: any = this.billboards.get(drawnAs);
      if (entry) (entry.pins = entry.pins || new Set()).add(cid);
    }
    return true;
  }
  /** Put a panel at (x, y) on the canvas, kept wholly inside it. */
  private placeInPane(el: HTMLElement, x: number, y: number): void {
    const c = this.graph ? (this.graph as any).renderer().domElement : null;
    const W = c?.clientWidth || 0, H = c?.clientHeight || 0;
    const w = el.offsetWidth || 340, h = el.offsetHeight || 300;
    let l = x, t = y;
    if (W && H) {
      l = Math.max(4, Math.min(l, W - w - 4));
      t = Math.max(4, Math.min(t, H - h - 4));
    }
    if (l !== x || t !== y) this.egoPanelStats.clamped++;
    el.style.left = `${Math.round(l)}px`;
    el.style.top = `${Math.round(t)}px`;
    this.egoPanelStats.at_node++;
  }
  /** Planted (133): stuck panels' markdown the static render, as before. */
  plantStaticMarkdown = false;
  plantNoSaveRetry = false;
  plantStuckWaitsBlank = false;
  plantChunkHeadButtons = false;
  plantLegacyFlipButton = false;
  plantHoverMountsCell = false;
  plantBloatedChunkCache = false;
  plantCarryPlainMd = false;
  private unitsKey = ""; private unitsAt = 0;
  plantReglideProjected = false;
  cellStats = { mounted: 0, written: 0, hover: 0, hover_ms: 0 };
  plantHoverStatic = false;
  /** The chunk's markdown as a NOTE, opened in a real editor leaf inside the
   *  panel -- one markdown panel for billboards, code panels and notebook
   *  cells. Kept at `domvec/chunks/<cid>.md`; an edit there is the reader's. */
  async mountCell(entry: any, body: HTMLElement, md: string, hidden = false, out: { box?: HTMLElement; leaf?: any } | null = null): Promise<boolean> {
    const cid = String(entry.node.id).replace(/[^\w.-]+/g, "_");
    const folder = "domvec/chunks", path = `${folder}/${cid}.md`;
    const vault = this.app.vault;
    if (!vault.getAbstractFileByPath(folder)) await vault.createFolder(folder).catch(() => undefined);
    let f: any = vault.getAbstractFileByPath(path);
    // A chunk panel is ONE ```chunk fence (`PLUGIN_GOAL 228, 247`, `G-500`):
    // `# <title>` sits on line 0 above the fence so initial cursor `{line:0,ch:0}`
    // is OUTSIDE the fence (rendering the visual page/HTML chunk), while clicking
    // inside the fence switches Live Preview to the hydrated markdown + tools.
    const fenced = !(window as any).__domvecPlantChunkPlainNote;
    const realCid = String(entry.node.id);
    const pay = entry.payload || null;
    const rawTitle = mdTitle(String((pay?.lines?.[0]?.text) || entry.node?.name || entry.node?.title || "")) || realCid.slice(0, 16);
    const preHydrated = md || (pay ? ((pay.lines || []).map((l: any) => String(l.text || "")).join("\n").trim()) : "");
    if (!f) {
      f = await vault.create(path, fenced ? chunkFenceNote(realCid, preHydrated, rawTitle, String(entry.node?.url || pay?.url || "")) : (md || ""));
      this.cellStats.written++;
    } else if (fenced) {
      await vault.process(f, (t: string) => /(^|\n)\s*(`{3,})chunk\b/.test(t) ? t : chunkFenceNote(realCid, t || preHydrated, rawTitle, String(entry.node?.url || pay?.url || "")));
    }
    const Leaf: any = (this.app.workspace as any).activeLeaf?.constructor ?? (this.app.workspace.getMostRecentLeaf() as any)?.constructor;
    if (!Leaf) return false;
    if (entry.cellLeaf) { try { entry.cellLeaf.detach(); } catch { /* gone */ } }
    const leaf = new Leaf(this.app);
    const box = body.createDiv({ cls: "domvec-bb-cell" });
    if (hidden) box.style.display = "none";
    if (out) { out.box = box; out.leaf = leaf; }
    box.appendChild(leaf.containerEl);
    await leaf.openFile(f, chunkNoteState(f.path));
    // Park initial cursor on line 0 (outside ```chunk) so the visual chunk renders first (`G-500`).
    try { (leaf.view as any)?.editor?.setCursor?.({ line: 0, ch: 0 }); } catch { /* convenience */ }
    entry.cellLeaf = leaf; entry.cellPath = path;
    this.cellStats.mounted++;
    return true;
  }
  /** Planted (134): a right-click on a panel's head does not carry it. */
  plantNoCarry = false;
  carrying: any = null;
  carryStats = { carried: 0, into_cell: 0, onto_plane: 0, last_cell: "" };
  /** Carry `entry` with the mouse until the next right-click, then drop it. */
  startCarry(entry: any, x: number, y: number): void {
    const el: HTMLElement = entry.el;
    const layer = (this.billboardLayer as HTMLElement).getBoundingClientRect();
    const box = el.getBoundingClientRect();
    const dx = x - box.left, dy = y - box.top;
    entry.pinned = true; el.addClass("is-stuck"); el.addClass("is-carried"); el.removeClass("is-preview");
    this.carrying = entry; this.carryStats.carried++;
    const move = (m: MouseEvent) => { el.style.left = `${m.clientX - layer.left - dx}px`; el.style.top = `${m.clientY - layer.top - dy}px`; };
    const drop = (d: MouseEvent) => {
      d.preventDefault(); d.stopPropagation();
      window.removeEventListener("mousemove", move, true);
      window.removeEventListener("contextmenu", drop, true);
      el.removeClass("is-carried");
      this.carrying = null;
      void this.dropCarried(entry, d.clientX, d.clientY);
    };
    window.addEventListener("mousemove", move, true);
    window.setTimeout(() => window.addEventListener("contextmenu", drop, true), 0);
  }
  /** Over a markdown cell: the chunk's markdown goes INTO it. Elsewhere: it
   *  stays where it was dropped, its own stuck panel. */
  async dropCarried(entry: any, x: number, y: number): Promise<string> {
    const el: HTMLElement = entry.el;
    const was = el.style.pointerEvents; el.style.pointerEvents = "none";
    const under = document.elementFromPoint(x, y) as HTMLElement | null;
    el.style.pointerEvents = was;
    const cell = under?.closest?.(".domvec-panel-card") as HTMLElement | null;
    const path = cell?.dataset.path || "";
    const f = path ? this.app.vault.getAbstractFileByPath(path) : null;
    if (f) {
      const realCid = String(entry.node.id);
      const pay: any = await this.chunkPayload(realCid).catch(() => null);
      const md = ((pay && pay.lines) || []).map((l: any) => String(l.text || "")).join(String.fromCharCode(10));
      if (md.trim()) {
        const NL = String.fromCharCode(10);
        const block = this.plantCarryPlainMd
          ? md
          : formatChunkFence({ ...(pay || {}), cid: realCid, url: String((pay && pay.url) || entry.node?.url || "") });
        await this.app.vault.process(f as any, (t: string) => t.replace(/\s*$/, "") + NL + NL + block + NL);
        this.carryStats.into_cell++; this.carryStats.last_cell = path;
        this.closeBillboard(realCid);
        return "cell";
      }
    }
    this.carryStats.onto_plane++;
    return "plane";
  }
  plantStuckXKeepsPin = false;
  plantPinFolded = false;
  plantPinWaitsForPlace = false;
  pinUnplacedOpened = 0;
  /** Planted (162): a pin follows its dedup lead even onto another page. */
  plantPinFollowsForeignLead = false;
  /** Pins drawn from this page's own copy because their lead was on another page. */
  pinForeignLeadSkipped = 0;
  /** Planted (133): a pin's billboard follows its node, as before. */
  plantPinFollows = false;
  stuckPins = 0;
  /** A pinned chunk -> the chunk whose billboard shows it (duplicates, group members). */
  private pinAlias = new Map<string, string>();

  /** Popup links drawn (G-120): popup cid -> opener cid. */
  popupLinks = new Map<string, string>();
  plantPopupWaitsForPlace = false;
  plantRerankEveryAbsorb = false;
  plantLayerInPane = false;
  plantDropOnRedraw = false;
  /** Another store: the next draw makes a new view. */
  private viewStale = false;
  /** The camera and the sizes after a draw; made with the view. */
  private afterDraw: (first: boolean) => void = () => {};
  plantNoLinkToggle = false;
  linkToggleStats: { toggled: number; last: any } = { toggled: 0, last: null };
  /** The drawn link nearest the screen point (within 6 px), or null. */
  linkAt(x: number, y: number): any {
    const g: any = this.graph;
    if (!g) return null;
    const cv = (this.canvasEl || this.contentEl).getBoundingClientRect();
    const px = x - cv.left, py = y - cv.top;
    let best: any = null, bd = 6;
    const cap = this.batch && Number.isFinite(this.batch.maxLinkLen) ? this.batch.maxLinkLen : Infinity;
    for (const l of g.graphData().links as any[]) {
      const s = l.source, t = l.target;
      if (!s || !t || typeof s !== "object" || typeof t !== "object" || !Number.isFinite(s.x) || !Number.isFinite(t.x)) continue;
      if (l.__long || Math.hypot(t.x - s.x, t.y - s.y, (t.z || 0) - (s.z || 0)) > cap) continue;
      const a = g.graph2ScreenCoords(s.x, s.y, s.z || 0), b = g.graph2ScreenCoords(t.x, t.y, t.z || 0);
      const dx = b.x - a.x, dy = b.y - a.y, L2 = dx * dx + dy * dy;
      if (L2 < 4) continue;
      const u = Math.max(0, Math.min(1, ((px - a.x) * dx + (py - a.y) * dy) / L2));
      const d = Math.hypot(px - (a.x + u * dx), py - (a.y + u * dy));
      if (d < bd) { bd = d; best = l; }
    }
    return best;
  }
  plantLongLinks = false;
  linkCapShare = 0.1;
  private linkCapAt = 0;
  redrawStats = { carried_nodes: 0, carried_links: 0, panels_rebound: 0 };
  private rerankTimer = 0;
  rerankStats = { asked: 0, fired: 0, skipped: 0 };
  private arrivalsSinceRerank = 0;
  /** A popup chunk is linked to the chunk whose hover opened it (G-120),
   *  once both are drawn -- retried while placement catches up. */
  linkPopup(popup: string, opener: string, tries = 0, url = ""): void {
    if (!this.graph) return;
    let data: any = this.graph.graphData();
    let ids = new Set(data.nodes.map((n: any) => String(n.id)));
    // Not placed yet after ~3 s: each missing end hangs from its own grey
    // node under its page, so the link is drawn before placement (G-120).
    // Planted `plantPopupWaitsForPlace`.
    if ((!ids.has(popup) || !ids.has(opener)) && tries >= 6 && url && !this.plantPopupWaitsForPlace) {
      for (const id of [opener, popup]) if (!ids.has(id)) this.ensureUnitNode({ id, url, virtual: true, name: id });
      data = this.graph.graphData();
      ids = new Set(data.nodes.map((n: any) => String(n.id)));
    }
    if (!ids.has(popup) || !ids.has(opener)) {
      if (tries < 240) window.setTimeout(() => this.linkPopup(popup, opener, tries + 1, url), 500);
      return;
    }
    if (this.popupLinks.get(popup) === opener) return;
    this.popupLinks.set(popup, opener);
    this.graph.graphData({ nodes: data.nodes, links: [...data.links, { source: opener, target: popup, popup: true }] });
    this.batchDirty = true;
  }

  /** The browser let a chunk go: close its billboard. */
  unpinChunk(cid: string): void {
    this.pinWanted.delete(cid);
    const id = this.pinAlias.get(cid) || cid;
    this.pinAlias.delete(cid);
    if (!(window as any).__domvecPlantPinNotInEgo && !String(cid).startsWith("f:")) {
      void this.tagEgo(cid, false);
      if (id !== cid) void this.tagEgo(id, false);
    }
    const entry: any = this.billboards.get(id);
    if (entry && entry.pins) entry.pins.delete(cid);
    // Another pin still shows through this billboard: it stays.
    if (entry && entry.fromBrowser && !(entry.pins && entry.pins.size)) this.closeBillboard(id);
  }

  /** Which billboards are open, and which the browser holds -- for the
   *  harness, so a check reads the pane rather than re-deriving it. */
  billboardState(): { id: string; fromBrowser: boolean; shadow: boolean; form: string; elements: number; pins?: string[] }[] {
    return [...this.billboards.entries()].map(([id, e]: [string, any]) => {
      const host = e.el.querySelector(".domvec-html-host");
      const frame = e.el.querySelector("iframe.domvec-snapshot") as HTMLIFrameElement | null;
      let elements = 0;
      try {
        elements = frame ? (frame.contentDocument?.querySelectorAll("#domvec-root *").length || 0)
          : (host?.shadowRoot?.querySelectorAll("*").length || 0);
      } catch { /* not readable yet */ }
      // Two forms (D-36): the chunk as the PAGE draws it, when the page gave
      // one, else the distilled shadow-DOM form. Both are rendered HTML.
      return {
        id, fromBrowser: !!e.fromBrowser, minimized: !!e.minimized, pins: e.pins ? [...e.pins] : [],
        shadow: !!host?.shadowRoot || !!frame,
        form: frame ? "page" : (host?.shadowRoot ? "distilled" : "none"),
        elements,
      };
    });
  }

  /** Put a billboard where its node is, in screen coordinates. */
  /** Is the browser cell showing a page's offline form (`G-59`, `G-62`)? */
  private offlineNow(): boolean {
    const b: any = ((window as any).__domvecActiveBrowser?.() ?? this.app.workspace.getLeavesOfType("domvec-browser-view")[0]?.view);
    return !!(b && b.offlineFor) && !this.plantOfflineBillboard;
  }
  /** Planted (`G-59`): offline, the panel stays a projector billboard. */
  plantOfflineBillboard = false;
  docked = 0;

  /** Move a panel into the main offline pane: the same element, re-parented. */
  private async dockPanel(entry: any): Promise<void> {
    const ws = this.app.workspace;
    let leaf = ws.getLeavesOfType(PANEL_VIEW)[0];
    if (!leaf) {
      leaf = ws.getLeaf("tab");
      await leaf.setViewState({ type: PANEL_VIEW, active: true });
    }
    ws.revealLeaf(leaf);
    // One docked panel: the previous one goes back to being closed.
    for (const [id, e] of this.billboards) if (e !== entry && (e as any).docked) this.closeBillboard(id as string);
    (leaf.view as PanelView).dock(entry.el, String(entry.node.id));
    entry.docked = true;
    entry.pinned = true;
    this.docked++;
  }

  private positionBillboard(entry: { el: HTMLElement; node: any; pinned: boolean }): void {
    if (entry.pinned || !this.graph) return;
    const n = entry.node;
    if (!Number.isFinite(n.x)) return;
    const at: any = (this.graph as any).graph2ScreenCoords(n.x, n.y, n.z);
    if (!at) return;
    const e: any = entry;
    let x = Math.round(at.x) + (e.dx ?? 12), y = Math.round(at.y) + (e.dy ?? 12);
    // Batch 52: a panel near the right or bottom edge ran past the pane into
    // the browser pane. Flip to the node's other side, then clamp inside.
    // Planted `__domvecPlantBillboardOverflow`: placed as before.
    const host = this.billboardLayer as HTMLElement | null;
    if (host && !(window as any).__domvecPlantBillboardOverflow) {
      const W = host.clientWidth, H = host.clientHeight, w = entry.el.offsetWidth, h = entry.el.offsetHeight;
      if (W > 0 && w > 0) {
        const x0 = x, y0 = y;
        if (x + w > W) x = Math.round(at.x) - (e.dx ?? 12) - w;
        if (y + h > H) y = Math.round(at.y) - (e.dy ?? 12) - h;
        x = Math.max(0, Math.min(x, W - w)); y = Math.max(0, Math.min(y, Math.max(0, H - h)));
        if (x !== x0 || y !== y0) this.billboardClamped++;
      }
    }
    entry.el.style.left = `${x}px`;
    entry.el.style.top = `${y}px`;
  }
  billboardClamped = 0;

  /**
   * Follow the nodes while anything is open.
   *
   * Its own frame loop rather than `onEngineTick`: the simulation stops
   * ticking as soon as it settles, and the camera keeps moving after that --
   * so a panel anchored on ticks alone detaches from its node the moment the
   * reader orbits, which is exactly when they are looking at it.
   */
  /** Positioning errors swallowed by the billboard loop (for the harness). */
  billboardErrors = 0;
  private billboardBeat = 0;
  private startBillboardLoop(): void {
    // A loop that died (frame id set, no frame since) is restarted: the id
    // alone is not proof of life.
    if (this.billboardFrame && performance.now() - this.billboardBeat < 500) return;
    if (this.billboardFrame) window.cancelAnimationFrame(this.billboardFrame);
    this.billboardFrame = 0;
    const step = () => {
      if (!this.billboards.size) { this.billboardFrame = 0; return; }
      // One panel's error must not end the loop for all of them: a throw here
      // left `billboardFrame` set with no frame scheduled, so every panel
      // opened after it stayed where it first landed -- not following its
      // node, and not re-centred by the form switch (2026-10-07, found when
      // the centre shifted 85 px on a switch: dx/dy set, never applied).
      this.billboardBeat = performance.now();
      for (const entry of this.billboards.values()) {
        try { this.positionBillboard(entry); } catch (e) { this.billboardErrors++; }
      }
      this.billboardFrame = window.requestAnimationFrame(step);
    };
    this.billboardFrame = window.requestAnimationFrame(step);
  }

  private stopBillboardLoop(): void {
    if (this.billboards.size || !this.billboardFrame) return;
    window.cancelAnimationFrame(this.billboardFrame);
    this.billboardFrame = 0;
  }

  /**
   * Draw the containment the trie holds among everything on screen (`G-6`).
   *
   * **Asked for the whole drawn set, not per arrival.** Every route computed
   * edges only among the nodes it was producing: `unfold` for its branches,
   * `place_into` for one drain's chunks. An edge has two ends and they
   * routinely arrive from different calls, so a chunk placed by a live
   * capture that contains one an unfolding drew earlier got no edge from
   * either. Measured: 9,257 `Contains` edges in the store, 99 drawn, and
   * 110 of 189 nodes isolated.
   */
  private async drawContainment(onUrls?: Set<string>): Promise<number> {
    if (!this.graph) return 0;
    const data: any = this.graph.graphData();
    // O(delta) (G-145): a placement asks only about the pages it touched.
    // Measured 2026-11-08: every streamed placement sent all ~62k chunk ids
    // for edges, ~0.9 s of every 15 s. Containment never crosses pages.
    // Planted `plantContainmentAll`: every node, every time, as before.
    const scoped = onUrls && onUrls.size && !this.plantContainmentAll;
    const cids = data.nodes
      .filter((n: any) => n.level && n.level !== "page" && (!scoped || onUrls!.has(n.url)))
      .map((n: any) => n.id)
      .filter((id: string) => !String(id).startsWith("path:"));
    if (cids.length < 2) return 0;
    const urls = scoped ? [...onUrls!] : [...new Set(data.nodes
      .filter((n: any) => n.url).map((n: any) => n.url))] as string[];
    this.containmentStats.calls++; this.containmentStats.cids += cids.length;
    const got: any = await this.sidecar.edgesAmong(cids, urls);
    const edges = (got && got.edges) || [];
    if (!edges.length) return 0;
    const fresh: any = this.graph.graphData();
    const added = this.addEdges(fresh, edges);
    if (added) {
      this.graph.graphData(fresh);
      this.graph.d3ReheatSimulation();
      this.sayCounts();
    }
    return added;
  }

  /**
   * How deep one expansion opens, and how much of the tree it may draw.
   *
   * Depth rather than breadth is the bounded quantity because that is what
   * patricia compression makes cheap: a chain of single-child wrappers
   * costs one step, so four steps reach much further into a real document
   * than four levels of a naive tree would. The node budget is the backstop
   * for a page whose top fork is very wide.
   */
  private static readonly UNFOLD_DEPTH = 3;
  private static readonly UNFOLD_BUDGET = 160;

  /**
   * Open a node into the SHAPE of the trie beneath it, not just its first
   * fork (`G-54`, and the reader's "this is not a DAG").
   *
   * Each branch a step reveals is itself a place the trie forks, and
   * stopping at the first one draws a star: measured at 31 edges from the
   * hub, 30 between branches, every branch at degree 2, depth 1. Recursing
   * turns the same calls into a tree with levels, which is the structure
   * the patricia trie actually holds.
   *
   * Breadth-first, so the budget spends itself on the widest part of the
   * tree nearest the reader rather than on one deep chain.
   */
  private async unfoldNode(node: any): Promise<void> {
    // Opened by the READER: stays open when they browse away (S-6).
    if (node && node.url) { this.openedByReader.add(node.url); this.collapsedByReader.delete(node.url); }
    const added = await this.unfoldStep(node);
    if (!added.length) return;
    let frontier = added.filter((n: any) => n.level === "path");
    let drawn = added.length;
    for (let depth = 1;
         depth < GraphView.UNFOLD_DEPTH
           && frontier.length
           && drawn < GraphView.UNFOLD_BUDGET;
         depth++) {
      const next: any[] = [];
      for (const branch of frontier) {
        if (drawn >= GraphView.UNFOLD_BUDGET) break;
        const more = await this.unfoldStep(branch);
        drawn += more.length;
        for (const m of more) if (m.level === "path") next.push(m);
      }
      frontier = next;
    }
    // Containment across everything now drawn, which is where the edges
    // BETWEEN levels come from: a parent and a grandchild are never in the
    // same step's result, so no single step could draw that edge.
    await this.drawContainment();
    // **Not reframed on the expansion, and the reason is worth recording.**
    //
    // I added that, on the argument that 161 nodes inside a 48-unit ball
    // are about 40 screen pixels and the reader needs to be closer. Moving
    // the camera in made every node bigger by exactly the same factor as it
    // made the gaps bigger: in a perspective projection the drawn radius
    // and the distance between two centres both scale as 1/d, so the ratio
    // between them -- which is what "overlapping" means -- is invariant
    // under any camera move. Measured after zooming in: radius 23.2px, gap
    // p50 -36.2px, 159 of 162 touching, and 98 nodes pushed off screen.
    //
    // Overlap is a property of the LAYOUT in world units and has to be
    // fixed there. `fitRadiiToSpacing` is that fix.
    this.fitRadiiToSpacing();
  }

  /**
   * No node may be drawn wider than the room its neighbours leave it.
   *
   * **The invariant a readable picture actually needs**, and the one thing
   * that was never enforced. `nodeRelSize` is global and computed from the
   * page-level spread, so when an expansion drops 161 nodes into a 48-unit
   * ball they keep the size that suited 97 pages across 900 units. Measured
   * there: drawn radius about 14 world units against a nearest-neighbour
   * spacing of about 14 -- diameters twice the spacing, so more than half
   * the picture necessarily overlaps, at every zoom level.
   *
   * Zooming cannot help. In a perspective projection the drawn radius and
   * the gap between two centres both scale as 1/distance, so their ratio is
   * invariant under camera moves; a node that overlaps its neighbour does so
   * at every magnification. That is why this is a layout pass and not a
   * camera one.
   *
   * Each node is capped at 0.45 of its own nearest-neighbour distance, so a
   * pair always shows a visible gap. Only ever SHRINKS: a node with room to
   * spare keeps the size its `val` asked for, which is the statement about
   * how many chunks it stands for, and that statement survives wherever the
   * picture can afford it.
   */
  // ---- chunk view: a bounded collision relax (2026-10-11) -------------------

  /**
   * Chunk view is UMAP-only (item 78), and UMAP puts near-duplicates almost on
   * one point: 80% of 22,496 nodes sat at the shrink floor and the orbs still
   * clumped (2026-10-11: "a little too clumped together ... perhaps *some*
   * amount of force-directed is still worth, but not to the extent that we
   * have to break our memory bank or see nodes exploding everywhere because of
   * force superpositions"). So ONE relax after the layout lands -- not a live
   * simulation: collision only (no charge, no springs, so no superposition),
   * every node pulled back toward its own UMAP point each iteration, and none
   * moved more than `relaxMaxShift` of its own radii. A spatial hash on
   * integer keys, one iteration per frame, so the main thread is never held
   * and the memory is three floats a node. The fit (`fitX/Y/Z`) is never
   * written: the drawn place is the relaxed one, the fit stays the fit.
   * Planted: no relax, the UMAP points as they are.
   */
  plantNoChunkRelax = false;
  /** Planted (PLUGIN_GOAL 108): stored drawn places ignored; relax from the fit every switch. */
  plantNoDrawn = false;
  private relaxAfterSpacing = false;
  /** Planted: the relax moves stored places too, as before. */
  plantRelaxAll = false;
  /** Planted (G-4): stored places never relaxed again, overlapping or not, as before. */
  plantRelaxNewOnly = false;
  drawnStats = { skipped: 0, posted: 0, saved: 0, free: 0, fixed: 0 };
  relaxIterations = 40;
  /** In drawn radii. 12, not 4 (2026-10-30): at 4 every freed overlapping node
   *  hit the leash and chunk view stayed 91.2% clear; at 12, 94.4%, with the
   *  drawn place 0.1 units from its fit at the median and 2.6 at p99, in a
   *  cloud ~700 across. 24 bought nothing more. */
  relaxMaxShift = 12;
  /** Planted (G-4): the relax spaces pictures by half their edge, as before. */
  plantRelaxHalfEdge = false;
  chunkRelaxStats = { runs: 0, iterations: 0, ms: 0, nodes: 0, overlaps_before: -1, overlaps_after: -1, max_shift_radii: 0, moved: 0 };
  private relaxSeq = 0;
  /** The relax's spacing, in drawn radii: a visible gap, not the collider's 2
   *  (at 2, chunk view held 2.1 million overlapping pairs and one iteration took
   *  300 ms). */
  relaxSafety = 1.25;
  /** Planted (G-170): the relax's end in one frame, as before. */
  plantRelaxEndInOneFrame = false;
  /** Work per frame, ms: the relax yields to the renderer past this. */
  relaxBudgetMs = 8;
  /** Work per slice when frames are > 900 ms apart (a minimized window, 1 Hz). */
  relaxBackgroundMs = 250;
  /** Planted (G-4): the 8 ms budget whatever the frame rate, as before. */
  plantRelaxFrameBound = false;
  /** Planted (G-145): the relax's spatial hash as a Map of JS arrays, and a boxed sort. */
  plantMapGrid = false;
  private relaxChunkView(): void {
    const g: any = this.graph;
    if (!g || (this.level !== "chunk" && !this.umapAuthority()) || this.plantNoChunkRelax || this.scaledMode) return;
    const seq = ++this.relaxSeq;
    const nodes = (g.graphData().nodes as any[]).filter((n) => Number.isFinite(n.fitX) && Number.isFinite(n.fitY));
    const N = nodes.length;
    if (N < 2) return;
    // Every node already has its stored drawn place (PLUGIN_GOAL 108): the
    // layout is the one the reader saw last -- nothing to relax, nothing moves.
    // A page node is placed by the fit itself and has no stored place: it
    // counts as placed (one page node kept 22,648 stored chunks relaxing).
    // ...and a stored place counts only at the SIZE it was relaxed at: places
    // spaced for orbs 14x too big are not this size's places (2026-10-12).
    const rs0 = g.nodeRelSize(), media0 = this.drawnMedia;
    const sameSize = (n: any) => Number.isFinite(n.drawnHalf)
      && Math.abs(n.drawnHalf - (this.plantRelaxHalfEdge ? this.lookOf(n, rs0, media0).half : this.drawnRadiusOf(n))) <= 0.1 * Math.max(n.drawnHalf, 1e-6);
    // ...and only for the FIT it was relaxed from (2026-12-01 jitter: a page
    // node's stored place outlived its fit, and the relax put it back there
    // while the map glided it to the new fit -- 1,010 nodes flipping between
    // two places every 1-3 s while a page streamed). Planted
    // `__domvecPlantStaleDrawn`: the stored place counts whatever the fit.
    const fitSame = (n: any) => !!(window as any).__domvecPlantStaleDrawn || (Array.isArray(n.drawnFit)
      && Math.abs(n.drawnFit[0] - n.fitX) + Math.abs(n.drawnFit[1] - n.fitY) + Math.abs(n.drawnFit[2] - (n.fitZ ?? 0)) < 1e-6);
    const teleOwned = (n: any) => this.level !== "chunk" && Array.isArray(n.__tele) && Number.isFinite(n.x) && !(window as any).__domvecPlantGlideRawFit;
    const placed = (n: any) => !this.plantNoDrawn && ((!!n.drawnAt && sameSize(n) && fitSame(n)) || n.level === "page" || teleOwned(n));
    const stored = nodes.filter(placed).length;
    if (stored === N && this.plantRelaxNewOnly) {
      this.chunkRelaxStats = { ...this.chunkRelaxStats, runs: this.chunkRelaxStats.runs, from_store: N, relaxed: 0 } as any;
      this.drawnStats.skipped++;
      return;
    }
    const rs = g.nodeRelSize(), media = this.drawnMedia, S = this.relaxSafety;
    const H = new Float64Array(N), P = new Float64Array(3 * N), F = new Float64Array(3 * N);
    // Nodes with a stored place stay where they are; only the NEW ones are
    // relaxed, against everything (2026-10-12: the relax moved all 22,648
    // stored places again on every switch, 39-47 s, and re-saved them). With
    // none stored, every node is free, as before.
    const fixed = new Uint8Array(N);
    if (stored > 0 && !this.plantRelaxAll) nodes.forEach((n, i) => { if (placed(n)) fixed[i] = 1; });
    nodes.forEach((n, i) => {
      // The DRAWN radius (`drawnRadiusOf`), as the collider and the census
      // read it: a picture is its half-diagonal, not half its edge.
      H[i] = Math.max(1e-6, this.plantRelaxHalfEdge ? this.lookOf(n, rs, media).half : this.drawnRadiusOf(n));
      F[3 * i] = n.fitX; F[3 * i + 1] = n.fitY; F[3 * i + 2] = n.fitZ ?? 0;
      // A stored place starts where it was left; only the new nodes start at their fit.
      // A stored place whose fit has since moved is CARRIED by that move
      // (drawnAt + fit - drawnFit): its spacing kept, no snap to the raw fit
      // and relax back out (2026-12-01: 723 chunks returning in 13 s while a
      // page streamed, each pass restarting them at the fit).
      const d = !this.plantNoDrawn && n.level !== "page" && Array.isArray(n.drawnAt) ? n.drawnAt : null;
      const df = d && Array.isArray(n.drawnFit) && !(window as any).__domvecPlantStaleDrawn
        ? [F[3 * i] - n.drawnFit[0], F[3 * i + 1] - n.drawnFit[1], F[3 * i + 2] - n.drawnFit[2]] : [0, 0, 0];
      if (teleOwned(n)) { P[3 * i] = n.x; P[3 * i + 1] = n.y; P[3 * i + 2] = n.z ?? 0; }
      else { P[3 * i] = d ? d[0] + df[0] : F[3 * i]; P[3 * i + 1] = d ? d[1] + df[1] : F[3 * i + 1]; P[3 * i + 2] = d ? d[2] + df[2] : F[3 * i + 2]; }
    });
    // The cell is a typical node's reach, not the largest one's: a few big
    // pictures would make every cell hold the whole cloud.
    const sorted = this.plantMapGrid ? Array.from(H).sort((x, y) => x - y) : H.slice().sort();
    const cell = Math.max(1e-3, 2 * S * sorted[Math.floor(N * 0.9)]);
    const hash = (cx: number, cy: number, cz: number) => ((cx * 73856093) ^ (cy * 19349663) ^ (cz * 83492791)) | 0;
    // A stored place that OVERLAPS a neighbour as drawn now is not settled:
    // it is freed and relaxed with the new nodes (2026-10-30). Only new nodes
    // were relaxed, so places a relax had left unresolved -- or that a
    // promoted lead now sits beside -- overlapped for good: 4,624 of 52,760
    // chunk-view nodes, every one at a stored place. A clear stored place
    // stays exactly where the reader last saw it. Planted `plantRelaxNewOnly`.
    let clashed = 0;
    if (!this.plantRelaxNewOnly && stored > 0) {
      const grid0 = this.plantMapGrid ? MapGrid.of(N, (i) => hash(Math.floor(P[3 * i] / cell), Math.floor(P[3 * i + 1] / cell), Math.floor(P[3 * i + 2] / cell)))
        : new TypedGrid(N, (i) => hash(Math.floor(P[3 * i] / cell), Math.floor(P[3 * i + 1] / cell), Math.floor(P[3 * i + 2] / cell)));
      for (let i = 0; i < N; i++) {
        if (!fixed[i] || nodes[i].level === "page") continue;
        const cx = Math.floor(P[3 * i] / cell), cy = Math.floor(P[3 * i + 1] / cell), cz = Math.floor(P[3 * i + 2] / cell);
        let hit = false;
        for (let ox = -1; ox <= 1 && !hit; ox++) for (let oy = -1; oy <= 1 && !hit; oy++) for (let oz = -1; oz <= 1 && !hit; oz++) {
          for (let q = grid0.from(hash(cx + ox, cy + oy, cz + oz)), qe = grid0.end; q < qe; q++) { const j = grid0.order[q];
            if (j === i) continue;
            if (Math.hypot(P[3 * i] - P[3 * j], P[3 * i + 1] - P[3 * j + 1], P[3 * i + 2] - P[3 * j + 2]) < H[i] + H[j]) { hit = true; break; }
          }
        }
        if (hit) { fixed[i] = 0; clashed++; }
      }
    }
    const free: number[] = [];
    for (let i = 0; i < N; i++) if (!fixed[i]) free.push(i);
    if (!free.length) {
      this.chunkRelaxStats = { ...this.chunkRelaxStats, runs: this.chunkRelaxStats.runs, from_store: N, relaxed: 0 } as any;
      this.drawnStats.skipped++;
      return;
    }
    (this.drawnStats as any).clashed = clashed;
    // G-145: the spatial hash in TYPED arrays -- one key per node, the
    // indices sorted by key, a key -> range map. The Map of 62k little JS
    // arrays it replaces cost ~0.3 s a build and a GC pause after it.
    // Planted `plantMapGrid`: the Map of arrays, as before.
    const keyOf = (i: number) => hash(Math.floor(P[3 * i] / cell), Math.floor(P[3 * i + 1] / cell), Math.floor(P[3 * i + 2] / cell));
    const build = (): any => this.plantMapGrid ? MapGrid.of(N, keyOf) : new TypedGrid(N, keyOf);
    // Overlap, SAMPLED: every pair of a sample of nodes against all their
    // neighbours, as drawn (no safety). Exhaustive, it was one 1 s frame.
    const sampleStep = Math.max(1, Math.floor(N / 3000));
    const overlaps = (): number => {
      const grid = build();
      let o = 0;
      for (let i = 0; i < N; i += sampleStep) {
        const cx = Math.floor(P[3 * i] / cell), cy = Math.floor(P[3 * i + 1] / cell), cz = Math.floor(P[3 * i + 2] / cell);
        for (let ox = -1; ox <= 1; ox++) for (let oy = -1; oy <= 1; oy++) for (let oz = -1; oz <= 1; oz++) {
          for (let q = grid.from(hash(cx + ox, cy + oy, cz + oz)), qe = grid.end; q < qe; q++) { const j = grid.order[q];
            if (j === i) continue;
            if (Math.hypot(P[3 * i] - P[3 * j], P[3 * i + 1] - P[3 * j + 1], P[3 * i + 2] - P[3 * j + 2]) < H[i] + H[j]) o++;
          }
        }
      }
      return o;
    };
    this.drawnStats.free = free.length; this.drawnStats.fixed = N - free.length;
    const t0 = performance.now();
    const before = overlaps();
    let it = 0, grid: any = null, cursor = 0, moved = 0, worst = 0;
    let lastStep = 0;
    const step = () => {
      if (seq !== this.relaxSeq || (this.level !== "chunk" && !this.umapAuthority()) || !this.graph) return;
      const tf = performance.now();
      // Frames far apart (a minimized or hidden window: 1 Hz) are frames no
      // one is watching render, so a slice may take more of each. At 8 ms a
      // frame, 62,384 free nodes x 40 iterations never finished at 1 Hz -- 0
      // runs in 60 s, the chunk view at the raw spacing (G-4, 2026-11-08). On
      // screen the 8 ms budget holds. Planted `plantRelaxFrameBound`.
      const gap = lastStep ? tf - lastStep : 0;
      lastStep = tf;
      // 900 ms, the minimized window's 1 Hz signature -- not 100: an UNFOCUSED
      // but visible window also gets slow frames, and 250 ms slices there were
      // 95 visible stalls over 200 ms in 45 s (G-145, 2026-11-08).
      const budget = (!this.plantRelaxFrameBound && gap > 900) ? this.relaxBackgroundMs : this.relaxBudgetMs;
      if (!grid) { grid = build(); cursor = 0; moved = 0; }
      // Pairs, until this frame's budget is spent; the iteration resumes next frame.
      while (cursor < free.length && performance.now() - tf < budget) {
        const i = free[cursor++];
        const cx = Math.floor(P[3 * i] / cell), cy = Math.floor(P[3 * i + 1] / cell), cz = Math.floor(P[3 * i + 2] / cell);
        for (let ox = -1; ox <= 1; ox++) for (let oy = -1; oy <= 1; oy++) for (let oz = -1; oz <= 1; oz++) {
          for (let q = grid.from(hash(cx + ox, cy + oy, cz + oz)), qe = grid.end; q < qe; q++) { const j = grid.order[q];
            // A free pair is handled once (from its lower index); a fixed
            // neighbour is handled from the free side, which takes it all.
            if (j === i || (!fixed[j] && j < i)) continue;
            let dx = P[3 * j] - P[3 * i], dy = P[3 * j + 1] - P[3 * i + 1], dz = P[3 * j + 2] - P[3 * i + 2];
            let d = Math.hypot(dx, dy, dz);
            const want = S * (H[i] + H[j]);
            if (d >= want) continue;
            if (d < 1e-9) { dx = Math.cos(i * 2.399); dy = Math.sin(i * 2.399); dz = ((i % 7) - 3) / 7; d = Math.hypot(dx, dy, dz); }
            const share = fixed[j] ? 1 : 0.5;
            const push = (want - d) / d * share;
            P[3 * i] -= dx * push; P[3 * i + 1] -= dy * push; P[3 * i + 2] -= dz * push;
            if (!fixed[j]) { P[3 * j] += dx * push; P[3 * j + 1] += dy * push; P[3 * j + 2] += dz * push; }
            moved++;
          }
        }
      }
      worst = Math.max(worst, performance.now() - tf);
      if (cursor < free.length) { requestAnimationFrame(step); return; }
      // The iteration's end: back toward each UMAP point, never past the leash.
      for (const i of free) {
        for (let a = 0; a < 3; a++) P[3 * i + a] += (F[3 * i + a] - P[3 * i + a]) * 0.04;
        const dx = P[3 * i] - F[3 * i], dy = P[3 * i + 1] - F[3 * i + 1], dz = P[3 * i + 2] - F[3 * i + 2];
        const d = Math.hypot(dx, dy, dz), lim = this.relaxMaxShift * H[i];
        if (d > lim) { const f = lim / d; P[3 * i] = F[3 * i] + dx * f; P[3 * i + 1] = F[3 * i + 1] + dy * f; P[3 * i + 2] = F[3 * i + 2] + dz * f; }
      }
      it++;
      grid = null;
      if (moved && it < this.relaxIterations) { requestAnimationFrame(step); return; }
      let maxShift = 0, shifted = 0;
      const save: (string | number)[][] = [];
      // PLUGIN_GOAL 251 (returning nodes; run 4 G-92's writer pairs holeRoom /
      // relax commit): the relax placed a chunk inside its open page's sphere,
      // holeRoom pushed it out, the next relax put it back. The relax honours the
      // same keep-out, so the hole finds it already outside and leaves it.
      // Planted `__domvecPlantRelaxIgnoresHole`.
      const holePages = new Map<string, any>();
      if (this.holeOn() && !(window as any).__domvecPlantRelaxIgnoresHole)
        for (const q of (this.graph as any).graphData().nodes as any[])
          if (q.level === "page" && Number.isFinite(q.__holeR) && Number.isFinite(q.x)) holePages.set(q.url, q);
      nodes.forEach((n, i) => {
        // A page is placed by the map alone; the relax spaces chunks AROUND it. Written here too,
        // it took turns with the map's place every pass (2026-12-07: a page node returning by
        // ~1 unit in 5 checks, writers relax step / glide). Planted `__domvecPlantRelaxMovesPages`.
        if (n.level === "page" && !(window as any).__domvecPlantRelaxMovesPages) return;
        let x = P[3 * i], y = P[3 * i + 1], z = P[3 * i + 2];
        const hp = n.level !== "page" && !n.force ? holePages.get(n.url) : null;
        if (hp) {
          const dx = x - hp.x, dy = y - hp.y, dz = z - (hp.z ?? 0), r = Math.hypot(dx, dy, dz);
          const keep = hp.__holeR + (this.drawnRadiusOf ? this.drawnRadiusOf(n) : H[i]);
          if (r > 1e-9 && r < keep) { const f = keep / r; x = hp.x + dx * f; y = hp.y + dy * f; z = (hp.z ?? 0) + dz * f; }
        }
        // Kept on the chunk when new or moved (PLUGIN_GOAL 108), in the
        // layout's frame (z without the pane's depth squash).
        const was = n.drawnAt;
        if (n.level !== "page" && !String(n.id).startsWith("page:")
            && (!was || Math.hypot(x - was[0], y - was[1], z - was[2]) > 1e-6
                || !Number.isFinite(n.drawnHalf) || Math.abs(n.drawnHalf - H[i]) > 1e-6)) {
          save.push([String(n.id), x, y, z / DEPTH, n.fitX, n.fitY, (n.fitZ ?? 0) / DEPTH, H[i]]);
        }
        n.drawnAt = [x, y, z];
        n.drawnFit = [n.fitX, n.fitY, n.fitZ ?? 0];
        n.drawnHalf = H[i];
        const sh = Math.hypot(x - F[3 * i], y - F[3 * i + 1], z - F[3 * i + 2]);
        if (sh > 1e-6) shifted++;
        maxShift = Math.max(maxShift, sh / H[i]);
        // ONE animator per node: the relax's place ends any glide in flight.
        // A glide left running carried the node on toward its old target the
        // next frame, and the relax wrote it back at the next pass -- G-195's
        // 70 returning nodes while hovering (2026-12-05). Planted
        // `__domvecPlantRelaxKeepsGlide`.
        if (n.__glide && !(window as any).__domvecPlantRelaxKeepsGlide) { delete n.__glide; this.glides.delete(n); }
        if (!this.haloHolds(n, x, y, z)) { goOver(n, x, y, z); n.x = n.fx = x; n.y = n.fy = y; n.z = n.fz = z; }
        n.relaxHalf = H[i];                 // the radius the leash was measured in
      });
      // The end, spread over frames (2026-10-30, G-170 live: one 566 ms
      // frame did it all -- a full re-sync, a 60k-cell overlap grid, a d3
      // reheat and the save). Only POSITIONS changed, so the batch takes the
      // positions write (G-286); the overlap count, the reheat and the save
      // each take a frame of their own. Planted `plantRelaxEndInOneFrame`.
      const ms = Math.round(performance.now() - t0);
      const finish = (after: number) => {
        this.chunkRelaxStats = { runs: this.chunkRelaxStats.runs + 1, iterations: it, ms, nodes: N,
                                 overlaps_before: before, overlaps_after: after, sampled_every: sampleStep,
                                 max_shift_radii: Math.round(maxShift * 100) / 100, moved: shifted,
                                 worst_frame_ms: Math.round(worst * 10) / 10 } as any;
      };
      const post = () => {
        if (save.length && !this.plantNoDrawn) {
          this.drawnStats.posted += save.length;
          void this.sidecar.saveDrawn(save).then((n) => { this.drawnStats.saved += n; });
        }
      };
      if (this.plantRelaxEndInOneFrame) {
        finish(overlaps());
        g.d3ReheatSimulation?.();
        this.batchDirty = true;
        post();
        return;
      }
      this.posDirty = true;
      requestAnimationFrame(() => {
        if (seq !== this.relaxSeq) return;
        finish(overlaps());
        // Two cool ticks move each pick proxy to its node -- a frame later.
        requestAnimationFrame(() => { g.d3ReheatSimulation?.(); window.setTimeout(post, 0); });
      });
    };
    requestAnimationFrame(step);
  }

  // ---- PLUGIN_GOAL 83: idle drift ------------------------------------------

  /**
   * With no reader activity, the scene turns: the camera orbits its target
   * about the vertical, and the colours turn about the grey axis (2026-10-11:
   * "a latent feature that rotates both cartesian and color coordinates slowly
   * but noticeably whenever there is no user activity"). Both are DRAWN, never
   * written: the layout keeps its coordinates and the store its colours, so
   * the moment the reader acts the turn stops where it is and the colours ease
   * back to the fit's own. Activity is the plugin's own reader clock
   * (`__domvecReaderAt`, stamped on every input in the app).
   */
  /** 4 s of quiet, not 20 (2026-10-17: "it could debounce a lot faster"). */
  idleDriftAfterMs = 4000;
  /** Camera orbit, radians a second: a full turn in about 5 minutes. It was
   *  0.063 (100 s) -- "physical rotation could be slower... im feeling dizzy"
   *  (2026-10-12). */
  driftOrbitRate = 0.035;   // "somewhat faster" (2026-10-12): ~3 min a turn
  /** Hue turn, radians a second: the full colour wheel in about 30 s. It was
   *  0.052 (2 minutes) -- "hsv rotation seems pretty slow" (2026-10-12). */
  driftHueRate = 0.8;       // "a lot faster" (2026-10-12): the wheel in ~8 s
  /** Planted: no drift at all. */
  plantNoDrift = false;
  /** T-12 (PLUGIN_GOAL 145): the drift is a TOGGLE, off by default (it redraws
   *  every frame, and stability comes first); remembered per viewer. */
  // ON by default (150, and again 157: "the 3D layout should be rotating ...
  // there's no rotation happening at all"). A NEW key: the old one held an
  // "off" from the T-12 days, and it silently kept the drift off for good --
  // nothing on screen said so. The bar's drift button shows and flips it.
  static DRIFT_KEY = "domvec-idle-drift-2";
  get driftEnabled(): boolean { try { return window.localStorage.getItem(GraphView.DRIFT_KEY) !== "off"; } catch { return true; } }
  set driftEnabled(on: boolean) { try { window.localStorage.setItem(GraphView.DRIFT_KEY, on ? "on" : "off"); } catch { /* per session then */ } this.driftButton?.setText(on ? "drift ●" : "drift ○"); }
  driftButton: HTMLElement | null = null;
  plantDriftDefaultOn = false;
  /** Planted: a standing query stops the drift, as it did. */
  plantDriftStopsOnSearch = false;
  driftStats = { active: false, turned: 0, hue: 0, started: 0, stopped: 0 };
  /** Set by the drift's own check: drift although a check is running. */
  driftInCheck = false;
  /**
   * **Smaller at full view** (G-206, 2026-10-17, the reader's answer for
   * G-94: "Shrink nodes when the whole corpus is in frame, back to full size
   * when zoomed in"). Pages buried behind pages at full view are spaced fine
   * in 3D -- 0 of 179 buried pairs within 2 radii -- they line up in depth
   * inside site clusters; drawing smaller there uncovers them. DISPLAY only:
   * a uniform in the batch's shaders, so the layout, the colliders and the
   * stored places never change with zoom. Full size at a quarter of the
   * full-view distance or closer, `zoomMin` at it or beyond, eased in log
   * distance between. Planted: `plantNoZoomScale`.
   */
  zoomMin = 0.5;
  zoomScale = 1;
  /** The camera's distance to its target when the whole cloud was framed. */
  fullViewDist = 0;
  plantNoZoomScale = false;
  /** Planted: the transparent canvas over the pane's grey, as before. */
  plantGreyBackground = false;
  /** Planted (G-207): the chunk glow off -- orbs only reflect, as before. */
  plantNoHalo = false;
  plantCanvasHaloArea = false;
  plantNoNearShrink = false;
  nearShrinkAt = 40;
  /** Planted (159): 152's near shrink -- from 12 radii, linear, floor 0.25. */
  plantNearOld = false;
  /** Planted (159): the presented picture capped at 28 px like every other. */
  plantSmallPresented = false;
  private cloudAreaAt = 0;
  private cloudArea = 0;
  private cloudHaloPx = 0;
  private zoomTick(g: any): void {
    if (!this.batch) return;
    // The glow's pixel floor needs pixels -> view units (G-207).
    const cam0 = g.camera();
    if (this.canvasEl && cam0?.projectionMatrix) {
      const W = this.canvasEl.clientWidth, H = this.canvasEl.clientHeight;
      // The area the cloud COVERS on screen, at every drawn frame, so that the
      // glow goes with a zoom (331: "glowing updates only at the end of zooming";
      // planted `__domvecPlantLateGlow`: twice a second, as before) (137(6), seen
      // 2026-11-08 at 931 nodes): the glow was divided by halos per pixel of
      // the whole canvas, but a few hundred nodes in a small region stack far
      // deeper there and summed to a white mass. The 10-90% box of a sample's
      // projections, floored at 5% of the canvas. Planted `plantCanvasHaloArea`.
      if (!(window as any).__domvecPlantLateGlow || performance.now() - this.cloudAreaAt > 500) {
        this.cloudAreaAt = performance.now();
        const ns = g.graphData().nodes as any[];
        const step = Math.max(1, Math.floor(ns.length / 300));
        const xs: number[] = [], ys: number[] = [];
        const v = new THREE.Vector3();
        // Each glow's REAL size on screen (the shader's: orb x zoom x haloK,
        // floored at haloMinPx), summed -- not the floor alone, which read
        // 0.28 halos a pixel over a white mass.
        const pxPerUnit = H * cam0.projectionMatrix.elements[5] / 2;
        const b: any = this.batch;
        let haloPx = 0;
        for (let i = 0; i < ns.length; i += step) {
          const n = ns[i]; if (!Number.isFinite(n.x)) continue;
          v.set(n.x, n.y, n.z || 0).project(cam0);
          if (v.z > 1) continue;
          xs.push((v.x + 1) * W / 2); ys.push((1 - v.y) * H / 2);
          const dist = Math.hypot(n.x - cam0.position.x, n.y - cam0.position.y, (n.z || 0) - cam0.position.z);
          const r = Math.max(b.haloMinPx / 2, this.drawnRadiusOf(n) * (b.zoom || 1) * b.haloK * pxPerUnit / Math.max(dist, 1e-6));
          haloPx += Math.PI * r * r * step;
        }
        this.cloudHaloPx = haloPx;
        if (xs.length > 4) {
          xs.sort((a, b) => a - b); ys.sort((a, b) => a - b);
          const q = (a: number[], f: number) => a[Math.floor(f * (a.length - 1))];
          const bw = Math.min(W, Math.max(0, q(xs, 0.9) - q(xs, 0.1)) * 1.25), bh = Math.min(H, Math.max(0, q(ys, 0.9) - q(ys, 0.1)) * 1.25);
          this.cloudArea = Math.max(0.05 * W * H, bw * bh);
        } else this.cloudArea = W * H;
      }
      this.batch.setViewport(H, cam0.projectionMatrix.elements[5], W, this.plantCanvasHaloArea ? 0 : this.cloudArea, this.plantCanvasHaloArea ? 0 : this.cloudHaloPx);
    }
    this.batch.setHalo(!this.plantNoHalo);
    // PLUGIN_GOAL 152: a node or picture nearer the camera than `nearShrinkAt`
    // of ITS OWN radii shrinks with its distance (never under a quarter) --
    // close-up clumping opened locally. Relative to the focus distance it shrank
    // the whole cloud after "recentre" and the graph vanished (2026-11-08).
    // Planted `plantNoNearShrink`.
    // 159: from 40 radii out, on a square-root curve, never under 0.4.
    const bb: any = this.batch;
    if (this.plantNearOld) { bb.nearMin = 0.25; bb.nearPow = 1; } else { bb.nearMin = 0.4; bb.nearPow = 0.5; }
    // The hovered node's picture, larger (159: "a little too much shrinkage");
    // planted `plantSmallPresented`: 22-28 px, as before.
    // 161: the widths are PIC_PX's, set in one place (64/140 here held them
    // back from the batch's own every frame).
    if (this.plantSmallPresented) { bb.presentMinPx = 22; bb.presentMaxPx = 28; } else { bb.presentMinPx = PIC_PX.shownMin; bb.presentMaxPx = PIC_PX.shownMax; }
    this.batch.setNear(this.plantNoNearShrink ? 0 : (this.plantNearOld ? 12 : this.nearShrinkAt));
    let f = 1;
    if (!this.plantNoZoomScale && this.fullViewDist > 0) {
      const cam = g.camera(), t = g.controls()?.target;
      const d = t ? cam.position.distanceTo(t) : cam.position.length();
      const near = this.fullViewDist / 4;
      const k = Math.min(1, Math.max(0, Math.log(d / near) / Math.log(this.fullViewDist / near)));
      f = 1 + (this.zoomMin - 1) * k;
    }
    // Followed in a tenth of a second: a flight begins with the point looked at put elsewhere in one frame ("recentre": 1,749
    // units away, then 1,078), and every orb was 43% larger in that frame (334). Planted `__domvecPlantSizeCut`: at once.
    const now = performance.now(), to = f;
    if (!(window as any).__domvecPlantSizeCut) f = this.zoomScale + (to - this.zoomScale) * (1 - Math.exp(-Math.min(34, now - this.zoomAt) / 120));
    if (Math.abs(to - f) < 2e-3) f = to;
    this.zoomAt = now;
    this.batch.setZoom(f);
    if (Math.abs(f - this.zoomScale) < 1e-3) return;
    // Picking follows what is drawn: the proxies refit early on a real change.
    if (Math.abs(f - this.zoomScale) > 0.1 * this.zoomScale) this.fitProxyAt = 0;
    this.zoomScale = f;
  }

  private zoomAt = 0;
  private sizedBy = 0;
  /** The orbs' size is worked out again when pieces come in or the view is drawn again (`unitVal`, the layout's own spacing): drawn
   *  with it at once, not at the next full pass, and each piece goes over to it (`sizeOf` in scenebatch.ts). */
  private sizeTick(g: any): void {
    if (!this.batch) return;
    const by = g.nodeRelSize() * (this.level === "chunk" && !this.plantSizedInChunkView ? Math.cbrt(Math.max(this.unitVal(), 1e-9)) : 1);
    if (by !== this.sizedBy) { this.sizedBy = by; this.batchDirty = true; }
    if (this.batch.linksGoOver) this.batch.drawLinkStrength();
  }

  private driftAt = 0;
  /** Planted (G-156 reopened): each frame's step capped at 0.1 s, as before. */
  plantDriftCap = false;
  plantDriftWorldAxis = false;
  private idleDrift(g: any, now: number): void {
    if (!this.batch) return;
    // REAL time between frames (G-156, reopened 2026-11-02 by "rotating xyzhsv
    // stalls out after some time"): an unfocused or covered window draws a few
    // frames a second, and the 0.1 s cap turned the drift at a tenth of its
    // rate there -- the flight had the same bug (`agent.tick`). A gap over
    // 1.5 s is a paused window: skipped, so the turn resumes without a jump.
    const gap = this.driftAt ? (now - this.driftAt) / 1000 : 0;
    const dt = this.plantDriftCap ? Math.min(0.1, gap) : (gap <= 1.5 ? gap : 0);
    this.driftAt = now;
    const readerAt = (window as any).__domvecReaderAt || 0;
    const idle = Date.now() - readerAt >= this.idleDriftAfterMs;
    const visible = !!this.canvasEl && this.canvasEl.offsetWidth > 0;
    // Not under a check or a stress run (their idle is not the reader's, and a
    // turning camera moves every screen position they measure) -- unless the
    // drift's own check asks for it.
    const w: any = window;
    const checking = (!!w.__domvec?.verify?.state?.()?.running || !!w.__domvecStressing) && !this.driftInCheck;
    // A standing query does NOT stop it (2026-10-11: "lets standardize the
    // latent glowing glass orbs as the default, with the light sources
    // adjusting per the query scroll window. pls dont forget about the
    // rotating xyzhsv"): the lights ride on the turning scene. Gated on the
    // search, it never ran once a query had been typed. Planted: gated again.
    // Never while the craft is under way: a flight or a plan in play owns the
    // camera (2026-11-08: drift back on by default turned the camera under
    // flights -- G-271/G-283/G-285 ended 400-650 units short).
    const ag: any = this.agent;
    const flying = !!ag && (!!ag.target || ag.playing || Math.hypot(ag.vel?.x || 0, ag.vel?.y || 0, ag.vel?.z || 0) > 1e-3);
    // The check flag lifts only the "a check is running" gate, never the
    // reader's own setting: lifting both is how G-156 passed for weeks while
    // a stored "off" kept the drift off for the reader (2026-11-14).
    const on = idle && visible && !checking && !flying && !this.plantNoDrift && (this.driftEnabled || this.plantDriftDefaultOn)
      && !(this.plantDriftStopsOnSearch && this.searchState);
    if (on !== this.driftStats.active) {
      this.driftStats.active = on;
      if (on) this.driftStats.started++; else this.driftStats.stopped++;
    }
    if (on && dt > 0) {
      const cam = g.camera(), ctl = g.controls();
      const tgt = ctl && ctl.target ? ctl.target : { x: 0, y: 0, z: 0 };
      const a = this.driftOrbitRate * dt;
      // About the camera's OWN up (325, "drifting effects broke"): about the world's vertical, a view from above (the
      // trackball turns freely) hardly moved. Level, the two are one. Planted `plantDriftWorldAxis`.
      const off = cam.position.clone().sub(tgt), axis = this.plantDriftWorldAxis ? new THREE.Vector3(0, 1, 0)
        : cam.up.clone().addScaledVector(off, -cam.up.dot(off) / Math.max(off.lengthSq(), 1e-9)).normalize();
      cam.position.copy(off.applyAxisAngle(axis, -a)).add(tgt);
      cam.lookAt(tgt.x, tgt.y, tgt.z);
      this.driftStats.turned += a;
      this.batch.setHue((this.batch.hue + this.driftHueRate * dt) % (2 * Math.PI));
    } else if (this.batch.hue !== 0 && dt > 0) {
      // Back to the fit's colours the short way round, in about a second.
      let h = this.batch.hue;
      if (h > Math.PI) h -= 2 * Math.PI;
      const step = Math.sign(h) * Math.min(Math.abs(h), 3.2 * dt);
      h -= step;
      this.batch.setHue(Math.abs(h) < 1e-3 ? 0 : (h + 2 * Math.PI) % (2 * Math.PI));
    }
    this.driftStats.hue = Math.round(this.batch.hue * 1000) / 1000;
  }

  /**
   * The pixel ratio follows the frame time (2026-10-11: "node hover and
   * image/glow features ... noticeably slow latency" -- chunk view drew 70 ms
   * frames at ratio 1.5 while the pointer moved, 47% of the time native and
   * GPU: every glass orb is blended per pixel). Over the last 40 frames, a
   * median above 28 ms drops the ratio to 1; under 12 ms for 5 s puts the
   * screen's own ratio back. Planted: the ratio never moves.
   */
  plantFixedPixelRatio = false;
  dprStats = { drops: 0, restores: 0, ratio: 0 };
  private dprCheckAt = 0;
  private dprFastSince = 0;
  private adaptPixelRatio(g: any, now: number): void {
    if (this.plantFixedPixelRatio || now - this.dprCheckAt < 500 || this.frameGaps.length < 40) return;
    this.dprCheckAt = now;
    const r = g.renderer();
    const recent = this.frameGaps.slice(-40).sort((a, b) => a - b);
    const p50 = recent[20];
    const screen = window.devicePixelRatio || 1, cur = r.getPixelRatio();
    if (p50 > 28 && cur > 1) {
      r.setPixelRatio(1); this.dprStats.drops++; this.dprFastSince = 0;
    } else if (p50 < 12 && cur < screen) {
      if (!this.dprFastSince) this.dprFastSince = now;
      else if (now - this.dprFastSince > 5000) { r.setPixelRatio(screen); this.dprStats.restores++; this.dprFastSince = 0; }
    } else this.dprFastSince = 0;
    this.dprStats.ratio = r.getPixelRatio();
  }

  /** Static scene ancestors whose matrices were composed once and frozen. */
  frozenAncestors = 0;
  /** Something drawn changed since the last batch sync (see the frame loop). */
  private batchDirty = true;
  /** The forces moved nodes since the last write (positions only). */
  private posDirty = false;
  /** Pictures placed in the atlas since the last frame. */
  private placedSrcs = new Set<string>();
  /** Planted (item 44): every engine tick a full sync, as before. */
  plantFullSyncOnTick = false;
  /** Planted (item 44): every picture placed a full sync, as before. */
  plantSyncPerPicture = false;
  /** Planted (item 44): the large graph's safety net a full sync every 2 s, as before. */
  plantNetFullSync = false;
  private netCursor = 0;
  /** How long one rolling pass of the safety net takes on a large graph, ms. */
  rollMs = 6000;
  private netAt = 0;
  private batchSyncedAt = 0;
  /** Planted (2026-10-11): the batch rewritten every frame, changed or not. */
  plantSyncEveryFrame = false;
  batchStats = { synced: 0, skipped: 0, moved: 0, pictures: 0, rolled: 0 };
  /** Planted (2026-10-11): pick proxies recompose their matrix every frame. */
  plantProxyAutoMatrix = false;
  /** Planted (2026-10-11): proxies take part in three.js's per-frame world-matrix pass. */
  plantProxyWorldPass = false;

  /** Planted (2026-10-11): chunk view keeps the pages view's forces. */
  plantChunkForces = false;
  /** True while the drawn view is chunk view, positioned by UMAP alone. */
  umapOnly = false;

  /** Planted (2026-10-11): the all-pairs nearest-neighbour scan that froze the app. */
  plantAllPairsSpacing = false;
  /** Planted (2026-10-11): shrinking with no floor -- nodes down to specks. */
  plantSpecks = false;
  spacingStats = { runs: 0, ms: 0, nodes: 0 };

  /** Planted: the spacing verdicts by the string-keyed grid and array
   *  coordinates, as before 2026-10-24 (4.05 s a run at 97k nodes). */
  plantSlowSpacing = false;

  /**
   * Each node's allowed drawn radius, or NaN where it keeps its own: a node
   * whose nearest neighbour is nearer than `drawn / 0.45` shrinks to 0.45 of
   * that distance (never below `MIN_SPACING_SHARE` of itself).
   *
   * Through a grid of cells `typical / 0.45` wide, searching the cells within
   * a node's reach (2026-10-11: all pairs was 530 million distances, 34 s).
   * **Integer cell keys, typed coordinates, squared distances** (2026-10-24:
   * entering chunk view, 97k nodes, the window froze ~30 s -- this ran 4.05 s
   * a time, three times, building ~2.6 million key strings and a coordinate
   * array per lookup). Two cells may share a key; that only ADDS candidates
   * from outside the search cube, which are never nearer than the reach, so
   * no verdict changes -- the live check compares the two node by node.
   */
  spacingAllowed(nodes: any[], drawnOf: number[], slow = false): Float64Array {
    const n = nodes.length;
    const out = new Float64Array(n).fill(NaN);
    const sorted = drawnOf.filter((r) => r > 0).sort((x, y) => x - y);
    const typical = sorted.length ? sorted[Math.floor(sorted.length * 0.9)] : 1;
    const cell = Math.max(1e-3, typical / 0.45);
    const floorShare = this.plantSpecks ? 0 : MIN_SPACING_SHARE;
    if (slow) {
      const at = (a: any) => [a.x ?? 0, a.y ?? 0, a.z ?? 0];
      const grid = new Map<string, number[]>();
      const keyOf = (x: number, y: number, z: number) => `${Math.floor(x / cell)},${Math.floor(y / cell)},${Math.floor(z / cell)}`;
      if (!this.plantAllPairsSpacing) {
        nodes.forEach((a, i) => { const [x, y, z] = at(a); const k = keyOf(x, y, z); const l = grid.get(k); if (l) l.push(i); else grid.set(k, [i]); });
      }
      const placed = (a: any) => Number.isFinite((a.x ?? 0) + (a.y ?? 0) + (a.z ?? 0));
      for (let i = 0; i < n; i++) {
        const drawn = drawnOf[i];
        if (drawn <= 0 || !placed(nodes[i])) continue;
        const reach = drawn / 0.45;
        const [ax, ay, az] = at(nodes[i]);
        let nearest = Infinity;
        const rings = Math.ceil(reach / cell);
        if (this.plantAllPairsSpacing || Math.pow(2 * rings + 1, 3) > n) {
          for (let j = 0; j < n; j++) {
            if (i === j || !placed(nodes[j])) continue;
            const [bx, by, bz] = at(nodes[j]);
            const d = Math.hypot(ax - bx, ay - by, az - bz);
            if (d > 1e-6 && d < nearest) nearest = d;
          }
        } else {
          const cx = Math.floor(ax / cell), cy = Math.floor(ay / cell), cz = Math.floor(az / cell);
          for (let ox = -rings; ox <= rings; ox++) for (let oy = -rings; oy <= rings; oy++) for (let oz = -rings; oz <= rings; oz++) {
            for (const j of grid.get(`${cx + ox},${cy + oy},${cz + oz}`) || []) {
              if (j === i) continue;
              const [bx, by, bz] = at(nodes[j]);
              const d = Math.hypot(ax - bx, ay - by, az - bz);
              if (d > 1e-6 && d < nearest) nearest = d;
            }
          }
        }
        if (!Number.isFinite(nearest)) continue;
        const allowed = Math.max(nearest * 0.45, drawn * floorShare);
        if (drawn > allowed * (1 + 1e-9)) out[i] = allowed;
      }
      return out;
    }
    const xs = new Float64Array(n), ys = new Float64Array(n), zs = new Float64Array(n);
    const cxs = new Int32Array(n), cys = new Int32Array(n), czs = new Int32Array(n);
    const key = (x: number, y: number, z: number) => (Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(z, 83492791));
    const grid = new Map<number, number[]>();
    const unplaced = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      const a = nodes[i];
      xs[i] = a.x ?? 0; ys[i] = a.y ?? 0; zs[i] = a.z ?? 0;
      cxs[i] = Math.floor(xs[i] / cell); cys[i] = Math.floor(ys[i] / cell); czs[i] = Math.floor(zs[i] / cell);
      // An UNPLACED node (NaN position) has no room and takes none (G-254):
      // an Int32Array turns NaN into 0, which filed it in the origin's cell
      // as a neighbour of whatever really sits there -- 7 of 844 verdicts
      // differed from the old path, which kept it in a "NaN" cell of its own.
      if (!Number.isFinite(xs[i] + ys[i] + zs[i])) { unplaced[i] = 1; continue; }
      if (this.plantAllPairsSpacing) continue;
      const k = key(cxs[i], cys[i], czs[i]);
      const l = grid.get(k); if (l) l.push(i); else grid.set(k, [i]);
    }
    const EPS2 = 1e-12;
    for (let i = 0; i < n; i++) {
      const drawn = drawnOf[i];
      if (drawn <= 0 || unplaced[i]) continue;
      const reach = drawn / 0.45;
      const ax = xs[i], ay = ys[i], az = zs[i];
      let near2 = Infinity;
      const rings = Math.ceil(reach / cell);
      if (this.plantAllPairsSpacing || Math.pow(2 * rings + 1, 3) > n) {
        for (let j = 0; j < n; j++) {
          if (i === j || unplaced[j]) continue;
          const dx = ax - xs[j], dy = ay - ys[j], dz = az - zs[j];
          const d2 = dx * dx + dy * dy + dz * dz;
          if (d2 > EPS2 && d2 < near2) near2 = d2;
        }
      } else {
        const cx = cxs[i], cy = cys[i], cz = czs[i];
        for (let ox = -rings; ox <= rings; ox++) for (let oy = -rings; oy <= rings; oy++) for (let oz = -rings; oz <= rings; oz++) {
          const l = grid.get(key(cx + ox, cy + oy, cz + oz));
          if (!l) continue;
          for (let q = 0; q < l.length; q++) {
            const j = l[q];
            if (j === i) continue;
            const dx = ax - xs[j], dy = ay - ys[j], dz = az - zs[j];
            const d2 = dx * dx + dy * dy + dz * dz;
            if (d2 > EPS2 && d2 < near2) near2 = d2;
          }
        }
      }
      if (!Number.isFinite(near2)) continue;
      const allowed = Math.max(Math.sqrt(near2) * 0.45, drawn * floorShare);
      // MATERIALLY over its room (G-254): a node the last pass already fitted
      // sits at drawn == allowed to the last bits, where hypot and sqrt round
      // differently -- 7-49 verdicts flipped between the two paths, and a
      // fitted node was re-shrunk by a rounding error on every settle.
      if (drawn > allowed * (1 + 1e-9)) out[i] = allowed;
    }
    return out;
  }

  private fitRadiiToSpacing(): boolean {
    if (!this.graph) return false;
    const data: any = this.graph.graphData();
    const nodes = data.nodes as any[];
    if (nodes.length < 2) return false;
    const relSize = (this.graph as any).nodeRelSize?.() ?? 1;
    const media = this.media();
    let changed = false;
    const t0 = performance.now();
    // Each node's nearest neighbour, through a grid (2026-10-11, the freeze:
    // the all-pairs scan was 23k x 23k = 530 million distances, 34 s on the
    // main thread every time the engine stopped). A node only needs its
    // neighbours within `drawn / 0.45` -- farther, and it is not shrunk -- so
    // the search covers that radius and no more, and the verdict is exactly
    // the all-pairs one. Planted: the all-pairs scan.
    // As DRAWN: `nodeScale` (G-188) enlarges every node, and spacing that
    // ignored it left crowded nodes a quarter wider than their room -- they
    // overlapped (G-94). Measured scaled, a node is larger where there is
    // room and shrinks to fit where there is not.
    // ...and AS DRAWN means the batch's own size (`drawnRadiusOf`), page
    // scale and pictures in it (2026-10-30): with `nodeScale` alone a page
    // drawn 5x larger was spaced as if it were not.
    const scale = this.plantUnscaledSpacing ? 1 : this.nodeScale;
    const drawnOf = nodes.map((a) => this.plantUnscaledSpacing || this.plantPagesOverlap
      ? drawnRadius(a, relSize, media) * scale : this.drawnRadiusOf(a));
    const allowedOf = this.spacingAllowed(nodes, drawnOf, this.plantSlowSpacing);
    // A PAGE is fitted to the room between PAGES. It was exempt from this
    // pass, because measured against everything its own chunks -- which hang
    // right around it -- shrank it to their spacing and undid `pageScale`;
    // exempt, 1,187 of 1,248 drawn pages overlapped a neighbour (G-4, G-21,
    // 2026-10-30, once the radius was the drawn one). Measured against the
    // other pages only, a page stays large beside its chunks and clear of
    // the next page. Planted `plantPagesOverlap`: exempt, as before.
    const pageAllowed = new Map<number, number>();
    if (!this.plantSmallPages && !this.plantPagesOverlap) {
      const idx: number[] = [];
      nodes.forEach((a, i) => { if (a.level === "page" && !a.force) idx.push(i); });
      if (idx.length > 1) {
        const got = this.spacingAllowed(idx.map((i) => nodes[i]), idx.map((i) => drawnOf[i]), this.plantSlowSpacing);
        idx.forEach((i, k) => pageAllowed.set(i, got[k]));
      } else if (idx.length === 1 && nodes.length > 1) {
        // A single-page workspace with unfolded chunks: cap the page node
        // against its own chunks so it cannot sit at raw fallback size over them.
        const pi = idx[0];
        pageAllowed.set(pi, Math.min(drawnOf[pi], allowedOf[pi] * this.pageScale));
      }
    }
    for (let i = 0; i < nodes.length; i++) {
      const a = nodes[i];
      const isPage = a.level === "page" && !this.plantSmallPages;
      if (isPage && this.plantPagesOverlap) continue;
      const allowed = isPage ? (pageAllowed.get(i) ?? NaN) : allowedOf[i];
      if (Number.isNaN(allowed)) continue;
      // `val` is radius cubed, so a radius scale of k is k^3 on val.
      if (a.valFull === undefined) a.valFull = a.val;
      a.val = Math.max((a.val ?? 1) * Math.pow(allowed / drawnOf[i], 3), 1e-4);
      changed = true;
    }
    this.spacingStats = { runs: this.spacingStats.runs + 1, ms: Math.round(performance.now() - t0), nodes: nodes.length };
    // Chunk view's one size is the median of these: read it again.
    if (changed) this.unitValAt.at = 0;
    if (changed) {
      // **Refresh the SIZES, not the graph.** `graphData(data)` re-feeds the
      // layout engine and resets the cooldown, so calling this when the
      // simulation settles would restart it and call this again -- a loop
      // that never cools. Re-setting the accessor redraws the spheres and
      // leaves the engine alone.
      this.graph.nodeVal(this.graph.nodeVal());
      this.sayCounts();
    }
    return changed;
  }

  /** One patricia step, returning what it added. */
  private async unfoldStep(node: any): Promise<any[]> {
    if (!this.graph || !node || !node.url) return [];
    // A branch opened inside another branch inherits its territory: its
    // anchor is that branch's own position and its room a share of that
    // branch's room. `1/sqrt(siblings)` because children fill an AREA
    // inside their parent's ball, not a length; dividing the radius by
    // the count shrinks deep levels to dots far faster than the geometry
    // requires.
    // **Only a BRANCH passes down a territory.** A page node carries a
    // small `room` too, but that is the leash holding it at its fit
    // position (`D-27`), not a region its contents live in -- and reading
    // it as one handed the very first step a territory of 8 world units
    // instead of 48, which drew every node in the expansion at 2px.
    const parentRoom = node.level === "page" ? 0 : (node as any).room;
    let inherit: { anchor: number[]; room: number } | null =
      parentRoom && (node as any).anchorPos
      ? {
          anchor: [node.x ?? 0, node.y ?? 0, node.z ?? 0],
          // **Half the parent's radius, floored.** The first version
          // divided by `sqrt(members)` -- the chunks a branch STANDS for,
          // routinely hundreds -- so a depth-2 territory came out at 0.1
          // world units and every node drew as a 0.5px speck. `members` is
          // a statement about the subtree's size, not about how many
          // siblings have to share a ball. Halving per level is the
          // geometric relation that actually holds: children with their own
          // contents fit inside their parent with room to spare, and three
          // levels still leave a quarter of the page's territory.
          room: Math.max(parentRoom * 0.5, 8),
        }
      : null;
    // **A page anchors its own unfolding.** The sidecar answers from
    // `_PAGE_POS`, an in-process table written by whichever fit ran last,
    // while `/layout` can serve a STORED layout built by an earlier one.
    // Measured inside a single process: the layout and the pane agreed the
    // page sat at [-203.5, -192.5, -111.5] and the unfold anchored at
    // [-178.8, 248.8, 130.7] -- 504 units away, so every branch hung in the
    // middle of the corpus rather than on its page. That is the whole of
    // "nodes way too jumbled": the expansion measured 553 units across
    // against a territory of 52.7, and only 10 of 161 nodes read as
    // outside "their" room because the room was centred somewhere else.
    //
    // `D-22`'s family -- a stale fit answering for the wrong corpus -- and
    // the fix that closes the family rather than the instance is to stop
    // keeping two answers. The pane cannot drift from itself.
    if (node.level === "page") {
      const at = [node.fitX ?? node.x ?? 0,
                  node.fitY ?? node.y ?? 0,
                  node.fitZ ?? node.z ?? 0];
      // `_room_around`'s own rule, against the pages actually on screen:
      // 0.45 of the way to the nearest one is the largest radius that
      // cannot reach a neighbour's centre.
      let gap = Infinity;
      for (const other of (this.graph.graphData() as any).nodes) {
        if (other === node || other.level !== "page") continue;
        const d = Math.hypot((other.fitX ?? 0) - at[0],
                             (other.fitY ?? 0) - at[1],
                             (other.fitZ ?? 0) - at[2]);
        if (d > 1e-6 && d < gap) gap = d;
      }
      inherit = {
        anchor: at,
        room: Number.isFinite(gap) ? Math.max(gap * 0.45, 12) : 90,
      };
    }
    const got = await this.sidecar.unfold(
      node.url, node.path || "", this.space,
      inherit?.anchor, inherit?.room);
    const nodes = (got && (got.nodes as LayoutNode[])) || [];
    if (!nodes.length) return [];

    const data: any = this.graph.graphData();
    const hub = data.nodes.find((n: any) => n.id === node.id);
    const known = new Set(data.nodes.map((n: any) => n.id));
    const opened: any[] = [];
    for (const incoming of nodes) {
      if (!incoming || !incoming.cid || known.has(incoming.cid)) continue;
      if (this.takeUnit(String(incoming.cid), (incoming as any).pos ?? [(incoming as any).x, (incoming as any).y, (incoming as any).z], (incoming as any).hsv)) continue;
      const built = this.nodeFrom(incoming);
      opened.push(built);
    }
    // A new array, never pushed in place (D-38; see `addEdges`).
    if (opened.length) data.nodes = data.nodes.concat(opened);
    // An opened container is still a CONTAINER, and this used to shrink it
    // to the smallest thing it revealed.
    //
    // The reasoning was that an open page no longer stands for its chunks
    // because they are on screen, so a full-size sphere would be a lid over
    // them. True of the lid; false of the size. Measured in the live pane
    // with two pages open: the hubs sat at `val` 1, a drawn radius of
    // **5.78** world units, while the chunks they had just opened into drew
    // at **17.24** at the median -- three times larger. The container was
    // the smallest object in its own neighbourhood, which is the nesting
    // the goal asks for turned inside out.
    //
    // So the lid is what goes, not the size: `image` is dropped, and the
    // branches now arrive sized in the page's OWN unit (sqrt of the chunks
    // each stands for, see `layout._room_around`), so a branch cannot
    // exceed the page it came out of -- `members <= chunks` is a property
    // of the trie, not a number anyone tuned.
    // **Scaled to fit the territory, keeping the trie's proportions.**
    //
    // `layout._room_around` gives this unfolding a ball; the branches have
    // to pack into it. Thirty-one branches at their natural size needed
    // roughly 47 units of radius against the 19 they were given, so the
    // collider pushed them out to 275 -- past a neighbouring page 80 units
    // away. A boundary and a collider that disagree do not negotiate.
    //
    // The packing estimate is the usual one: n spheres of radius r occupy
    // about `1.6 * r * cbrt(n)` of radius once loosely packed. Solving for r
    // gives the largest a branch may be drawn. Only ever shrinks -- a small
    // unfolding with room to spare keeps the size the trie asked for, so
    // this cannot inflate anything.
    //
    // Relative size is preserved because every branch is scaled by the same
    // factor: a branch covering 400 chunks still draws larger than one
    // covering 4, which is the statement `val` is making.
    if (opened.length > 1) {
      const room = opened[0]?.room;
      const relSize = (this.graph as any).nodeRelSize?.() ?? 1;
      // **The application's own radius function, not a reimplementation.**
      // `cbrt(val) * relSize` is the radius of a PLAIN node; one showing a
      // picture is drawn at 1.75x that, and sizing against the smaller
      // number left every image-bearing branch overlapping its neighbour --
      // 12 pairs, enough for the collider to shove the interior outward and
      // turn the fit's uniform ball (cv 0.289) into a shell (cv 0.153).
      // `G-21` was filed for exactly this mistake in a live check, which
      // wrote its own `drawnRadius` and invented 49 overlaps.
      const media = this.media();
      const radiusOf = (n: any) => drawnRadius(n, relSize, media);
      // **The smallest gap the fit actually left**, not an estimate of how
      // many spheres would pack into the territory. These nodes are placed,
      // not packed: the only question is whether each is small enough to sit
      // where the projection put it without touching its neighbour.
      let closest = Infinity;
      for (let i = 0; i < opened.length; i++) {
        for (let j = i + 1; j < opened.length; j++) {
          const a = opened[i];
          const b = opened[j];
          const d = Math.hypot((a.x ?? 0) - (b.x ?? 0),
                               (a.y ?? 0) - (b.y ?? 0),
                               (a.z ?? 0) - (b.z ?? 0));
          if (d > 1e-6 && d < closest) closest = d;
        }
      }
      const biggest = opened.reduce(
        (m: number, n: any) => Math.max(m, radiusOf(n)), 0);
      // Half the gap, less the margin the collider adds on each side.
      let allowed = Number.isFinite(closest)
        ? closest / (2 * COLLIDER_SAFETY) : biggest;
      // Never shrink to nothing because one pair landed on top of each
      // other; there the collider should act, and separating one pair is a
      // better outcome than an unfolding nobody can see.
      if (room && room > 0) allowed = Math.max(allowed, room * 0.06);
      if (biggest > allowed && biggest > 0) {
        // `val` is radius cubed, so a radius scale of `k` is `k^3` on val.
        const k = Math.pow(allowed / biggest, 3);
        for (const n of opened) n.val = Math.max((n.val ?? 1) * k, 1e-3);
      }
    }
    if (hub) {
      hub.unfolded = true;
      if (hub.valFull === undefined) hub.valFull = hub.val;
      // **Bound to the territory it is the centre of.** Without this the
      // branches stayed put and the page walked: 18.1 units of reach from
      // the anchor, 283.8 from the hub, on the same unfolding. A quarter of
      // the branches' own room leaves the collider enough slack to separate
      // it from a neighbour without letting it leave.
      if (opened.length && opened[0]?.room) {
        hub.anchorPos = [hub.fitX, hub.fitY, hub.fitZ];
        hub.room = opened[0].room * 0.25;
      }
      // A billboard is drawn at the panel edge rather than at `val`, so
      // leaving the image would leave exactly the lid this removes.
      delete hub.image;
    }
    this.addEdges(data, got?.edges);
    this.graph.graphData(data);
    this.graph.d3ReheatSimulation();
    this.sayCounts();
    return opened;
  }

  /**
   * Take chunks captured after the fit into the picture already on screen.
   *
   * `G-34`: a reader browsing with the sensor running produces chunks
   * continuously, and the pane has to show them without rebuilding. The
   * sidecar places them with `Projection.transform` -- the same fit, not a
   * new one -- so what arrives here is already in this cloud's coordinates.
   *
   * **Reheating is cheap here, and that is a property of the design rather
   * than luck.** Collision is the only force running (`G-20`), and collision
   * acts on a node only when something is inside its radius. Measured cold:
   * 2,302 of 5,337 nodes sit exactly where the fit put them, feeling nothing.
   * So a reheat after three new nodes arrive settles those three and their
   * immediate neighbours, and leaves the rest of the cloud untouched -- where
   * a charge or a link force would have shaken all 5,337.
   *
   * A chunk that was REWRITTEN moves. Its text changed, so its embedding
   * changed, so the fit puts it somewhere else, and pretending otherwise
   * would leave a node standing where its old meaning used to be.
   */
  absorb(incoming: LayoutNode[],
         edges?: { source: string; target: string }[],
         traceId?: string, opts: { pagesOnly?: boolean; keep?: Set<string> } = {}):
      { added: number; moved: number; edges: number } {
    if (incoming?.some((n: any) => this.isNote(n.url))) { this.toEgo(); incoming = incoming.filter((n: any) => !this.isNote(n.url)); }
    // New nodes from the store: a standing query is re-ranked at once (item 106).
    if (this.followQuery && incoming && incoming.length && !this.plantNoRerank) {
      this.arrivalsSinceRerank += incoming.length;
      this.followStore(this.followQuery);
      // DEBOUNCED (2026-11-07: retrieval "keeps re-triggering every time I
      // scroll" -- every absorb re-ran the whole ranking while a DuckDuckGo
      // scan streamed nodes in): one re-rank 1.5 s after the last arrival,
      // and none while the reader scrolls the results. Planted
      // `plantRerankEveryAbsorb`: at once, every time, as before.
      if (this.plantRerankEveryAbsorb) { if (!this.followBusy) window.setTimeout(() => { void this.rerank(); }, 0); }
      else {
        window.clearTimeout(this.rerankTimer);
        const fire = () => {
          if (this.followBusy || performance.now() - (this.searchField?.lastScrollAt || 0) < 1500) { this.rerankTimer = window.setTimeout(fire, 1500); return; }
          this.rerankStats.fired++; void this.rerank();
        };
        this.rerankTimer = window.setTimeout(fire, 1500);
        this.rerankStats.asked++;
      }
    }
    if (this.forceSpecs.size) {
      // Chunks placed just now carry their NEW content: a force node pending
      // on a changed chunk may collapse into it from here on.
      const placed = new Set((incoming || []).map((n) => n.cid));
      for (const spec of this.forceSpecs.values()) {
        if (spec.stale && spec.cid && placed.has(spec.cid)) spec.stale = false;
      }
      window.setTimeout(() => this.collapseCovered(), 0);
    }
    // A capture's chunks join their page node rather than the picture,
    // unless the reader has that page open (its chunks drawn) -- `G-89`.
    if (opts.pagesOnly && this.graph && incoming && incoming.length) {
      const open = new Set<string>(this.graph.graphData().nodes
        .filter((n: any) => !n.force && n.level !== "page").map((n: any) => n.url));
      incoming = incoming.filter((n) => (n.level ?? "chunk") === "page" || open.has(n.url));
    }
    // A projected chunk is DRAWN only while its page is open -- the page the
    // reader is on, or one they opened; any other page holds it folded in its
    // root (Addendum IX: chunks of a collapsed page are not drawn). A late
    // placement -- vectors trail the store by seconds -- used to reopen a page
    // the reader had already left.
    if (this.graph && incoming && incoming.length) {
      const data0: any = this.graph.graphData();
      const openNow = new Set<string>(data0.nodes.filter((n: any) => !n.force && n.level !== "page").map((n: any) => n.url));
      const browsing = this.browsingUrl ? this.browsingUrl() : "";
      // A page the reader folded by right-click is never drawn from a
      // placement, even the page being browsed (`collapsedByReader`): its
      // chunks stay in the page node until an explicit expand.
      const open = (u: string) => !!u && !this.readerCollapsed(u) && (openNow.has(u) || this.openedByReader.has(u)
        || (!!browsing && u.split("#")[0] === browsing.split("#")[0]));
      const t = Date.now();
      incoming = incoming.filter((n) => {
        if ((n.level ?? "chunk") === "page") return true;
        // A search's results are drawn whatever page they are on (item 87).
        if (opts.keep && n.cid && opts.keep.has(n.cid)) return true;
        const shown = open(n.url || "");
        if (n.cid && !this.life.placed.has(n.cid)) this.life.placed.set(n.cid, { at: t, drawn: shown, url: n.url || "" });
        if (!shown) this.life.folded_unopened++;
        return shown;
      });
      if (this.life.placed.size > 40000) this.life.placed.clear();
    }
    const out = { added: 0, moved: 0, edges: 0 };
    const prof = profiler();
    const trace = traceId ? prof.get(traceId) : undefined;
    const absorbStart = performance.now();
    if (!this.graph || !incoming || !incoming.length) {
      if (trace) prof.finish(trace, this.graph ? "nothing_placed" : "no_graph");
      return out;
    }
    const data: any = this.graph.graphData();
    const byId = new Map<string, any>(data.nodes.map((n: any) => [n.id, n]));
    const arrived: any[] = [];

    for (const node of incoming) {
      if (!node || !node.cid || !node.pos) continue;
      this.touchActive(node.url || "");
      const built = this.nodeFrom(node);
      if (this.plantScatter && node.level !== "page") {
        const j = () => (Math.random() - 0.5) * 60;
        built.x = (built.x ?? 0) + j(); built.y = (built.y ?? 0) + j(); built.z = (built.z ?? 0) + j();
      }
      const existing = byId.get(node.cid);
      // The plant reaches a node already drawn too: a re-visited page's copies
      // arrive as EXISTING nodes, and a plant on new ones only read as clean
      // (G-97, 2026-11-30: planted p90 2.02 beside clean 3.21).
      if (this.plantScatter && existing && node.level !== "page") {
        const j = () => (Math.random() - 0.5) * 60;
        existing.x = (existing.x ?? 0) + j(); existing.y = (existing.y ?? 0) + j(); existing.z = (existing.z ?? 0) + j();
      }
      if (existing) {
        const posMoved = Math.hypot((existing.fitX ?? existing.x ?? 0) - built.fitX,
                                    (existing.fitY ?? existing.y ?? 0) - built.fitY,
                                    (existing.fitZ ?? existing.z ?? 0) - built.fitZ) > 1e-3;
        // Fields the render reads, and the fit's own coordinates.
        Object.assign(existing, {
          name: built.name, url: built.url, val: existing.val ?? built.val, fullVal: built.val,
          projX: built.fitX, projY: built.fitY, projZ: built.fitZ,
          tokens: built.tokens, image: built.image, color: built.color,
          fitX: built.fitX, fitY: built.fitY, fitZ: built.fitZ,
        });
        if (posMoved) {
          // Under UMAP authority the SPACING pass (`fitChunkSizes`, below) is
          // the one placement: placing at the raw fit here first threw every
          // drawn node to its raw fit on each capture and `fitChunkSizes` slid
          // it back -- the world jittering while a page streamed (2026-12-01
          // "TONS of jittering"; ~1,000 nodes, every 0.5-1.5 s). Planted
          // `__domvecPlantRawFitFirst`: the raw placement first, as before.
          if ((window as any).__domvecPlantRawFitFirst || existing.force || !this.umapAuthority() || this.plantChunkForces)
            this.glide(existing, [built.x, built.y, built.z]);
          out.moved++;
        }
      } else {
        built.__freeUntil = performance.now() + 3000;
        // A RENAMED chunk (the central diff: same content, shifted address)
        // starts where the node it replaces stood and glides to its fit.
        const carried = this.renamedFrom.get(node.cid);
        if (carried) {
          this.renamedFrom.delete(node.cid);
          if (node.level !== "page" && Date.now() - carried.t < 60000) {
            built.__glideTo = [built.x, built.y, built.z];
            [built.x, built.y, built.z] = carried.at;
          }
        }
        if ((this.level === "chunk" || this.umapAuthority()) && !this.plantChunkForces && !built.force && !built.__glideTo) {
          built.fx = built.x; built.fy = built.y; built.fz = built.z ?? 0;
        }
        arrived.push(built);
        byId.set(node.cid, built);
        out.added++;
      }
    }
    // A new array, never pushed in place (D-38; see `addEdges`).
    if (arrived.length) data.nodes = data.nodes.concat(arrived);
    for (const n of arrived) {
      if (n.__glideTo) {
        const to = n.__glideTo;
        delete n.__glideTo;
        this.glide(n, to);
        this.diffStats.carried++;
      }
    }
    if (!out.added && !out.moved) return out;
    // The links array is handed back unchanged. `forceLink` resolved its
    // endpoints in place at boot, so rebuilding it here would hand d3 a list
    // of node OBJECTS where it expects to re-resolve, and the edges would
    // stop drawing -- which is exactly the failure that removing the link
    // force caused.
    // **The trie's own edges, which were computed and then dropped.**
    //
    // `place_into` returns the containment edges among what it placed --
    // `G-6` -- and the pane's callback chain passed only the nodes, so a
    // live capture drew its chunks as loose dots. Measured before this:
    // 921 nodes, 84 links, and of 793 chunk nodes exactly 16 had an edge of
    // any kind. A patricia trie that is not drawn has no structure for a
    // force to act on, which is most of why the picture reads as a clump.
    // The projection REPLACES the force position: a force node still drawn
    // for a chunk now placed (not yet saved-and-folded) goes.
    if (this.forceSpecs.size) {
      const placedCids = new Set((incoming || []).map((n) => n.cid));
      const replaced = new Set<string>();
      for (const [id, spec] of this.forceSpecs) if (spec.cid && placedCids.has(spec.cid) && !this.plantLateCollapse) replaced.add(id);
      if (replaced.size) {
        this.life.replaced_force += replaced.size;
        for (const id of replaced) this.forceSpecs.delete(id);
        data.nodes = data.nodes.filter((n: any) => !(n.force && replaced.has(n.id)));
        data.links = data.links.filter((l: any) => !(l.force && (replaced.has(l.target?.id ?? l.target) || replaced.has(l.source?.id ?? l.source))));
      }
    }
    out.edges = this.addEdges(data, edges);
    this.motion.event("placed", { added: out.added, moved: out.moved, edges: out.edges });
    this.fitChunkSizes(data);
    this.graph.graphData(data);
    void this.drawContainment(new Set((incoming as any[]).map((n: any) => String(n.url || "")).filter(Boolean)));
    // `absorb` ends here; the listener takes it from the scene.
    if (trace) {
      const absorbEnd = performance.now();
      prof.stage(trace, "absorb", absorbEnd - absorbStart);
      prof.fact(trace, "absorbed", out.added);
      prof.fact(trace, "moved", out.moved);
      prof.watch(trace, incoming.map((n) => n.cid).filter(Boolean), absorbEnd);
    }
    this.graph.d3ReheatSimulation();
    this.sayCounts();
    // The STORED stage reached the 3D view for each page whose stored chunks
    // just joined the drawn graph (item 91). Marked here, where they arrive --
    // a capture's reply carries no placed nodes any more (the projector places
    // them later), so a trace watching the reply ended "nothing placed" 287
    // times of 300. Provenance: the page's latest drain trace, its sidecar phases.
    const storedUrls = new Set<string>();
    for (const n of arrived) if (n && !n.force && n.level !== "page" && n.url) storedUrls.add(n.url);
    // The browsed page's panels prefetched, so a hover paints from memory
    // (2026-10-11, item 91: of 169 ms hover-to-panel at the stored stage, ~110
    // were this fetch).
    const browsing = this.browsingUrl ? this.browsingUrl().split("#")[0] : "";
    for (const u of storedUrls) if (u.split("#")[0] === browsing) this.prefetchPayloads(u);
    for (const u of storedUrls) {
      const tr = prof.lastFor(u);
      prof.mark(u, "stored", { nodes: arrived.filter((n: any) => n.url === u).length, trace: tr ? tr.id : null,
                               capture: tr ? tr.stages.capture : null, sidecar_total: tr ? tr.stages["sidecar.total"] : null,
                               transport: tr ? tr.stages.transport : null });
    }
    return out;
  }

  /**
   * One layout node as the object the renderer holds.
   *
   * Factored out because live capture needs the SAME mapping: a node placed
   * by `transform` a minute after the fit has to arrive identical in shape to
   * one the fit produced, or the two kinds of node drift apart and the
   * collider starts sizing half the cloud differently from the other half.
   */
  private nodeFrom(n: LayoutNode): any {
    return {
      id: n.cid,
      members: n.members ?? 1,
      level: n.level ?? "chunk",
      path: n.path ?? "",
      name: n.title || n.url,
      url: n.url,
      // hsv + the projector's material channels ([3..]), read by materials.
      hsv: (n as any).hsv,
      // The fitted position as a SEEDING, not a pin (`G-20`).
      //
      // These were `fx/fy/fz`, which hold a node exactly where the projection
      // put it, and the reason given was sound: "running the force simulation
      // on top would drift the points off the embedding and quietly turn a
      // UMAP of two vector spaces into a spring layout that happened to start
      // there." That danger is real and it is not what the simulation here
      // does. Every force that WOULD do it -- charge, links, centring -- is
      // removed below, leaving collision alone. A node with no neighbour
      // inside its radius feels nothing and does not move, so the embedding
      // survives everywhere it is not degenerate, and the only places it gives
      // is where two points were drawn on top of each other anyway.
      //
      // Used as delivered. This multiplied by 40, which was a constant chosen
      // when the coordinates were whatever UMAP happened to emit -- so the
      // world size of the cloud moved with the corpus. `layout.py` centres
      // and scales to a known cube now, and a second scale here would only
      // put the guesswork back.
      x: n.pos[0],
      y: n.pos[1],
      z: (n.pos[2] ?? 0) * DEPTH,
      //: Where the FIT put this node, kept so drift off the embedding can be
      //: measured rather than assumed. Nothing reads it to draw.
      fitX: n.pos[0],
      fitY: n.pos[1],
      fitZ: (n.pos[2] ?? 0) * DEPTH,
      //: Where chunk view drew it last, kept on the chunk in the store
      //: (PLUGIN_GOAL 108) -- present only while the fit is unchanged.
      drawnAt: Array.isArray((n as any).drawn)
        ? [(n as any).drawn[0], (n as any).drawn[1], ((n as any).drawn[2] ?? 0) * DEPTH] : undefined,
      drawnHalf: (n as any).drawn_half,
      // A stored place loads valid for the fit it loads with (it was saved beside it).
      drawnFit: Array.isArray((n as any).drawn) ? [n.pos[0], n.pos[1], (n.pos[2] ?? 0) * DEPTH] : undefined,
      // The payload's own `val` when it has one, because a page node's size
      // is its CHUNK COUNT and it has no characters of its own. Deriving it
      // from `chars` gave every one of 96 pages the same radius -- a
      // 1,173-chunk reference index drawn as the same dot as a one-chunk
      // stub -- and the `val` the layout computed was simply discarded here.
      val: n.level === "chunk" ? (n.val ?? Math.max(1, Math.sqrt(n.chars))) : clusterVal(n.val ?? Math.max(1, Math.sqrt(n.chars))),
      //: The territory this node must stay inside, and the point it is
      //: measured from (`D-27`). Present only on what an unfolding
      //: produced; a page node owns the whole cloud and is bounded by
      //: nothing. `containWithin` is what enforces it.
      room: (n as any).room,
      anchorPos: (n as any).anchor,
      rank: n.rank,
      tokens: n.tokens ?? 0,
      // A page with no picture of its own shows its site's icon (G-81).
      // Planted (G-81): a page has NO picture, whatever supplies one -- the
      // layout's own image included, which the plant once left standing
      // and so removed nothing.
      image: (n.level === "page" && this.plantNoIcons) ? null
        : (n.level !== "page" && pictureFor(n.cid) ? { src: pictureFor(n.cid), alt: "" } : null)
        ?? n.image ?? ((n.level === "page" && n.url && !this.plantNoIcons) ? (() => {
        const src = faviconFor(n.url);
        return src ? { src, alt: "icon" } : undefined;
      })() : undefined),
      color: colourOf(n),
    };
  }

  waitStats = { shown: 0, cleared: 0 };
  private draw(canvas: HTMLElement, layout: Layout) {
    canvas.querySelectorAll(".domvec-graph-wait").forEach((w) => { w.remove(); this.waitStats.cleared++; });
    // **The previous graph is destroyed, not just unmounted.** `canvas.empty()`
    // removes its DOM, but a `ForceGraph3D` keeps its animation loop, its
    // hover raycasting and its WebGL context running on the detached canvas.
    // Every redraw -- a refit, a new projector epoch, a level or space toggle
    // -- leaked one. Measured after a day of them: the renderer held above a
    // full core with the pane showing an empty graph, profiled as WebGL draws
    // and `checkGeometryIntersection` from graphs nobody could see.
    //
    // **And from the second draw on it is KEPT** (328: "Keep one 3D view"): only its nodes and links change. A new view
    // cost a new graphics context and every shader again, 0.2 to 0.6 s in one frame, at each pages/chunks switch, refit
    // and server restart, moved the camera, and left the last view's pointer listeners behind. Another store starts a
    // new one (`viewStale`). Planted `__domvecPlantNewView`: a new view at every draw, as before.
    const had: any = this.graph && !this.viewStale && this.drawnMedia === this.media() && !(window as any).__domvecPlantNewView ? this.graph : null;
    this.viewStale = false;
    const asView = `${this.level}|${this.space}`;
    if (had && asView === this.drawnAsView && !this.priorPose) this.capturePose();
    this.drawnAsView = asView;
    if (!had) { this.resizeObserver?.disconnect(); this.resizeObserver = null; this.stopBatch(); }
    // What the layout does not hold survives the redraw (2026-11-07:
    // "switching from page to chunk view closes all nodes ... when they
    // should persist"): the grey streamed nodes, unit nodes and the links
    // between them, at the places they had. Planted `plantDropOnRedraw`.
    let carryNodes: any[] = [], carryLinks: any[] = [];
    if (this.graph && !this.plantDropOnRedraw) {
      const old: any = this.graph.graphData();
      const inLayout = new Set(layout.nodes.map((n: any) => String(n.cid ?? n.id)));
      carryNodes = old.nodes.filter((n: any) => (n.force || n.unit) && !inLayout.has(String(n.id)));
      const keepIds = new Set([...inLayout, ...carryNodes.map((n: any) => String(n.id))]);
      const end = (x: any) => String(typeof x === "object" && x ? x.id : x);
      carryLinks = old.links.filter((l: any) => (l.force || l.unit || l.popup) && keepIds.has(end(l.source)) && keepIds.has(end(l.target)))
        .map((l: any) => ({ ...l, source: end(l.source), target: end(l.target) }));
      this.redrawStats.carried_nodes = carryNodes.length; this.redrawStats.carried_links = carryLinks.length;
    }
    const keepPlane = canvas.querySelector(":scope > .domvec-plane") as HTMLElement | null;
    if (!had) {
      this.graph?._destructor?.();
      this.graph = null;
      if (keepPlane) keepPlane.remove();
      canvas.empty();
      // The search field lives on the canvas too (item 84): put back.
      if (this.searchField) canvas.appendChild(this.searchField.el);
      if (keepPlane) canvas.appendChild(keepPlane);
    }
    const nodes = layout.nodes.filter((n: any) => !this.takeUnit(String(n.cid ?? n.id), n.pos ?? [n.x, n.y, n.z], n.hsv)).map((n) => this.nodeFrom(n));

    // **A page node is held at the position the fit gave it.**
    //
    // Where a page sits IS the corpus's statement about it -- that is the
    // whole of layer 1 -- so no force may relocate it. That was free while
    // the link force contributed nothing; with links pulling at 0.25 a hub
    // was measured **757.6 units** from its own anchor, dragging its open
    // page across the cloud and taking the meaning of its position with it.
    //
    // The allowance is a small multiple of the node's own size rather than
    // zero, so collision can still separate two pages the fit placed on top
    // of each other. Layer 2 does its fanning out INSIDE these territories;
    // layer 1 does not move.
    for (const n of nodes) {
      if (n.level !== "page" || (n as any).room) continue;
      (n as any).anchorPos = [n.fitX, n.fitY, n.fitZ];
      (n as any).room = Math.max(6, Math.cbrt(Math.max(n.val ?? 1, 1e-9)) * 2.5);
    }

    // How big a node should be, from the span it is drawn in and how many
    // there are -- not from a constant.
    //
    // This is why the pane looked empty at 3,136 chunks. Node radius is
    // `cbrt(val) * nodeRelSize`, `val` comes from a chunk's length, and the
    // 512-token window made every chunk shorter at the same time as the
    // record rule made them four times more numerous. So the cloud grew and
    // each node shrank, twice over: the renderer was drawing 390,000
    // triangles and lighting 1.5% of the pixels.
    //
    // Spacing comes from the FIT now, not from a formula about the cube.
    //
    // `2 * extent / cbrt(n)` is the spacing of a UNIFORM cloud, and UMAP does
    // not deliver one. Measured over the 3,135-node corpus: that formula says
    // 41.0 units and the real median nearest-neighbour distance is 0.76 --
    // a factor of 54 -- so every node was drawn overlapping dozens of others
    // and the pane read as a blob. The extent was already normalised; the
    // extent was never the problem.
    //
    // `layout.spacing.p50` is the projection's own scale. Sizing the median
    // node to just clear it means half the nodes clear their nearest
    // neighbour, which is the acceptance criterion R-J1 states. The median
    // and not p05: p05 is near-duplicate chunks off one page sitting on top
    // of each other, which is the projection being right, and sizing against
    // it would shrink every node on the page to hide a chunker problem.
    //
    // `cbrt(val)` runs about 2 to 4 across a corpus, so a diameter of
    // `2 * cbrt(val) * relSize` clears `p50` at the middle of that range when
    // relSize is `p50 / 6`. The old formula is the fallback for a sidecar too
    // old to send `spacing`, and for a fit so degenerate it reports zero.
    // Sized from the fit's OWN spacing, not from a formula about the cube.
    //
    // `2 * extent / cbrt(n)` is the spacing of a UNIFORM cloud, and UMAP does
    // not deliver one: over this corpus that formula says 41.0 units while
    // the real median nearest-neighbour distance is 0.76, a factor of 54. So
    // every node was drawn overlapping dozens of others. Rescaling the extent
    // cannot fix it -- `_framed` already normalises the extent, and the cloud
    // is still clumped inside it.
    //
    // The MEDIAN, not p05: p05 is near-duplicate chunks off one page landing
    // on each other, which is the projection being correct, and sizing against
    // it would shrink every node to hide a chunker problem (R-J3).
    //
    // Sized from the fit's OWN spacing, not from a formula about the cube.
    //
    // The camera no longer blocks it -- `frameDistance` below decoupled that,
    // and with both changes in place 100% of nodes are on screen AND the R-J1
    // ratio is 1.000. The blocker is that the honest size is INVISIBLE. At a
    // camera distance of 1529 framing a cloud of radius 380, one world unit
    // is 1.70 px, so a median node of 0.757 units draws at **0.45 px**.
    //
    // Legibility is two-sided and the renderer can only satisfy one side: the
    // node must clear its neighbour (diameter <= nn_p50) AND be visible
    // (diameter >= ~2 px). Neither held while the fit delivered a median
    // separation of 0.757 units -- an honest node drew at 0.44 px. It holds
    // now because `layout.py::_spread` equalises the axes: p50 is 5.657, so
    // the honest node draws at 2.46 px. Both sides, measured in the app.
    //
    // `cbrt(val)` runs about 2 to 4 across a corpus, so a diameter of
    // `2 * cbrt(val) * relSize` clears p50 at the middle of that range when
    // relSize is `p50 / 6`. The uniform-cloud formula stays as the fallback
    // for a sidecar too old to send `spacing`.
    const extent = layout.extent ?? 300;
    const uniform = (2 * extent) / Math.cbrt(Math.max(1, nodes.length));
    const measured = layout.spacing?.p50 ?? 0;
    // **/12, not /6, and the old number was self-defeating by arithmetic.**
    //
    // `cbrt(val)` runs about 2 to 4, so at /6 the diameter
    // `2*cbrt(val)*relSize` came out at 2*3*(p50/6) = p50 exactly: nodes
    // sized to TOUCH at the median spacing, which means every node closer
    // than the median overlaps, and half of them are closer than the median
    // by definition. Measured through the harness at page level: a drawn
    // radius of 39.3 px against a nearest-neighbour gap of 34.3 px, with
    // 86 of 97 nodes overlapping a neighbour.
    //
    // At /12 the median diameter is half the median gap, which leaves a
    // space a reader can see between things the projection says are
    // distinct -- which is what `G-4` and `G-21` actually ask for.
    const relSize = measured > 0
      ? Math.max(0.05, measured / 12)
      : (nodes.length < 8 ? Math.min(4, Math.max(0.5, uniform / 8)) : Math.max(0.5, uniform / 8));

    const graph = (had ?? new ForceGraph3D(canvas) as any)
      .graphData({ nodes: carryNodes.length ? nodes.concat(carryNodes.filter((c: any) => !nodes.some((n: any) => String(n.id) === String(c.id)))) : nodes,
                   links: layout.edges.map((e) => ({ ...e })).concat(carryLinks) })
      .nodeLabel((n: any) => {
        // A merged node says how many chunks it stands for. Without it the
        // pane silently shows one node where the store holds eight, and a
        // reader comparing the two counts has no way to account for the
        // difference.
        const parts = n.members > 1 ? ` · ${n.members} chunks merged` : "";
        // A HEADER, not the raw first line (159: the tooltip read
        // "[[Only include results for this site](?q=okapi..."), and escaped:
        // this is HTML and the name is the page's text. Planted
        // `__domvecPlantRawLabels`: the raw name, unescaped, as before.
        if ((window as any).__domvecPlantRawLabels) return `${n.name}${parts}<br><small>${n.url}</small>`;
        const head = mdTitle(String(n.name || "")) || String(n.name || "");
        return `${escapeHtml(head)}${parts}${this.keywordLine(n)}<br><small>${escapeHtml(String(n.url || ""))}</small>`;
      })
      // A hovered node is ringed white and keeps its own colour
      // underneath (`G-38`): the colour is a measurement, not a slot
      // to put a cursor in.
      .nodeColor((n: any) => (n.hovered ? "#ffffff" : n.color))
      .nodeRelSize(relSize)
      .nodeVal((n: any) => n.val)
      .linkOpacity(0.25)
      .linkWidth(0.5)
      // Edges are drawn by the batch's one line-segment set (`G-107`); the
      // per-link cylinders come back only under the planted arm.
      .linkVisibility(this.plantPerNode)
      // Black, opaque (2026-10-17: "ensure the background is also black and
      // not grey"): the glowing chunks read as points of light on it.
      .backgroundColor(this.plantGreyBackground ? "rgba(0,0,0,0)" : "#000000")
      .onNodeClick(this.clickNode = (n: any) => {
        this.nodeClickAt = performance.now();
        // A page or a branch unravels; a chunk opens (`G-54`). One gesture,
        // and which it means is a property of the node rather than of a mode
        // the reader has to remember they are in.
        if (n.level === "page" || n.level === "path") {
          // And it scopes the ranking to that shadow DOM (`G-70`). Clicking
          // a page is a statement about where the reader is looking, and the
          // overlay is the other half of that statement.
          if (n.level === "page" && n.url) this.onScope(n.url);
          // And the browser follows the click (`G-40`, `G-58`). A page node
          // navigates; a branch or chunk node also scrolls to its address.
          if (n.url) this.onReveal(n.url, n.path || "");
          // A ROOT toggles its whole tree (G-95, Addendum IX: "When the roots
          // are clicked, all nodes expand ... When the roots that are
          // uncollapsed are clicked again, all the chunks for that page
          // collapse back"): every stored chunk of the page at its UMAP
          // place, or all folded back. The step-wise unfold (160 nodes,
          // three levels) stays for branch nodes. Planted: as before.
          if (n.level === "page" && !this.plantUnfoldOnClick) void this.togglePage(n);
          else void this.unfoldNode(n);
          return;
        }
        if (n.url) void this.revealChunk(n);
        // `G-57`: the panel opens HERE, beside the node, rather than taking
        // over an Obsidian pane. The pane remains what the structures look
        // like offline (`G-59`); it is no longer what a click in the
        // projector reaches for.
        void this.openBillboard(n);
      })
      // Right-click on a PAGE node toggles its chunks: folded into the node
      // when drawn, the whole stored set at its UMAP positions when not
      // (`togglePage`). Anywhere else it releases the scope (`G-70`): back
      // to the corpus, from wherever the reader had narrowed to.
      .onNodeRightClick((n: any) => {
        // Right-click mode (G-196): a chunk's right-click opens its panel; a
        // page's still folds or unfolds it.
        if (this.panelsOn === "rightclick" && n && n.level !== "page" && n.level !== "path" && n.url) {
          this.panelModeStats.right_opened++;
          void this.openBillboard(n);
          return;
        }
        // T-16 (PLUGIN_GOAL 145): rank-dominance collapse for EVERY node. A
        // page with chunks open folds them (its own case, G-110); otherwise
        // the node folds what it dominates in the trie, or unfolds it.
        if (n && !this.plantNoTrieDominance && (this.dominated.has(String(n.id)) || !(n.level === "page" && this.pageOpen(n)))) {
          if (this.toggleDominance2(n)) return;
        }
        void this.togglePage(n);
      });

    // Asking each new shader for its errors makes the window wait on the graphics card, at every redraw. Set
    // `__domvecShaderErrors` while writing one: a broken shader is silent without it.
    graph.renderer().debug.checkShaderErrors = !!(window as any).__domvecShaderErrors;
    // A chunk that showed a picture looks like the thing it showed.
    //
    // Only when the reader has remote media on, and for the reason the
    // surface asks: fetching a page's assets from a vault tells those
    // hosts the page was read again, at a new time, from a new address.
    // A graph that quietly fetched a few hundred images the moment it
    // opened would be the loudest version of that.
    //: Read once and shared with the collider below. Asking twice invites the
    //: two to answer differently -- and a collider sizing spheres while the
    //: renderer draws panels is the defect `drawnRadius` documents.
    const media = this.media();
    // Streaming nodes are TRANSLUCENT (Addendum IX): "simple translucent
    // nodes to signify chunks that are part of a stream through the diff".
    //
    // `G-107`: every node is DRAWN by the scene batch (three draw calls for
    // the whole graph) and keeps only an invisible pick proxy here, so hover,
    // click and right-click still land on it. The per-node spheres, sprites
    // and cylinders it replaced -- ~1,800 draw calls at 2,467 nodes -- come
    // back only when G-107's check plants them.
    this.drawnMedia = media;
    graph.nodeThreeObject((n: any) => !this.plantPerNode ? this.pickProxy(n, relSize, media)
      : n.force ? this.streamingSphere(n)
      : (media ? this.billboard(n, relSize) : null));
    // A proxy is placed, and its matrix composed, when the layout moves it --
    // its `matrixAutoUpdate` is off (`pickProxy`). Raycasting reads the matrix.
    graph.nodePositionUpdate((obj: any, c: any) => {
      if (this.plantPerNode || !obj?.__proxy || obj.matrixAutoUpdate) return false;
      obj.position.set(c.x, c.y || 0, c.z || 0);
      obj.updateMatrix();
      if (!this.plantProxyWorldPass) {
        if (obj.parent) obj.matrixWorld.multiplyMatrices(obj.parent.matrixWorld, obj.matrix);
        else obj.matrixWorld.copy(obj.matrix);
      }
      return true;
    });

    // Relax overlaps, and nothing else (`G-20`, `G-21`).
    //
    // This used to freeze the simulation outright -- `d3AlphaDecay(1)` with
    // `d3VelocityDecay(1)` -- on the ground that "the coordinates are already
    // the answer". They are, and they can still put two nodes in the same
    // place: a projection has no notion of how big a node is drawn, so any
    // embedding will overlap somewhere. Measured before this change, on a
    // 1,200-node sample of the live graph: 750 overlapping pairs, the worst
    // pair penetrating 3.72 world units and the closest two centres 0.195
    // apart when their radii together needed 2.6.
    //
    // The forces that would REWRITE the embedding are switched off rather
    // than tuned down. `charge` pushes every node from every other and would
    // inflate the cloud; `link` pulls edge-joined nodes together and would
    // draw a spring layout; `center` drags the whole cloud at once. With all
    // three contributing nothing the only force left is collision, which acts
    // on a node only when something is inside its radius -- so a node with
    // room keeps exactly the coordinates the fit gave it.
    graph.d3Force("charge", null);
    graph.d3Force("center", null);

    // The link force is NEUTERED, not removed -- and the difference is the
    // whole of whether edges draw at all.
    //
    // `d3-force-3d` documents link endpoints as "resolved to node object
    // references when the force is initialized", which makes `forceLink` the
    // id resolver as well as the spring. Removing it left all 2,961 links
    // holding their source and target as the strings the sidecar sent, so the
    // renderer had no coordinates to draw between and put zero line objects in
    // the scene: every patricia edge and every inter-note link silently
    // vanished, with no error anywhere, because nothing failed -- a string is
    // a perfectly good value to hold.
    //
    // Zero strength is the spring the goal forbids, turned off, while
    // initialization still runs and still resolves the endpoints.
    // **The link force pulls now, and the boundary is what makes that safe.**
    //
    // It was `strength(0)` -- initialized so endpoints resolve, contributing
    // nothing -- on the reasoning that a spring layout would rewrite the
    // embedding the fit computed. That reasoning was right while nothing
    // bounded a node: a spring could drag a chunk anywhere. `contain` now
    // holds every chunk inside its own page's territory however hard its
    // edges pull, so the spring can only arrange nodes WITHIN the region the
    // fit assigned them -- which is exactly the force-directed unfold the
    // goal asks for, and no longer a threat to the semantic placement.
    //
    // Distance from the two nodes' drawn radii rather than a constant: a
    // link between two big nodes needs more room than one between two small
    // ones, and a fixed length packed the large ones on top of each other.
    // Strength is modest and capped so a node with many children is not
    // torn apart by them.
    // **Reverted to zero, and the reason is worth keeping.**
    //
    // I turned this up to 0.25 with a radius-derived distance, reasoning
    // that `contain` now made a spring safe. It is safe -- nothing left its
    // territory -- and it is still wrong. A spring pulls every child to the
    // SAME distance from its parent, so a 31-branch unfolding was drawn to
    // a shell of equal radius around its hub: a cloud of nodes around one
    // url, which is what the reader saw and reported. Bounding the spring
    // stopped it escaping; it did not stop it flattening the structure
    // inside the bound.
    //
    // The local UMAP already says where these nodes go relative to each
    // other, and that statement is the thing worth drawing. A spring
    // overwrites it with "equidistant from the parent", which carries no
    // information at all. So the force contributes nothing and the edges
    // are drawn as lines over the fit -- which is what `strength(0)` meant
    // the first time, and the comment that survived this round trip should
    // now be read as load-bearing rather than cautious.
    graph.d3Force("link")?.strength(0);
    // The live node array, handed over by d3 at `initialize`.
    let containNodes: any[] = [];

    /**
     * **Home: the fit is an attractor, not just a starting point (`G-20`).**
     *
     * Measured on the sidecar's own unfold output, 31 branches: mean radius
     * 0.714 of the territory with sd 0.206, a coefficient of variation of
     * 0.289 -- a uniform ball, against the 0.259 a uniform ball gives. The
     * same unfolding in the pane read cv 0.13, so the ball was being turned
     * into a shell here.
     *
     * Nothing was holding a node anywhere. `forceCollide` pushes a node off
     * whatever it overlaps and has no opinion about the result; `contain`
     * pushes it back at the boundary. So a node shoved out of the interior
     * never came back and the equilibrium was every branch resting against
     * the inside of its territory.
     *
     * Weak on purpose. It has to yield to collision locally or two nodes the
     * projection put in the same place would stay there; it only has to win
     * over many ticks of aimless shoving. Applied to every node that carries
     * a fit coordinate, which is every node the sidecar placed.
     */
    const home: any = (alpha: number) => {
      // **Floored, for the same reason `contain` is, and it is the whole
      // point of this force.**
      //
      // `forceCollide` is a positional constraint: it acts at full strength
      // on every tick regardless of alpha. An alpha-scaled restoring force
      // therefore loses by construction -- it fades to nothing while the
      // thing it is meant to balance keeps shoving. Measured with it
      // alpha-scaled: the fit's uniform ball (mean/R 0.714, cv 0.289)
      // settled at 0.778 and cv 0.153, with a median node not moving at all
      // and the p90 moving 10.25 units. The median is blind to this, which
      // is why `fit_drift_p50` read 0 through the whole defect.
      // Tried floored, like `contain`, on the argument that collision is
      // alpha-independent and an alpha-scaled restoring force must lose to
      // it. Measured: the distribution did not move (cv 0.153 -> 0.149)
      // and 37 of 133 nodes went off screen, because a force that never
      // cools keeps feeding the camera a cloud that is still moving when it
      // frames. The argument may still be right; this implementation of it
      // is not, and a regression that big is not worth a 0.004 improvement.
      const k = this.plantScatter ? 0 : alpha * 0.55;
      for (const n of containNodes) {
        if (n.fitX === undefined) continue;
        n.vx = (n.vx ?? 0) + (n.fitX - (n.x ?? 0)) * k;
        n.vy = (n.vy ?? 0) + (n.fitY - (n.y ?? 0)) * k;
        n.vz = (n.vz ?? 0) + (n.fitZ - (n.z ?? 0)) * k;
      }
    };
    home.initialize = (nodes: any[]) => { containNodes = nodes || []; };
    graph.d3Force("home", home);
    // **The nested layer is bounded, and that is what makes it nested.**
    //
    // `layout._room_around` gives every unfolding a territory -- 0.45 of the
    // distance to the nearest other page -- and placing inside it was not
    // enough, because relaxation runs afterwards. Measured on RFC 9110, 31
    // branches placed inside a 33-unit ball: the collider pushed them out to
    // **102 units** against a 74-unit gap to the next page, so the unfolding
    // ended up on top of a page it has nothing to do with. Placement is a
    // starting condition; a boundary has to be a force.
    //
    // Radial and one-sided: a node inside its territory feels nothing at
    // all, so this cannot flatten the structure the local fit produced. A
    // node outside is pulled back to the surface, proportionally to how far
    // out it is, which resolves against the collider instead of fighting it
    // -- the two settle at a packing that fits rather than at a standoff.
    //
    // In trie terms: layer 1 gives every root a territory, and a patricia
    // step down from that root stays in it while the forces run.
    // **A d3 force, not a callback.** d3 calls `force.initialize(nodes)`
    // once when the simulation binds it and `force(alpha)` every tick, and
    // the node array it hands over is the live one. The first version of
    // this reached for `graph.graphData()` inside the tick instead, which
    // threw and took the whole projector down -- the pane drew nothing and
    // every check below reported "no projector", which reads exactly like a
    // dead plugin and was a dead force.
    const contain: any = (alpha: number) => {
      for (const n of containNodes) {
        const room = n.room;
        const at = n.anchorPos;
        if (!room || !at) continue;
        const dx = (n.x ?? 0) - at[0];
        const dy = (n.y ?? 0) - at[1];
        const dz = (n.z ?? 0) - at[2];
        const d = Math.hypot(dx, dy, dz);
        if (d <= room || d < 1e-6) continue;
        // Back to the SURFACE, not to the centre: pulling to the anchor
        // would collapse an unfolding into its own hub.
        // **Floored, not alpha-scaled.** A boundary that fades as the
        // simulation cools is a boundary only while nothing is settled,
        // which is the opposite of what it is for; the collider keeps
        // acting at every alpha and would walk a node out unopposed.
        const pull = ((d - room) / d) * Math.max(alpha, 0.35);
        n.vx = (n.vx ?? 0) - dx * pull;
        n.vy = (n.vy ?? 0) - dy * pull;
        n.vz = (n.vz ?? 0) - dz * pull;
      }
    };
    contain.initialize = (nodes: any[]) => { containNodes = nodes || []; };
    graph.d3Force("contain", contain);
    // Registered after `home` so both share the node array d3 hands over;
    // either one's `initialize` sets it and they are called with the same
    // list, but leaving that to registration order would be a trap for the
    // next change.


    const collideForce: any = forceCollide()
      // `G-21`: the drawn radius, plus a quarter of it as clearance. A
      // collider exactly the size of the sphere lets two nodes rest touching,
      // which reads as one shape; the margin makes a gap a reader can see
      // between things the projection says are distinct.
      // Force nodes (the pending diff) take no room: they must not shove
      // projected chunks off their transform positions, which pushed them
      // up to 23 units away with spikes past 300 while a diff was drawn
      // (S-7). The tree's own spring and charge space the force nodes.
      // A chunk on an open page's disc is PLACED, not collided: the disc is
      // already evenly spaced, and colliding with its own large page node at
      // the centre pushed the inner ring out to 1.46x the nearest page's
      // distance (G-94, 2026-09-27).
      .radius((n: any) => {
        if (n.force || this.plantNoCollide) return 0;
        // AS DRAWN (`drawnRadiusOf`): the size the batch draws, page scale and
        // node scale in it -- the unscaled radius let page nodes overlap.
        const r = this.drawnRadiusOf(n) * COLLIDER_SAFETY + COLLIDER_MARGIN;
        // A non-finite or absurd radius makes collision's first pass push by
        // Infinity and its second pass's octree hang (D-38): refused, recorded.
        if (Number.isFinite(r) && r >= 0 && r < 1e4) return r;
        this.nonFiniteCount++;
        if (this.nonFinite.length < 40) this.nonFinite.push({ at: Date.now(), radius: String(r), id: String(n.id).slice(0, 80),
          level: n.level, val: String(n.val), fullVal: String(n.fullVal), image: !!(n.image && n.image.src), mode: this.layoutMode });
        return COLLIDER_MARGIN;
      })
      // Soft and iterated rather than hard and once. `d3-force-3d` documents
      // collision as "by default a soft constraint with a configurable
      // strength and iteration count" to reduce jitter; a hard shove would
      // trade overlap for nodes visibly vibrating against each other.
      .strength(0.7)
      // ONE iteration per call; `gated` runs the iterations itself so the
      // octree check stands between them (D-38: the first iteration can throw
      // a coincident pair to Infinity, and the second builds its octree on it).
      .iterations(1);
    let collideIterations = 2;
    // **Only while the PROJECTED layout is changing.** Profiled on the reader's
    // store while the forum streamed (2026-09-28): the 3D loop held Obsidian's
    // main thread 11.4 s of 13 -- collision 5.0 s of it, every tick, over
    // ~1,000 nodes -- because each streaming update reheats the simulation and
    // collision ran through every one. Streaming nodes take no collision room,
    // and projected nodes already spaced do not need it again: it runs for 3 s
    // after a placement, a move by the fit, a resize or a collapse.
    let gatedNodes: any[] = [];
    const gated: any = (alpha: number) => {
      // The scaled map (G-324): mapped nodes held at S x fit, no collision --
      // the scale is the collision answer. Force nodes are left to their tree.
      if (this.scaledMode) {
        this.rescaleMap();
        this.enforceMap(gatedNodes);
        this.sanitize(gatedNodes);
        this.octreeSkips.flushed += flushTiny(gatedNodes);
        return;
      }
      // What the stream is not changing holds still (calm, above).
      this.calm(gatedNodes);
      // EVERY tick, gate open or not: a non-finite position must never reach
      // an octree (D-38, below).
      this.sanitize(gatedNodes);
      // Vanishing velocities to exactly zero, so a coincident pair meets d3's
      // jiggle instead of a squared distance that underflows to 0 and a
      // divide that throws both to Infinity (octreeguard.flushTiny).
      this.octreeSkips.flushed += flushTiny(gatedNodes);
      if (!(this.plantAlwaysCollide || performance.now() < this.collideUntil)) return;
      // And never an octree over a node whose predicted position is not a
      // number -- one the simulation has not placed yet included, which
      // d3-octree inserts at the origin and then cannot separate -- checked
      // before EVERY iteration, not once per tick.
      // Only what can MOVE, and what it can touch (2026-10-11: "really slow
      // ... the same feature set with significant speedups"). Collision moves
      // free nodes only -- a pinned node's velocity is discarded -- so a pass
      // over 23k nodes to move the forty a placement freed was 2.3 s of every
      // 11. The scope is the free nodes plus every node within reach of them:
      // a box around the free set grown by the largest two radii that can
      // meet. Pairs outside it are pinned pairs, which cannot move each other,
      // so the result is the same pass. Planted: the whole graph, as before.
      const scope = this.plantFullCollide ? gatedNodes : this.collideScope(gatedNodes, collideForce, maxRadius);
      if (!scope.length) { this.collideStats.idle++; return; }
      if (scope !== scopeNodes) { collideForce.initialize(scope, ...initArgs); scopeNodes = scope; }
      this.collideStats.passes++; this.collideStats.scoped += scope.length; this.collideStats.whole += gatedNodes.length;
      for (let k = 0; k < collideIterations; k++) {
        if (!this.octreeOk(scope, "collide", true)) { this.sanitize(scope); break; }
        collideForce(alpha);
      }
    };
    let initArgs: any[] = [];
    let scopeNodes: any[] | null = null;
    let maxRadius = 0;
    gated.initialize = (...a: any[]) => {
      gatedNodes = a[0] || []; initArgs = a.slice(1); scopeNodes = gatedNodes;
      const r = collideForce.initialize(...a);
      const radius = collideForce.radius();
      maxRadius = 0;
      for (const n of gatedNodes) { const v = +radius(n) || 0; if (v > maxRadius) maxRadius = v; }
      return r;
    };
    gated.radius = (...a: any[]) => { const r = collideForce.radius(...a); return a.length ? gated : r; };
    gated.strength = (...a: any[]) => { const r = collideForce.strength(...a); return a.length ? gated : r; };
    gated.iterations = (...a: any[]) => {
      if (!a.length) return collideIterations;
      collideIterations = Math.max(1, Math.floor(+a[0] || 1));
      return gated;
    };
    this.collideUntil = performance.now() + 3000;
    graph.d3Force("collide", gated);
    // The scaled map (G-324): one factor for this layout, and no force that
    // moves a mapped node -- home, contain and the global charge and centre
    // go; the hold and the diff tree's spring stay for the force nodes.
    if (this.scaledMode) {
      this.mapScale = this.computeMapScale(graph.graphData().nodes as any[]);
      for (const name of ["home", "contain", "charge", "center"]) graph.d3Force(name, null);
      for (const n of graph.graphData().nodes as any[]) n.__mapped = false;
    }
    // **Chunk view is UMAP alone** (2026-10-11: "i dont think the chunk view
    // needs force-directed, might also slow things down and we can rely on
    // UMAP only for this view"). Every force goes but the link force, held at
    // strength 0 -- it is what resolves an edge's ids to the nodes the batch
    // draws it between -- and every node is pinned at its fit, so the engine
    // has nothing to integrate and stops on its first cool tick. The pages
    // view gets its forces back on the next load (`draw` builds anew).
    // Planted: the pages view's forces in chunk view, as before.
    // UMAP is the authority at EVERY level (141/143/145): the pages view lost
    // its forces too -- streaming bandcamp moved 330-656 of 1,297 mapped nodes
    // every 5 s through charge/home/collide with no glide running.
    if ((this.level === "chunk" || this.umapAuthority()) && !this.plantChunkForces) {
      for (const name of ["charge", "center", "home", "contain", "collide", "hold", "treeSpring"]) graph.d3Force(name, null);
      graph.d3Force("link")?.strength(0);
      // Nothing to integrate: two ticks put each proxy where its node is.
      graph.cooldownTicks(2);
      for (const n of graph.graphData().nodes as any[]) {
        if (!Number.isFinite(n.fitX)) continue;
        // The stored drawn place first (PLUGIN_GOAL 108): the switch shows
        // where the reader last saw the chunk, not the fit before relaxing.
        // Scaled map (G-324): at S x fit, and no relax pass after.
        if (this.scaledMode) { const t = this.mapTarget(n); n.x = n.fx = t[0]; n.y = n.fy = t[1]; n.z = n.fz = t[2]; n.__mapped = true; continue; }
        const d = !this.plantNoDrawn && n.drawnAt && (!!(window as any).__domvecPlantStaleDrawn || !Array.isArray(n.drawnFit) || Math.abs(n.drawnFit[0] - n.fitX) + Math.abs(n.drawnFit[1] - n.fitY) + Math.abs(n.drawnFit[2] - (n.fitZ ?? 0)) < 1e-6) && n.drawnAt;
        if (d) { n.x = n.fx = d[0]; n.y = n.fy = d[1]; n.z = n.fz = d[2]; }
        else { n.x = n.fx = n.fitX; n.y = n.fy = n.fitY; n.z = n.fz = n.fitZ ?? 0; }
      }
      this.umapOnly = true;
      // After the spacing pass, never before it: the relax spaces nodes at
      // chunk view's one size, which is the median of the SPACED sizes -- a
      // relax at 400 ms ran on the load's unspaced `val` (every chunk 1) and
      // stored places spaced for orbs 14x too big (2026-10-12). The engine's
      // stop runs the spacing; a fallback covers an engine that never stops.
      this.relaxAfterSpacing = !this.scaledMode;
      window.setTimeout(() => { if (this.relaxAfterSpacing) { this.relaxAfterSpacing = false; this.relaxChunkView(); } }, 3000);
    } else {
      this.umapOnly = false;
      graph.cooldownTicks(Infinity);
    }
    window.setTimeout(() => this.watchForces(), 0);

    // It has to be allowed to run, having been frozen. These are d3's own
    // defaults: the simulation cools over a few hundred ticks and stops.
    //
    // And it has to STOP. 3d-force-graph's `d3AlphaMin` defaults to 0, so the
    // engine ran out its whole 15 s `cooldownTime` after every reheat -- and
    // every click's `dragend` restarts that countdown without heating
    // anything, so one click on a node bought 15 s of ticks over all 23k
    // nodes (2026-10-11: "immediate lag after clicking a node. perhaps
    // force-directed has something to do with it"). d3's own `alphaMin`: a
    // cool simulation stops on the next tick, a click on a still graph costs
    // one. Planted: the old floor of 0.
    graph.d3AlphaDecay(0.0228).d3VelocityDecay(0.4).d3AlphaMin(this.plantNoAlphaMin ? 0 : 0.001);

    // **And it has to be REHEATED, or the collider never acts.**
    //
    // A layout arrives with every node at its fit coordinate and the
    // simulation already cool, so `forceCollide` -- the one force this
    // projector keeps -- had nothing to spend and separated nothing.
    // Measured: fit-to-drawn drift of exactly 0 with 57 of 97 nodes
    // overlapping a neighbour, which is a collider that is present, correct,
    // and asleep. The seeding the row asks for is the fit as a STARTING
    // point; without a reheat it was the finishing point too.
    graph.d3ReheatSimulation();
    // ONE choke point for every camera move (PLUGIN_GOAL 251, "fix the camera"):
    // a destination that is not finite or lies far outside the world (beyond
    // the controls' far limit x 20) is refused and its caller recorded -- run
    // 5's tween carried the camera to 1.4e10. Getter calls pass through.
    // Planted `__domvecPlantCameraAnyWhere`.
    if (!had) {
      const orig = (graph as any).cameraPosition.bind(graph);
      (graph as any).cameraPosition = (p?: any, t?: any, ms?: number) => {
        if (p === undefined) return orig();
        this.carry = null;
        const lim = ((graph as any).controls()?.maxDistance || 50000) * 20;
        const bad = (v: any) => !!v && ["x", "y", "z"].some((k) => v[k] !== undefined && !(Number.isFinite(v[k]) && Math.abs(v[k]) <= lim));
        if (!(window as any).__domvecPlantCameraAnyWhere && (bad(p) || bad(t))) {
          const s = (new Error().stack || "").split("\n").slice(2, 5).map((l) => l.trim()).join(" < ");
          this.cameraRefused = { n: this.cameraRefused.n + 1, last: { p, t, by: s.slice(0, 300) } };
          return graph;
        }
        return orig(p, t, ms);
      };
    }
    this.graph = graph;
    // Open panels follow their nodes into the new graph (same ids, new objects).
    if (!this.plantDropOnRedraw) {
      const byId = new Map<string, any>((graph.graphData().nodes as any[]).map((n: any) => [String(n.id), n]));
      for (const e of this.billboards.values() as any) {
        const now = byId.get(String(e.node?.id));
        if (now && now !== e.node) { e.node = now; this.redrawStats.panels_rebound++; }
      }
    }
    // The search field and 2D plane over the canvas (items 50, 84): `ForceGraph3D(canvas)`
    // empties its element, so both are put back AFTER the graph is built.
    if (this.searchField && !canvas.contains(this.searchField.el)) canvas.appendChild(this.searchField.el);
    if (keepPlane && !canvas.contains(keepPlane)) canvas.appendChild(keepPlane);
    this.calmFrom = performance.now() + 6000;
    // A tick MOVES nodes; it changes no look. Positions only, into the slots
    // the last full sync laid out (`SceneBatch.positions`); planted
    // `plantFullSyncOnTick`: a full sync per tick, as before.
    graph.onEngineTick(() => { if (this.plantFullSyncOnTick) this.batchDirty = true; else this.posDirty = true; this.govern(); this.frameHold?.(); });
    if (had) this.batchDirty = true; else this.startBatch(graph, media);
    void this.loadSignal();
    // The profiler's listener reads the scene through this, so "visible"
    // is decided by what is drawn and not by what `absorb` returned.
    profiler().graphSource = () => this.graph;
    profiler().graphView = () => this;

    // **And again when the forces settle.** The cap is measured against
    // where nodes ARE, and on insertion that is where the fit put them --
    // then collision and containment move them and the spacing it was
    // computed from is gone. Measured: applied once, world-space overlap
    // was 143 pairs of 92,235 with the median node still 1.3px inside its
    // neighbour.
    //
    // Bounded, so a node that shrinks and thereby lets its neighbour come
    // closer cannot start a cascade: it only ever shrinks, it has a floor,
    // and `settles` stops it re-running more than a few times per layout.
    let settles = 0;
    graph.onEngineStop(() => {
      if (settles >= 3) return;
      settles += 1;
      if (this.fitRadiiToSpacing()) settles += 0;
      if (this.relaxAfterSpacing) {
        this.relaxAfterSpacing = false;
        this.unitValAt.at = 0;
        window.setTimeout(() => this.relaxChunkView(), 50);
      }
    });

    if (had) { this.keepBillboards(canvas); this.afterDraw(false); return; }

    // Resizing the RENDERER is not resizing the CONTROLS, and missing the
    // second one leaves the graph unrotatable.
    //
    // `width`/`height` resize the canvas, the renderer and the camera frustum,
    // and that is all they do. `TrackballControls` keeps its own `screen` --
    // the box it maps pointer positions into -- captured when it was
    // constructed, which here is before the pane has been laid out at full
    // size. Measured on load: the canvas was 915x856 and `controls().screen`
    // was 450x225.
    //
    // The consequence is not a miscalibration, it is a dead control. The
    // trackball maps a pointer to a point on a unit circle by
    // `(x - screen.width/2 - screen.left) / (screen.width/2)`; with the width
    // roughly half of true, both ends of a drag map outside that circle and the
    // rotation between them comes out as nothing. Proved both ways against the
    // live view: with `screen` corrected a drag emitted 62 `change` events and
    // moved the camera from (-595,192,151) to (485,-135,401); with the stale
    // value planted back, the same drag emitted ZERO and the camera did not
    // move at all.
    //
    // So `handleResize` belongs in `fit`, where every other size-dependent
    // thing already is.
    // `controls()` is typed `object` by 3d-force-graph, because which control
    // class it returns depends on the `controlType` the graph was built with.
    // Narrowed to the one method needed, and guarded, rather than cast to
    // `any`: a future `controlType` without `handleResize` should skip it, not
    // throw on every resize.
    const trackball = () =>
      graph.controls() as { handleResize?: () => void };

    const fit = () => {
      graph.width(canvas.clientWidth).height(canvas.clientHeight);
      trackball().handleResize?.();
    };
    fit();
    this.registerEvent(this.app.workspace.on("resize", fit));

    // A `ResizeObserver` on the canvas, because `fit()` at construction is too
    // EARLY and the workspace event is too narrow.
    //
    // Called from here the first time, `handleResize` measures a canvas the
    // pane has not laid out yet: it read 1707x1019 against a box that settled
    // at 903x844 a moment later, so the controls were calibrated to the window
    // rather than to the canvas and rotation was dead for the same reason the
    // 450x225 value killed it. Calling it again later fixes it -- which is the
    // proof that the value is right and the MOMENT was wrong.
    //
    // `workspace.on("resize")` does not close the gap either. It fires for the
    // window, not for the things that actually change this canvas most often:
    // collapsing a sidebar, splitting a pane, dragging the divider between two
    // leaves. A ResizeObserver fires on the box itself, including the first
    // time it gets one, which is exactly the event that was missing.
    // Where the camera was last PUT, as opposed to where it is. The
    // difference is how the observer below tells "this pane has not been
    // looked at yet" from "the reader has orbited somewhere".
    let placed: { x: number; y: number; z: number } | null = null;
    // Who has had the camera: the frame hold (G-5) acts only while this is
    // what it was when the frame was placed.
    const camSig = this.camSig;
    let placedAt = 0, placedSig = "";
    const initialMoveAt = this.camMovedAt;
    const initialFlights = this.agent.stats.flights;
    const initialKeys = this.agent.stats.keys;
    /** The camera to the front view of the world: in half a second (`carryTick`), or at once where nothing was seen before. */
    const go = ({ c, d }: { c: { x: number; y: number; z: number }; d: number }, ms = 500) => {
      const to = { x: c.x, y: c.y, z: c.z + d }, cam: any = graph.camera(), t: any = (graph.controls() as any).target, from = [...cam.position.toArray(), ...t.toArray()];
      graph.cameraPosition(ms && !(window as any).__domvecPlantCameraCuts ? { x: from[0], y: from[1], z: from[2] } : to, ms && !(window as any).__domvecPlantCameraCuts ? { x: from[3], y: from[4], z: from[5] } : c, 0);   // (ends a flight under way)
      placed = to; placedAt = performance.now(); placedSig = camSig(); this.fullViewDist = d;
      if (ms && !(window as any).__domvecPlantCameraCuts) this.carry = { from, to: [to.x, to.y, to.z, c.x, c.y, c.z], t: 0, ms, at: placedAt, sig: placedSig };
    };
    const untouched = () => {
      if (this.camMovedAt > initialMoveAt || this.agent.stats.flights > initialFlights || this.agent.stats.keys > initialKeys) return false;
      if (!placed || this.carry) return true;
      const c: any = graph.cameraPosition();
      return Math.abs((c?.x ?? 0) - placed.x) < 1
          && Math.abs((c?.y ?? 0) - placed.y) < 1
          && Math.abs((c?.z ?? 0) - placed.z) < 1;
    };

    const observer = new ResizeObserver(() => {
      fit();
      // **Restart the animation loop, or the pane stays on its last frame.**
      //
      // Obsidian gives a background tab a 0x0 box, and the renderer's loop
      // does not come back when the box does: measured through the harness,
      // `renderer.info.render.frame` sat at 1 across 1.5 seconds -- zero
      // frames -- on a pane reporting 97 nodes on screen, 97 in frustum and
      // 98 visible scene objects. A render forced by hand drew all of them,
      // 98 calls and 1,758 triangles, so the scene and the camera were
      // never the problem. The canvas was simply never painted again after
      // being resized to nothing and back, which is the blank projector.
      //
      // It is also why `forceCollide` never separated anything: d3's tick
      // runs inside this same loop, so a dead loop is a frozen simulation,
      // and the drift off the fit measured exactly 0 every time.
      // `resumeAnimation()` ALONE IS A NO-OP here: the library still
      // believes its cycle is running and returns without scheduling one.
      // Pausing first gives the resume something to undo. Measured through
      // the harness -- frames 1 -> 1 over 1.5s with resume alone, and
      // 1 -> 208 with the pair.
      try {
        const gg = graph as any;
        gg.pauseAnimation?.();
        gg.resumeAnimation?.();
        // And the simulation cooled to nothing while the loop was dead, so
        // the collider has no energy to spend separating anything. This is
        // what made `fit_drift` measure exactly 0 on every sample.
        gg.d3ReheatSimulation?.();
      } catch { /* older build */ }
      // Re-frame, but only while the reader has not moved the camera. The
      // first placement runs on a timer against a canvas the pane may not
      // have laid out, so the box that matters usually arrives AFTER it --
      // and re-framing a view someone has orbited into would take their
      // position away every time a sidebar moved.
      if (untouched() && canvas.clientWidth > 2) go(framePose(), placed ? 500 : 0);
    });
    observer.observe(canvas);
    this.resizeObserver = observer;

    // **A loop that never started is started** (PLUGIN_GOAL 219: "graph
    // rendering is completely incorrect"). After a launch or a plugin reload
    // the pane drew 0 renders in 1.5 s -- black, 429 nodes in frame -- until
    // some later resize revived it; a forced render drew them all. Liveness is
    // counted at `renderer.render` itself: `renderer.info.render.frame` is not
    // a liveness signal here (the app resets info), and a watchdog reading it
    // paused a LIVE loop every 2 s, which broke the glow's continuity
    // (2026-11-29). This touches the loop only when no render at all happened
    // for 1.5 s on a visible canvas. Planted `__domvecPlantNoLoopRevive`.
    // The renderer watched is the one the view holds NOW: a load can build a
    // second graph and drop the first, and a guard bound to the first revived
    // the live one every second (measured: 10 revives in 10 s on a loop
    // drawing ~190 renders/s).
    if (!this.loopGuard) {
      this.loopGuard = true;
      // The WINDOW's own frame rate, measured beside the loop's: a minimized
      // Obsidian reports "visible" yet delivers ~1 frame a second, and every
      // loop in it looks dead (2026-11-29: 3 cycles requested, 2 ran, none
      // cancelled -- the window was minimized). Only a loop starved while the
      // window is NOT is revived.
      let winFrames = 0;
      const tickWin = () => { winFrames++; if (!this.closed) window.requestAnimationFrame(tickWin); };
      window.requestAnimationFrame(tickWin);
      (this as any).__winFrames = () => { const n = winFrames; winFrames = 0; return n; };
      this.registerInterval(window.setInterval(() => {
        if (this.closed || !this.graph || (window as any).__domvecPlantNoLoopRevive) return;
        let R: any; try { R = (this.graph as any).renderer(); } catch { return; }
        if (!R) return;
        // A RATE, not a last-render stamp: other code renders once a second
        // by hand, which kept a stamp fresh on a dead loop (10 renders in
        // 10 s, 0 revives). A live loop draws ~60+ a second; under 5 in a
        // second is no loop.
        if (!R.__domvecWatched) {
          const orig = R.render;
          R.__domvecRenders = 0;
          R.render = function (...a: any[]) { R.__domvecRenders++; return orig.apply(this, a); };
          R.__domvecWatched = true;
          return;
        }
        const n = R.__domvecRenders; R.__domvecRenders = 0;
        const w = (this as any).__winFrames();
        const cv: HTMLElement = R.domElement;
        if (!cv?.isConnected || !cv.offsetWidth || document.visibilityState !== "visible") return;
        if (n >= 5 || w < 20) return;
        const gg: any = this.graph;
        try { gg.pauseAnimation?.(); gg.resumeAnimation?.(); } catch { /* gone */ }
        this.loopRevives++;
      }, 1000));
    }

    // Frame the cloud once it exists.
    //
    // The camera is PLACED first, then fitted, and the order is the fix.
    // `zoomToFit` only moves the camera along the direction it is already
    // looking -- it changes distance, never position relative to the scene --
    // so a camera that has ended up inside the cloud is "fitted" from inside
    // it and stays there. Measured: the camera sat at z = -230 with the cloud
    // spanning +/-249, and fitting again at four different node sizes left it
    // at -230, -232, -234, -239. From inside a sparse cloud a viewer sees
    // essentially nothing, which is exactly the report this fixes.
    //
    // Placing it on the +z axis at a distance set by the cube the layout
    // delivers -- which `layout.py` now guarantees -- means the fit always
    // starts from outside, looking at the centre.
    //
    // And then NOT calling `zoomToFit`, which undid it.
    //
    // `zoomToFit` frames node bounding SPHERES, so the distance it picks is a
    // function of node RADIUS, not of where the nodes are. Measured over CDP
    // on this corpus: at `nodeRelSize` 5.124 it settled the camera at 148.9,
    // and at 0.126 it settled at 3.67 -- 40.6x apart, the same 40.6x as the
    // radii, and in both cases the rendered node came out at 278.9 px. It is
    // a servo that holds apparent node size constant, which is the wrong
    // invariant for framing a cloud: with the cloud spanning +/-300 it put
    // the camera INSIDE, and nodes projected to (1076, 1029) and (1323, 1718)
    // against a 518 x 840 canvas -- 0 of 3,135 on screen. That is the "3D
    // projector has no viewable nodes" report, still true.
    //
    // Framed from the DATA instead. The layout centres on the origin, so the
    // cloud's radius is the furthest node from it, and the distance that puts
    // a sphere of that radius inside the frustum is `R / sin(half-angle)`.
    // The binding angle is the smaller of the two: the vertical fov is what
    // three.js stores, and the horizontal one is narrower whenever the pane
    // is taller than it is wide, which in a sidebar it usually is.
    // **Where the cloud IS, not where the origin is (item 116).** Every
    // framing below aimed at (0,0,0) and measured the cloud's reach from it,
    // which frames a cloud off the origin -- a fresh store with a page or
    // two is the extreme -- as a corner of an empty frame. The camera moves
    // to the cloud; the cloud is never moved to the camera, because its
    // places are the map (stored `drawn` places, pins, anchors).
    const centre = (): { x: number; y: number; z: number } => {
      const pts = graph.graphData().nodes as any[];
      if (this.plantOriginFrame || !pts.length) return { x: 0, y: 0, z: 0 };
      const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
      for (const p of pts) {
        const v = [p.x, p.y, p.z];
        for (let i = 0; i < 3; i++) {
          if (!Number.isFinite(v[i])) continue;
          if (v[i] < lo[i]) lo[i] = v[i];
          if (v[i] > hi[i]) hi[i] = v[i];
        }
      }
      const mid = (i: number) => (lo[i] <= hi[i] ? (lo[i] + hi[i]) / 2 : 0);
      return { x: mid(0), y: mid(1), z: mid(2) };
    };
    const frameDistance = (c = centre()) => {
      const pts = graph.graphData().nodes as any[];
      // The bounding BOX, not the bounding sphere.
      //
      // This measured `hypot(x, y, z)` -- the radius of the sphere that
      // contains everything -- and placed the camera to fit that sphere. It
      // is correct and it wastes most of the frame: a cloud filling a cube of
      // half-width 316 has a bounding sphere of radius 511, √3 larger, so the
      // picture occupied about a third of the pane by area and read as a
      // small clump in a large empty canvas.
      //
      // The box fits by axis instead. A point at (x, y, z) seen from (0, 0, d)
      // is `d - z` along the view axis, so it is inside horizontally when
      // `|x| <= (d - z)·tan(hfov/2)`. Taking the worst case on each axis
      // gives the distance below, which cannot clip and does not over-frame.
      let mx = 0;
      let my = 0;
      let mz = 0;
      for (const p of pts) {
        mx = Math.max(mx, Math.abs((p.x ?? 0) - c.x));
        my = Math.max(my, Math.abs((p.y ?? 0) - c.y));
        mz = Math.max(mz, Math.abs((p.z ?? 0) - c.z));
      }
      if (this.plantFrameBulk && pts.length > 2) {
        const med = (f: (p: any) => number) => { const a = pts.map(f).sort((x: number, y: number) => x - y); return a[Math.floor(a.length / 2)]; };
        mx = med((p) => Math.abs((p.x ?? 0) - c.x)); my = med((p) => Math.abs((p.y ?? 0) - c.y)); mz = med((p) => Math.abs((p.z ?? 0) - c.z));
      }
      let r = Math.max(mx, my, mz);
      if (!(r > 0)) { r = extent; mx = my = mz = extent; }
      const cam: any = graph.camera();
      const vfov = ((cam?.fov ?? 50) * Math.PI) / 180;
      const aspect = Math.max(0.01, canvas.clientWidth / Math.max(1, canvas.clientHeight));
      const hfov = 2 * Math.atan(Math.tan(vfov / 2) * aspect);
      // A canvas with no size yet gives a degenerate aspect, and a
      // degenerate aspect gives a tiny horizontal fov, and a tiny fov puts
      // the camera absurdly far away. Measured: a cloud of radius 317 framed
      // at 1,989 -- six times the right distance -- because the placement ran
      // 250ms after construction, before the pane had laid the canvas out.
      // Below a usable box the aspect is treated as square, which is wrong by
      // a little rather than by a factor of six, and the observer below
      // re-frames as soon as the real box arrives.
      const usable = canvas.clientWidth > 2 && canvas.clientHeight > 2;
      const half = usable
        ? Math.max(0.01, Math.min(vfov, hfov) / 2)
        : Math.max(0.01, vfov / 2);
      // 1.12 leaves a margin so the outermost nodes are not clipped by their
      // own radius, which this calculation deliberately does not know about.
      const horizontal = mx / Math.tan(usable ? hfov / 2 : vfov / 2);
      const vertical = my / Math.tan(vfov / 2);
      return (Math.max(horizontal, vertical) + mz) * 1.12;
    };

    /**
     * How much of the canvas the cloud actually covers, at the camera's
     * current position. Fraction of width and of height, 0..1.
     *
     * Only nodes in FRONT of the camera count. One behind it projects to a
     * perfectly ordinary screen point, and including those is how the live
     * checks once reported 97 of 97 nodes on screen while the pane was
     * blank.
     */
    const screenCoverage = (): { w: number; h: number; dx: number; dy: number } | null => {
      const g: any = graph;
      const cam: any = g.camera?.();
      const pts = g.graphData().nodes as any[];
      if (!cam || !pts.length) return null;
      const W = canvas.clientWidth;
      const H = canvas.clientHeight;
      if (!(W > 2 && H > 2)) return null;
      cam.updateMatrixWorld?.();
      let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
      let seen = 0;
      const bulkX: number[] = [], bulkY: number[] = [];
      for (const n of pts) {
        const v = new (cam.position.constructor as any)(
          n.x ?? 0, n.y ?? 0, n.z ?? 0);
        v.project(cam);
        // `project` divides by w; a point behind the camera comes back with
        // z outside [-1, 1], which is the cheap form of the same test.
        if (!(v.z > -1 && v.z < 1)) continue;
        seen += 1;
        const sx = (v.x * 0.5 + 0.5) * W;
        const sy = (-v.y * 0.5 + 0.5) * H;
        if (sx < minX) minX = sx;
        if (sx > maxX) maxX = sx;
        if (sy < minY) minY = sy;
        if (sy > maxY) maxY = sy;
        if (this.plantFrameBulk) { bulkX.push(sx); bulkY.push(sy); }
      }
      if (seen < 2 || !isFinite(minX)) return null;
      // Planted (G-5): the servo reads the middle half of the cloud, not its
      // edges -- a "robust" coverage that leaves the outer nodes off screen.
      if (this.plantFrameBulk && bulkX.length > 3) {
        bulkX.sort((p, q) => p - q); bulkY.sort((p, q) => p - q);
        const q = (a: number[], f: number) => a[Math.floor(a.length * f)];
        minX = q(bulkX, 0.25); maxX = q(bulkX, 0.75); minY = q(bulkY, 0.25); maxY = q(bulkY, 0.75);
      }
      // `dx`/`dy`: how far the picture's middle sits from the pane's, as a
      // fraction of the pane -- 0 is centred, 0.5 is the middle on an edge.
      return { w: (maxX - minX) / W, h: (maxY - minY) / H,
               dx: (minX + maxX) / 2 / W - 0.5, dy: (minY + maxY) / 2 / H - 0.5 };
    };
    this.screenCoverage = screenCoverage;

    /**
     * The front view of the whole world, `target` of the smaller side of the pane filled: not 1, for a node is drawn with a
     * radius the projection does not know about. `frameDistance` is a first guess; the picture itself is measured on the camera,
     * four times at most, and the camera put back, so nothing is seen of it. (Until 334 the guess was shown, corrected 120 ms
     * later, guessed again when the pane's bar grew a line and corrected again: 264, 587, 264, 587 away within 0.4 s.)
     */
    const madeAt = performance.now(); let far = false;
    const framePose = (target = 0.88) => {
      const cam: any = graph.camera(), c = centre(), was = [cam.position.clone(), cam.quaternion.clone()];
      let front = 0;                                            // **Never inside the cloud**: the pane went empty once
      for (const n of graph.graphData().nodes as any[]) front = Math.max(front, (n.z ?? 0) - c.z);
      // Grey pieces alone are a page being read: its map comes in a moment, ten times as wide, and before a camera close to them they
      // shot out of the view (600 px in one frame, 334). For the first seconds they are seen from where one mapped page is.
      far = performance.now() - madeAt < 2500 && (graph.graphData().nodes as any[]).every((n) => n.force);
      const floor = Math.max(front + Math.max(20, front * 0.15), far ? 600 : 0);
      let d = Math.max(floor, frameDistance(c));
      for (let i = 0; i < 4; i++) {
        cam.position.set(c.x, c.y, c.z + d); cam.lookAt(c.x, c.y, c.z);
        const cover = screenCoverage();
        // Measured from the PANE's middle to the furthest node, not the picture's width: under perspective the near side of the
        // cloud draws larger, the picture sits off centre, and one 0.88 wide can still cross an edge (G-5: 14 of 1,008 off).
        const filled = !cover ? 0 : this.plantFrameBulk ? Math.max(cover.w, cover.h) : Math.max(cover.w + 2 * Math.abs(cover.dx), cover.h + 2 * Math.abs(cover.dy));
        if (!(filled > 0.01) || Math.abs(filled / target - 1) < 0.03) break;
        d = Math.max(floor, d * Math.min(1.6, Math.max(0.55, filled / target)));      // the span on the screen goes as 1/d
      }
      cam.position.copy(was[0]); cam.quaternion.copy(was[1]); cam.updateMatrixWorld();
      return { c, d };
    };

    // **The frame is HELD while the layout settles (G-5).** A framing
    // fits the cloud as it is at that instant, and on a fresh load that
    // instant is mid-spread: the reframe's own reheat (and the load's
    // first ticks) keep pushing the outer pages out, and runs 31-46 found
    // 14-206 of ~1,050 page nodes off screen 1.5 s later. For a few seconds
    // after a frame, while the camera is still exactly where the frame put
    // it -- nobody (reader, agent, flight) has taken it -- a tick that finds
    // the picture overflowing the pane frames the cloud again as it is
    // now. A camera anyone has moved is never touched.
    let heldAt = 0;
    this.frameHold = () => {
      if (this.plantNoFrameHold || !placed || this.carry) return;
      const now = performance.now();
      if (now - placedAt > 10000 || now - heldAt < 250) return;
      heldAt = now;
      // Yields to anyone who has taken the camera since the frame -- the
      // agent may only TURN it (a flight inside the standoff), which leaves
      // the position where the frame put it (G-275's planted_zoom moved 3.5).
      if (camSig() !== placedSig) return;
      const cam: any = graph.cameraPosition();
      if (Math.abs((cam?.x ?? 0) - placed.x) > 1 || Math.abs((cam?.y ?? 0) - placed.y) > 1
          || Math.abs((cam?.z ?? 0) - placed.z) > 1) return;
      const cover = screenCoverage();
      if (!cover) return;
      const edge = Math.max(Math.abs(cover.dx) + cover.w / 2, Math.abs(cover.dy) + cover.h / 2);
      if (Math.max(cover.w, cover.h) > 0.95 || edge > 0.48 || (far && now - madeAt > 2500)) {
        this.frameHoldStats.holds++;
        go(framePose());
      }
    };

    // A refit comes back where the reader was looking (G-194), registered by
    // the url nodes; a first draw, or no usable registration, frames anew.
    const framed = (first: boolean) => {
      // Sized to their room BEFORE the first frame is fitted, in the page
      // view: its places are known at once (stored, or the fit), and waiting
      // for the simulation to settle drew ~7 s of full-size pages on top of
      // one another after every rebuild -- 662 to 774 of 789 touching, then
      // 22 (2026-10-30). Planted `plantSpacingOnSettleOnly`: as before.
      if (this.level !== "chunk" && !this.plantSpacingOnSettleOnly) this.fitRadiiToSpacing();
      const free = untouched(), going = !!this.carry, at = this.registeredPose();
      // nothing of it was there before (a page just read, for the grey tree of its reading): a view nobody took shows all of it
      if (at && (this.refitStats.last_matched || !free)) { placed = at; if (going) go(framePose()); return; }
      // The view is the same one: the camera stays where it is while the cloud is in sight of it.
      const c = first || at ? null : screenCoverage();
      if (c && Math.abs(c.dx) < 0.45 + c.w / 2 && Math.abs(c.dy) < 0.45 + c.h / 2) return;
      go(framePose(), first && !placed ? 0 : 500);
    };
    // Drawn again: in the frame that shows the new places, or every piece jumps and the camera follows it a quarter of a second
    // later (334: 928 px, then 464 back). The first time the canvas has no size yet. Planted `__domvecPlantCameraCuts`: later.
    this.afterDraw = (first) => { if (first && this.scaledMode) this.mapNewcomers(graph.graphData().nodes as any[]); if (first && canvas.clientWidth > 2 && (graph.graphData().nodes as any[]).length) go(framePose(), 0); if (first || (window as any).__domvecPlantCameraCuts) window.setTimeout(() => framed(first), 250); else framed(false); };
    this.afterDraw(true);

    // The same thing, on demand. A reader who has orbited into the middle of
    // the cloud has no way back otherwise, and "the graph went blank" is not
    // a state anyone should have to recognise.
    /**
     * Frame a SUBSET -- what an expansion just opened (`G-54`, `G-4`).
     *
     * **Why an expansion has to move the camera.** The nesting is
     * scale-wise on purpose: a page's contents live inside that page's
     * territory, which is a small part of the corpus by construction.
     * Measured with eight pages open: 430 nodes, and `rfc9110`'s 161 of
     * them inside a 48.6-unit ball while the cloud's radius is 472 -- about
     * 40 screen pixels for 161 nodes. The median node overlapped its nearest
     * neighbour by 3.3px and 333 of 430 touched one. No layout change fixes
     * that, because the layout is right: the picture was showing the whole
     * corpus while the reader was asking about one page.
     *
     * So opening a page frames it. `reframe` remains the way back out.
     */
    const frameOn = (subset: any[]) => {
      if (!subset || subset.length < 2) return;
      let cx = 0, cy = 0, cz = 0;
      for (const n of subset) { cx += n.x ?? 0; cy += n.y ?? 0; cz += n.z ?? 0; }
      cx /= subset.length; cy /= subset.length; cz /= subset.length;
      let mx = 0, my = 0, mz = 0;
      for (const n of subset) {
        mx = Math.max(mx, Math.abs((n.x ?? 0) - cx));
        my = Math.max(my, Math.abs((n.y ?? 0) - cy));
        mz = Math.max(mz, Math.abs((n.z ?? 0) - cz));
      }
      const cam: any = graph.camera();
      const vfov = ((cam?.fov ?? 50) * Math.PI) / 180;
      const aspect = Math.max(0.01,
        canvas.clientWidth / Math.max(1, canvas.clientHeight));
      const hfov = 2 * Math.atan(Math.tan(vfov / 2) * aspect);
      const d = (Math.max(mx / Math.tan(hfov / 2),
                          my / Math.tan(vfov / 2)) + mz) * 1.18;
      // **Never inside the subset.** The guard that was missing the first
      // time a camera change emptied this pane.
      const safe = Math.max(d, mz + Math.max(20, mz * 0.2));
      graph.cameraPosition({ x: cx, y: cy, z: cz + safe },
                           { x: cx, y: cy, z: cz }, 600);
    };
    this.frameOn = frameOn;

    this.reframe = () => {
      placed = null;              // an explicit reframe is always wanted
      let c = centre();
      const front = framePose();
      this.fullViewDist = front.d;
      // Third person (PLUGIN_GOAL 68): the map view frames the world AND the
      // craft beside it, side by side -- the camera aims between them from
      // across the line joining them (looking along it, the craft sat on top of
      // the world), backed off by the gap, so the craft is in the shot.
      // On the camera (the 2D plane, 159) the craft is in every shot already:
      // the world alone is framed, centred.
      // A craft CARRIED by the camera (B-242: "stationary to the camera's
      // origin") is never framed: framing it backed the camera off by the
      // gap, which carried the craft further, a runaway -- the camera at
      // 1e4..1e11 from a 70-unit cloud, an empty projector (2026-12-05, 48
      // rescues). Planted `__domvecPlantFrameCarriedCraft`.
      const carried = !!this.craft && !(this.craft as any).plantNoInset && !(window as any).__domvecPlantCraftInset;
      const k = this.agent.mode === "map" && this.craft && !this.craft.onCamera()
        && (!carried || (window as any).__domvecPlantFrameCarriedCraft) ? this.craft.where() : null;
      let eye = { x: c.x, y: c.y, z: c.z + this.fullViewDist };
      if (k && Number.isFinite(k.x)) {
        const gap = Math.hypot(k.x - c.x, k.y - c.y, k.z - c.z) || 1;
        const u = { x: (k.x - c.x) / gap, y: (k.y - c.y) / gap, z: (k.z - c.z) / gap };
        // Across the axis, as level as it can be: u x up, or x when u is vertical.
        let w = { x: -u.z, y: 0, z: u.x };
        let wl = Math.hypot(w.x, w.z);
        if (wl < 0.2) { w = { x: 0, y: 0, z: 1 }; wl = 1; }
        w = { x: w.x / wl, y: 0, z: w.z / wl };
        c = { x: (c.x + k.x) / 2, y: (c.y + k.y) / 2, z: (c.z + k.z) / 2 } as any;
        this.fullViewDist += gap * 0.6;
        eye = { x: c.x + w.x * this.fullViewDist, y: c.y, z: c.z + w.z * this.fullViewDist };
      }
      if (k) graph.cameraPosition(eye, c, 400); else go(front);
      // The framing below takes the camera to the world; once the
      // agent has placed it since (V, the chase, the cockpit) or left the map
      // view, the frame is no longer this one's -- it threw a chase sample to
      // 2,012 and a cockpit 533 units off its vehicle (G-311). Planted
      // `plantLateTighten`: it jumps regardless, as before.
      const placed0 = this.agent.placements, mode0 = this.agent.mode;
      // After the flight: the discs and the simulation change what is to be framed.
      window.setTimeout(() => {
        // Open pages' discs face the camera again (G-94).
        const d: any = graph.graphData();
        this.fitChunkSizes(d);
        graph.d3ReheatSimulation?.();
        // Tightened onto the world alone only when no craft is in the shot,
        // and only while the camera is still this frame's.
        const ours = this.agent.placements === placed0 && this.agent.mode === mode0;
        if (!ours) this.reframeStats.tighten_yielded++;
        if (!k && (ours || this.plantLateTighten)) {
          const now = framePose(), p: any = graph.cameraPosition();
          if (Math.hypot(p.x - now.c.x, p.y - now.c.y, p.z - now.c.z - now.d) > 0.08 * now.d) go(now);
          else { placed = { x: p.x, y: p.y, z: p.z }; placedAt = performance.now(); placedSig = camSig(); }      // the frame is still this one, and is held
        }
      }, 650);
    };
    this.keepBillboards(canvas);
  }

  /**
   * Open billboards SURVIVE a redraw (`G-78`: a pinned chunk's billboard
   * "persists with" its pin).
   *
   * `draw()` empties the canvas, and the billboard layer is a child of it.
   * The view kept its reference to the detached layer, so after any redraw --
   * a refit, a new epoch, a level toggle, a store switch -- every billboard
   * already open vanished and every one opened afterwards was built off
   * screen: the entry existed, `inDom` was false, and there was no x to
   * press (G-78 read pins 1 / billboards 1 after "closing" it, 2026-09-26).
   * The layer goes back on top of the new canvas, and each billboard is
   * re-pointed at its node in the new graph -- a node object from the old
   * one no longer moves.
   */
  private keepBillboards(canvas: HTMLElement): void {
    if (!this.billboardLayer) return;
    if (this.billboardLayer.parentElement !== canvas) canvas.appendChild(this.billboardLayer);
    const byId = new Map<string, any>(
      (this.graph?.graphData().nodes || []).map((n: any) => [n.id, n]));
    for (const [id, entry] of this.billboards.entries() as any) {
      const fresh = byId.get(id);
      if (fresh) entry.node = fresh;
    }
    if (this.billboards.size) this.startBillboardLoop();
  }
}

/** A uniform-grid spatial hash over N points, in typed arrays (G-145):
 *  `from(key)` returns the first index into `order` and sets `end`. */
class TypedGrid {
  order: Int32Array;
  end = 0;
  private start = new Map<number, number>();
  private endOf: Int32Array;
  constructor(N: number, keyOf: (i: number) => number) {
    const keys = new Int32Array(N);
    for (let i = 0; i < N; i++) keys[i] = keyOf(i);
    const order = new Int32Array(N);
    for (let i = 0; i < N; i++) order[i] = i;
    order.sort((a, b) => keys[a] - keys[b]);
    this.order = order;
    this.endOf = new Int32Array(N);
    let i = 0;
    while (i < N) {
      const k = keys[order[i]];
      let j = i + 1;
      while (j < N && keys[order[j]] === k) j++;
      this.start.set(k, i);
      this.endOf[i] = j;
      i = j;
    }
  }
  from(k: number): number {
    const s = this.start.get(k);
    if (s === undefined) { this.end = 0; return 0; }
    this.end = this.endOf[s];
    return s;
  }
}

/** The planted form: a Map of JS arrays, behind the same interface. */
class MapGrid {
  order: Int32Array = new Int32Array(0);
  end = 0;
  private cells = new Map<number, number[]>();
  private cur: number[] = [];
  static of(N: number, keyOf: (i: number) => number): MapGrid {
    const g = new MapGrid();
    for (let i = 0; i < N; i++) { const k = keyOf(i); const l = g.cells.get(k); if (l) l.push(i); else g.cells.set(k, [i]); }
    return g;
  }
  from(k: number): number {
    this.cur = this.cells.get(k) || [];
    this.order = Int32Array.from(this.cur);
    this.end = this.cur.length;
    return 0;
  }
}
