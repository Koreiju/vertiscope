// PLUGIN_GOAL 261: the activation atlas as one orientable, object-permanent solid --
// a "rock" of activations, no tiles and no billboards. Its shape is the hull of the
// atlas's own points in the atlas's fixed frame (the same atlas draws the same rock on
// every visit); its surface is coloured by the chunk each surface point belongs to.
// Hovering the rock previews the nearest chunk as text. The atlas and the UMAP chunk
// view are toggled, like pages vs chunks (261: "if UMAP and activation atlases can't be
// made proximal ... we'll just use the atlas and toggle umap").
import * as THREE from "three";
import { ConvexGeometry } from "three/examples/jsm/geometries/ConvexGeometry.js";

export interface RockPoint { xyz: number[]; cid: string; kind?: string }

/** A chunk's hue, stable across visits: a hash of its id. */
function hueOf(cid: string): number {
  let h = 0;
  for (let i = 0; i < cid.length; i++) h = (h * 31 + cid.charCodeAt(i)) >>> 0;
  return (h % 360) / 360;
}

export class AtlasLayer {
  group = new THREE.Group();
  points: RockPoint[] = [];
  private mesh: THREE.Mesh | null = null;
  private scale = 1;
  stats = { points: 0, vertices: 0, faces: 0, error: "" };

  constructor(scene: THREE.Scene) {
    this.group.name = "domvec-atlas";
    this.group.visible = false;
    scene.add(this.group);
  }

  /** Build the rock from the atlas's points; `radius` sizes it to the world frame. */
  show(data: { points?: RockPoint[]; error?: string } | null, radius: number): void {
    this.clear();
    this.stats.error = data?.error || (data ? "" : "no reply");
    this.points = data?.points || [];
    if (this.points.length < 4) return;
    this.scale = radius;
    const vs = this.points.map((p) => new THREE.Vector3(p.xyz[0], p.xyz[1], p.xyz[2]));
    const geo = new ConvexGeometry(vs);
    // Each surface vertex IS an atlas point: colour it by that point's chunk.
    const pos = geo.getAttribute("position");
    const col = new Float32Array(pos.count * 3);
    const c = new THREE.Color(), v = new THREE.Vector3();
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i);
      const p = this.nearest(v);
      c.setHSL(p ? hueOf(p.cid) : 0, 0.55, 0.55);
      col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b;
    }
    geo.setAttribute("color", new THREE.BufferAttribute(col, 3));
    const mat = new THREE.MeshPhysicalMaterial({ vertexColors: true, roughness: 0.55, metalness: 0.1,
      clearcoat: 0.6, emissive: 0x111118, flatShading: true });
    this.mesh = new THREE.Mesh(geo, mat);
    this.mesh.scale.setScalar(radius);
    this.group.add(this.mesh);
    this.stats = { points: this.points.length, vertices: pos.count, faces: pos.count / 3, error: "" };
  }

  /** The atlas point nearest a point in the rock's own (unit) frame. */
  private nearest(v: THREE.Vector3): RockPoint | null {
    let best: RockPoint | null = null, bd = Infinity;
    for (const p of this.points) {
      const d = (p.xyz[0] - v.x) ** 2 + (p.xyz[1] - v.y) ** 2 + (p.xyz[2] - v.z) ** 2;
      if (d < bd) { bd = d; best = p; }
    }
    return best;
  }

  /** The chunk under a screen point: the atlas point nearest where the ray meets the rock. */
  pointAt(clientX: number, clientY: number, camera: THREE.Camera, el: HTMLElement): RockPoint | null {
    if (!this.group.visible || !this.mesh) return null;
    const r = el.getBoundingClientRect();
    const rc = new THREE.Raycaster();
    rc.setFromCamera(new THREE.Vector2(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1), camera as any);
    const hit = rc.intersectObject(this.mesh, false)[0];
    return hit ? this.nearest(hit.point.clone().divideScalar(this.scale)) : null;
  }

  setVisible(on: boolean): void { this.group.visible = on; }

  clear(): void {
    if (this.mesh) { this.mesh.geometry.dispose(); (this.mesh.material as THREE.Material).dispose(); this.group.remove(this.mesh); this.mesh = null; }
    this.stats = { points: 0, vertices: 0, faces: 0, error: "" };
  }

  dispose(): void { this.clear(); this.group.parent?.remove(this.group); }
}
