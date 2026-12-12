/**
 * Token and image-patch points of the activation atlas (259; agy SEAM-C).
 *
 * Children `<cid>|t<i>` / `<cid>|p<i>` are drawn as two THREE.Points layers
 * (one draw call each), never as graph nodes: the graph's unit nodes cap at
 * 96 and copy the whole node array per insert, and a p95 page holds ~17,700
 * children. A level-of-detail pass keeps at most CAP points on screen: the
 * hovered and focused chunks' children first, then the chunks nearest the
 * camera. Measured by SEAM-C: 8,192 instanced points = 1.3 ms p95 frame.
 * In trie terms a child's address is its chunk's address plus its index; the
 * layer holds positions keyed by that address and nothing else.
 */
import * as THREE from "three";

const UNIT = /^(.+)\|([tp])(\d+)$/;
const NOT_CHUNK = /^(page:|path:|file:|kg:)/;

/** `<cid>|t<i>` / `<cid>|p<i>` -> its parts, else null. */
export function parseUnitId(id: string): { parent: string; kind: "t" | "p"; index: number } | null {
  const m = UNIT.exec(String(id));
  if (!m || NOT_CHUNK.test(m[1])) return null;
  return { parent: m[1], kind: m[2] as "t" | "p", index: Number(m[3]) };
}

type Kid = { id: string; pos: [number, number, number]; col: THREE.Color };

export class UnitPointLayer {
  static CAP = 8192;
  private kids = new Map<string, Map<string, Kid>>();   // parent cid -> children
  private layers: Record<"t" | "p", THREE.Points>;
  dirty = false;
  /** Planted: no level of detail -- every child drawn (SEAM-C's white-out arm). */
  plantNoLod = false;
  lastStats = { parents: 0, units: 0, visible: 0, tokens: 0, patches: 0, ms: 0 };

  constructor(private scene: THREE.Scene) {
    const mk = (size: number) => {
      const g = new THREE.BufferGeometry();
      const m = new THREE.PointsMaterial({ size, vertexColors: true, sizeAttenuation: true, transparent: true, opacity: 0.85, depthWrite: false });
      const p = new THREE.Points(g, m);
      p.frustumCulled = false;
      p.name = "domvec-atlas-units";
      scene.add(p);
      return p;
    };
    this.layers = { t: mk(1.2), p: mk(2.0) };
  }

  upsert(id: string, pos: number[], hsv?: number[] | null, fallback = "#9aa0a6"): boolean {
    const u = parseUnitId(id);
    if (!u || !pos || pos.length < 3 || !pos.every(Number.isFinite)) return false;
    let m = this.kids.get(u.parent);
    if (!m) { m = new Map(); this.kids.set(u.parent, m); }
    const col = new THREE.Color(fallback);
    if (hsv && hsv.length >= 3) col.setHSL(((hsv[0] % 360) + 360) % 360 / 360, Math.min(1, hsv[1]), 0.35 + 0.4 * Math.min(1, hsv[2]));
    if (u.kind === "p") col.offsetHSL(0, 0, 0.08);
    m.set(id, { id, pos: [pos[0], pos[1], pos[2]], col });
    this.dirty = true;
    return true;
  }

  removeIds(ids: Iterable<string>): void {
    for (const id of ids) {
      const u = parseUnitId(id);
      if (u) { this.kids.get(u.parent)?.delete(id); this.dirty = true; }
      else if (this.kids.delete(String(id))) this.dirty = true;   // a parent chunk gone takes its children
    }
  }

  isExpanded(cid: string): boolean { return (this.kids.get(cid)?.size || 0) > 0; }

  /** Re-pick which children show: `first` parents always, then nearest the camera. */
  rebuild(camera: THREE.Camera, first: string[], parentPos: (cid: string) => number[] | null): void {
    const t0 = performance.now();
    const cam = (camera as any).position as THREE.Vector3;
    const order = [...new Set(first.filter((c) => this.kids.has(c)))];
    const rest = [...this.kids.keys()].filter((c) => !order.includes(c)).map((c) => {
      const p = parentPos(c);
      return [c, p ? Math.hypot(p[0] - cam.x, p[1] - cam.y, p[2] - cam.z) : Infinity] as [string, number];
    }).sort((a, b) => a[1] - b[1]).map(([c]) => c);
    const cap = this.plantNoLod ? Infinity : UnitPointLayer.CAP;
    const out: Record<"t" | "p", Kid[]> = { t: [], p: [] };
    let n = 0, units = 0;
    for (const m of this.kids.values()) units += m.size;
    for (const c of [...order, ...rest]) {
      for (const k of this.kids.get(c)!.values()) {
        if (n >= cap) break;
        out[parseUnitId(k.id)!.kind].push(k); n++;
      }
      if (n >= cap) break;
    }
    for (const kind of ["t", "p"] as const) {
      const ks = out[kind], pos = new Float32Array(ks.length * 3), col = new Float32Array(ks.length * 3);
      ks.forEach((k, i) => { pos.set(k.pos, i * 3); col.set([k.col.r, k.col.g, k.col.b], i * 3); });
      const g = this.layers[kind].geometry;
      g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
      g.setAttribute("color", new THREE.BufferAttribute(col, 3));
      g.computeBoundingSphere();
    }
    this.dirty = false;
    this.lastStats = { parents: this.kids.size, units, visible: n, tokens: out.t.length, patches: out.p.length, ms: Math.round((performance.now() - t0) * 10) / 10 };
  }

  dispose(): void {
    for (const p of Object.values(this.layers)) { this.scene.remove(p); p.geometry.dispose(); (p.material as THREE.Material).dispose(); }
    this.kids.clear();
  }
}
