import * as THREE from "three";
import { requestUrl } from "obsidian";

/**
 * 282: Carter et al. 2019 reproduced in 3D on our quantized model (activation-atlas
 * `atlas/carter3d.py`). Each occupied voxel is drawn as a SHARP camera-facing tile -- its
 * dataset-example mosaic -- at the voxel centre, faded by density as Carter's are. No blur:
 * Carter's precision is the tiles, and a Gaussian over them is what lost it.
 * Planted `__domvecPlantBlurTiles`: tiles drawn with mipmapped linear filtering at half size.
 */
type Cell = { ijk: number[]; centre: number[]; count: number; density: number; tile: string };
type Level = { resolution: number; cells: Cell[] };

export class TileAtlas {
  group = new THREE.Group();
  levels: { resolution: number; group: THREE.Group }[] = [];
  active = -1;
  stats = { levels: 0, tiles: 0, loaded: 0, failed: 0, activeResolution: 0, visibleTiles: 0, played: 0, lastSound: "", error: "" };

  constructor(scene: THREE.Scene, private base = "http://127.0.0.1:8890/atlas/carter3d") {
    this.group.name = "domvec-atlas";  // drawn with the atlas, never hidden under it
    this.group.visible = false;
    scene.add(this.group);
  }

  async load(radius: number): Promise<boolean> {
    try {
      const man = (await requestUrl({ url: `${this.base}/manifest.json` })).json;
      const ext: number[] = man.extent;  // [lo xyz, hi xyz]
      const mid = [0, 1, 2].map((k) => (ext[k] + ext[k + 3]) / 2);
      const half = Math.max(...[0, 1, 2].map((k) => (ext[k + 3] - ext[k]) / 2)) || 1;
      for (const L of man.levels as Level[]) {
        const g = new THREE.Group(); g.visible = false;
        const edge = (2 * radius) / L.resolution;  // one voxel, edge to edge like Carter's grid
        for (const c of L.cells) {
          const mat = new THREE.SpriteMaterial({ transparent: true, opacity: 0.35 + 0.65 * Math.sqrt(c.density), depthWrite: false });
          const sp = new THREE.Sprite(mat);
          sp.visible = false;  // shown when its picture lands
          sp.position.set(...(c.centre.map((v, k) => ((v - mid[k]) / half) * radius) as [number, number, number]));
          const blur = (window as any).__domvecPlantBlurTiles;
          sp.scale.set(edge * (blur ? 0.5 : 1), edge * (blur ? 0.5 : 1), 1);
          (sp as any).userData = { tile: c.tile, count: c.count, sound: (c as any).sound || null, text: (c as any).text || "", url: (c as any).url || "" };
          g.add(sp);
          void this.texture(c.tile, sp, !!blur);
        }
        this.group.add(g);
        this.levels.push({ resolution: L.resolution, group: g });
        this.stats.tiles += L.cells.length;
      }
      this.stats.levels = this.levels.length;
      return this.levels.length > 0;
    } catch (e) {
      this.stats.error = String(e).slice(0, 160);
      return false;
    }
  }

  /** The tile under the pointer, in the active level. */
  private ray = new THREE.Raycaster();
  pick(x: number, y: number, camera: THREE.Camera, el: HTMLElement): any | null {
    const L = this.levels[this.active]; if (!L) return null;
    const r = el.getBoundingClientRect();
    this.ray.setFromCamera(new THREE.Vector2(((x - r.left) / r.width) * 2 - 1, -((y - r.top) / r.height) * 2 + 1), camera);
    const hit = this.ray.intersectObjects(L.group.children.filter((o) => o.visible), false)[0];
    return hit ? hit.object.userData : null;
  }

  /** 284: a cell sounds as the real audio nearest its activation, not a synthesized tone.
   *  Planted `__domvecPlantToneOnly`: native audio ignored (stats.played stays 0). */
  private playing: HTMLAudioElement | null = null;
  play(cell: any): boolean {
    if (!cell?.sound || (window as any).__domvecPlantToneOnly) return false;
    this.playing?.pause();
    this.playing = new Audio(`${this.base}/${cell.sound}`); this.playing.volume = 0.5;
    void this.playing.play().catch(() => {});
    this.stats.played++; this.stats.lastSound = cell.sound;
    return true;
  }

  /** At most 8 tile requests in flight: 2,634 at once failed 1,284 (white squares, user screenshot). */
  private inFlight = 0;
  private waiting: (() => void)[] = [];
  private async slot<T>(f: () => Promise<T>): Promise<T> {
    if (this.inFlight >= 8) await new Promise<void>((r) => this.waiting.push(r));
    this.inFlight++;
    try { return await f(); } finally { this.inFlight--; this.waiting.shift()?.(); }
  }

  private async texture(path: string, sp: THREE.Sprite, blur: boolean): Promise<void> {
    const mat = sp.material as THREE.SpriteMaterial;
    try {
      const get = () => this.slot(() => requestUrl({ url: `${this.base}/${path}` }));
      const buf = (await get().catch(() => get())).arrayBuffer;
      // three ignores flipY for an ImageBitmap: flip at decode, or every tile draws upside down (user screenshot)
      const bmp = await createImageBitmap(new Blob([buf], { type: "image/png" }), { imageOrientation: (window as any).__domvecPlantFlippedTiles ? "none" : "flipY" });
      const tex = new THREE.Texture(bmp as any);
      tex.colorSpace = THREE.SRGBColorSpace;
      // Sharp: nearest when magnified, no mipmap smear -- the tile is evidence, not a glow.
      tex.magFilter = blur ? THREE.LinearFilter : THREE.NearestFilter;
      tex.minFilter = blur ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter;
      tex.generateMipmaps = blur;
      tex.needsUpdate = true;
      mat.map = tex; mat.needsUpdate = true;
      sp.visible = true;
      this.stats.loaded++;
    } catch { this.stats.failed++; }
  }

  setVisible(on: boolean): void { this.group.visible = on; }

  /** Carter's zoom: coarse grid far away, finer as the camera comes in. */
  updateLod(camera: THREE.Camera, radius: number): void {
    if (!this.levels.length) return;
    const d = camera.position.length() / radius;
    const want = d > 3 ? 0 : d > 1.6 ? Math.min(1, this.levels.length - 1) : this.levels.length - 1;
    if (want === this.active) return;
    this.levels.forEach((l, i) => (l.group.visible = i === want));
    this.active = want;
    this.stats.activeResolution = this.levels[want].resolution;
    this.stats.visibleTiles = this.levels[want].group.children.length;
  }
}
