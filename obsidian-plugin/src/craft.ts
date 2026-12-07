/**
 * The CRAFT: the ego computation graph as ONE unit in 3D (PLUGIN_GOAL 67-69,
 * 2026-11-01: "the full ego computation graph as one unit, its own graph
 * separate from the red of the UMAPped components, all interconnected in 3D
 * ... this being where our "cockpit" view really comes in"; 2026-10-29:
 * "something like kerbal space program, where we can see from both first
 * person view within a "cockpit" as well as a 3rd person view, but for a
 * "craft" that is where our 3D computation graphs ... comes in").
 *
 * What it holds (RESERVOIR_DESIGN 5a): every computation-graph artifact in
 * the vault -- the cockpit (`ego`, the craft's root: the controls "collapsed
 * within the "ego" 2D node which corresponds to the cockpit"), each slate,
 * each notebook (a note holding a python cell) with its code cells and its
 * markdown trees (G-297: the extended markdown cell). One record per
 * artifact, fused: a slate IS its tree, the cockpit IS the ego node.
 *
 * How it is linked, "all interconnected": a note contains its trees and
 * cells; they run in document order in the note's one kernel (`order`); a
 * `{ref}` naming another artifact is an edge to it; every note hangs from
 * `ego`. Its I/O are its links into the world (item 69): a run's recorded
 * inputs, chunks of the UMAP world, wired to the cell's note -- never the
 * craft's nodes dissolved into the world.
 *
 * Where it is: its own frame, not the fit's. Third person (the map view),
 * the craft stands where the agent last flew, outside the fit's placement; a
 * note's bearing from the ego node is its UMAP bearing in the world (item 43:
 * "UMAP happens on the ego reservoir"), so the craft is a miniature of the
 * directions its artifacts point in. First person (the ego view), the camera
 * IS the craft -- the reader is in the cockpit, the panels on the 2D plane
 * are its inside, and the 3D craft is not drawn around the camera.
 *
 * Gestures: a click on a craft node opens its panel on the plane (a cell's
 * or tree's at its line), a click on a node whose panel is open closes it
 * back into the node; a node with an open panel is ringed (item 65: "2D
 * "sticked" panels and 3D nodes depending on selection and view").
 */
import * as THREE from "three";
import { App, TFile } from "obsidian";
import { findFences } from "./fences";
import { COCKPIT_PATH } from "./cockpit";
import { PLANE_FOLDER } from "./planepanels";
import { dominatedBy } from "./dominance";
import { parseInternalMdLinks, titleOfNote } from "./egolinks";
import { extractNotePyDefsRefs } from "./fencecode";
/** Where the live checks write their scratch notes. */
export const CHECKS_FOLDER = "domvec-checks";

const PY = /^(python|py|python3)$/;

export type CraftKind = "ego" | "note" | "cell" | "tree" | "web" | "readout" | "code";
export interface CraftNode {
  id: string; kind: CraftKind; path: string; line: number; label: string;
  /** Where in the craft's own frame. */
  local: { x: number; y: number; z: number };
  /** The first-person inset's layout: the plane facing the lens, relaxed. */
  flat?: { x: number; y: number; z: number };
  mesh?: any;
}
export interface CraftEdge { a: string; b: string; kind: "root" | "contains" | "order" | "ref" | "forward" | "instance" | "module" | "link" }
export interface V3 { x: number; y: number; z: number }

export interface CraftHost {
  app: App;
  /** Called the moment the orbs are placed, so lines between them are placed
   *  from the same frame's positions (236 d). */
  afterOrbs?(): void;
  scene(): any;
  camera(): any;
  canvas(): HTMLElement | null;
  mode(): string;
  /** Where a note's card sits on the 2D plane editor -- its centre, in the
   *  plane's own frame (centre 0, half-extent 1, y down) -- or null. */
  planeAt?(path: string): { x: number; y: number } | null;
  /** Where the agent's craft is: its last place flying, or null. */
  anchor(): V3 | null;
  /** The vehicle's heading, a unit vector (PLUGIN_GOAL 146): the craft's own
   *  UMAP turns with it -- non-holonomic, it points where it goes. */
  heading?(): V3 | null;
  /** The world's centre and outer radius (the fit's shell). */
  world(): { cx: number; cy: number; cz: number; r: number };
  /** A node of the WORLD graph by id (a chunk's cid, `page:<url>`). */
  worldNode(id: string): any;
  /** A tagged chunk's title (its first line with words), from the sidecar. */
  tagTitle?(cid: string): string;
  /** Open a tagged chunk's panel (the world node's own), placing it if needed. */
  openChunk?(cid: string, from?: CraftNode): Promise<boolean>;
  /** Each recorded run's input -> its cell note (G-292). */
  signalEdges(): { note: string; cid: string; url: string }[];
  isOpen(path: string): boolean;
  /** The note's text as its open panel holds it NOW -- a run's output is in
   *  the editor before autosave writes it (G-331) -- or null when not open. */
  liveText?(path: string): string | null;
  /** The ego set to the store: the craft's notes (items 74, 78). */
  postEgo?(urls: string[]): void;
  /** The web chunks the reader tagged into the ego (item 74b). */
  egoTags?(): Promise<string[]>;
  /** The ego's own projection (item 76): knowledge key -> place in the unit ball. */
  egoProjection?(): Promise<{ method: string; places: Record<string, number[]> } | null>;
  /** The code graph's most central modules and the edges among them (G-318). */
  codeNet?(): Promise<{ nodes: { name: string; url: string; rank: number }[]; edges: { a: string; b: string; n: number }[] } | null>;
  openPanel(path: string, line: number, from?: CraftNode): void;
  closePanel(path: string): void;
}

const CRAFT_COLOUR = 0xa882ff;       // Obsidian's link purple: the variables' colour on the panels (item 55)
const CELL_COLOUR = 0xe8e8e8;
const IO_COLOUR = 0xffd27a;          // the signal's colour (G-292)
const LIT_MAT = new THREE.MeshBasicMaterial({ color: IO_COLOUR });
/** A signal in flight (G-331): bright, drawn over what it passes. */
const PULSE_MAT = new THREE.MeshBasicMaterial({ color: 0xfff1a8, transparent: true, opacity: 0.95, depthTest: false });

/** A unit direction for the k-th of n, spread evenly on the sphere. */
function fib(k: number, n: number): V3 {
  const y = 1 - (2 * (k + 0.5)) / Math.max(1, n);
  const r = Math.sqrt(Math.max(0, 1 - y * y));
  const t = k * Math.PI * (3 - Math.sqrt(5));
  return { x: Math.cos(t) * r, y, z: Math.sin(t) * r };
}
/** A soft white radial glow (227), tinted per orb by its material colour. */
let GLOW_TEX: any = null;
function glowTexture(): any {
  if (GLOW_TEX) return GLOW_TEX;
  const c = document.createElement("canvas"); c.width = c.height = 64;
  const x = c.getContext("2d")!;
  const g = x.createRadialGradient(32, 32, 0, 32, 32, 32);
  g.addColorStop(0, "rgba(255,255,255,1)"); g.addColorStop(0.25, "rgba(255,255,255,0.85)");
  g.addColorStop(0.6, "rgba(255,255,255,0.25)"); g.addColorStop(1, "rgba(255,255,255,0)");
  x.fillStyle = g; x.fillRect(0, 0, 64, 64);
  GLOW_TEX = new THREE.CanvasTexture(c);
  return GLOW_TEX;
}
function norm(v: V3): V3 { const d = Math.hypot(v.x, v.y, v.z) || 1; return { x: v.x / d, y: v.y / d, z: v.z / d }; }

/** A note's markdown trees outside its fences: an unindented line followed by
 *  a tab-indented one (the slate grammar; `slate_module.trees_of`). */
function treesOf(text: string, fenced: Set<number>): { name: string; line: number; refs: string[] }[] {
  const lines = text.split("\n");
  const out: { name: string; line: number; refs: string[] }[] = [];
  let start = 0;
  if (lines[0] === "---") { const e = lines.indexOf("---", 1); if (e > 0) start = e + 1; }
  for (let i = start; i < lines.length - 1; i++) {
    const l = lines[i];
    if (fenced.has(i) || !l.trim() || /^\s/.test(l) || /^(#|>|-|\*|\d+\.|```|~~~|<!--)/.test(l)) continue;
    if (!/^\t\S/.test(lines[i + 1]) || fenced.has(i + 1)) continue;
    const name = l.trim().split(/\s+/)[0];
    const refs: string[] = [];
    let j = i + 1;
    for (; j < lines.length && (/^\t/.test(lines[j]) && !fenced.has(j)); j++) {
      for (const m of lines[j].matchAll(/\{([^{}\n]+)\}/g)) refs.push(m[1].trim());
    }
    out.push({ name, line: i, refs });
    i = j - 1;
  }
  return out;
}

export class Craft {
  nodes: CraftNode[] = [];
  edges: CraftEdge[] = [];
  stats = { builds: 0, hard_links: 0, notes: 0, cells: 0, trees: 0, web: 0, edges: 0, io: 0, refs: 0, visible: false, opened: 0, closed: 0,
            projection: "", placed_by_ego: 0, io_to_ego: 0, lit: 0, readouts: 0, reattached: 0,
            anchor: null as V3 | null, radius: 0, map_scale: 0, map_left_overlapping: 0, modules: 0, modules_by_ego: 0, modules_total: 0, check_notes_kept_off: 0, card_homed: 0 };
  /**
   * The live checks' own scratch notes (domvec-checks/) are not the reader's
   * tool space (PLUGIN_GOAL 158: "It's supposed to be a more compact
   * representation of the *tool space* of the ego"). Measured 2026-11-14: 9
   * of the ego's 11 notes were check leftovers. They join the ego while a
   * verify run is in progress (the checks measure through the craft) or while
   * open on the plane, never otherwise. Planted: they join it always.
   */
  plantCheckNotesOnEgo = false;
  private builtDuringRun = false;
  /** A check's scratch note: on the ego only during a run (or while open). */
  isCheckScratch(path: string): boolean { return path.startsWith(CHECKS_FOLDER + "/") || /^domvec\/graph\/(g\d+|pg\d+|t\d+|flip )/i.test(path); }
  private checksRunning(): boolean { return !!(window as any).__domvec?.verify?.state?.()?.running; }
  /** Planted (G-318): the code graph's modules are not the ego's. */
  plantNoCodeNet = false;
  /** 2D: the craft drawn as the FLAT plane facing the camera, in every view;
   *  picking and dragging then happen in that plane (PLUGIN_GOAL 158: "The 2D
   *  editor's graph is 2D truly, but the current graph clicking and dragging
   *  is in 3D ... We still want the 3D representation, but also be able to
   *  convert to our 2D plane more strictly"). 3D: the spatial layout. */
  flatView = true;
  /** 238 (2026-11-30: "a 3D craft for the ego's computation graph only ...
   *  that also rotate in their own 3D"): the camera-focused craft keeps its
   *  ego-UMAP depth; the flat layout only when the reader asks for "ego 2D".
   *  Planted `__domvecPlantCraftFlat`: flat whenever inset, as before. */
  spatial = true;
  /** The 2D plane's own zoom (158: "pinching and unpinching actions or shift
   *  scroll should zoom in and out on the 2D graph plane"): positions, nodes
   *  and labels together; the 3D view's scroll zoom is untouched. */
  planeScale = 1;
  zoomPlane(factor: number): number {
    this.planeScale = Math.max(0.3, Math.min(6, this.planeScale * factor));
    this.key = ""; this.zoomStats.zooms++; this.zoomStats.scale = Math.round(this.planeScale * 1000) / 1000;
    return this.planeScale;
  }
  zoomStats = { zooms: 0, scale: 1 };
  /** The reader's own turn of the craft (236 c): applied before the frame
   *  the craft rides on, so dragging over the craft turns IT, not the world. */
  userQ = new THREE.Quaternion();
  turnStats = { turns: 0 };
  turnBy(dx: number, dy: number): void {
    const qy = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), dx * 0.008);
    const qx = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), dy * 0.008);
    this.userQ.premultiply(qy).premultiply(qx);
    this.key = ""; this.turnStats.turns++;
  }
  /** Whether a screen point lies over the craft as drawn: the box round its
   *  orbs on screen, padded (236 c). */
  regionAt(clientX: number, clientY: number, pad = 24): boolean {
    const b = this.regionRect(pad);
    return !!b && clientX >= b.x0 && clientX <= b.x1 && clientY >= b.y0 && clientY <= b.y1;
  }
  /** The craft's on-screen box (238 f: "a full box overlaid on the 3D craft's
   *  UI coverage for dragging"), padded; null when nothing of it is drawn. */
  regionRect(pad = 24): { x0: number; y0: number; x1: number; y1: number } | null {
    const el = this.host.canvas(); if (!el || !this.body || !this.body.visible) return null;
    const r = el.getBoundingClientRect(), cam = this.host.camera();
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, n = 0;
    const v = new THREE.Vector3();
    for (const s of this.body.children) {
      if (!(s as any).__orbOf) continue;
      s.getWorldPosition(v); v.project(cam);
      if (v.z > 1) continue;
      const sx = r.left + (v.x + 1) / 2 * r.width, sy = r.top + (1 - v.y) / 2 * r.height;
      x0 = Math.min(x0, sx); y0 = Math.min(y0, sy); x1 = Math.max(x1, sx); y1 = Math.max(y1, sy); n++;
    }
    return n > 0 ? { x0: x0 - pad, y0: y0 - pad, x1: x1 + pad, y1: y1 + pad } : null;
  }
  /** The selected craft node (a click), drawn with a ring. */
  selected: string | null = null;
  private selRing: any = null;
  select(id: string | null): void { this.selected = id; this.key = ""; this.selectStats.selects++; }
  selectStats = { selects: 0 };
  /** Planted: plane cards ignored -- the flat layout is the 3D one squashed. */
  plantFlatIgnoresPlane = false;
  /** The repository's code net on the ego (off: the ego is its tool space, 158). */
  codeOnEgo = false;
  /** The codebase hub unfolded (a click on it toggles). */
  codeOpen = false;
  /** Planted: the modules hang off the ego, always drawn (before 158). */
  plantCodeUnfolded = false;
  toggleCode(): boolean { this.codeOpen = !this.codeOpen; this.dirty(); this.foldStats.toggles++; return this.codeOpen; }
  foldStats = { toggles: 0 };
  /** Planted (G-324): every craft node on a sphere by bearing, the map's distances dropped. */
  plantSphereEgo = false;
  /** Planted (G-302): a plane panel that is not a slate or a ran notebook is not the craft's. */
  plantPlaneNotCells = false;
  /** The ego's scaled map is an OPTION, off -- the sphere is the layout again (PLUGIN_GOAL 127). */
  useScaledMap = false;
  /** Planted (159): wikilinks between ego notes are not drawn as edges. */
  plantNoNoteLinks = false;
  /** Planted (item 67): the craft's nodes unlinked -- no edges inside it. */
  plantNoLinks = false;
  /**
   * G-389 (PLUGIN_GOAL 175 b: "Every node can fold its dominated neighbours,
   * in 2D and 3D alike"): a right-click on a craft node folds the craft
   * nodes it dominates by rank (`dominance.ts`) into it, labelled `(+k)`;
   * again, they come back. The craft is one graph drawn on the 2D plane and
   * in 3D, so the fold is one state for both. Kept across rebuilds (a fold
   * is the reader's, not the build's); the ego is never folded away.
   * Planted `plantNoFold`: the right-click does nothing here.
   */
  folds = new Set<string>();
  plantNoFold = false;
  foldStats2 = { folded: 0, unfolded: 0, hidden: 0, last: 0 };
  private allNodes: CraftNode[] = [];
  private allEdges: CraftEdge[] = [];
  dominatedOf(id: string): string[] {
    const keep = new Set(this.allNodes.filter((n) => n.kind === "ego").map((n) => n.id));
    return dominatedBy(this.allNodes.map((n) => n.id), this.allEdges, id, keep);
  }
  private applyFolds(): void {
    const hidden = new Set<string>(), counts = new Map<string, number>();
    for (const r of this.folds) {
      if (hidden.has(r)) continue;
      const d = this.dominatedOf(r);
      counts.set(r, d.length);
      for (const x of d) hidden.add(x);
    }
    this.nodes = this.allNodes.filter((n) => !hidden.has(n.id))
      .map((n) => (counts.get(n.id) ? { ...n, label: `${n.label} (+${counts.get(n.id)})` } : n));
    this.edges = this.allEdges.filter((e) => !hidden.has(e.a) && !hidden.has(e.b));
    this.foldStats2.hidden = hidden.size;
  }
  toggleFold(n: CraftNode): boolean {
    if (this.plantNoFold || !n || n.kind === "ego") return false;
    if (!this.allNodes.length) { this.allNodes = this.nodes; this.allEdges = this.edges; }
    if (this.folds.has(n.id)) {
      this.folds.delete(n.id); this.foldStats2.unfolded++;
    } else {
      const d = this.dominatedOf(n.id);
      if (!d.length) return false;
      this.folds.add(n.id); this.foldStats2.folded++; this.foldStats2.last = d.length;
    }
    this.applyFolds();
    this.layout();
    this.rebuildScene();
    return true;
  }
  /** Per note: the distinct inputs its readout has been fed (item 96). */
  readoutInputs: Record<string, number> = {};
  /** Planted (item 89): instances drawn with no link to their code. */
  plantNoInstances = false;
  /** Planted (item 96): runs leave no readout in the craft. */
  plantNoReadouts = false;
  /** Planted (item 68): the craft drawn in the ego view too (around the camera). */
  plantAlwaysDrawn = false;
  plantLargeCraft = false;
  plantCraftDepthTested = false;
  plantLightCellOnly = false;
  private hotLines: any = null;
  /** Planted: hidden in the first-person view -- shipped TRUE from 2026-11-08
   *  (drawn around the camera it filled the lens) until 2026-11-14, when the
   *  reader could not find the ego at all: "I cannot find our ego anywhere. I
   *  can't even find the node" (PLUGIN_GOAL 157). */
  plantHiddenInEgo = false;
  /** Planted: first person draws the craft AT the camera (the 11-08 lens). */
  plantNoInset = false;
  /** First person: the craft's angular radius on screen, degrees. */
  insetDeg = 10;
  /** In the inset, nodes and labels drawn this much larger (2026-11-14: "I
   *  should also see the nodes much larger than currently, which are
   *  illegible"). */
  insetNodeScale = 1.6;
  insetLabelScale = 1.4;   // 2.6 overlapped into a wall of text (2026-11-14 screenshot)
  /** Planted: a shape per kind, as before 2026-11-14. */
  plantKindShapes = false;
  /** Planted: world matrices left to the scene's own pass -- which runs
   *  BEFORE the render hook places the inset, so the inset was drawn and
   *  picked where it was a frame (or more) ago. */
  plantStaleMatrices = false;
  /** Where the inset sits, as a fraction of the half-screen (x right, y up);
   *  moved by dragging any craft node. */
  insetShift = { x: 0, y: -0.4 };
  /** Third person: the craft's offset from its anchor, moved by a drag. */
  mapShift = { x: 0, y: 0, z: 0 };
  /**
   * The 2D plane is ON THE CAMERA in every view, centred (PLUGIN_GOAL 159:
   * "the 2D plane must be always at a constant distance from the UI HUD.
   * Currently, it is stuck to a 3D origin rather than the origin of the
   * camera plane"; "There is also parallax on camera pans of the ego which is
   * incorrect because the ego needs to be centroided"). Its offset on screen,
   * in half-extents (0,0 the centre); dragging it moves this. Planted
   * (`plantPlaneOnWorld`): the 2D plane on the world anchor, as before.
   */
  planeShift = { x: 0, y: 0 };
  plantPlaneOnWorld = false;
  /** Placed on the camera: the first-person inset, or the 2D plane in any view. */
  onCamera(): boolean {
    if (!(window as any).__domvecPlantCraftInset) return !this.plantNoInset;   // carried ahead of the lens in both views, own orientation (8046, 8066)
    return (this.host.mode() === "ego" && !this.plantNoInset) || (this.flatView && !this.plantPlaneOnWorld);
  }
  /** Planted: the inset placed on the TICK with a rounded redraw key, as it
   *  was -- it trailed the camera and snapped ("significant shaking of the
   *  ego when moving around", 2026-11-14). Now it is placed in the scene's
   *  onBeforeRender, after the camera has moved for that frame. */
  plantInsetOnTick = false;
  private flickerN = 0;
  private exactKey = "";
  insetStats = { render_places: 0, tick_places: 0, plane_places: 0 };
  private hookedScene: any = null;
  /** Planted (146): the craft's map never turns with the heading. */
  plantFixedFrame = false;
  private q = new THREE.Quaternion();
  private group: any = null;
  private lines: any = null;
  ioLines: any = null;
  private rings: any = null;
  private labels: any[] = [];
  private stale = true;
  /** Knowledge key -> place, from the ego's own projection (item 76). */
  private places: Record<string, number[]> = {};
  private builtAt = -1e9;
  building = false;
  private key = "";

  constructor(private host: CraftHost) {}

  /** The vault changed (or a panel opened): rebuild on the next frame. */
  /** Every dirty(): a build that began before the latest one is stale when it
   *  ends. A dirty() during a build was LOST -- its timer saw `building` and
   *  skipped, then the build's end set `stale` false -- so a note made while
   *  the ego was building never joined it (G-320's third arm, 2026-11-15).
   *  Planted `plantDropMidBuildDirty`: lost, as before. */
  private dirtyGen = 0;
  plantDropMidBuildDirty = false;
  rebuildStats = { mid_build_dirty: 0 };
  dirty(): void {
    this.dirtyGen++;
    this.stale = true; this.key = "";
    // Rebuilt whether or not the craft is on screen: the ego set (what
    // "similar" and the ego search rank over) came only from the draw loop, so
    // a note made on the plane joined it only once the craft was looked at
    // (2026-11-07, the polar surface finding nothing). Planted
    // `__domvecPlantCraftOnFrame`: rebuilt by the frame only, as before.
    if ((window as any).__domvecPlantCraftOnFrame) return;
    window.clearTimeout(this.dirtyTimer);
    this.dirtyTimer = window.setTimeout(() => {
      if (this.stale && !this.building) { this.builtAt = performance.now(); void this.build(); }
    }, 1200);
  }
  private dirtyTimer = 0;
  /** The craft as the vault stands NOW (G-331): a build in flight is waited
   *  out, then one more is made -- a run's end is pulsed through the craft
   *  that holds its readout, not the one built before the output existed. */
  async fresh(): Promise<void> {
    window.clearTimeout(this.dirtyTimer);
    for (let i = 0; this.building && i < 600; i++) await new Promise((r) => window.setTimeout(r, 20));
    this.stale = true; this.key = "";
    this.builtAt = performance.now();
    await this.build();
  }

  /**
   * The sidecar's part of a build -- the tagged chunks, the code net, the
   * ego's projection -- waited for at most this long; past it the build goes
   * on with what was last known. Measured 2026-11-14: the worker busy on a
   * long job held `/ego/projection` open, `build()` never returned, and
   * `building` stayed true -- every later rebuild returned at once, so the
   * ego stopped following the vault altogether. The ego is the vault's first;
   * the sidecar only adds places. Planted (`plantUnboundedSidecar`): waited
   * for however long it takes, as before.
   */
  sidecarWaitMs = 4000;
  plantUnboundedSidecar = false;
  /** Planted: a sidecar answer past the bound is dropped; no rebuild follows. */
  plantNoLateRebuild = false;
  sidecarStats = { timeouts: 0, last_timeout: "" };
  private lastTags: string[] = [];
  private lastProj: any = null;
  private within<T>(what: string, p: Promise<T>, fallback: T): Promise<T> {
    if (this.plantUnboundedSidecar) return p;
    let timer = 0, late = false;
    // An answer that arrives after the bound is not thrown away: it is what
    // the next build will read (the host caches it), so the craft is rebuilt
    // then -- bounded now, right soon after (G-345's first arm found no tags
    // on a cold start).
    p.then(() => { if (late && !this.plantNoLateRebuild) { (this.sidecarStats as any).late_rebuilds = ((this.sidecarStats as any).late_rebuilds || 0) + 1; this.dirty(); } }, () => {});
    return Promise.race([
      p.finally(() => window.clearTimeout(timer)),
      new Promise<T>((r) => { timer = window.setTimeout(() => { late = true; this.sidecarStats.timeouts++; this.sidecarStats.last_timeout = what; r(fallback); }, this.sidecarWaitMs); }),
    ]);
  }

  /** The craft's artifacts read from the vault. */
  async build(): Promise<void> {
    if (this.building) return;
    this.building = true;
    const gen0 = this.dirtyGen;
    try {
      const app = this.host.app;
      const nodes: CraftNode[] = [];
      const edges: CraftEdge[] = [];
      const ego: CraftNode = { id: "craft:" + COCKPIT_PATH, kind: "ego", path: COCKPIT_PATH, line: -1, label: "ego", local: { x: 0, y: 0, z: 0 } };
      nodes.push(ego);
      const names = new Map<string, string>();          // a name -> the node it is
      names.set("ego", ego.id);
      const pending: { from: string; ref: string }[] = [];
      const run = this.checksRunning();
      this.builtDuringRun = run;
      let keptOff = 0;
      const notePyDefs = new Map<string, { noteId: string; cellByDef: Map<string, string>; cellRefs: { cid: string; refs: Set<string> }[] }>();
      for (const f of app.vault.getMarkdownFiles()) {
        if (f.path === COCKPIT_PATH) continue;
        const isCheckScratch = this.isCheckScratch(f.path);
        if (!this.plantCheckNotesOnEgo && !run && isCheckScratch && !this.host.isOpen(f.path)) { keptOff++; continue; }
        const cache = app.metadataCache.getFileCache(f);
        const kind = String(cache?.frontmatter?.domvec || "");
        if (kind === "chunk") continue;
        const slate = kind === "slate";
        const hasCode = (cache?.sections || []).some((s) => s.type === "code");
        const planeNote = !this.plantPlaneNotCells && (f.path.startsWith(PLANE_FOLDER + "/") || this.host.isOpen(f.path));
        if (!slate && !hasCode && !planeNote) continue;
        if (f.path.includes("node_modules/") || f.path.startsWith(".")) continue;
        const onPlane = f.path.startsWith(PLANE_FOLDER + "/") || this.host.isOpen(f.path);
        const live = this.plantDiskText ? null : (this.host.liveText?.(f.path) ?? null);
        const text = live ?? await app.vault.cachedRead(f);
        const allFences = findFences(text);
        const pyFences = allFences.filter((x) => PY.test(x.lang));
        const specialFences = allFences.filter((x) => /^(python|py|python3|browser|chat|tool|agent)$/i.test(x.lang));
        const ran = pyFences.length > 0 && /^\s*<!--\s*nb-output\s/m.test(text);
        if (!slate && !ran && !onPlane) continue;
        const id = "craft:" + f.path;
        const noteLabel = titleOfNote(f.path, text) || f.basename;
        const note: CraftNode = { id, kind: "note", path: f.path, line: -1, label: noteLabel, local: { x: 0, y: 0, z: 0 } };
        nodes.push(note);
        names.set(f.basename.toLowerCase(), id);
        if (noteLabel !== f.basename) names.set(noteLabel.toLowerCase(), id);
        edges.push({ a: ego.id, b: id, kind: "root" });
        const fenced = new Set<number>();
        for (const x of allFences) for (let i = x.openLine; i <= x.closeLine; i++) fenced.add(i);
        // Recursive compilation over markdown `#` headings (containing text chunks & cells) + legacy trees (`G-448`).
        const trees = treesOf(text, fenced);
        const steps: { id: string; line: number }[] = [];
        const headingStack: { level: number; id: string; line: number }[] = [];
        const rawLines = text.split("\n");
        let bodyStart = 0;
        if (rawLines[0] === "---") { const e = rawLines.indexOf("---", 1); if (e > 0) bodyStart = e + 1; }
        for (let li = bodyStart; li < rawLines.length; li++) {
          if (fenced.has(li)) continue;
          const hm = /^(#{1,3})\s+(.+?)\s*#*$/.exec(rawLines[li].trim());
          if (!hm) continue;
          const lvl = hm[1].length;
          const hTitle = hm[2].replace(/\[([^\]]+)\]\([^)]*\)/g, "$1").trim();
          if (!hTitle) continue;
          while (headingStack.length && headingStack[headingStack.length - 1].level >= lvl) headingStack.pop();
          // Level-1 heading matching the note title is fused with the note node itself; deeper headings become child containment nodes.
          if (lvl === 1 && !headingStack.length && hTitle.toLowerCase() === noteLabel.toLowerCase()) {
            headingStack.push({ level: lvl, id, line: li });
            continue;
          }
          const hid = `${id}#sec:${li}`;
          const parentId = headingStack.length ? headingStack[headingStack.length - 1].id : id;
          nodes.push({ id: hid, kind: "tree", path: f.path, line: li, label: hTitle, local: { x: 0, y: 0, z: 0 } });
          edges.push({ a: parentId, b: hid, kind: "contains" });
          headingStack.push({ level: lvl, id: hid, line: li });
          steps.push({ id: hid, line: li });
        }
        for (const t of trees) {
          if (slate) { names.set(t.name.toLowerCase(), id); for (const r of t.refs) pending.push({ from: id, ref: r }); continue; }
          const tid = `${id}#tree:${t.line}`;
          nodes.push({ id: tid, kind: "tree", path: f.path, line: t.line, label: t.name, local: { x: 0, y: 0, z: 0 } });
          edges.push({ a: id, b: tid, kind: "contains" });
          names.set(t.name.toLowerCase(), tid);
          for (const r of t.refs) pending.push({ from: tid, ref: r });
          steps.push({ id: tid, line: t.line });
        }
        const containerForLine = (ln: number): string => {
          let best = id;
          let bestLine = -1;
          for (const n of nodes) {
            if (n.path === f.path && n.id.startsWith(`${id}#sec:`) && n.line < ln && n.line > bestLine) {
              best = n.id;
              bestLine = n.line;
            }
          }
          return best;
        };
        specialFences.forEach((x, i) => {
          const cid = `${id}#cell:${x.openLine}`;
          const tag = PY.test(x.lang) ? `[${i + 1}]` : `[${i + 1}:${x.lang.toLowerCase()}]`;
          nodes.push({ id: cid, kind: "cell", path: f.path, line: x.openLine, label: tag, local: { x: 0, y: 0, z: 0 } });
          edges.push({ a: containerForLine(x.openLine), b: cid, kind: "contains" });
          for (const r of x.refs || []) pending.push({ from: cid, ref: r });
          steps.push({ id: cid, line: x.openLine });
        });
        // Record Python `defs` and `refs` per cell for intra-note & cross-note variable dependency edges (`G-448`, `G-451`).
        if (pyFences.length) {
          const pyInfo = extractNotePyDefsRefs(text);
          const cellByDef = new Map<string, string>();
          const cellRefs: { cid: string; refs: Set<string> }[] = [];
          for (const pc of pyInfo.perCell) {
            const cid = `${id}#cell:${pc.openLine}`;
            for (const d of pc.defs) if (!cellByDef.has(d)) cellByDef.set(d, cid);
            cellRefs.push({ cid, refs: pc.refs });
          }
          notePyDefs.set(f.path, { noteId: id, cellByDef, cellRefs });
        }
        if (ran && !this.plantNoReadouts) {
          const lines = text.split("\n");
          let producer = "";
          for (const x of pyFences) {
            const after = lines.slice(x.closeLine + 1, x.closeLine + 4).join("\n");
            if (/<!--\s*nb-output\s/.test(after)) producer = `${id}#cell:${x.openLine}`;
          }
          const rid = "craft:readout:" + f.path;
          nodes.push({ id: rid, kind: "readout", path: f.path, line: -1, label: "readout", local: { x: 0, y: 0, z: 0 } });
          edges.push({ a: producer || id, b: rid, kind: "forward" });
        }
        steps.sort((a, b) => a.line - b.line);
        for (let i = 1; i < steps.length; i++) edges.push({ a: steps[i - 1].id, b: steps[i].id, kind: "order" });
      }
      // CODE and its INSTANCES (item 89): the browser's definition one node,
      // each browser instance (its cockpit note) linked to it -- undirected,
      // forward (code -> instance) and inverse (instance -> its code) alike.
      const browsers = nodes.filter((n) => n.kind === "note" && /^domvec\/browser( \d+)?\.md$/.test(n.path));
      if (browsers.length && !this.plantNoInstances) {
        // The class is the GOVERNING artifact (T-10): its methods are the
        // instances' control fields; a click opens it as code.
        const code: CraftNode = { id: "craft:code:BrowserView", kind: "code", path: "domvec/governing/browser.py", line: -1,
                                  label: "Browser (governing)", local: { x: 0, y: 0, z: 0 } };
        nodes.push(code);
        edges.push({ a: ego.id, b: code.id, kind: "root" });
        for (const b of browsers) edges.push({ a: code.id, b: b.id, kind: "instance" });
      }
      // On a cold start (!this.nodes.length), draw the vault's ego at once
      // before waiting up to 8s on sidecar tags/projection (the ego is the
      // vault's first; the sidecar only adds places).
      if (!this.nodes.length) {
        this.nodes = nodes.map((n) => ({ ...n, local: { ...n.local } }));
        this.edges = this.plantNoLinks ? [] : edges.slice();
        this.layout();
        this.rebuildScene();
      }
      // Web chunks tagged into the ego (item 74b): each a `web` node of the
      // craft, its I/O line to its world node.
      const tags = this.host.egoTags ? await this.within("tags", this.host.egoTags().then((t) => (this.lastTags = t)), this.lastTags) : [];
      for (const cid of tags) {
        const w = this.host.worldNode(cid);
        // Named as a reader names it (159: "not sure what 'beef' ego node is
        // about"): the chunk's title from the store (markdown taken off -- a
        // drawn node's own name is its raw first line, "[[Only include res"),
        // else that name, else its page's -- the bare cid only when none exists.
        const own = w && w.id === cid ? (w.name || w.title) : "";
        const label = this.plantCidLabel ? cid.slice(0, 18) : String(this.host.tagTitle?.(cid) || own || (w && (w.name || w.title)) || cid).slice(0, 18);
        nodes.push({ id: "craft:web:" + cid, kind: "web", path: "", line: -1, label, local: { x: 0, y: 0, z: 0 } });
        edges.push({ a: ego.id, b: "craft:web:" + cid, kind: "root" });
      }
      this.stats.web = tags.length;
      // THE CODE GRAPH WEB in the ego (G-318, items 93-95): the code graph's
      // most central modules, each a code node of the craft, joined by the
      // calls / imports / inherits between them -- and posted into the ego set,
      // so the ego's OWN projection places them (item 76). Planted `plantNoCodeNet`.
      const modUrls: string[] = [];
      // THE EGO IS ITS TOOL SPACE (PLUGIN_GOAL 158: "Most things attached to
      // the ego are about code backends to the app itself ... It's supposed to
      // be a more compact representation of the *tool space* of the ego (i.e.
      // web browser, attached artifacts, interactions with the database)"):
      // the repository's code net is OFF the ego unless `codeOnEgo`.
      const net = this.plantNoCodeNet || !this.codeOnEgo || !this.host.codeNet ? null : await this.within("codenet", this.host.codeNet().catch(() => null), null);
      // FOLDED behind one hub by default (PLUGIN_GOAL 158: "The computation
      // graph's complexity and illegibility may mean improvements required to
      // the architecture of what code is currently attached to the ego and
      // how"): every module hung off the ego itself -- 12 root edges and 27
      // module edges, always drawn. Now ONE `codebase` node on the ego, a
      // black box a click unnests: the modules then hang off the hub, not the
      // ego. Still all posted to the ego set, so its projection places them.
      // Planted `plantCodeUnfolded`: every module on the ego, as before.
      if (net && net.nodes.length) {
        const unfolded = this.plantCodeUnfolded || this.codeOpen;
        const hubId = "craft:codebase";
        const real = net.nodes.filter((m) => !!m.url);
        this.stats.modules_total = real.length;
        if (!this.plantCodeUnfolded) {
          nodes.push({ id: hubId, kind: "code", path: "", line: -1, label: "codebase (" + real.length + (unfolded ? ") \u25be" : ") \u25b8"), local: { x: 0, y: 0, z: 0 } });
          edges.push({ a: ego.id, b: hubId, kind: "root" });
        }
        for (const m of real) {
          modUrls.push(m.url);
          if (!unfolded) continue;
          const id = "craft:mod:" + m.name;
          nodes.push({ id, kind: "code", path: m.url, line: -1, label: m.name.split(".").slice(-1)[0] + " (module)", local: { x: 0, y: 0, z: 0 } });
          edges.push(this.plantCodeUnfolded ? { a: ego.id, b: id, kind: "root" } : { a: hubId, b: id, kind: "contains" });
        }
        const have = new Set(nodes.map((n) => n.id));
        for (const e of net.edges) {
          const a = "craft:mod:" + e.a, b = "craft:mod:" + e.b;
          if (have.has(a) && have.has(b)) edges.push({ a, b, kind: "module" });
        }
      }
      this.stats.modules = nodes.filter((n) => n.id.startsWith("craft:mod:")).length;
      const vaultName = app.vault.getName();
      this.host.postEgo?.(nodes.filter((n) => n.kind === "note" || n.kind === "ego").map((n) => "vault://" + vaultName + "/" + n.path).concat(modUrls));
      // HARD LINKS between the ego's notes (159: chat cells "chained after one
      // another with hard links"; "references and actions that link to other
      // nodes"): a wikilink from one ego note to another is an edge of the
      // craft -- a prompt cell to its reply, a reply to the next prompt.
      // Obsidian's own resolution, so a link means what the vault says it
      // means. Planted `plantNoNoteLinks`: no such edges, as before.
      let hard = 0;
      if (!this.plantNoNoteLinks) {
        const notes = new Set(nodes.filter((n) => n.kind === "note" || n.kind === "ego").map((n) => n.path));
        const seen = new Set<string>();
        const addHard = (from: string, to: string) => {
          if (to === from || !notes.has(to)) return;
          const key = from < to ? from + "|" + to : to + "|" + from;
          if (seen.has(key)) return;
          seen.add(key);
          edges.push({ a: "craft:" + from, b: "craft:" + to, kind: "link" });
          hard++;
        };
        const resolved: Record<string, Record<string, number>> = (app.metadataCache as any).resolvedLinks || {};
        for (const from of notes) {
          for (const to of Object.keys(resolved[from] || {})) addHard(from, to);
          // Also include live `[cell title](cell link)` markdown links before metadataCache flushes (`G-448`).
          const live = this.host.liveText?.(from);
          const fObj = app.vault.getAbstractFileByPath(from);
          const txt = live ?? (fObj instanceof TFile ? await app.vault.cachedRead(fObj) : "");
          for (const lk of parseInternalMdLinks(txt)) addHard(from, lk.path);
        }
      }
      this.stats.hard_links = hard;
      let refs = 0;
      for (const p of pending) {
        const head = p.ref.split(".")[0].trim().toLowerCase();
        const to = names.get(head);
        if (to && to !== p.from) { edges.push({ a: p.from, b: to, kind: "ref" }); refs++; }
      }
      // Intra-note and cross-notebook Python `defs -> refs` dependency edges (`G-448`, `G-451`).
      if (!(window as any).__domvecPlantNoCrossVarLinks) {
        const globalDefCell = new Map<string, { path: string; cid: string }>();
        for (const [p, info] of notePyDefs.entries()) {
          for (const [v, cid] of info.cellByDef.entries()) {
            if (!globalDefCell.has(v)) globalDefCell.set(v, { path: p, cid });
          }
        }
        const edgeSeen = new Set<string>();
        for (const [p, info] of notePyDefs.entries()) {
          for (const cr of info.cellRefs) {
            for (const rName of cr.refs) {
              const localCid = info.cellByDef.get(rName);
              const ext = !localCid ? globalDefCell.get(rName) : null;
              const srcCid = localCid || ext?.cid || "";
              if (srcCid && srcCid !== cr.cid) {
                const ek = cr.cid + "<-" + srcCid;
                if (!edgeSeen.has(ek)) {
                  edgeSeen.add(ek);
                  edges.push({ a: cr.cid, b: srcCid, kind: "ref" });
                  refs++;
                }
                if (ext && ext.path !== p) {
                  const nk = "craft:" + p + "<-craft:" + ext.path;
                  if (!edgeSeen.has(nk)) {
                    edgeSeen.add(nk);
                    edges.push({ a: "craft:" + p, b: "craft:" + ext.path, kind: "link" });
                  }
                }
              }
            }
          }
        }
      }
      // The ego's own projection (item 76, binding): asked after the store has
      // the membership the post above sent it -- and the new graph published
      // only once it is placed and drawn (published before this await, a
      // reader saw nodes with no mesh, G-299).
      const proj = this.host.egoProjection ? await this.within("projection", this.host.egoProjection().then((p) => (p ? (this.lastProj = p) : p)), this.lastProj) : null;
      this.allNodes = nodes;
      this.allEdges = this.plantNoLinks ? [] : edges;
      this.applyFolds();              // G-389: the reader's folds survive the rebuild
      this.places = proj?.places || {};
      this.stats.projection = proj?.method || "none";
      this.layout();
      this.rebuildScene();
      this.stats.builds++;
      this.stats.check_notes_kept_off = keptOff;
      this.stats.notes = nodes.filter((n) => n.kind === "note").length;
      this.stats.cells = nodes.filter((n) => n.kind === "cell").length;
      this.stats.trees = nodes.filter((n) => n.kind === "tree").length;
      this.stats.edges = this.edges.length;
      this.stats.refs = refs;
    } finally {
      this.building = false;
      const again = this.dirtyGen !== gen0 && !this.plantDropMidBuildDirty;
      this.stale = again;
      if (again) { this.rebuildStats.mid_build_dirty++; this.dirty(); }
    }
  }

  /**
   * A card moved on the 2D plane editor: the layout is re-run (its plane
   * homes, then the relax) on the nodes already built -- no vault read -- so
   * the ego's 2D plane follows the editor's at once (PLUGIN_GOAL 158: "convert
   * to our 2D plane more strictly"). Planted: a move reaches the ego only at
   * its next rebuild, as before.
   */
  plantNoReplane = false;
  /** Planted (219 c): a note's card on the plane does not place its node. */
  plantNoCardHome = false;
  replaneStats = { calls: 0, ms: 0 };
  replane(): void {
    if (this.plantNoReplane || this.building || !this.nodes.length) return;
    const t0 = performance.now();
    this.layout();
    this.key = "";
    this.replaneStats.calls++;
    this.replaneStats.ms = Math.round((performance.now() - t0) * 10) / 10;
  }

  /** The craft's own frame: notes on its sphere along their UMAP bearing in
   *  the world, their trees and cells around them, outward. */
  private layout(): void {
    const w = this.host.world();
    // Much smaller and more compact (PLUGIN_GOAL 149, 2026-11-08: "The ego in
    // 3d could be much smaller and more compact"): 6% of the world's radius,
    // was 22%. Planted `plantLargeCraft`: the old size.
    const R0 = this.plantLargeCraft ? Math.max(10, w.r * 0.22) : Math.max(2, w.r * 0.03);
    // 2026-12-05: a world radius read mid-update at ~1e11 set the held radius to
    // 1e10, and every craft-relative camera move (snap, fly) went with it: an
    // empty projector. A radius no finite world of this app has is refused.
    // Planted `__domvecPlantCraftAnyRadius`.
    if (!(window as any).__domvecPlantCraftAnyRadius && !(Number.isFinite(R0) && R0 < 1e5)) { (this.stats as any).refusedR = ((this.stats as any).refusedR || 0) + 1; if (this.heldR > 0) { this.stats.radius = Math.round(this.heldR); } else { this.heldR = 2; } }
    // HELD (236 a, 2026-11-29): R followed the world's radius at every layout,
    // and the world's radius moves with every node the world moves -- with
    // nothing touched, a re-layout moved 89 of 135 craft nodes, and dragging
    // a card (a re-layout) scattered the whole craft. Re-sized only when the
    // world's size moves by a quarter. Planted `__domvecPlantLiveRadius`.
    const R0ok = (window as any).__domvecPlantCraftAnyRadius || (Number.isFinite(R0) && R0 < 1e5);
    if (R0ok && ((window as any).__domvecPlantLiveRadius || !(this.heldR > 0) || Math.abs(R0 - this.heldR) > 0.25 * this.heldR)) this.heldR = R0;
    const R = this.heldR;
    this.stats.radius = Math.round(R);
    const vault = this.host.app.vault.getName();
    // Places from the EGO's own projection by knowledge key (item 76): a
    // note's `vault://` url, a tagged chunk's cid. Planted world-projection:
    // the world fit's bearings, as before the rule. Unplaced: spread evenly.
    let byEgo = 0;
    const world = this.stats.projection === "world";
    const placeOf = (key: string, i: number, n: number, worldId: string): V3 => {
      const p = this.places[key];
      if (p && p.length === 3 && Math.hypot(p[0], p[1], p[2]) > 1e-6) { byEgo++; return norm({ x: p[0], y: p[1], z: p[2] }); }
      const page = world ? this.host.worldNode(worldId) : null;
      if (page && Number.isFinite(page.fitX ?? page.x)) {
        const fx = page.fitX ?? page.x, fy = page.fitY ?? page.y, fz = page.fitZ ?? page.z ?? 0;
        return norm({ x: fx - w.cx, y: fy - w.cy, z: fz - w.cz });
      }
      return fib(i, n);
    };
    for (const n of this.nodes) if (n.kind === "code" && !n.id.startsWith("craft:mod:")) n.local = { x: 0, y: -R * 0.5, z: 0 };
    // The code graph's modules (G-318): by the EGO's projection of their
    // `code://` address, on a shell just outside the notes.
    const mods = this.nodes.filter((n) => n.id.startsWith("craft:mod:"));
    let modsByEgo = 0;
    mods.forEach((n, i) => {
      const p = this.places[n.path];
      if (p && p.length === 3 && Math.hypot(p[0], p[1], p[2]) > 1e-6) modsByEgo++;
      const d = placeOf(n.path, i, Math.max(2, mods.length), "page:" + n.path);
      n.local = { x: d.x * R * 1.25, y: d.y * R * 1.25, z: d.z * R * 1.25 };
    });
    this.stats.modules_by_ego = modsByEgo;
    const webs = this.nodes.filter((n) => n.kind === "web");
    const notes = this.nodes.filter((n) => n.kind === "note");
    // THE MAP, SCALED (item 107, G-324): a node the ego's UMAP placed sits at
    // that place -- centred, times ONE factor chosen so that no two notes'
    // cell orbits overlap (bar the closest 2%) -- not projected onto a sphere,
    // which kept the bearing and threw the map's distances away. A node the
    // map has not placed waits on a sphere just outside it. Planted
    // `plantSphereEgo`: every node on the sphere, as before.
    const keyOf = (n: CraftNode) => n.kind === "web" ? n.id.slice("craft:web:".length) : "vault://" + vault + "/" + n.path;
    const mapped = [...notes, ...webs].filter((n) => { const p = this.places[keyOf(n)]; return p && p.length === 3 && p.every(Number.isFinite); });
    const mapAt = new Map<CraftNode, V3>();
    if (this.useScaledMap && !this.plantSphereEgo && mapped.length >= 2) {
      const P = mapped.map((n) => this.places[keyOf(n)]);
      const c = [0, 1, 2].map((a) => P.reduce((s, p) => s + p[a], 0) / P.length);
      const nn = P.map((p, i) => Math.min(...P.map((q, j) => j === i ? Infinity : Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]))));
      // STRICT (item 119): the closest pair of notes just touching; no node
      // nudged (item 121) -- two on one point are counted, never moved.
      const need = 2 * R * 0.32 * 1.15;
      const apart = nn.filter((d) => d > 0);
      const s = apart.length ? need / Math.min(...apart) : 1;
      this.stats.map_scale = Math.round(s * 1e6) / 1e6;
      this.stats.map_left_overlapping = nn.filter((d) => d * s < need - 1e-9).length;
      mapped.forEach((n, i) => mapAt.set(n, { x: (P[i][0] - c[0]) * s, y: (P[i][1] - c[1]) * s, z: (P[i][2] - c[2]) * s }));
    }
    const outer = Math.max(R, ...[...mapAt.values()].map((v) => Math.hypot(v.x, v.y, v.z) + R * 0.4));
    webs.forEach((n, i) => {
      const at = mapAt.get(n);
      if (at) { n.local = at; return; }
      const cid = n.id.slice("craft:web:".length);
      const d = placeOf(cid, i, Math.max(2, webs.length), cid);
      const r = mapAt.size ? outer : R * 0.8;
      n.local = { x: d.x * r, y: d.y * r, z: d.z * r };
    });
    // A note open as a CARD on the 2D editor sits where the card is (PLUGIN_GOAL
    // 219 c: "Dragging the central panel is completely disconnected from the
    // graph"): the card's centre on the plane, mapped to the craft's frame
    // (plane centre -> origin, plane half-width -> the layout's outer radius,
    // screen-up -> +y). Its cells, readout and links follow, as they hang off
    // `n.local`. Planted `plantNoCardHome`: the projection only, as before.
    const cardHome = (path: string): V3 | null => {
      if (this.plantNoCardHome) return null;
      const card = Array.from(document.querySelectorAll(".domvec-plane-card")).find((c) => (c as HTMLElement).dataset.path === path) as HTMLElement | undefined;
      const plane = card?.parentElement;
      if (!card || !plane || !plane.classList.contains("domvec-plane") || !plane.clientWidth) return null;
      const pr = plane.getBoundingClientRect(), cr = card.getBoundingClientRect();
      const u = ((cr.left + cr.width / 2) - (pr.left + pr.width / 2)) / (pr.width / 2);
      const v = ((cr.top + cr.height / 2) - (pr.top + pr.height / 2)) / (pr.height / 2);
      const r = mapAt.size ? outer : R;
      this.stats.card_homed = (this.stats.card_homed || 0) + 1;
      return { x: u * r, y: -v * r * (pr.height / pr.width), z: 0 };
    };
    this.stats.card_homed = 0;
    notes.forEach((n, i) => {
      const at = mapAt.get(n);
      const d = at ? norm(at) : placeOf("vault://" + vault + "/" + n.path, i, notes.length, "page:vault://" + vault + "/" + n.path);
      const r = mapAt.size ? outer : R;
      n.local = cardHome(n.path) || at || { x: d.x * r, y: d.y * r, z: d.z * r };
      // A readout outward of its note, past its cells.
      const ro = this.nodes.find((k) => k.kind === "readout" && k.path === n.path);
      if (ro) ro.local = { x: n.local.x + d.x * R * 0.45, y: n.local.y + d.y * R * 0.45, z: n.local.z + d.z * R * 0.45 };
      const kids = this.nodes.filter((k) => k.path === n.path && (k.kind === "cell" || k.kind === "tree"));
      kids.forEach((k, j) => {
        const o = fib(j, Math.max(2, kids.length));
        const kd = norm({ x: d.x + 0.8 * o.x, y: d.y + 0.8 * o.y, z: d.z + 0.8 * o.z });
        k.local = { x: n.local.x + kd.x * R * 0.32, y: n.local.y + kd.y * R * 0.32, z: n.local.z + kd.z * R * 0.32 };
      });
    });
    this.stats.placed_by_ego = byEgo;
    this.relax(R);
  }

  /** Planted: the layout as placed, clumps and all (items 119/121). */
  /** The flat layout's half-extent (labels included), from the last relax. */
  flatExtent: { x: number; y: number } | null = null;
  /** Planted: the inset at the fixed angle's distance, however wide the layout. */
  plantInsetFixedDistance = false;
  /** Planted (159): a tagged chunk's node labelled by its cid, as the "beef" node was. */
  plantCidLabel = false;
  /** Planted: on the 2D plane, the 3D layout's ellipse instead of the label's box. */
  plantFlatEllipse = false;
  /** Planted: labels offset along the world's x and y, not the craft's frame. */
  plantLabelWorldOffset = false;
  plantNoRelax = false;
  /** The craft's radius, held between layouts (236 a). */
  heldR = 0;
  /** Layouts that kept the last result because no home moved (236 a). */
  relaxHeld = 0;
  /** Each node's last relaxed place and the home it came from (236 a). */
  relaxMemo = new Map<string, { home: V3; out: V3 }>();
  /** Nodes started warm, all layouts (236 a). */
  relaxWarm = 0;
  relaxStats: any = { from_plane: 0, iters: 0, overlaps_before: 0, overlaps_after: 0, flat_overlaps_before: 0, flat_overlaps_after: 0, max_shift: 0 };

  /**
   * Collision, a boundary, and force-directed care (PLUGIN_GOAL 158: "Still a
   * little bit of clumping in the 2D graph layout, maybe more collision and
   * boundary radius and force directed care"). Each node is held to its ego
   * place by a spring, linked nodes by a weaker one, and pushed off any node
   * inside its collision ellipse -- wide, because a label runs to the right of
   * its node. All inside a boundary radius. Run twice: in 3D for the map view
   * (`local`), and flattened to the plane facing the lens for the first-person
   * inset (`flat`, z = 0), where what the reader sees is exactly that plane.
   */
  private relax(R: number): void {
    const nodes = this.nodes;
    for (const n of nodes) { if (!n.local) n.local = { x: 0, y: 0, z: 0 }; n.flat = { x: n.local.x, y: n.local.y, z: 0 }; }
    if (this.plantNoRelax || nodes.length < 2) return;
    const idx = new Map(nodes.map((n, i) => [n.id, i]));
    const links = this.edges.map((e) => [idx.get(e.a), idx.get(e.b)]).filter(([a, b]) => a !== undefined && b !== undefined) as [number, number][];
    // Collision ellipse half-axes: a label is ~0.4R wide (x1.4 in the inset)
    // and ~0.14R tall; the node itself 0.05R.
    let AX = R * 0.34, AY = R * 0.16;
    const AZ = R * 0.16, BOUND = R * 2.2;
    // On the 2D plane a node's footprint is its LABEL's box -- 0.4R x 0.1R,
    // x1.4 as drawn there -- and two equal boxes clear each other only a full
    // width apart; a power-4 norm is near that box, corners included. The 3D
    // layout keeps the ellipse. Planted `plantFlatEllipse`: the ellipse on the
    // plane too, as before (G-338: 6 label pairs overlapping, as many as with
    // no relax at all).
    const P4 = (x: number, y: number) => Math.sqrt(Math.sqrt(x * x * x * x + y * y * y * y));
    const run = (key: "local" | "flat", flat: boolean) => {
      const box = flat && !this.plantFlatEllipse;
      AX = box ? R * 0.6 : R * 0.34; AY = box ? R * 0.16 : R * 0.16;
      const norm = (dx: number, dy: number, dz: number) => box ? P4(dx, dy) : Math.hypot(dx, dy, dz);
      const P = nodes.map((n) => ({ ...(n as any)[key] }));
      const home = P.map((p) => ({ ...p }));
      // WARM (236 a, 2026-11-29: the craft "continues to chaotically scatter
      // every time I'm dragging a panel"): a node whose home did not move since
      // the last layout starts where it settled then, and that place is its
      // spring's rest -- so one card dragged moves its own nodes and whatever
      // they now touch, not the whole craft. Planted `__domvecPlantColdRelax`.
      const cold = !!(window as any).__domvecPlantColdRelax;
      // A node whose home did not move is PINNED where it settled: only the
      // moved card's own nodes move, to clear what they now touch (236 a).
      const pinned = nodes.map(() => false);
      nodes.forEach((n, i) => {
        const prev = this.relaxMemo.get(key + "|" + n.id);
        if (cold || !prev) return;
        if (Math.abs(prev.home.x - home[i].x) + Math.abs(prev.home.y - home[i].y) + Math.abs(prev.home.z - home[i].z) > 1e-6) return;
        P[i] = { ...prev.out }; home[i] = { ...prev.out }; pinned[i] = true;
        this.relaxWarm++;
      });
      const homeIn = nodes.map((n) => ({ ...(n as any)[key] }));
      // Nothing's home moved: the last layout stands. The relax does not
      // converge (300 iterations, overlaps left), and re-running it from its
      // own result crept 84 of 135 nodes with nothing touched (236 a).
      const allWarm = !cold && nodes.length > 0 && nodes.every((n, i) => {
        const prev = this.relaxMemo.get(key + "|" + n.id);
        return !!prev && Math.abs(prev.home.x - homeIn[i].x) + Math.abs(prev.home.y - homeIn[i].y) + Math.abs(prev.home.z - homeIn[i].z) <= 1e-6;
      });
      if (allWarm) {
        nodes.forEach((n, i) => { (n as any)[key] = { ...this.relaxMemo.get(key + "|" + n.id)!.out }; });
        this.relaxHeld++;
        return { before: 0, after: 0, it: 0, ms: 0 };
      }
      const overlaps = () => { let c = 0; for (let i = 0; i < P.length; i++) for (let j = i + 1; j < P.length; j++) { const dx = (P[j].x - P[i].x) / AX, dy = (P[j].y - P[i].y) / AY, dz = flat ? 0 : (P[j].z - P[i].z) / AZ; if (norm(dx, dy, dz) < 1) c++; } return c; };
      const before = overlaps();
      let it = 0;
      for (; it < 300; it++) {
        const F = P.map(() => ({ x: 0, y: 0, z: 0 }));
        let hit = 0;
        for (let i = 0; i < P.length; i++) for (let j = i + 1; j < P.length; j++) {
          let dx = (P[j].x - P[i].x) / AX, dy = (P[j].y - P[i].y) / AY, dz = flat ? 0 : (P[j].z - P[i].z) / AZ;
          let d = norm(dx, dy, dz);
          if (d >= 1.15) continue;   // pushed to a MARGIN past touching: at 1.0 the home spring held them just inside
          if (d < 1) hit++;
          if (d < 1e-6) { const a = (i * 2.399 + j) % (2 * Math.PI); dx = Math.cos(a); dy = Math.sin(a); dz = 0; d = 1e-6; }
          const push = (1.15 - d) * 0.5;
          const ux = dx / Math.max(d, 1e-6), uy = dy / Math.max(d, 1e-6), uz = dz / Math.max(d, 1e-6);
          F[i].x -= ux * push * AX; F[i].y -= uy * push * AY; F[i].z -= uz * push * AZ;
          F[j].x += ux * push * AX; F[j].y += uy * push * AY; F[j].z += uz * push * AZ;
        }
        // Springs: home (the ego's own place) and links (kept from drifting apart).
        for (let i = 0; i < P.length; i++) { F[i].x += (home[i].x - P[i].x) * 0.004; F[i].y += (home[i].y - P[i].y) * 0.004; if (!flat) F[i].z += (home[i].z - P[i].z) * 0.004; }
        for (const [a, b] of links) {
          const dx = P[b].x - P[a].x, dy = P[b].y - P[a].y, dz = flat ? 0 : P[b].z - P[a].z;
          const d = Math.hypot(dx, dy, dz), rest = R * 0.9;
          if (d <= rest) continue;
          const k = (d - rest) / d * 0.005;
          F[a].x += dx * k; F[a].y += dy * k; F[a].z += dz * k; F[b].x -= dx * k; F[b].y -= dy * k; F[b].z -= dz * k;
        }
        for (let i = 0; i < P.length; i++) {
          if (nodes[i].kind === "ego") continue;   // the ego is the centre; others move about it
          if (pinned[i]) continue;
          P[i].x += F[i].x; P[i].y += F[i].y; if (!flat) P[i].z += F[i].z;
          // The boundary: nothing past BOUND from the centre.
          const r = Math.hypot(P[i].x, P[i].y, flat ? 0 : P[i].z);
          if (r > BOUND) { const k = BOUND / r; P[i].x *= k; P[i].y *= k; if (!flat) P[i].z *= k; }
        }
        if (!hit && it > 20) break;
      }
      let ms = 0;
      nodes.forEach((n, i) => { ms = Math.max(ms, Math.hypot(P[i].x - home[i].x, P[i].y - home[i].y, P[i].z - home[i].z)); (n as any)[key] = P[i]; this.relaxMemo.set(key + "|" + n.id, { home: homeIn[i], out: { ...P[i] } }); });
      return { before, after: overlaps(), it, ms };
    };
    // STRICT 2D: a note with a card on the plane takes the card's place (the
    // plane's box scaled into the craft), y flipped (screen down, plane up);
    // its cells and readout move with it.
    let fromPlane = 0;
    if (!this.plantFlatIgnoresPlane && this.host.planeAt) {
      const on = nodes.filter((n) => n.kind === "note" || n.kind === "ego").map((n) => ({ n, q: n.kind === "ego" ? null : this.host.planeAt!(n.path) })).filter((o) => o.q);
      if (on.length) {
        // The plane's frame scaled onto the craft's: the editor's centre is
        // the ego's, its edge 1.6 R out. Not the cards' own bounding box --
        // that put a lone card on the ego and rescaled every node when one
        // card moved (2026-11-14).
        const k = 1.6 * R;
        for (const { n, q } of on) {
          const to = { x: q!.x * k, y: -q!.y * k, z: 0 };
          const dx = to.x - n.flat!.x, dy = to.y - n.flat!.y;
          for (const m of nodes) if (m !== n && m.path === n.path && m.kind !== "note") { m.flat!.x += dx; m.flat!.y += dy; }
          n.flat = to; fromPlane++;
        }
      }
    }
    const a = run("local", false), b = run("flat", true);
    (this.relaxStats as any).from_plane = fromPlane;
    // The flat layout's half-extent, labels included (0.56R wide as drawn on
    // the plane), for the camera distance that keeps it under half the lens.
    let ex = 0, ey = 0;
    for (const n of nodes) if (n.flat) { ex = Math.max(ex, Math.abs(n.flat.x) + R * 0.6); ey = Math.max(ey, Math.abs(n.flat.y) + R * 0.12); }
    this.flatExtent = { x: ex, y: ey };
    this.relaxStats = { from_plane: fromPlane, iters: a.it + b.it, overlaps_before: a.before, overlaps_after: a.after, flat_overlaps_before: b.before, flat_overlaps_after: b.after, max_shift: Math.round(Math.max(a.ms, b.ms) / R * 100) / 100 };
  }

  /**
   * **Signal-flow glow, iterative-recursive** (PLUGIN_GOAL 114, G-331): a
   * finished run sends a glowing pulse down every edge leaving its note --
   * the note to its cells, a cell to its readout (`forward`), a definition to
   * every cell that READS it (`ref`, followed backwards) -- and each node a
   * pulse reaches flashes and sends its own on, hop by hop, never back to a
   * node already reached. Where a hop lands on a note, `onPulse` tells the
   * plane, which lights that panel in the same order. Planted `plantNoPulse`.
   */
  plantNoPulse = false;
  /** Planted (G-331): the craft reads every note from disk, open or not. */
  plantDiskText = false;
  onPulse: ((path: string) => void) | null = null;
  pulseStats = { started: 0, hops: 0, reached: [] as string[], last_ms: 0 };
  private pulses: { a: string; b: string; t0: number; ms: number; dot: any; depth: number }[] = [];
  private pulseSeen = new Set<string>();
  static PULSE_MS = 420;
  static PULSE_DEPTH = 6;
  /** Where a signal goes next from a node: forward along contains, order and
   *  forward edges; backward along ref (the reader of a definition). */
  downstream(id: string): string[] {
    const out: string[] = [];
    for (const e of this.edges) {
      if (e.a === id && (e.kind === "contains" || e.kind === "order" || e.kind === "forward")) out.push(e.b);
      else if (e.b === id && e.kind === "ref") out.push(e.a);
    }
    return out;
  }
  pulse(path: string): number {
    if (this.plantNoPulse || !this.group) return 0;
    const start = "craft:" + path;
    if (!this.nodes.some((n) => n.id === start)) return 0;
    this.pulseSeen = new Set([start]);
    this.pulseStats.started++;
    this.pulseStats.reached = [path];
    this.pulseStats.last_ms = performance.now();
    return this.sendFrom(start, 0);
  }
  private sendFrom(id: string, depth: number): number {
    if (depth >= Craft.PULSE_DEPTH) return 0;
    let sent = 0;
    for (const b of this.downstream(id)) {
      if (this.pulseSeen.has(b)) continue;
      this.pulseSeen.add(b);
      const R = this.stats.radius || 10;
      const dot = new THREE.Mesh(new THREE.SphereGeometry(R * 0.022, 10, 8), PULSE_MAT);
      this.group.add(dot);
      this.pulses.push({ a: id, b, t0: performance.now(), ms: Craft.PULSE_MS, dot, depth });
      sent++;
    }
    return sent;
  }
  /** Each frame: every pulse in flight moved along its edge; one that arrives
   *  flashes its target and sends the signal on. */
  private stepPulses(at: V3): void {
    if (!this.pulses.length) return;
    const byId = new Map(this.nodes.map((n) => [n.id, n]));
    const now = performance.now();
    const still: typeof this.pulses = [];
    // The ones in flight this frame; arrivals send theirs into a fresh list.
    const cur = this.pulses;
    this.pulses = [];
    for (const p of cur) {
      const a = byId.get(p.a), b = byId.get(p.b);
      const e = Math.min(1, (now - p.t0) / p.ms);
      if (a && b) {
        // Along the drawn edge: the meshes are already turned with the heading.
        const A = a.mesh?.position, B = b.mesh?.position;
        if (A && B) p.dot.position.set(A.x + (B.x - A.x) * e, A.y + (B.y - A.y) * e, A.z + (B.z - A.z) * e);
        else p.dot.position.set(at.x + a.local.x + (b.local.x - a.local.x) * e, at.y + a.local.y + (b.local.y - a.local.y) * e,
                                at.z + a.local.z + (b.local.z - a.local.z) * e);
      }
      if (e < 1) { still.push(p); continue; }
      p.dot.removeFromParent(); p.dot.geometry.dispose();
      this.pulseStats.hops++;
      if (b?.mesh) {
        const m = b.mesh;
        if (!m.userData.flashBase) m.userData.flashBase = m.material;
        m.material = PULSE_MAT;
        window.setTimeout(() => { if (m.userData.flashBase) { m.material = m.userData.flashBase; delete m.userData.flashBase; } }, 260);
      }
      if (b && b.kind === "note" && b.path) { this.pulseStats.reached.push(b.path); try { this.onPulse?.(b.path); } catch { /* the plane is optional */ } }
      this.sendFrom(p.b, p.depth + 1);
    }
    this.pulses = still.concat(this.pulses);
  }

  /** Computation in flight (item 99): a note's node and its I/O lines lit. */
  lit = new Set<string>();
  setLit(path: string, on: boolean): void {
    if (on) this.lit.add(path); else this.lit.delete(path);
    const n = this.nodes.find((x) => x.id === "craft:" + path);
    if (n?.mesh) {
      if (on && !n.mesh.userData.base) n.mesh.userData.base = n.mesh.material;
      n.mesh.material = on ? LIT_MAT : (n.mesh.userData.base || n.mesh.material);
      n.mesh.scale.setScalar(on ? 1.8 : 1);
    }
    // The whole TRIPLE lit while it computes (PG 4909: "these computations
    // must be clearly visible lights from the active triples being computed"):
    // the cell's readout node, and -- in `frame` -- its input lines drawn
    // bright. Planted `plantLightCellOnly`: the note alone, as before.
    const ro = this.nodes.find((x) => x.id === "craft:readout:" + path);
    if (ro?.mesh && !this.plantLightCellOnly) {
      if (on && !ro.mesh.userData.base) ro.mesh.userData.base = ro.mesh.material;
      ro.mesh.material = on ? LIT_MAT : (ro.mesh.userData.base || ro.mesh.material);
      ro.mesh.scale.setScalar(on ? 1.8 : 1);
    }
    if (this.ioLines) this.ioLines.material.opacity = this.lit.size ? 0.95 : 0.4;
    this.stats.lit = this.lit.size;
    this.key = "";
  }

  /** A note's I/O toggle (item 79): its `maps` frontmatter, "web" by default. */
  mapsOf(path: string): string {
    const f = this.host.app.vault.getAbstractFileByPath(path);
    const fm = f instanceof TFile ? this.host.app.metadataCache.getFileCache(f)?.frontmatter : null;
    return String((fm && fm.maps) || "web");
  }

  /** The craft's centre in the world. */
  /** Where the craft sits in first person, and how it faces: on the view
   *  axis at the distance that makes its radius `insetDeg` on screen, lowered
   *  to the bottom third, turned to face the lens. */
  inset(): { at: V3; q: any } | null {
    const cam = this.host.camera();
    if (!cam || !cam.position) return null;
    const R = this.stats.radius || 10;
    // At least the fixed angle's distance; further when the flat layout is
    // wider than 45% of the lens there (G-299: the label-sized relax spread it
    // to 56%). Before the reader's own plane zoom, which scales on top.
    // Planted `plantInsetFixedDistance`: the fixed angle only.
    const tanH = Math.tan(((cam.fov || 50) * Math.PI) / 360), asp = cam.aspect || 1, E = this.flatExtent;
    const fit = this.plantInsetFixedDistance || !E ? 0 : Math.max(E.x / (0.45 * tanH * asp), E.y / (0.45 * tanH));
    const D = Math.max(R / Math.tan((this.insetDeg * Math.PI) / 180), fit);
    // First person keeps its lowered inset; the 2D plane elsewhere is centred.
    const shift = this.host.mode() === "ego" && !this.plantNoInset ? this.insetShift : this.planeShift;
    const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(cam.quaternion);
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(cam.quaternion);
    const halfH = D * Math.tan(((cam.fov || 50) * Math.PI) / 360);
    const right = new THREE.Vector3(1, 0, 0).applyQuaternion(cam.quaternion);
    const halfW = halfH * (cam.aspect || 1);
    const p = cam.position.clone().addScaledVector(fwd, D)
      .addScaledVector(up, halfH * shift.y).addScaledVector(right, halfW * shift.x);
    (this.stats as any).inset = { D: Math.round(D), deg: this.insetDeg };
    return { at: { x: p.x, y: p.y, z: p.z }, q: cam.quaternion.clone() };
  }

  where(): V3 {
    const a = this.host.anchor();
    if (a) return { x: a.x + this.mapShift.x, y: a.y + this.mapShift.y, z: a.z + this.mapShift.z };
    const w = this.host.world();
    return { x: w.cx + w.r * 1.3, y: w.cy, z: w.cz };
  }

  private rebuildScene(): void {
    const scene = this.host.scene();
    if (!scene) return;
    if (!this.group) { this.group = new THREE.Group(); this.group.name = "domvec-craft"; scene.add(this.group); }
    // Everything below is removed, so the next frame must place it again: a kept redraw key
    // skipped it for up to a second (247: the selection ring flickering on a click).
    if (!(window as any).__domvecPlantKeepKeyOnRebuild) { this.key = ""; this.exactKey = ""; }
    this.hotLines = null;
    this.memRings = null;
    for (const c of [...this.group.children]) { c.removeFromParent(); c.geometry?.dispose?.(); if (c.material?.map) c.material.map.dispose(); }
    this.labels = [];
    const R = this.stats.radius || 10;
    // ONE shape for every node (2026-11-14: "we should only have one uniform
    // display of node and links. No fancy shapes."): a sphere, one size; the
    // kind is its colour alone. Planted `plantKindShapes`: the old cubes,
    // octahedra, tetrahedra and icosahedra.
    const ball = new THREE.SphereGeometry(R * 0.05, 16, 12);
    const geo: Record<CraftKind, any> = this.plantKindShapes ? {
      ego: new THREE.SphereGeometry(R * 0.07, 20, 14),
      note: new THREE.SphereGeometry(R * 0.045, 16, 12),
      tree: new THREE.OctahedronGeometry(R * 0.032),
      cell: new THREE.BoxGeometry(R * 0.045, R * 0.045, R * 0.045),
      web: new THREE.TetrahedronGeometry(R * 0.04),
      readout: new THREE.IcosahedronGeometry(R * 0.04),
      code: new THREE.BoxGeometry(R * 0.07, R * 0.07, R * 0.07),
    } : { ego: ball, note: ball, tree: ball, cell: ball, web: ball, readout: ball, code: ball };
    const mat: Record<CraftKind, any> = {
      ego: new THREE.MeshBasicMaterial({ color: 0xffffff }),
      note: new THREE.MeshBasicMaterial({ color: CRAFT_COLOUR }),
      tree: new THREE.MeshBasicMaterial({ color: CRAFT_COLOUR }),
      cell: new THREE.MeshBasicMaterial({ color: CELL_COLOUR }),
      web: new THREE.MeshBasicMaterial({ color: IO_COLOUR }),
      readout: new THREE.MeshBasicMaterial({ color: 0x8fd3ff }),
      code: new THREE.MeshBasicMaterial({ color: 0x9ae6b4 }),
    };
    for (const n of this.nodes) {
      const m = new THREE.Mesh(geo[n.kind], mat[n.kind]);
      (m as any).__craft = n.id;
      n.mesh = m;
      // A computation still in flight stays lit through a rebuild.
      if (n.kind === "note" && this.lit.has(n.path)) { m.userData.base = m.material; m.material = LIT_MAT; m.scale.setScalar(1.8); }
      this.group.add(m);
      if (n.kind !== "cell" && n.kind !== "tree") this.labels.push(this.label(n, R));
    }
    // THE BODY (PLUGIN_GOAL 227, 2026-11-29: "Glowing world nodes"): each ego
    // note one glowing orb in the world's style and its OWN colour (its world
    // node's, else the craft's), at its place in the craft -- so the orbs
    // travel and turn with the vehicle. Drawn while the node graph is retired
    // (G-405); nothing else of the craft shows. Planted `plantNoBody`.
    this.body = new THREE.Group();
    this.body.name = "domvec-craft-body";
    this.bodyStats.orbs = 0;
    if (!this.plantNoBody) {
      const vault = this.host.app.vault.getName();
      // 238: the craft's colours are ITS OWN 3D space -- the ego's UMAP place
      // read as RGB over the box of all its places, not the world's colour.
      // Planted `__domvecPlantCraftWorldColour`: the world's colour, as before.
      const PL = Object.values(this.places || {}).filter((p: any) => p && p.length === 3 && p.every(Number.isFinite)) as number[][];
      const lo = [0, 1, 2].map((a) => Math.min(...PL.map((p) => p[a]))), hi = [0, 1, 2].map((a) => Math.max(...PL.map((p) => p[a])));
      this.colourStats = { own: 0, world: 0 };
      const ownColour = (n: CraftNode): THREE.Color | null => {
        if ((window as any).__domvecPlantCraftWorldColour || PL.length < 2) return null;
        const pKey = n.kind === "web" ? n.id.slice("craft:web:".length) : "vault://" + vault + "/" + n.path;
        const p = this.places[pKey];
        if (!p || p.length !== 3 || !p.every(Number.isFinite)) return null;
        const f = (a: number) => (hi[a] > lo[a] ? (p[a] - lo[a]) / (hi[a] - lo[a]) : 0.5);
        // Bright enough to see (2026-11-30: a place near the RGB cube's dark
        // corner drew a near-black glow, the links ending on nothing): the
        // place picks the hue and saturation, lightness held at 0.62.
        // Planted `__domvecPlantCraftDarkColour`: the raw cube, as built.
        if ((window as any).__domvecPlantCraftDarkColour) return new THREE.Color(0.25 + 0.75 * f(0), 0.25 + 0.75 * f(1), 0.25 + 0.75 * f(2));
        const col = new THREE.Color(f(0), f(1), f(2)), hsl = { h: 0, s: 0, l: 0 };
        col.getHSL(hsl);
        return new THREE.Color().setHSL(hsl.h, Math.max(0.45, hsl.s), 0.62);
      };
      for (const n of this.nodes) {
        // The ego note, its notes, and directly-pinned web chunks (`G-501`)
        // are glowing orbs in the ego's 3D space.
        const webOrb = n.kind === "web" && !(window as any).__domvecPlantPinNotInEgo;
        if (n.kind !== "note" && n.kind !== "ego" && !webOrb) continue;
        const cid = webOrb ? n.id.slice("craft:web:".length) : "";
        const w: any = webOrb ? this.host.worldNode?.(cid) : this.host.worldNode?.("page:vault://" + vault + "/" + n.path);
        const own = ownColour(n); if (own) this.colourStats.own++; else this.colourStats.world++;
        const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), color: own || new THREE.Color(w?.color || (webOrb ? IO_COLOUR : CRAFT_COLOUR)),
          transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }));
        s.scale.setScalar(R * (webOrb ? 0.19 : 0.22)); (s as any).__base = R * (webOrb ? 0.19 : 0.22);
        (s as any).__craft = n.id;
        (s as any).__orbOf = n;
        this.body.add(s);
        this.bodyStats.orbs++;
      }
    }
    this.group.add(this.body);
    this.lines = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: CRAFT_COLOUR, transparent: true, opacity: 0.75 }));
    this.ioLines = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: IO_COLOUR, transparent: true, opacity: 0.4 }));
    this.rings = new THREE.Group();
    this.group.add(this.lines, this.ioLines, this.rings);
    // Drawn OVER the world (PLUGIN_GOAL 149 follow-up): centred on the focus,
    // the craft sat inside the world cloud, buried under its billboards
    // (screenshot 2026-11-08). Its meshes, labels and lines skip the depth
    // test and draw last. Planted `plantCraftDepthTested`: buried, as before.
    if (!this.plantCraftDepthTested) {
      this.group.traverse((o: any) => {
        o.renderOrder = 1000;
        o.frustumCulled = false;
        const ms = Array.isArray(o.material) ? o.material : o.material ? [o.material] : [];
        for (const m of ms) { m.depthTest = false; m.depthWrite = false; m.transparent = true; }
      });
    }
    this.key = "";
    try {
      this.frame(true);
      if (!this.plantStaleMatrices && this.group) this.group.updateMatrixWorld(true);
    } catch { /* placed on next frame */ }
  }

  /** 227: the glowing orbs of the ego's notes, and whether they show. */
  body: any = null;
  plantNoBody = false;
  bodyStats = { orbs: 0, shown: false, capped: 0, twiceSkips: 0 };
  /** Batch 95 (219: nodes "sized and separated"): an orb that drifts near the
   *  camera grew to a third of the pane (screen 200722). Each frame its world
   *  scale is held so it draws at most `maxPx` across. Planted
   *  `__domvecPlantOrbsUncapped`. */
  capOrbs(cam: any, viewH: number, maxPx = 44): void {
    if (!this.body || !cam || !viewH || (window as any).__domvecPlantOrbsUncapped) return;
    const tanH = Math.tan(((cam.fov || 50) * Math.PI) / 360), cp = cam.position;
    let capped = 0;
    const w = new THREE.Vector3();
    for (const s of this.body.children) {
      const base = (s as any).__base || s.scale.x;
      s.getWorldPosition(w);
      const d = Math.max(1e-3, w.distanceTo(cp));
      const px = base / (2 * d * tanH) * viewH;
      const k = px > maxPx ? maxPx / px : 1;
      if (k < 1) capped++;
      s.scale.setScalar(base * k);
    }
    this.bodyStats.capped = capped;
  }

  private label(n: CraftNode, R: number): any {
    const c = document.createElement("canvas");
    c.width = 256; c.height = 64;
    const x = c.getContext("2d")!;
    x.font = "28px sans-serif"; x.fillStyle = n.kind === "ego" ? "#ffffff" : "#c8b4ff"; x.textBaseline = "middle";
    x.fillText(n.label.slice(0, 18), 4, 32);
    const tex = new THREE.CanvasTexture(c);
    const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false }));
    s.scale.set(R * 0.4, R * 0.1, 1);
    (s as any).__for = n.id;
    this.group.add(s);
    return s;
  }

  /** Each frame: drawn in the map view only, placed at its anchor; its I/O
   *  lines follow the world's nodes. Cheap when nothing moved. */
  frame(fromRender = false): void {
    // Rebuilt at most every two seconds: an autosave per keystroke burst is a
    // vault change, and the craft reads every artifact's text.
    if (this.stale && !this.building && performance.now() - this.builtAt > 2000) { this.builtAt = performance.now(); void this.build(); }
    // A run starting or ending changes who belongs (check notes, above).
    if (!this.building && !this.stale && this.builtDuringRun !== this.checksRunning()) this.dirty();
    if (!this.group) return;
    // The graph view rebuilds its whole scene on a redraw (a refit, a level
    // toggle): the craft rejoins the CURRENT scene -- left in the old one it
    // was drawn nowhere and no ray could reach it (found 2026-11-02, G-320).
    const scene = this.host.scene();
    if (scene && this.group.parent !== scene) { scene.add(this.group); this.stats.reattached = (this.stats.reattached || 0) + 1; }
    if (scene && this.hookedScene !== scene) {
      // Placed AFTER the camera moved this frame: the renderer calls the
      // scene's onBeforeRender once per draw, with the camera it draws with.
      const prev = scene.onBeforeRender;
      scene.onBeforeRender = (...args: any[]) => {
        try { if (typeof prev === "function") prev.apply(scene, args); } catch { /* theirs */ }
        if (this.group?.visible && this.onCamera() && !this.plantInsetOnTick) {
          try {
            this.frame(true);
            // The renderer updated world matrices BEFORE calling this hook:
            // without this the draw (and every pick) used last frame's place.
            if (!this.plantStaleMatrices) this.group.updateMatrixWorld(true);
          } catch { /* next frame */ }
        }
      };
      this.hookedScene = scene;
    }
    // Drawn in BOTH views (PLUGIN_GOAL 146: "moves in first and third person
    // camera view, always at the 'center' of view"): third person, the chase
    // camera keeps it at the centre of the screen; first person, the camera is
    // at the ego node, inside its own map ("zoom ... into the microscope of
    // the ego", PG 4909). Planted `plantHiddenInEgo`: hidden in the ego view.
    const egoView = this.host.mode() === "ego";
    // RETIRED from view (G-405; 182 "completely do away with the graph view",
    // 183 "circles gone", 186 "leftover edge and the deprecated node-based
    // graph view artifacts"): the craft's circles and dashed edges are not
    // drawn; its records stay (I/O, pulses, the vehicle) until G-400 draws the
    // ego as world nodes. Planted `__domvecPlantCraft`: drawn, as before.
    const retired = !(window as any).__domvecPlantCraft;
    const show = !retired && (this.plantAlwaysDrawn || !this.plantHiddenInEgo || !egoView);
    // Retired, the group still carries the BODY (227): visible, with every
    // other child hidden, so the orbs move with the vehicle.
    // The craft is drawn in BOTH views, as a 3D projection in the world
    // (2026-12-01: "our ego craft as a 3D projection (like we used to have)
    // completely disappeared" -- 714ff27 hid it in the ego view on a misread
    // of 11-30's "incorrect planar graph", which was the SCREEN-PINNED inset,
    // not the craft). Planted `__domvecPlantCraftTwice` now means the OLD
    // fault: hidden in the ego view.
    const twice = !egoView || !(window as any).__domvecPlantCraftTwice;
    const bodyOn = retired && twice && !!this.body && this.body.children.length > 0 && !this.plantNoBody;
    if (!twice) this.bodyStats.twiceSkips++;
    this.group.visible = show || bodyOn;
    const keepSel = !(window as any).__domvecPlantSelRingFlicker && Boolean(this.selected) && (bodyOn || show);
    for (const c of this.group.children) c.visible = c === this.body ? (bodyOn || show) : (c === this.selRing ? keepSel : show);
    if (keepSel && this.selRing) this.selRing.quaternion.copy(this.host.camera().quaternion);
    this.bodyStats.shown = bodyOn;
    this.stats.visible = show;
    // Placed and counted drawn or not: hidden in the ego view, its I/O still
    // counts (a count taken only when drawn read 0 in the ego view, G-306).
    // First person (2026-11-14): an INSET -- ahead of the camera and below the
    // centre, sized to a fixed angle, facing the lens -- so the ego is always
    // in view without filling it. Third person keeps the chase anchor.
    // 2026-11-30 "this incorrect planar graph of nodes": the inset (and the
    // 2D-plane placement) pins the craft to the screen facing the lens. It is
    // now placed in the WORLD at its anchor, a 3D object that turns on its own.
    // Planted `__domvecPlantCraftInset`: the screen-pinned placement.
    const pinned = !!(window as any).__domvecPlantCraftInset;
    const insetMode = pinned && egoView && !this.plantNoInset;
    // The inset is placed by the render hook only (see above), at full
    // precision every frame; the tick's call does the rest of the frame work.
    // Facing the camera (the inset, or the 2D view anywhere): placed by the
    // render hook only, since its frame turns with the camera every frame.
    const facing = insetMode || (pinned && this.flatView);
    // First person the camera IS at the ego node, so the world anchor is the
    // lens (measured 2026-12-01: 1 unit away, nothing visible). The craft is
    // carried AHEAD of the camera -- the inset's place -- but keeps its own
    // 3D orientation (heading + the reader's turn), not the lens's.
    const ahead = !this.plantNoInset && !pinned;   // BOTH views: "stationary to the camera's origin" (8046)
    if ((facing || ahead) && !fromRender && !this.plantInsetOnTick) return;
    if (insetMode) { if (fromRender) this.insetStats.render_places++; else this.insetStats.tick_places++; }
    else if (facing && !this.plantPlaneOnWorld && fromRender) this.insetStats.plane_places++;
    const inset = insetMode || ahead || (facing && !this.plantPlaneOnWorld) ? this.inset() : null;
    const at = inset ? { ...inset.at } : this.where();
    // Planted (B-248, the motion audit's 3D arm): the craft jumps every other draw.
    if ((window as any).__domvecPlantCraftFlicker && fromRender && (this.flickerN = (this.flickerN || 0) + 1) % 2) {
      const r = this.stats.radius || 10; at.x += r * 0.3; at.y += r * 0.3;
    }
    this.stats.anchor = { x: Math.round(at.x), y: Math.round(at.y), z: Math.round(at.z) };
    // Pulses move every frame, before the redraw key can skip it (G-331).
    this.stepPulses(at);
    const open = this.nodes.filter((n) => (n.kind === "note" || n.kind === "ego") && this.host.isOpen(n.path)).map((n) => n.id);
    const sig = this.host.signalEdges();
    // Redrawn when the anchor, the open panels or the runs change -- and once a
    // second, for the world's nodes its I/O lines end on.
    // The heading turns the craft's frame: its map's +z points along it.
    const h = this.plantFixedFrame ? null : this.host.heading?.();
    // Ahead, the frame is the LENS's ("stationary to the camera's origin",
    // 8046): a world-camera move leaves the craft as drawn, and only the
    // reader's own turn (userQ) rotates it. Measured 2026-12-01: a heading
    // frame shifted the box 19 px on a camera move. Planted
    // `__domvecPlantCraftWorldFrame`: the heading (world) frame.
    const worldFrame = ahead && !!(window as any).__domvecPlantCraftWorldFrame;
    if (inset && !worldFrame) this.q.copy(inset.q);
    else if (facing) this.q.copy(this.host.camera().quaternion);
    else if (h && Number.isFinite(h.x) && Math.hypot(h.x, h.y, h.z) > 1e-6) {
      const L = Math.hypot(h.x, h.y, h.z);
      this.q.setFromUnitVectors(new THREE.Vector3(0, 0, 1), new THREE.Vector3(h.x / L, h.y / L, h.z / L));
    } else this.q.identity();
    (this.stats as any).heading = h ? [h.x, h.y, h.z].map((v) => Math.round(v * 100) / 100) : null;
    const key = `${Math.round(at.x)},${Math.round(at.y)},${Math.round(at.z)}|${this.q.x.toFixed(3)},${this.q.y.toFixed(3)},${this.q.z.toFixed(3)},${this.q.w.toFixed(3)}|${open.join(",")}|${sig.length}|${this.nodes.length}|${Math.floor(performance.now() / 1000)}`;
    // The inset redraws every frame: a key rounded to whole units held it
    // still under small camera moves and then snapped it (the shake).
    // Camera-placed (facing / ahead): redrawn only when its EXACT placement
    // moved -- the full-precision anchor, frame, turn, zoom and nudges. At rest
    // nothing moves and nothing is rebuilt (2026-12-01 lag: the craft rebuilt
    // its geometry every frame, ~20% of an idle main thread). Planted
    // `__domvecPlantCraftRedrawEveryFrame`: the every-frame rebuild.
    if (facing || ahead) {
      const uq = this.userQ;
      const exact = `${at.x},${at.y},${at.z}|${this.q.x},${this.q.y},${this.q.z},${this.q.w}|${uq.x},${uq.y},${uq.z},${uq.w}|${this.planeScale}|${this.nudge.size}:${[...this.nudge.values()].map((g) => g.x + g.y + g.z).join(",")}|${this.selected}|${key}`;
      if (exact === this.exactKey && !(window as any).__domvecPlantCraftRedrawEveryFrame && !this.plantInsetOnTick) return;
      this.exactKey = exact;
    } else if (key === this.key) return;
    this.key = key;
    const byId = new Map(this.nodes.map((n) => [n.id, n]));
    const tmp = new THREE.Vector3();
    // The inset draws the FLAT layout (the plane facing the lens); the map view the 3D one.
    const zs = this.planeScale;
    const pos = (n: CraftNode) => { const L = (inset || this.flatView) && n.flat && (!this.spatial || (window as any).__domvecPlantCraftFlat) ? n.flat : n.local; tmp.set(L.x * zs, L.y * zs, L.z * zs).applyQuaternion(this.userQ).applyQuaternion(this.q); const g = this.nudge.get(n.id); return { x: at.x + tmp.x + (g ? g.x : 0), y: at.y + tmp.y + (g ? g.y : 0), z: at.z + tmp.z + (g ? g.z : 0) }; };
    const kN = (inset ? this.insetNodeScale : 1) * this.planeScale, kL = (inset ? this.insetLabelScale : 1) * this.planeScale;
    (this.stats as any).view = insetMode ? "inset" : this.flatView ? "2d" : "3d";
    for (const n of this.nodes) { const p = pos(n); n.mesh?.position.set(p.x, p.y, p.z); n.mesh?.scale.setScalar(kN); }
    // The body's orbs (227) at their notes' places, as the meshes are.
    if (this.body) for (const s of this.body.children) { const n = (s as any).__orbOf; if (n) { const p = pos(n); s.position.set(p.x, p.y, p.z); } }
    // The links between them, from these same positions, this same frame
    // (236 d: a frame behind, they trailed the turning camera by ~5 units).
    // Planted `__domvecPlantEgoLinksPolled` keeps them on the graph's tick.
    if (this.body && !(window as any).__domvecPlantEgoLinksPolled) { try { this.host.afterOrbs?.(); } catch { /* the graph's to say */ } }
    {
      const sel = this.selected ? byId.get(this.selected) : null;
      if (sel && (sel.mesh || this.body)) {
        if (!this.selRing || this.selRing.parent !== this.group) {
          this.selRing = new THREE.Mesh(new THREE.RingGeometry((this.stats.radius || 10) * 0.075, (this.stats.radius || 10) * 0.1, 40), new THREE.MeshBasicMaterial({ color: 0xffe08a, side: THREE.DoubleSide, transparent: true, depthTest: false }));
          this.selRing.renderOrder = 1002;
          this.group.add(this.selRing);
        }
        const p = pos(sel);
        this.selRing.position.set(p.x, p.y, p.z);
        this.selRing.quaternion.copy(this.host.camera().quaternion);
        this.selRing.scale.setScalar(kN);
        this.selRing.visible = true;
      } else if (this.selRing) this.selRing.visible = false;
    }
    const R = this.stats.radius || 10;
    // The label's offset from its node along the CRAFT's own right and up --
    // on the camera's plane, the screen's -- not the world's x and y: on a
    // plane facing the camera the world axes put a label anywhere around its
    // node, in depth too (2026-11-14). Planted `plantLabelWorldOffset`.
    const lo = this.plantLabelWorldOffset ? new THREE.Vector3(R * 0.2 * kL, R * 0.07 * kL, 0) : new THREE.Vector3(R * 0.2 * kL, R * 0.07 * kL, 0).applyQuaternion(this.q);
    for (const s of this.labels) { const n = byId.get(s.__for); if (n) { const p = pos(n); s.position.set(p.x + lo.x, p.y + lo.y, p.z + lo.z); s.scale.set(R * 0.4 * kL, R * 0.1 * kL, 1); } }
    const pts: number[] = [];
    for (const e of this.edges) {
      const a = byId.get(e.a), b = byId.get(e.b);
      if (!a || !b) continue;
      const p = pos(a), q = pos(b);
      pts.push(p.x, p.y, p.z, q.x, q.y, q.z);
    }
    this.lines.geometry.dispose();
    this.lines.geometry = new THREE.BufferGeometry();
    this.lines.geometry.setAttribute("position", new THREE.Float32BufferAttribute(pts, 3));
    // I/O: what a run read, a chunk of the world, wired to its cell's note.
    const io: number[] = [];
    const seen = new Set<string>();
    let toEgo = 0;
    for (const s of sig) {
      const k = s.note + "|" + s.cid;
      if (seen.has(k)) continue;
      seen.add(k);
      const n = byId.get("craft:readout:" + s.note) || byId.get("craft:" + s.note);
      if (!n) continue;
      const p = pos(n);
      // The note's toggle (item 79): `maps: ego` ends its I/O on the ego's own
      // node for that input (a tagged chunk, an ego note); `web` on the world's.
      if (this.mapsOf(s.note) === "ego") {
        const e = byId.get("craft:web:" + s.cid) || (s.url.startsWith("vault://") ? byId.get("craft:" + s.url.replace(/^vault:\/\/[^/]+\//, "")) : undefined);
        if (e) { const q = pos(e); io.push(q.x, q.y, q.z, p.x, p.y, p.z); toEgo++; }
        continue;
      }
      const w = this.host.worldNode(s.cid) || (s.url ? this.host.worldNode("page:" + s.url) : null);
      if (!w || !Number.isFinite(w.x)) continue;
      io.push(w.x, w.y, w.z || 0, p.x, p.y, p.z);
    }
    this.stats.io_to_ego = toEgo;
    // Each readout's memory: how many distinct inputs its runs have read.
    const fed = new Map<string, Set<string>>();
    for (const q of sig) { if (!fed.has(q.note)) fed.set(q.note, new Set()); fed.get(q.note)!.add(q.cid); }
    this.readoutInputs = Object.fromEntries([...fed].map(([k, v]) => [k, v.size]));
    // THE EGO'S MEMORY, live (PG 4909: "actively evolving egoic memory
    // structures being mapped from recursive calls ... with undirected
    // lookup/indexing links"): each readout that has read inputs wears a
    // memory ring whose radius grows with the log of the distinct inputs its
    // runs have read -- a call on a new input grows it, a repeat does not.
    // Planted `plantNoMemory`: no rings.
    this.drawMemory(byId, pos);
    this.stats.readouts = this.nodes.filter((x) => x.kind === "readout").length;
    // A tagged chunk's line to its place in the world.
    for (const n of this.nodes) {
      if (n.kind !== "web") continue;
      const w = this.host.worldNode(n.id.slice("craft:web:".length));
      if (!w || !Number.isFinite(w.x)) continue;
      const p = pos(n);
      io.push(w.x, w.y, w.z || 0, p.x, p.y, p.z);
    }
    this.ioLines.geometry.dispose();
    this.ioLines.geometry = new THREE.BufferGeometry();
    this.ioLines.geometry.setAttribute("position", new THREE.Float32BufferAttribute(io, 3));
    // A computing note's inputs: their lines again, bright, over the rest.
    const hot: number[] = [];
    if (!this.plantLightCellOnly && this.lit.size) {
      for (const q of sig) {
        if (!this.lit.has(q.note)) continue;
        const n = byId.get("craft:readout:" + q.note) || byId.get("craft:" + q.note);
        const w = this.host.worldNode(q.cid) || (q.url ? this.host.worldNode("page:" + q.url) : null);
        if (!n || !w || !Number.isFinite(w.x)) continue;
        const p = pos(n);
        hot.push(w.x, w.y, w.z || 0, p.x, p.y, p.z);
      }
    }
    if (!this.hotLines) {
      this.hotLines = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: 0xfff1a8, transparent: true, opacity: 1, depthTest: false }));
      this.hotLines.renderOrder = 1001;
      this.group.add(this.hotLines);
    }
    this.hotLines.geometry.dispose();
    this.hotLines.geometry = new THREE.BufferGeometry();
    this.hotLines.geometry.setAttribute("position", new THREE.Float32BufferAttribute(hot, 3));
    (this.stats as any).lit_inputs = hot.length / 6;
    this.stats.io = io.length / 6;
    // A node whose panel is stuck on the plane is ringed.
    for (const r of [...this.rings.children]) { r.removeFromParent(); r.geometry?.dispose?.(); }
    for (const id of open) {
      const n = byId.get(id);
      if (!n) continue;
      const ring = new THREE.Mesh(new THREE.TorusGeometry(R * 0.09, R * 0.008, 8, 32), new THREE.MeshBasicMaterial({ color: 0xffffff }));
      const p = pos(n);
      ring.position.set(p.x, p.y, p.z);
      ring.lookAt(this.host.camera().position);
      (ring as any).__ringOf = id;
      this.rings.add(ring);
    }
  }

  plantNoMemory = false;
  memoryStats = { rings: 0, max_inputs: 0 };
  private memRings: any = null;
  private drawMemory(byId: Map<string, CraftNode>, pos: (n: CraftNode) => V3): void {
    if (!this.group) return;
    if (!this.memRings || this.memRings.parent !== this.group) { this.memRings = new THREE.Group(); this.group.add(this.memRings); }
    for (const r of [...this.memRings.children]) { r.removeFromParent(); r.geometry?.dispose?.(); }
    this.memoryStats.rings = 0; this.memoryStats.max_inputs = 0;
    if (this.plantNoMemory) return;
    const R = this.stats.radius || 10;
    for (const [note, k] of Object.entries(this.readoutInputs)) {
      const n = byId.get("craft:readout:" + note) || byId.get("craft:" + note);
      if (!n || !k) continue;
      const p = pos(n);
      const rr = R * 0.06 * (1 + Math.log2(1 + k));
      const ring = new THREE.Mesh(new THREE.TorusGeometry(rr, R * 0.006, 6, 40),
        new THREE.MeshBasicMaterial({ color: 0xfff1a8, transparent: true, opacity: 0.85, depthTest: false }));
      ring.position.set(p.x, p.y, p.z);
      ring.lookAt(this.host.camera().position);
      ring.renderOrder = 1002;
      (ring as any).__memory = note; (ring as any).__inputs = k;
      this.memRings.add(ring);
      this.memoryStats.rings++;
      this.memoryStats.max_inputs = Math.max(this.memoryStats.max_inputs, k);
    }
  }

  /** The craft node under a screen point, by the scene's own raycaster. */
  nodeAt(clientX: number, clientY: number): CraftNode | null {
    const el = this.host.canvas();
    if (!this.group || !this.group.visible || !el) return null;
    const r = el.getBoundingClientRect();
    const ndc = new THREE.Vector2(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1);
    if (!this.plantStaleMatrices) this.group.updateMatrixWorld(true);
    const rc = new THREE.Raycaster();
    rc.setFromCamera(ndc, this.host.camera());
    // Only what is DRAWN can be hit (245: a right-click on a collapsed notebook node raised the retired
    // purple craft graph): three's raycaster ignores `visible`, so hidden craft nodes took the gesture.
    const drawn = (o: any) => { for (let x = o; x; x = x.parent) if (!x.visible) return false; return true; };
    const meshes = this.nodes.map((n) => n.mesh).filter((m) => m && ((window as any).__domvecPlantHitHidden || drawn(m)));
    const hits = rc.intersectObjects(meshes, false);
    const id = hits.length ? (hits[0].object as any).__craft : null;
    return id ? this.nodes.find((n) => n.id === id) || null : null;
  }

  /** "snap to craft" (2026-12-01: 'like "recenter" but different'): the
   *  world camera stays; the CRAFT returns to its rest in front of it --
   *  its place, its zoom and its own turn undone. */
  snapStats = { snaps: 0 };
  snap(): void {
    this.insetShift = { x: 0, y: -0.4 }; this.planeShift = { x: 0, y: 0 }; this.mapShift = { x: 0, y: 0, z: 0 };
    this.planeScale = 1; this.zoomStats.scale = 1;
    this.userQ.identity(); this.nudge.clear();
    this.key = ""; this.snapStats.snaps++;
  }

  /** Drag the whole craft by a node: in the inset, its place on screen; in
   *  third person, its anchor, in the camera's plane. `dx, dy` in pixels. */
  dragBy(dx: number, dy: number): void {
    const el = this.host.canvas(), cam = this.host.camera();
    if (!el || !cam) return;
    const r = el.getBoundingClientRect();
    if (this.onCamera()) {
      const s = this.host.mode() === "ego" && !this.plantNoInset ? this.insetShift : this.planeShift;
      s.x = Math.max(-0.95, Math.min(0.95, s.x + (2 * dx) / r.width));
      s.y = Math.max(-0.95, Math.min(0.95, s.y - (2 * dy) / r.height));
    } else {
      const at = this.where();
      const dist = cam.position.distanceTo(new THREE.Vector3(at.x, at.y, at.z));
      const perPx = (2 * dist * Math.tan(((cam.fov || 50) * Math.PI) / 360)) / r.height;
      const right = new THREE.Vector3(1, 0, 0).applyQuaternion(cam.quaternion);
      const up = new THREE.Vector3(0, 1, 0).applyQuaternion(cam.quaternion);
      this.mapShift.x += (right.x * dx - up.x * dy) * perPx;
      this.mapShift.y += (right.y * dx - up.y * dy) * perPx;
      this.mapShift.z += (right.z * dx - up.z * dy) * perPx;
    }
    this.key = "";
    this.dragStats.moved++;
  }
  dragStats = { started: 0, moved: 0 };
  /** 239 (1): "hovering on a craft's node and dragging moves it" -- that NODE,
   *  in the camera's plane, kept as an offset from its UMAP place (world units). */
  nudge = new Map<string, { x: number; y: number; z: number }>();
  nodeDragStats = { moved: 0 };
  colourStats = { own: 0, world: 0 };
  moveNodeBy(id: string, dx: number, dy: number): void {
    const el = this.host.canvas(), cam = this.host.camera();
    if (!el || !cam) return;
    const r = el.getBoundingClientRect(), at = this.where();
    const dist = Math.max(1e-3, cam.position.distanceTo(new THREE.Vector3(at.x, at.y, at.z)));
    const perPx = (2 * dist * Math.tan(((cam.fov || 50) * Math.PI) / 360)) / r.height;
    const right = new THREE.Vector3(1, 0, 0).applyQuaternion(cam.quaternion);
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(cam.quaternion);
    const g = this.nudge.get(id) || { x: 0, y: 0, z: 0 };
    g.x += (right.x * dx - up.x * dy) * perPx; g.y += (right.y * dx - up.y * dy) * perPx; g.z += (right.z * dx - up.z * dy) * perPx;
    this.nudge.set(id, g);
    this.key = ""; this.nodeDragStats.moved++;
  }

  /**
   * The WORLD nodes a craft node links to at rank 1 (PLUGIN_GOAL 159: "nodes
   * that bring in links to other nodes ... flies to the linked node in 3D ...
   * or a centroid for the case of MIMO nodes local to rank-1"). The same
   * links the craft already draws as its I/O lines: a tagged chunk's own
   * world node; a note's (a readout's, a cell's) recorded inputs -- each
   * input's chunk, else its page. `cids` are the ones that are chunks, the
   * ones the ego can take in; `at` is their centroid. Null when none is drawn.
   */
  linkedWorld(n: CraftNode): { ids: string[]; cids: string[]; at: V3 } | null {
    const seen = new Set<string>(), cids: string[] = [], pts: V3[] = [];
    const take = (id: string, isChunk: boolean) => {
      if (!id || seen.has(id)) return;
      const w = this.host.worldNode(id);
      if (!w || !Number.isFinite(w.x)) return;
      seen.add(id); pts.push({ x: w.x, y: w.y, z: w.z || 0 });
      if (isChunk) cids.push(id);
    };
    if (n.kind === "web") take(n.id.slice("craft:web:".length), true);
    else if (n.path && (n.kind === "note" || n.kind === "readout" || n.kind === "cell")) {
      for (const s of this.host.signalEdges()) {
        if (s.note !== n.path) continue;
        if (this.host.worldNode(s.cid)) take(s.cid, true);
        else if (s.url) take("page:" + s.url, false);
      }
    }
    if (!pts.length) return null;
    const at = pts.reduce((a, p) => ({ x: a.x + p.x / pts.length, y: a.y + p.y / pts.length, z: a.z + p.z / pts.length }), { x: 0, y: 0, z: 0 });
    return { ids: [...seen], cids, at };
  }

  /** A click on a craft node: its panel on the plane, or closed back into it. */
  click(n: CraftNode): "opened" | "closed" {
    if (n.kind === "web") {
      const cid = n.id.slice("craft:web:".length);
      this.stats.opened++; (this.stats as any).web_opened = ((this.stats as any).web_opened || 0) + 1;
      void this.host.openChunk?.(cid, n);
      return "opened";
    }
    if (n.kind === "code") return "opened";   // its panel is elsewhere
    if ((n.kind === "note" || n.kind === "ego") && this.host.isOpen(n.path)) {
      this.host.closePanel(n.path);
      this.stats.closed++;
      return "closed";
    }
    this.host.openPanel(n.path, n.line, n);
    this.stats.opened++;
    return "opened";
  }

  /** The craft as data, for the checks: one connected unit? */
  summary(): any {
    const adj = new Map<string, string[]>();
    for (const e of this.edges) { (adj.get(e.a) || adj.set(e.a, []).get(e.a)!).push(e.b); (adj.get(e.b) || adj.set(e.b, []).get(e.b)!).push(e.a); }
    const seen = new Set<string>(["craft:" + COCKPIT_PATH]);
    const q = ["craft:" + COCKPIT_PATH];
    while (q.length) { const x = q.shift()!; for (const y of adj.get(x) || []) if (!seen.has(y)) { seen.add(y); q.push(y); } }
    return { ...this.stats, nodes: this.nodes.length, reached_from_ego: seen.size,
             kinds: this.nodes.reduce((m: any, n) => { m[n.kind] = (m[n.kind] || 0) + 1; return m; }, {}),
             edge_kinds: this.edges.reduce((m: any, e) => { m[e.kind] = (m[e.kind] || 0) + 1; return m; }, {}) };
  }

  unload(): void {
    this.group?.removeFromParent();
    this.group = null;
  }
}
