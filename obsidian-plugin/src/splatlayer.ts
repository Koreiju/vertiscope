import { isMuted } from "./projsound";
/**
 * Activation splatting (PLUGIN_GOAL 265, docs/ATLAS_SPLATTING.md step 2).
 *
 * Each atlas cell is drawn as a soft Gaussian splat: centred on its members' mean
 * position, sized by their spread, coloured by decoding its mean-activation latent.
 * Overlapping splats blend into one continuous field -- no cards, no tile edges
 * (264). Zoom picks the cell level by camera distance, so a pixel averages a wide
 * neighbourhood when far and a narrow one when near: Carter's per-cell mean, made
 * continuous.
 *
 * Drop-in for the card layer: show(data, radius), setVisible, pointAt, stats.
 */
import * as THREE from "three";
import { selectLodLevel } from "./atlaslayer";

export interface Splat { mean: number[]; cov: number[]; n: number; latent: number[] | null }
export interface SplatCell { id: string; cid: string; text?: string; preview?: string; count: number;
  modality: string; resolution: number; xyz: number[]; splat: (Splat & { spread?: number | null }) | null; mix?: Record<string, number> }

/** Latent -> colour: the first three latent axes as OKLab (L from axis 0, a/b from 1/2),
 *  so close activations get close colours. Planted `plantShuffle` (the null arm of the
 *  continuity check) gives each cell the colour of a random other cell. */
export function latentColour(z: number[] | null | undefined, out = new THREE.Color()): THREE.Color {
  if (!z || z.length < 3) return out.setRGB(0.5, 0.5, 0.55);
  const sq = (v: number) => Math.tanh(v / 2);
  const L = 0.62 + 0.22 * sq(z[0]), a = 0.16 * sq(z[1]), b = 0.16 * sq(z[2]);
  // OKLab -> linear sRGB (Ottosson)
  const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = L - 0.0894841775 * a - 1.2914855480 * b;
  const l = l_ ** 3, m = m_ ** 3, s = s_ ** 3;
  const r = 4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s;
  const g = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s;
  const bb = -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s;
  const c = (v: number) => Math.min(1, Math.max(0, v));
  return out.setRGB(c(r), c(g), c(bb), THREE.LinearSRGBColorSpace);
}

/** A splat's radius in the unit frame: two standard deviations of its spread. */
export function splatRadius(sp: Splat | null, pitch: number): number {
  if (!sp || !sp.cov || sp.cov.length < 6) return pitch * 0.5;
  const tr = (sp.cov[0] + sp.cov[3] + sp.cov[5]) / 3;
  // At least about a cell, so neighbouring splats overlap and blend into one field.
  return Math.max(pitch * 0.9, 2 * Math.sqrt(Math.max(tr, 0)));
}

/** 266: a splat's size follows its activation spread -- a cell of many different
 *  activations is a wide distribution, one of near-copies a tight one -- relative to the
 *  level's median, clamped 0.6x..1.8x. No spread (or no median): 1. */
export function spreadScale(spread: number | null | undefined, median: number): number {
  const s = Number(spread);
  if (!(median > 0) || !Number.isFinite(s) || (globalThis as any).__domvecPlantNoSpread) return 1;
  return Math.min(1.8, Math.max(0.6, 0.6 + 0.4 * s / median));
}

/** Radius field (265 step 3): normalised entropy of the cell's modality mix, 0 for a
 *  one-modality cell, 1 for an even four-way mix. Where modalities meet, the splat grows.
 *  shortcut: modality mix stands in for cross-modal MNN agreement; swap when the server serves MNN. */
export function modalAgreement(mix: Record<string, number> | null | undefined): number {
  const v = Object.values(mix || {}).filter((x) => x > 0);
  if (v.length < 2) return 0;
  const s = v.reduce((a, b) => a + b, 0);
  return -v.reduce((h, x) => h + (x / s) * Math.log(x / s), 0) / Math.log(4);
}

/** Map-style labels (265 step 4): the most populous cells at a level are named, more
 *  names as the zoom gets finer (resolution 8 -> 6 names, 32 -> 24), each sized to its splat. */
export function labelPicks(cells: SplatCell[], resolution: number): number[] {
  const k = Math.max(4, Math.round(resolution * 0.75));
  return cells.map((c, i) => [c.count || 1, i]).filter(([, i]) => (cells[i].text || "").trim() || ((cells[i] as any).lens || []).length)
    .sort((a, b) => b[0] - a[0]).slice(0, k).map(([, i]) => i);
}
function labelGroup(cells: SplatCell[], centres: THREE.Vector3[], radii: number[], resolution: number): THREE.Group {
  const g = new THREE.Group(); g.visible = false; g.name = "domvec-atlas-labels";
  for (const i of labelPicks(cells, resolution)) {
    // 2026-12-13: OFF. The lens of a cell MEAN collapses to generic tokens (user screenshot: "demonst fucki",
    // "desperately fucking der"); back on only when a contrastive lens beats exemplar text on a reading test.
    const lens = (window as any).__domvecLensLabels ? ((cells[i] as any).lens || []) : [];
    const word = (lens.length ? lens.join(" ") : (cells[i].text || "").trim().split(/\s+/).slice(0, 3).join(" ")).slice(0, 28);
    if (lens.length) g.userData.lensUsed = (g.userData.lensUsed || 0) + 1;
    g.userData.words = [...(g.userData.words || []), word];
    const cv = document.createElement("canvas"); cv.width = 256; cv.height = 64;
    const x = cv.getContext("2d"); if (!x) continue;
    x.font = "600 30px sans-serif"; x.textAlign = "center"; x.textBaseline = "middle";
    x.lineWidth = 6; x.strokeStyle = "rgba(0,0,0,0.75)"; x.strokeText(word, 128, 32);
    x.fillStyle = "#fff"; x.fillText(word, 128, 32);
    const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(cv), transparent: true, depthTest: false }));
    sp.position.copy(centres[i]); sp.scale.set(radii[i] * 1.6, radii[i] * 0.4, 1); sp.renderOrder = 10;
    g.add(sp);
  }
  return g;
}

/** Latent axis 0 -> a pentatonic pitch over two octaves from 220 Hz; no latent -> 220. */
export function toneHz(z: number[] | null | undefined): number {
  const steps = [0, 2, 4, 7, 9];
  const k = Math.round((Math.tanh((z?.[0] || 0) / 2) + 1) / 2 * 9);
  return 220 * Math.pow(2, (12 * Math.floor(k / 5) + steps[k % 5]) / 12);
}

const VERT = `
  attribute vec3 iColor; attribute float iScale; attribute vec3 iPos;
  varying vec3 vColor; varying vec2 vUv;
  void main() {
    vColor = iColor; vUv = uv * 2.0 - 1.0;
    vec4 mv = modelViewMatrix * vec4(iPos, 1.0);
    mv.xy += position.xy * iScale;        // camera-facing: the splat is a Gaussian, not a card
    gl_Position = projectionMatrix * mv;
  }`;
const FRAG = `
  varying vec3 vColor; varying vec2 vUv;
  void main() {
    float r2 = dot(vUv, vUv);
    if (r2 > 1.0) discard;
    float w = exp(-4.0 * r2);             // Gaussian falloff to the 2-sigma edge
    gl_FragColor = vec4(vColor, w * 0.85);
  }`;

interface Level { resolution: number; cells: SplatCell[]; mesh: THREE.InstancedMesh | null; centres: THREE.Vector3[]; radii: number[]; labels?: THREE.Group }

export class SplatLayer {
  group = new THREE.Group();
  plantShuffle = false;
  /** ATLAS_SYNESTHESIA S2: what one cell IS to each sense, from the app's own mappings (for checks). */
  senses(c: SplatCell): { rgb: number[]; hz: number; latent: number[] } {
    const z = (c.splat?.latent as number[]) || [];
    const col = latentColour(z);
    return { rgb: [col.r, col.g, col.b], hz: toneHz(z), latent: z };
  }
  stats = { levels: 0, activeResolution: 0, cells: 0, visibleCells: 0, splats: 0, byModality: {} as Record<string, number>, imagesLoaded: 0, imagesFailed: 0, error: "", nnColourDelta: 0, trails: 0, labels: 0, tones: 0, lastHz: 0, mixedRadiusRatio: 0, spreadRadiusRatio: 0, lensLabels: 0 };
  cells: SplatCell[] = [];
  radius = 1;
  private levels: Level[] = [];
  private active = 0;
  private lodSentinel: THREE.Object3D;

  constructor(private scene: THREE.Scene, _opts: any = {}) {
    this.group.name = "domvec-atlas";
    this.group.visible = false;
    scene.add(this.group);
    this.lodSentinel = new THREE.Object3D();
    this.group.add(this.lodSentinel);
  }

  show(data: any, radius: number): void {
    this.clear();
    this.radius = radius;
    const lv = (data?.levels || []) as { resolution: number; cells: SplatCell[] }[];
    this.stats.error = String(data?.error || "");
    const geo = new THREE.PlaneGeometry(2, 2);
    for (const l of lv) {
      const cells = (l.cells || []).filter((c) => c);
      if (!cells.length) continue;
      const pitch = 2 / Math.max(1, l.resolution);
      const mat = new THREE.ShaderMaterial({ vertexShader: VERT, fragmentShader: FRAG, transparent: true,
        depthWrite: false, side: THREE.DoubleSide });
      const mesh = new THREE.InstancedMesh(geo, mat, cells.length);
      mesh.frustumCulled = false;
      const pos = new Float32Array(cells.length * 3), col = new Float32Array(cells.length * 3), sc = new Float32Array(cells.length);
      const centres: THREE.Vector3[] = [], radii: number[] = [];
      const order = this.plantShuffle ? cells.map((_, i) => i).sort(() => Math.random() - 0.5) : cells.map((_, i) => i);
      const tmp = new THREE.Color();
      const sps = cells.map((c) => Number(c.splat?.spread)).filter((x) => x > 0).sort((a, b) => a - b);
      const medSpread = sps.length ? sps[sps.length >> 1] : 0;
      cells.forEach((c, i) => {
        const m = c.splat?.mean || c.xyz || [0, 0, 0];
        const p = new THREE.Vector3(m[0] * radius, m[1] * radius, m[2] * radius);
        centres.push(p);
        pos.set([p.x, p.y, p.z], i * 3);
        latentColour(cells[order[i]].splat?.latent, tmp);
        col.set([tmp.r, tmp.g, tmp.b], i * 3);
        const agree = (window as any).__domvecPlantFlatRadius ? 0 : modalAgreement(c.mix);
        const wide = spreadScale(c.splat?.spread, medSpread);
        const r = splatRadius(c.splat, pitch) * radius * (0.75 + 0.75 * agree) * wide;
        radii.push(r); sc[i] = r;
        mesh.setMatrixAt(i, new THREE.Matrix4());
      });
      const g2 = geo.clone();
      g2.setAttribute("iPos", new THREE.InstancedBufferAttribute(pos, 3));
      g2.setAttribute("iColor", new THREE.InstancedBufferAttribute(col, 3));
      g2.setAttribute("iScale", new THREE.InstancedBufferAttribute(sc, 1));
      mesh.geometry = g2;
      mesh.visible = false;
      this.group.add(mesh);
      const labels = labelGroup(cells, centres, radii, l.resolution);
      this.stats.lensLabels = labels.userData.lensUsed || 0;
      this.group.add(labels);
      this.levels.push({ resolution: l.resolution, cells, mesh, centres, radii, labels });
      // Continuity (265): the mean colour difference between each splat and its nearest
      // neighbour in space, on the finest level. A field is continuous when this is well
      // below the same splats with colours shuffled (the planted null arm).
      if (l === lv[lv.length - 1]) {
        // Step 3 check: mean drawn radius of mixed cells over pure ones, against each
        // cell's own spread (so the field, not the covariance, is what is measured).
        const base = cells.map((c) => splatRadius(c.splat, pitch) * radius * spreadScale(c.splat?.spread, medSpread));
        const mixed = cells.filter((c) => modalAgreement(c.mix) > 0.2);
        const rel = (pick: (a: number) => boolean) => {
          const v = radii.map((r, i) => [r / base[i], modalAgreement(cells[i].mix)]).filter(([, a]) => pick(a)).map(([x]) => x);
          return v.length ? v.reduce((a, b) => a + b, 0) / v.length : 0;
        };
        const pure = rel((a) => a === 0);
        this.stats.mixedRadiusRatio = pure && mixed.length ? rel((a) => a > 0.2) / pure : 0;
        // 266 check: drawn radius over the spread-free radius, top spread quartile over bottom.
        const byS = cells.map((c, i) => [Number(c.splat?.spread), radii[i] / (splatRadius(c.splat, pitch) * radius * (0.75 + 0.75 * modalAgreement(c.mix)) || 1)]).filter(([s]) => Number.isFinite(s)).sort((a, b) => a[0] - b[0]);
        const q = byS.length >> 2, avg = (v: number[][]) => v.reduce((a, b) => a + b[1], 0) / v.length;
        this.stats.spreadRadiusRatio = q ? avg(byS.slice(-q)) / avg(byS.slice(0, q)) : 0;
        let sum = 0, n = 0;
        for (let i = 0; i < centres.length; i++) {
          let bj = -1, bd = Infinity;
          for (let j = 0; j < centres.length; j++) if (j !== i) { const d = centres[i].distanceToSquared(centres[j]); if (d < bd) { bd = d; bj = j; } }
          if (bj < 0) continue;
          sum += Math.hypot(col[i * 3] - col[bj * 3], col[i * 3 + 1] - col[bj * 3 + 1], col[i * 3 + 2] - col[bj * 3 + 2]); n++;
        }
        this.stats.nnColourDelta = n ? sum / n : 0;
      }
    }
    this.levels.sort((a, b) => a.resolution - b.resolution);
    this.stats.levels = this.levels.length;
    this.stats.cells = this.levels.reduce((s, l) => s + l.cells.length, 0);
    const by: Record<string, number> = {};
    for (const l of this.levels) for (const c of l.cells) by[c.modality] = (by[c.modality] || 0) + 1;
    this.stats.byModality = by;
    this.setLevel(0);
  }

  private setLevel(i: number): void {
    this.active = Math.max(0, Math.min(this.levels.length - 1, i));
    this.levels.forEach((l, k) => { if (l.mesh) l.mesh.visible = k === this.active; if (l.labels) l.labels.visible = k === this.active; });
    this.stats.labels = this.levels[this.active]?.labels?.children.length || 0;
    const cur = this.levels[this.active];
    this.cells = cur ? cur.cells : [];
    this.stats.activeResolution = cur ? cur.resolution : 0;
    this.stats.visibleCells = this.stats.splats = cur ? cur.cells.length : 0;
  }

  updateLod(camera: THREE.Camera): number {
    if (this.levels.length <= 1) return this.active;
    const d = camera.getWorldPosition(new THREE.Vector3()).length() / Math.max(this.radius, 1e-6);
    const next = selectLodLevel(d, this.levels.length, this.active, 0.08);
    if (next !== this.active) this.setLevel(next);
    return this.active;
  }

  /** The splat under the pointer: the nearest centre whose screen disc contains it. */
  pointAt(clientX: number, clientY: number, camera: THREE.Camera, el: HTMLElement): SplatCell | null {
    if (!this.group.visible || !this.levels.length) return null;
    this.updateLod(camera);
    const cur = this.levels[this.active];
    const r = el.getBoundingClientRect();
    let best: SplatCell | null = null, bestD = Infinity;
    const v = new THREE.Vector3(), e = new THREE.Vector3();
    cur.centres.forEach((c, i) => {
      v.copy(c).project(camera);
      if (v.z > 1) return;
      const sx = r.left + (v.x + 1) / 2 * r.width, sy = r.top + (1 - v.y) / 2 * r.height;
      e.copy(c).add(new THREE.Vector3(cur.radii[i] * 0.5, 0, 0)).project(camera);
      const rad = Math.abs((e.x - v.x) / 2 * r.width);
      const d = Math.hypot(clientX - sx, clientY - sy);
      if (d <= rad && d < bestD) { bestD = d; best = cur.cells[i]; }
    });
    return best;
  }

  setVisible(on: boolean): void { this.group.visible = on; }

  /** Readout trails (265 step 6): each cell run as a line from its code to its readout,
   *  in the cells' frame (server positions / extent * radius). */
  private trails: THREE.LineSegments | null = null;
  showTrails(paths: { steps: string[]; pos?: Record<string, number[]> }[], extent: number): void {
    if (this.trails) { this.group.remove(this.trails); this.trails.geometry.dispose(); (this.trails.material as THREE.Material).dispose(); this.trails = null; }
    const k = this.radius / (extent || 1), pts: number[] = [];
    for (const p of paths) {
      const at = (p.steps || []).map((s) => p.pos?.[s]).filter((v): v is number[] => !!v && v.length >= 3);
      for (let i = 1; i < at.length; i++) pts.push(...at[i - 1].map((v) => v * k), ...at[i].map((v) => v * k));
    }
    this.stats.trails = pts.length / 6;
    if (!pts.length) return;
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(pts, 3));
    this.trails = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.7 }));
    this.trails.name = "domvec-atlas-trails";
    this.group.add(this.trails);
  }

  /** Sound (265 step 5), the uniform channel: a short tone under the pointer, pitch
   *  from the cell's first latent axis (close activations sound close), timbre by modality. */
  private audio: AudioContext | null = null;
  sound(c: SplatCell): void {
    const hz = toneHz(c.splat?.latent);
    this.stats.tones++; this.stats.lastHz = hz;
    if (isMuted()) return;
    try {
      const ac = this.audio || (this.audio = new AudioContext());
      const o = ac.createOscillator(), g = ac.createGain(), t = ac.currentTime;
      o.type = ({ vision: "triangle", code: "square", audio: "sawtooth" } as Record<string, OscillatorType>)[c.modality] || "sine";
      o.frequency.value = hz;
      g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.04, t + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.2);
      o.connect(g).connect(ac.destination); o.start(t); o.stop(t + 0.22);
    } catch { /* no audio device: the stats still record the tone */ }
  }

  clear(): void {
    for (const l of this.levels) {
      if (l.mesh) { this.group.remove(l.mesh); l.mesh.geometry.dispose(); (l.mesh.material as THREE.Material).dispose(); }
      if (l.labels) { this.group.remove(l.labels); l.labels.traverse((o: any) => { o.material?.map?.dispose(); o.material?.dispose(); }); }
    }
    this.levels = []; this.cells = [];
  }

  dispose(): void { this.clear(); this.scene.remove(this.group); }
}
