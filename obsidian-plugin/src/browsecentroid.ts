/**
 * The browser centroid node in 3D (G-205; BROWSER_CENTROID_DESIGN.md §4.3):
 * the retrieval artifact's HANDLE in the world. It stands at the centroid of
 * the artifact's results as the world draws them, with a ray from it to each
 * result's node; a click on it opens the artifact's card on the plane.
 *
 * A result's node is its chunk's node when the world draws that chunk, else
 * its page's node (a folded page draws only its page). A result the world
 * draws neither way gets no ray, and is counted, never placed by guess.
 *
 * Reads the card's artifact (a view of the sidecar's session) and the world's
 * node positions; writes only its own THREE group. Patricia-trie terms: the
 * rays join trie reads (the results) to the trie's addresses as drawn.
 */
import * as THREE from "three";
import { placeOf } from "./scenebatch";

export class BrowseCentroid {
  group: any = null;
  private key = "";
  /** What each ray ends on: where it is now, a piece of the world or an orb of the ego. Read by the tracker too (334). */
  tied: { at: () => number[] | null; orb: boolean }[] = [];
  /** What the last frame drew: for the live check and the reader's status. */
  drawn = { results: 0, rays: 0, unplaced: 0, version: -1, at: [0, 0, 0] as number[], rebuilt: 0, clicks: 0 };
  /** Planted: the node drawn at the world's origin, not at its results. */
  plantAtOrigin = false;

  constructor(private artifact: () => { art: any; version: number } | null, private openCard: () => void) {}

  /** One frame: which results have a ray, and in what colour. Where the rays stand is `place`'s, once the ego is placed. */
  /** 230 a: where an ego note's ORB is drawn (the craft places its notes by its
   *  own UMAP), so a ray to an ego note ends on what the reader sees.
   *  Planted `__domvecPlantRayToWorldEgo`: the world node, as before. */
  orbAt: ((url: string) => number[] | null) | null = null;
  frame(g: any): void {
    const got = this.artifact();
    const art = got?.art;
    const results: any[] = (art && art.results) || [];
    if (!results.length) { if (this.group) this.group.visible = false; this.drawn.results = 0; this.drawn.rays = 0; return; }
    const nodes: any[] = g.graphData().nodes;
    const byId = new Map<string, any>(), pageOf = new Map<string, any>();
    for (const n of nodes) {
      if (n.id) byId.set(String(n.id), n);
      if (n.level === "page" && n.url) pageOf.set(String(n.url).split("#")[0], n);
    }
    const cols: string[] = [], tied: BrowseCentroid["tied"] = [];
    let unplaced = 0;
    const toOrb = !!this.orbAt && !(globalThis as any).__domvecPlantRayToWorldEgo;
    for (const h of results) {
      const n = byId.get(String(h.cid)) || pageOf.get(String(h.url || "").split("#")[0]);
      const u = String(h.url || n?.url || "");
      const orb = toOrb && u.startsWith("vault://") ? this.orbAt!(u) : null;
      if (orb) { tied.push({ at: () => this.orbAt!(u), orb: true }); cols.push(n?.color || "#a882ff"); }
      else if (n && Number.isFinite(n.x)) { tied.push({ at: () => { const p = placeOf(n); return [p.x, p.y, p.z || 0]; }, orb: false }); cols.push(n.color || "#ffd166"); }
      else unplaced++;
    }
    this.tied = tied;
    if (!tied.length) { if (this.group) this.group.visible = false; this.drawn.unplaced = unplaced; return; }
    if (!this.group) {
      this.group = new THREE.Group();
      const node = new THREE.Mesh(new THREE.OctahedronGeometry(4.5), new THREE.MeshBasicMaterial({ color: 0xffd166 }));
      (node as any).__browseCentroid = true;
      // 230 b: each ray a gradient, gold at the handle to its result's colour.
      const rays = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.55 }));
      rays.name = "search rays"; rays.frustumCulled = false;
      this.group.add(node, rays);
    }
    if (this.group.parent !== g.scene()) g.scene().add(this.group);
    this.group.visible = true;
    const key = (got?.version ?? 0) + "|" + cols.join(",");
    if (key !== this.key) {
      this.key = key;
      const rays = this.group.children[1], rgb: number[] = [];
      const gold = new THREE.Color(0xffd166), flat = !!(globalThis as any).__domvecPlantFlatLinks;
      for (const c of cols) {
        let e = gold; if (!flat) { try { e = new THREE.Color(c); } catch { e = gold; } }
        rgb.push(gold.r, gold.g, gold.b, e.r, e.g, e.b);
      }
      rays.geometry.dispose(); rays.geometry = new THREE.BufferGeometry();
      rays.geometry.setAttribute("position", new THREE.BufferAttribute(new Float32Array(cols.length * 6), 3));
      rays.geometry.setAttribute("color", new THREE.Float32BufferAttribute(rgb, 3));
      this.drawn.rebuilt++;
    }
    this.drawn.results = results.length; this.drawn.rays = tied.length; this.drawn.unplaced = unplaced;
    this.drawn.version = got?.version ?? 0;
    this.place(true);
  }

  /** Every ray on what it ends on. Called again when the ego has been placed for the frame: it rides on the camera, close to it,
   *  and a ray placed before it, or only when an end had gone a whole unit, stood off its orb while the view turned (334).
   *  The handle stands among the world's results; the ego's would carry it along with the camera.
   *  Planted `__domvecPlantRaysBehind`: on the graph's own tick only. */
  place(onTick = false): void {
    if (!this.group?.visible || !this.tied.length || (!onTick && (globalThis as any).__domvecPlantRaysBehind)) return;
    const at = this.group.children[1].geometry.attributes.position;
    if (!at || at.count !== this.tied.length * 2) return;
    const ends = this.tied.map((t) => t.at()), of = ends.filter((p, i) => p && !this.tied[i].orb), mean = of.length ? of : ends.filter(Boolean);
    if (!mean.length) return;
    const c = this.plantAtOrigin ? [0, 0, 0] : [0, 1, 2].map((i) => mean.reduce((s, p) => s + p![i], 0) / mean.length);
    this.group.children[0].position.set(c[0], c[1], c[2]);
    ends.forEach((p, i) => { at.setXYZ(i * 2, c[0], c[1], c[2]); const e = p || c; at.setXYZ(i * 2 + 1, e[0], e[1], e[2]); });
    at.needsUpdate = true;
    this.drawn.at = c.map((v) => Math.round(v * 10) / 10);
  }

  /** Is the centroid node under this screen point? (the scene's own raycaster) */
  hit(g: any, clientX: number, clientY: number): boolean {
    if (!this.group || !this.group.visible) return false;
    const el: HTMLElement = g.renderer().domElement, r = el.getBoundingClientRect();
    const ndc = new THREE.Vector2(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1);
    const rc = new THREE.Raycaster();
    rc.setFromCamera(ndc, g.camera());
    return rc.intersectObject(this.group.children[0], false).length > 0;
  }

  click(): void { this.drawn.clicks++; this.openCard(); }

  /** Where the node is on screen (for a real click by a probe). */
  screenAt(g: any): { x: number; y: number } | null {
    if (!this.group || !this.group.visible) return null;
    const v = this.group.children[0].position.clone().project(g.camera());
    const r = g.renderer().domElement.getBoundingClientRect();
    return { x: r.left + (v.x + 1) / 2 * r.width, y: r.top + (1 - v.y) / 2 * r.height };
  }
}
