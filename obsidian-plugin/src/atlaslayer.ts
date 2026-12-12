// PLUGIN_GOAL 260: the activation atlas in the 3D view. Each patch is a tile at its
// place in the atlas frame; it shows its nearest chunks as PREVIEWS (the first one
// with a picture, drawn on the tile), never as nodes. Hovering a tile opens the
// nearest chunk's preview. Ego patches (any chunk in the ego set) are ringed.
import * as THREE from "three";

export interface AtlasPatch { id: string; centre: number[]; points: number; near: string[]; chunks: number; ego: boolean }

export class AtlasLayer {
  group = new THREE.Group();
  patches: AtlasPatch[] = [];
  stats = { patches: 0, pictured: 0, failed: 0, ego: 0, error: "" };
  private loader = new THREE.TextureLoader();

  constructor(scene: THREE.Scene, private picture: (cid: string) => string) {
    this.group.name = "domvec-atlas";
    scene.add(this.group);
  }

  /** Replace the drawn patches; `radius` is the world frame's half-size. */
  show(data: { patches?: AtlasPatch[]; error?: string } | null, radius: number): void {
    this.clear();
    this.stats.error = data?.error || (data ? "" : "no reply");
    this.patches = data?.patches || [];
    const maxPts = Math.max(1, ...this.patches.map((p) => p.points));
    for (const p of this.patches) {
      const pic = p.near.map((c) => this.picture(c)).find(Boolean) || "";
      // Drawn only once its picture has landed: an unloaded or failed picture drew as a
      // blank square (2026-12-12, "blank square patches seems like a glitch").
      if (!pic) continue;
      const mat = new THREE.SpriteMaterial({ transparent: true, opacity: 0.95, depthWrite: false });
      const s = new THREE.Sprite(mat);
      s.visible = false;
      this.loader.load(pic, (t) => { t.colorSpace = THREE.SRGBColorSpace; mat.map = t; mat.needsUpdate = true; s.visible = true; this.stats.pictured++; },
        undefined, () => { this.stats.failed++; });
      s.position.set(p.centre[0] * radius, p.centre[1] * radius, p.centre[2] * radius);
      s.scale.setScalar(radius * (0.06 + 0.1 * Math.sqrt(p.points / maxPts)));
      (s as any).__atlasPatch = p;
      this.group.add(s);
      if (p.ego) this.stats.ego++;
    }
    this.stats.patches = this.patches.length;
  }

  /** The patch under a screen point, nearest within its drawn size. */
  patchAt(clientX: number, clientY: number, camera: THREE.Camera, el: HTMLElement): AtlasPatch | null {
    if (!this.group.visible || !this.group.children.length) return null;
    const r = el.getBoundingClientRect();
    const rc = new THREE.Raycaster();
    rc.setFromCamera(new THREE.Vector2(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1), camera as any);
    const hit = rc.intersectObjects(this.group.children.filter((o) => o.visible), false)[0];
    return hit ? (hit.object as any).__atlasPatch : null;
  }

  clear(): void {
    for (const o of [...this.group.children]) { (o as any).material?.map?.dispose?.(); (o as any).material?.dispose?.(); this.group.remove(o); }
    this.stats = { patches: 0, pictured: 0, failed: 0, ego: 0, error: "" };
  }

  dispose(): void { this.clear(); this.group.parent?.remove(this.group); }
}
