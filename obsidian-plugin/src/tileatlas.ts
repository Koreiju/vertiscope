import * as THREE from "three";
import { requestUrl } from "obsidian";
import { CSS3DRenderer, CSS3DSprite } from "three/examples/jsm/renderers/CSS3DRenderer.js";

/**
 * 282: Carter et al. 2019 reproduced in 3D on our quantized model (activation-atlas
 * `atlas/carter3d.py`). Each occupied voxel is drawn as a SHARP camera-facing tile -- its
 * dataset-example mosaic -- at the voxel centre, faded by density as Carter's are. No blur:
 * Carter's precision is the tiles, and a Gaussian over them is what lost it.
 * Planted `__domvecPlantBlurTiles`: tiles drawn with mipmapped linear filtering at half size.
 */
type Cell = { ijk: number[]; centre: number[]; count: number; density: number; tile: string; modality?: string; text?: string; sound?: string; url?: string };
type Level = { resolution: number; cells: Cell[] };

const WORD_PX = 200;  // CSS width of one word block; scaled to one voxel in the scene
const MIN_FONT = 9;  // px: the smallest a word is ever drawn on screen
const MAX_WORDS = 160;  // words drawn at once, nearest the camera first

const COORDS = 256;  // a sample's own coordinates (activation-atlas stream.COORDS)
/** 305: [coordinates read, how many sd above the mean a word must stand to belong]; a picture's bar stays 2, since 3 made it no
 *  likelier to be of the contact's site (0.22 against 0.20) and left 4 words in 10 without one. On the drawn field these keep
 *  130, 75, then 64 samples, 0.21, 0.27, 0.29 of them from the contact's own page (0.07 at random): atlas/coords.py score. */
const READINGS = [[16, 2], [64, 2.5], [256, 3]];
export class TileAtlas {
  group = new THREE.Group();
  levels: { resolution: number; group: THREE.Group; words: THREE.Group }[] = [];
  /** 285 e: words are drawn as the ACTUAL text (DOM type placed in 3D), never as a picture of
   *  a card -- the cards read as a third kind of image. Pictures that contain lettering stay
   *  pictures. Planted `__domvecPlantTextCards`: words drawn as rendered card images again. */
  words = new THREE.Scene();
  private css: CSS3DRenderer | null = null;
  private wordPose = "";
  active = -1;
  stats = { levels: 0, tiles: 0, loaded: 0, failed: 0, activeResolution: 0, visibleTiles: 0, textCells: 0, wordRenders: 0, wordsShown: 0, played: 0, lastSound: "", error: "" };

  constructor(scene: THREE.Scene, public base = "http://127.0.0.1:8891/atlas/carter3d") {
    this.group.name = "domvec-atlas";  // drawn with the atlas, never hidden under it
    this.group.visible = false;
    scene.add(this.group);
    this.chunkGroup.name = "domvec-atlas-chunks"; this.group.add(this.chunkGroup);
  }

  /** 297 foreground: chunk diffs go to the graph, which owns the chunk nodes; their previews are drawn here. */
  onChunk: ((d: any) => void) | null = null;
  chunkGroup = new THREE.Group();
  private previews = new Map<string, { sp: THREE.Sprite; tokens: string[]; imgs: { png: string; match: number }[] }>();
  /** Atlas coordinates (the build's 3D layout) -> world, the same map the cells use. */
  toWorld(y: number[]): [number, number, number] {
    const { mid, half, radius } = this.frame, fit = this.fit;
    const k0 = ((window as any).__domvecAtlasSpread ?? 1.6) * radius;  // sizes are set from radius elsewhere, never from this
    if (fit && !(window as any).__domvecPlantFullExtent) return [0, 1, 2].map((k) => ((y[k] - fit.mid[k]) / fit.half[k]) * k0) as [number, number, number];
    return [0, 1, 2].map((k) => ((y[k] - mid[k]) / half) * k0) as [number, number, number];
  }
  /** One sprite per chunk: its matched image crop (when it has one) above its most-unique activated tokens. */
  setChunkPreview(cid: string, tokens?: string[], png?: string, match = 0): void {
    const old = this.previews.get(cid);
    const t = tokens ?? old?.tokens ?? [];
    // a chunk may hold several images: the most-activated region of each, best-matched first, up to 4
    const imgs = [...(old?.imgs || [])];
    if (png && !imgs.some((x) => x.png === png)) { imgs.push({ png, match }); imgs.sort((a, b) => b.match - a.match); imgs.length = Math.min(imgs.length, 4); }
    const load = (b: string) => new Promise<HTMLImageElement | null>((res) => { const im = new Image(); im.onload = () => res(im); im.onerror = () => res(null); im.src = `data:image/png;base64,${b}`; });
    void Promise.all(imgs.map((x) => load(x.png))).then((ims) => {
      const got = ims.filter((x): x is HTMLImageElement => !!x);
      const W = 128, cw = got.length ? Math.floor(W / got.length) : 0, ih = got.length ? cw : 0, lines = Math.max(1, Math.ceil(t.length / 3));
      if (!got.length) return;  // text-only chunk: label alone
      const H = ih, cv = document.createElement("canvas"); cv.width = W; cv.height = H;
      const g = cv.getContext("2d")!;
      // 297: true samples are boundary conditions -- pinned, drawn at full sharpness ("mountains above the
      // clouds"). Planted `__domvecPlantBlurSamples`: the sample itself diffused, as the field is.
      if ((window as any).__domvecPlantBlurSamples) g.filter = "blur(6px)";
      got.forEach((im, k) => g.drawImage(im, k * cw, 0, cw, ih));
      g.filter = "none";
      const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace;
      // runoff: the same sample, diffused outward into the field under it (wide, soft, faint)
      const rc = document.createElement("canvas"); rc.width = 32; rc.height = Math.max(1, Math.round(32 * H / W)); const rg = rc.getContext("2d")!;  // blurred: 64 px holds all it shows
      rg.filter = "blur(3px)"; rg.drawImage(cv, rc.width * 0.15, rc.height * 0.15, rc.width * 0.7, rc.height * 0.7);
      // runoff fades out radially to nothing: unmasked, the blurred canvas showed as a pale square (user 2026-12-19)
      if (!(window as any).__domvecPlantSquareHalo) {
        rg.filter = "none"; rg.globalCompositeOperation = "destination-in";
        const gr = rg.createRadialGradient(rc.width / 2, rc.height / 2, 0, rc.width / 2, rc.height / 2, Math.min(rc.width, rc.height) / 2);
        gr.addColorStop(0, "rgba(0,0,0,1)"); gr.addColorStop(1, "rgba(0,0,0,0)"); rg.fillStyle = gr; rg.fillRect(0, 0, rc.width, rc.height);
        rg.globalCompositeOperation = "source-over";
      }
      const rtex = new THREE.CanvasTexture(rc); rtex.colorSpace = THREE.SRGBColorSpace;
      let halo = (this.previews.get(cid) as any)?.halo as THREE.Sprite | undefined;
      if (!halo) { halo = new THREE.Sprite(new THREE.SpriteMaterial({ transparent: true, depthWrite: false, opacity: 0.55 })); halo.renderOrder = -1; this.chunkGroup.add(halo); }
      else (halo.material as THREE.SpriteMaterial).map?.dispose();
      (halo.material as THREE.SpriteMaterial).map = rtex; halo.material.needsUpdate = true;
      const srcs = got;
      let sp = this.previews.get(cid)?.sp;
      if (!sp) { sp = new THREE.Sprite(new THREE.SpriteMaterial({ transparent: true, depthWrite: false })); (sp as any).userData = { chunk: cid }; this.chunkGroup.add(sp); }
      else (sp.material as THREE.SpriteMaterial).map?.dispose();
      (sp.material as THREE.SpriteMaterial).map = tex; sp.material.needsUpdate = true;
      const w = (2 * this.frame.radius) / 16; sp.scale.set(w, (w * H) / W, 1); halo.scale.set(w * 3, (w * H * 3) / W, 1);
      this.previews.set(cid, Object.assign(this.previews.get(cid) || {}, { sp, halo, cv, srcs, tokens: t, imgs, label: TileAtlas.label(t) }) as any);
    });
    if (!old) this.previews.set(cid, { sp: undefined as any, tokens: t, imgs, label: TileAtlas.label(t) } as any);
    else (old as any).label = TileAtlas.label(t);
  }
  /** Each frame: previews sit just above their node, wherever the node is drawn. */
  /** Function and filler words: a field label must name something (STATUS_21_r1's _NO list, abridged). */
  static COMMON = new Set("about after also around because been before being between both could does each even first from have here into just know like made make many more most much must never often only other over same should since some still such take than that their them then there these they thing think this those though through under until very want were what when where which while will with within without would your years always another become called come every find found further given going great help however keep known least less little look might need next once part place point rather really right seem since small sure take tell then thought together took toward turn used using various went whether whole work young".split(" "));
  static JUNK = new Set("wikimedia wikipedia wikidata mediawiki duckduckgo youtube google title page edit http https html www com org net jump contents toggle category retrieved public domain commons file create account".split(" "));
  /** Up to four real words: letters only, no site chrome. */
  static label(t: string[]): string {
    return t.filter((x) => /^[A-Za-z][A-Za-z'-]{2,}$/.test(x) && !TileAtlas.JUNK.has(x.toLowerCase())).slice(0, 4).join(" · ");
  }
  placePreview(cid: string, p: THREE.Vector3): void {
    const e = this.previews.get(cid) as any; if (!e) return;
    if (!e.at || e.at.distanceToSquared(p) > 0.01) { (e.at ||= new THREE.Vector3()).copy(p); this.cullKey = ""; }  // a moved chunk re-lays its label
    if (!e.sp) return;
    e.sp.position.set(p.x, p.y, p.z);  // centred on its node; the label hangs under its bottom edge
    if (e.halo) { e.halo.position.copy(e.sp.position); e.halo.visible = e.sp.visible; }
  }
  chunkPreviews(): number { return this.previews.size; }
  /** Drop the previews of chunks no longer in the graph (a level switch left ~800 orphans piled
   *  over the field). Returns the dropped ids, so the caller can ask for them again if they return. */
  keepPreviews(keep: Set<string>): string[] {
    const gone: string[] = [];
    for (const [cid, e] of this.previews) {
      if (keep.has(cid)) continue;
      for (const s of [e.sp, (e as any).halo] as (THREE.Sprite | undefined)[]) if (s) { this.chunkGroup.remove(s); (s.material as THREE.SpriteMaterial).map?.dispose(); s.material.dispose(); }
      this.previews.delete(cid); gone.push(cid);
    }
    if (gone.length) this.cullKey = "";
    return gone;
  }
  /** Are the true samples unblurred? Laplacian energy of each drawn preview over that of its own source
   *  image drawn at the same size: ~1 sharp, well under 1 blurred. */
  sampleSharpness(): { n: number; min: number; median: number } {
    const lap = (c: HTMLCanvasElement) => {
      const { width: W, height: H } = c, d = c.getContext("2d")!.getImageData(0, 0, W, H).data; let e = 0, n = 0;
      for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
        const i = (y * W + x) * 4, v = (j: number) => d[j] + d[j + 1] + d[j + 2];
        const l = 4 * v(i) - v(i - 4) - v(i + 4) - v(i - 4 * W) - v(i + 4 * W); e += l * l; n++;
      }
      return e / Math.max(1, n);
    };
    const r: number[] = [];
    for (const e of this.previews.values() as any) {
      if (!e.cv || !e.srcs?.length) continue;
      const ref = document.createElement("canvas"); ref.width = e.cv.width; ref.height = e.cv.height;
      const g = ref.getContext("2d")!, cw = Math.floor(ref.width / e.srcs.length);
      e.srcs.forEach((im: HTMLImageElement, k: number) => g.drawImage(im, k * cw, 0, cw, ref.height));
      r.push(lap(e.cv) / Math.max(1e-6, lap(ref)));
    }
    r.sort((a, b) => a - b);
    return { n: r.length, min: +(r[0] ?? 0).toFixed(3), median: +(r[r.length >> 1] ?? 0).toFixed(3) };
  }

  /** 297 b background: the model's most-activated FEATURES (image regions, words), each a soft-edged splat
   *  at its own continuous activation coordinate -- no voxel grid, no colour wash. Texture pages hold the
   *  crops, so every page is one draw call. Planted `__domvecPlantVoxelTiles`: the voxel picture tiles. */
  field: THREE.Group | null = null;
  fieldStats = { features: 0, pages: 0, diffs: 0, moved: 0 };
  private featPts: { pts: THREE.Points; idx: number[] }[] = [];
  private featAt = new Map<number, [number, number]>();  // feature -> (page object, vertex)
  async loadFeatures(): Promise<boolean> {
    if ((window as any).__domvecPlantVoxelTiles) return false;
    try {
      const f = (await requestUrl({ url: `${this.base}/features/features.json` })).json;
      const grid = Math.floor(f.page / f.slot), unit = f.slot / f.page,  // 85 tiles a row, each 48/4096 wide: a fractional grid drifted every lookup into the next tile
        grp = new THREE.Group(); grp.name = "domvec-atlas-features";
      const size = (2 * this.frame.radius) / 20;  // a feature's world width: fine, many to a view
      // The field fills the frame on every axis: per-axis 2-98 percentile of the features themselves. The manifest's
      // min/max with one shared half let a few outliers set the scale -- 90% of features sat in a third of x, a strip.
      // Planted `__domvecPlantFullExtent` restores that frame.
      this.fit = (() => { const ys = f.features.map((x: any) => x.y), q = (k: number, t: number) => { const a = ys.map((y: number[]) => y[k]).sort((u: number, v: number) => u - v); return a[Math.floor(t * (a.length - 1))]; };
        const lo = [0, 1, 2].map((k) => q(k, 0.02)), hi = [0, 1, 2].map((k) => q(k, 0.98));
        return { mid: lo.map((l, k) => (l + hi[k]) / 2), half: lo.map((l, k) => Math.max(1e-6, (hi[k] - l) / 2)) }; })();
      this.featPts = []; this.featAt.clear();  // a reload replaces the field: stale point sets were walked by every cull and fade (4 loads = 32,632 points for 8,158 features)
      // nearest other image feature, in world units (brute force; shortcut: grid it past ~5k image features)
      const gap = new Map<number, number>(); {
        const vi: number[] = [], P: number[][] = [];
        f.features.forEach((x: any, k: number) => { if (x.k === "v") { vi.push(k); P.push(this.toWorld(x.y)); } });
        // the KTH nearest (k = 6), not the first: images crowd in 3D (nearest ~3 units) but leave wide gaps on screen; the 6th
        // neighbour's distance is the local spacing a crop must span for its neighbourhood to meet
        const K = 6;
        for (let a = 0; a < vi.length; a++) { const best = new Float64Array(K).fill(Infinity), pa = P[a];
          for (let b = 0; b < vi.length; b++) { if (a === b) continue; const pb = P[b], d = (pa[0] - pb[0]) ** 2 + (pa[1] - pb[1]) ** 2 + (pa[2] - pb[2]) ** 2;
            if (d < best[K - 1]) { let i = K - 1; while (i > 0 && best[i - 1] > d) { best[i] = best[i - 1]; i--; } best[i] = d; } }
          const kth = isFinite(best[K - 1]) ? best[K - 1] : best.find((x) => isFinite(x)) ?? Infinity; if (isFinite(kth)) gap.set(vi[a], Math.sqrt(kth)); }
        (this as any).gapStats = { n: vi.length, size, d: [...gap.values()].sort((x, y) => x - y) };
      }
      for (let p = 0; p < f.pages; p++) {
        const mine = f.features.map((x: any, k: number) => [x, k]).filter(([x]: any) => x.p === p);
        const pos = new Float32Array(mine.length * 3), slot = new Float32Array(mine.length), sz = new Float32Array(mine.length);
        mine.forEach(([x, k]: any, v: number) => { pos.set(this.toWorld(x.y), v * 3); slot[v] = x.s;
          // crop growth (C1): an image grows to its gap to the nearest other image, so neighbours meet and the field fills;
          // the server never sent `d`, so every crop sat at size/3 (the specks). Planted `__domvecPlantNoCropGrowth`: the old size.
          sz[v] = (window as any).__domvecPlantNoCropGrowth || x.k !== "v" ? Math.min(size * 1.4, Math.max(size / 3, 2.6 * (x.d ?? 0.1) / this.frame.half * this.frame.radius))
            : Math.min(size * 6, Math.max(size / 3, ((window as any).__domvecCropGrow ?? 1.15) * (gap.get(k) ?? size))); this.featAt.set(k, [this.featPts.length, v]); });
        const g = new THREE.BufferGeometry();
        g.setAttribute("position", new THREE.BufferAttribute(pos, 3)); g.setAttribute("slot", new THREE.BufferAttribute(slot, 1));
        g.setAttribute("vis", new THREE.BufferAttribute(new Float32Array(mine.length).fill(1), 1)); g.setAttribute("sz", new THREE.BufferAttribute(sz, 1));
        const tex = new THREE.TextureLoader().load(`${this.base}/features/p${p}.png?v=${f.features.length}-${f.features[0]?.w || ""}`);  // a rebuilt layer is never served from cache
        tex.colorSpace = THREE.SRGBColorSpace; tex.flipY = false;
        tex.generateMipmaps = true; tex.minFilter = THREE.LinearMipmapLinearFilter;
        const mat = new THREE.ShaderMaterial({
          defines: { SQUARE: (window as any).__domvecPlantSquareCrops ? "1.0" : "0.0" },
          uniforms: { map: { value: tex }, grid: { value: grid }, unit: { value: unit }, size: { value: size }, scale: { value: 600 } },
          vertexShader: `attribute float slot, vis, sz; varying vec2 vO; varying float vV; uniform float grid, unit, size, scale;
            void main(){ vO = vec2(mod(slot, grid), floor(slot / grid)) * unit; vV = vis; vec4 mv = modelViewMatrix * vec4(position,1.0);
            gl_PointSize = vis < 0.01 ? 0.0 : min(sz * scale / -mv.z, 384.0); gl_Position = projectionMatrix * mv; }`,
          fragmentShader: `uniform sampler2D map; uniform float unit; varying vec2 vO; varying float vV;
            void main(){ vec4 c = texture2D(map, vO + gl_PointCoord * unit);
            vec2 d = abs(gl_PointCoord - 0.5); float e = SQUARE > 0.5 ? 1.0 - smoothstep(0.40, 0.5, max(d.x, d.y))  // planted: the old rounded square (the mosaic)
              : 1.0 - smoothstep(mix(0.12, 0.40, clamp(vV - 1.0, 0.0, 1.0)), 0.5, length(d));  // 298 h laminar: the crop reads at its centre and fades out radially into its neighbours
            float a = c.a * e * min(vV, 1.0); if (a < 0.02) discard; gl_FragColor = vec4(c.rgb, a); }`,
          transparent: true, depthWrite: false,
        });
        const run = new THREE.ShaderMaterial({
          uniforms: { map: { value: tex }, grid: { value: grid }, unit: { value: unit }, scale: { value: 600 }, spread: { value: (window as any).__domvecPlantNoRunoff ? 0 : 3.2 } },
          vertexShader: `attribute float slot, vis, sz; varying vec2 vO; uniform float grid, unit, scale, spread;
            void main(){ vO = (vec2(mod(slot, grid), floor(slot / grid)) + 0.5) * unit; vec4 mv = modelViewMatrix * vec4(position,1.0);
            gl_PointSize = vis < 0.01 ? 0.0 : min(sz * spread * scale / -mv.z, 128.0); gl_Position = projectionMatrix * mv; }`,
          fragmentShader: `uniform sampler2D map; varying vec2 vO;
            void main(){ vec4 c = texture2D(map, vO, 5.0); vec2 d = gl_PointCoord - 0.5; float e = exp(-dot(d, d) * 14.0);
            float a = c.a * e * 0.22; if (a < 0.01) discard; gl_FragColor = vec4(c.rgb, a); }`,
          transparent: true, depthWrite: false,
        });
        const keep = mine.map((_: any, v: number) => v).filter((v: number) => mine[v][0].k !== "t" && v % 3 === 0);
        const rg = new THREE.BufferGeometry();
        rg.setAttribute("position", new THREE.BufferAttribute(Float32Array.from(keep.flatMap((v: number) => [pos[3 * v], pos[3 * v + 1], pos[3 * v + 2]])), 3));
        rg.setAttribute("slot", new THREE.BufferAttribute(Float32Array.from(keep.map((v: number) => slot[v])), 1));
        rg.setAttribute("sz", new THREE.BufferAttribute(Float32Array.from(keep.map((v: number) => sz[v] * 1.7)), 1));
        rg.setAttribute("vis", new THREE.BufferAttribute(new Float32Array(keep.length).fill(1), 1));
        const cloud = new THREE.Points((window as any).__domvecPlantFullRunoff ? g : rg, run); cloud.frustumCulled = false; cloud.renderOrder = -2; grp.add(cloud);
        const pts = new THREE.Points(g, mat); pts.frustumCulled = false; pts.renderOrder = -1; grp.add(pts);
        this.featPts.push({ pts, idx: mine.map(([, k]: any) => k) });
      }
      if (this.field) this.group.remove(this.field);
      this.field = grp; this.group.add(grp); this.live = null;  // a reloaded field already holds what was streamed
      for (const L of this.levels) { L.group.visible = false; L.words.visible = false; }  // no voxel tiles
      this.fieldStats.features = f.features.length; this.fieldStats.pages = f.pages;
      // r2 B5: strength z-scored within each modality, or words (heavier tail) starve the crops
      const stz = new Float32Array(f.features.length);
      for (const k of ["v", "t"]) {
        const ix = f.features.map((x: any, i: number) => x.k === k ? i : -1).filter((i: number) => i >= 0);
        const m = ix.reduce((s: number, i: number) => s + f.features[i].st, 0) / Math.max(1, ix.length);
        const sd = Math.sqrt(ix.reduce((s: number, i: number) => s + (f.features[i].st - m) ** 2, 0) / Math.max(1, ix.length)) || 1;
        for (const i of ix) stz[i] = (f.features[i].st - m) / sd + 4;  // +4: scores stay positive for the depth product
      }
      this.featZ = stz; this.featSize = size; this.cullKey = "";
      this.featWord = f.features.map((x: any) => x.k === "t" && x.w.length >= 4 && !TileAtlas.COMMON.has(x.w.toLowerCase()) && TileAtlas.label([x.w]) ? x.w : "");
      this.featText = Uint8Array.from(f.features, (x: any) => x.k === "t" ? 1 : 0);
      this.featC = f.features.map(() => null); this.contactAt(null);
      this.featUrl = f.features.map((x: any) => x.url || ""); this.featRaw = f.features.map((x: any) => x.w || "");
      this.featStand = new Set(f.features.flatMap((x: any, k: number) => x.wi ? [k] : []));
      void requestUrl({ url: `${this.base}/features/coords.bin` }).then((r) => {  // absent on an older server: no contact, the field as before
        if (r.arrayBuffer.byteLength === f.features.length * COORDS) for (let k = 0; k < f.features.length; k++) this.featC[k] = new Int8Array(r.arrayBuffer, k * COORDS, COORDS);
        this.makeReadings();
      }).catch(() => {});
      this.featCid = f.features.map((x: any) => String(x.cid || "")); this.featGone.clear();  // words are never texture; non-words (":PDmaybe") draw nothing
      return true;
    } catch { return false; }
  }
  /** 298 h step 2: a new chunk's own features streamed into the field as one `field_add` diff -- appended,
   *  never a reload. Crops are drawn from one live texture page; words join the labels.
   *  Planted `__domvecPlantNoLiveField`: ignored (the field only changes on a rebuild). */
  private live: { canvas: HTMLCanvasElement; tex: THREE.CanvasTexture; feats: { x: any; k: number; slot: number }[]; pts: THREE.Points | null; at: number } | null = null;
  liveStats = { added: 0, lastMs: 0 };
  private featCid: string[] = []; private featGone = new Set<number>();
  /** A22/AR-7: features the server placed with low support (`lo`, k-th build distance past the build's 90th
   *  percentile) -- the map itself is uncertain there, so they draw faint and small rather than as sure as the rest.
   *  Planted `__domvecPlantNoLowSupport`: drawn like any other. */
  featLo = new Set<number>();
  private isLo(k: number): boolean { return this.featLo.has(k) && !(window as any).__domvecPlantNoLowSupport; }
  /** A changed chunk's old features leave the field (`field_remove`); its new ones follow as a `field_add`.
   *  Planted `__domvecPlantNoFieldRemove`: they stay (a changed chunk shows old and new). */
  removeFeatures(cid: string): number {
    if ((window as any).__domvecPlantNoFieldRemove) return 0;
    let n = 0;
    this.featCid.forEach((c, k) => { if (c === cid && !this.featGone.has(k)) { this.featGone.add(k); this.featWord[k] = ""; n++; } });
    if (n) { this.cullKey = ""; this.fading = true; }
    return n;
  }
  addFeatures(list: any[]): void {
    if ((window as any).__domvecPlantNoLiveField || !this.field || !this.featPts.length || !list.length) return;
    const t0 = performance.now(), SLOT = 48, PAGE = 1024, grid = Math.floor(PAGE / SLOT);
    if (!this.live) {
      const c = document.createElement("canvas"); c.width = c.height = PAGE;
      const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace; tex.flipY = false;
      this.live = { canvas: c, tex, feats: [], pts: null, at: -1 };
    }
    const L = this.live, base = this.featWord.length, n = base + list.length;
    list.forEach((x, i) => {
      // shortcut: one live page holds 441 features; past that new crops share slot 440 until the next rebuild
      const slot = Math.min(L.feats.length, grid * grid - 1); L.feats.push({ x, k: base + i, slot });
      if (x.png_b64) { const im = new Image(); im.onload = () => { L.canvas.getContext("2d")!.drawImage(im, (slot % grid) * SLOT, Math.floor(slot / grid) * SLOT, SLOT, SLOT); L.tex.needsUpdate = true; }; im.src = "data:image/png;base64," + x.png_b64; }
    });
    this.featCid.push(...list.map((x) => String(x.cid || "")));
    this.featUrl.push(...list.map((x) => x.url || "")); this.featRaw.push(...list.map((x) => x.w || ""));
    this.featC.push(...list.map((x) => x.c ? Int8Array.from(atob(x.c), (ch) => ch.charCodeAt(0)) : null));
    this.featWord.push(...list.map((x) => x.k === "t" && x.w.length >= 4 && !TileAtlas.COMMON.has(x.w.toLowerCase()) && TileAtlas.label([x.w]) ? x.w : ""));
    const text = new Uint8Array(n); text.set(this.featText); const z = new Float32Array(n); if (this.featZ) z.set(this.featZ);
    list.forEach((x, i) => { text[base + i] = x.k === "t" ? 1 : 0; z[base + i] = 4; if (x.lo) this.featLo.add(base + i); });
    this.featText = text; this.featZ = z;
    const F = L.feats, size = this.featSize, pos = new Float32Array(F.length * 3), slot = new Float32Array(F.length), sz = new Float32Array(F.length);
    const at = L.at >= 0 ? L.at : this.featPts.length;
    F.forEach((e, v) => { pos.set(this.toWorld(e.x.y), v * 3); slot[v] = e.slot; sz[v] = Math.min(size * 1.4, Math.max(size / 3, 2.6 * 0.1 / this.frame.half * this.frame.radius)) * (this.isLo(e.k) ? 0.6 : 1); this.featAt.set(e.k, [at, v]); });
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(pos, 3)); g.setAttribute("slot", new THREE.BufferAttribute(slot, 1));
    g.setAttribute("vis", new THREE.BufferAttribute(new Float32Array(F.length).fill(1), 1)); g.setAttribute("sz", new THREE.BufferAttribute(sz, 1));
    if (L.pts) { L.pts.geometry.dispose(); L.pts.geometry = g; }
    else {
      const mat = (this.featPts[0].pts.material as THREE.ShaderMaterial).clone();
      mat.uniforms.map = { value: L.tex }; mat.uniforms.grid = { value: grid }; mat.uniforms.unit = { value: SLOT / PAGE };
      L.pts = new THREE.Points(g, mat); L.pts.frustumCulled = false; L.pts.renderOrder = -1; this.field.add(L.pts);
      L.at = at; this.featPts.push({ pts: L.pts, idx: [] });
    }
    this.featPts[L.at].idx = F.map((e) => e.k);
    this.cullKey = ""; this.fading = true;
    this.liveStats.added += list.length; this.liveStats.lastMs = +(performance.now() - t0).toFixed(2);
  }
  /** STATUS_20_r2 D1 + hysteresis: at any camera, show only features whose splats do not overlap on
   *  screen, strongest (per modality, nearer first) winning; positions never move, zooming in reveals more.
   *  Fades over ~120 ms. Planted `__domvecPlantNoCull`: every feature drawn (the 59x overdraw). */
  private wordBox: HTMLDivElement | null = null; private chunkBox: HTMLDivElement | null = null; private wordSpans = new Map<number, HTMLSpanElement>();
  private featWord: string[] = []; private featText = new Uint8Array(0); private labelBox: HTMLDivElement | null = null;
  private fading = true; private featZ: Float32Array | null = null; private featSize = 0; private cullKey = "";
  private shown = new Uint8Array(0); cullStats = { shown: 0, ms: 0 };
  cullFeatures(camera: THREE.Camera, host: HTMLElement): void {
    if (this.unlikeEl && this.noteOpen()) { this.unlikeEl.remove(); this.unlikeEl = null; }  // a note opened after it: one at a time
    const w = host.clientWidth, h = host.clientHeight;
    const Z = this.featZ; if (!Z || !this.field) return;
    const plant = !!(window as any).__domvecPlantNoCull;
    const key = camera.matrixWorld.elements.map((v) => v.toFixed(2)).join() + w + h + plant;
    if (key !== this.cullKey) {
      const t0 = performance.now(); this.cullKey = key;
      const N = Z.length, prev = this.shown.length === N ? this.shown : new Uint8Array(N);
      // chunk nodes' previews are occupants too, placed FIRST: the foreground wins, features fill around it
      const chunks = [...this.previews.values()].filter((e: any) => e.at), C = chunks.length, T = N + C;
      const sx = new Float32Array(T), sy = new Float32Array(T), r = new Float32Array(T), sc = new Float32Array(N).fill(-1), ry = new Float32Array(T), fs = new Float32Array(N);
      const M = new THREE.Matrix4().multiplyMatrices((camera as THREE.PerspectiveCamera).projectionMatrix, camera.matrixWorldInverse).multiply(this.group.matrixWorld).elements;
      const V = new THREE.Matrix4().multiplyMatrices(camera.matrixWorldInverse, this.group.matrixWorld).elements;
      const proj = (x: number, y: number, z: number): [number, number, number] | null => {
        const depth = -(V[2] * x + V[6] * y + V[10] * z + V[14]); if (depth <= 1) return null;
        const cw = M[3] * x + M[7] * y + M[11] * z + M[15], nx = (M[0] * x + M[4] * y + M[8] * z + M[12]) / cw, ny = (M[1] * x + M[5] * y + M[9] * z + M[13]) / cw;
        if (nx > 1.1 || nx < -1.1 || ny > 1.1 || ny < -1.1) return null;
        return [(nx + 1) * w / 2, (1 - ny) * h / 2, depth];
      };
      const pxPerWorld = h / (2 * Math.tan(((camera as THREE.PerspectiveCamera).fov * Math.PI) / 360));
      const chunkOk = new Uint8Array(C);
      chunks.forEach((e: any, c: number) => {
        const q = proj(e.at.x, e.at.y, e.at.z); if (!q) return;
        const i = N + c, lw = e.label ? 13 * 0.55 * e.label.length + 12 : 0, ih = e.sp ? e.sp.scale.y * pxPerWorld / q[2] : 0, iw = e.sp ? e.sp.scale.x * pxPerWorld / q[2] : 0;
        // box spans the image above the node and the label just below it
        sx[i] = q[0]; sy[i] = q[1] + 10; r[i] = Math.max(lw, iw) / 2 + 2; ry[i] = ih / 2 + 10; chunkOk[c] = 1;  // image centred on the node, label under it
      });
      let lo = Infinity, hi = -Infinity;
      for (const { pts, idx } of this.featPts) {
        const P = (pts.geometry.getAttribute("position") as THREE.BufferAttribute).array as Float32Array;
        for (let j = 0; j < idx.length; j++) {
          const k = idx[j]; if (!this.featWord[k]) continue; /* images are the continuous field: always drawn, never occupants */ const q = proj(P[3 * j], P[3 * j + 1], P[3 * j + 2]); if (!q) continue;
          const depth = q[2]; sx[k] = q[0]; sy[k] = q[1]; r[k] = Math.min(Math.max(this.featSize * 600 / depth, 56), 96) * 0.4;  // 0.4: the 0.80-pad soft-rim kiss
          const oldCull = !!(window as any).__domvecPlantLabelCull; const fw = this.featWord[k]; if (fw) { fs[k] = oldCull ? Math.max(12, Math.min(18, 7000 / depth)) : Math.max(11, Math.min(16, 7000 / depth)); r[k] = fs[k] * 0.28 * fw.length + 4; ry[k] = fs[k] * 0.6; } else ry[k] = r[k];
          // 298 g: a word's priority is FIXED (its own strength), never depth: zooming in only opens the gaps between
          // near-constant-size words, so a word once shown stays shown. Planted `__domvecPlantLabelCull`: depth-weighted, as before.
          const s0 = sc[k] = oldCull ? Z[k] / depth * (prev[k] ? 1.5 : 1) : Z[k] + (prev[k] ? 1000 : 0); if (s0 < lo) lo = s0; if (s0 > hi) hi = s0;  // a word on screen outranks every newcomer
        }
      }
      // r2: 512-bin bucket order, O(N), no comparator sort; flat linked-list hash, no Map
      const B = 512, cnt = new Int32Array(B + 1), bin = new Int16Array(N), span = (hi - lo) || 1;
      for (let i = 0; i < N; i++) if (sc[i] > 0) { const b = B - 1 - Math.min(B - 1, ((sc[i] - lo) / span * B) | 0); bin[i] = b; cnt[b + 1]++; } else bin[i] = -1;
      for (let b = 0; b < B; b++) cnt[b + 1] += cnt[b];
      const order = new Int32Array(C + cnt[B]); let o0 = 0;
      for (let c = 0; c < C; c++) if (chunkOk[c]) order[o0++] = N + c;
      for (let i = 0; i < N; i++) if (bin[i] >= 0) order[o0 + cnt[bin[i]]++] = i;
      const total = o0 + cnt[B - 1];
      const cell = 20, cols = Math.ceil(w / cell) + 4, rows = Math.ceil(h / cell) + 4, head = new Int32Array(cols * rows).fill(-1), on = new Uint8Array(T);
      // each accepted box is linked into EVERY cell it covers, so a test reads only its own cells
      let nn = 0, nItem = new Int32Array(4096), nNext = new Int32Array(4096);
      const cellsOf = (i: number) => [Math.max(0, Math.floor((sx[i] - r[i]) / cell) + 2), Math.min(cols - 1, Math.floor((sx[i] + r[i]) / cell) + 2), Math.max(0, Math.floor((sy[i] - ry[i]) / cell) + 2), Math.min(rows - 1, Math.floor((sy[i] + ry[i]) / cell) + 2)];
      // one copy of each word on screen, the strongest (order is by strength); the field had 'Continue' x5.
      // Planted `__domvecPlantDupWords`: every copy competes as before.
      const seenW = new Set<string>(), dupOk = !!(window as any).__domvecPlantDupWords;
      for (let o = 0; o < total; o++) {
        const i = order[o];
        const wd = i < N ? this.featWord[i]?.toLowerCase() : undefined;
        if (wd && !dupOk && seenW.has(wd)) continue;
        if (!plant) {
          const [c0, c1, r0, r1] = cellsOf(i);
          let hit = false;
          for (let a = r0; a <= r1 && !hit; a++) for (let b = c0; b <= c1 && !hit; b++)
            for (let n = head[a * cols + b]; n >= 0; n = nNext[n]) { const j = nItem[n]; if (Math.abs(sx[i] - sx[j]) < r[i] + r[j] && Math.abs(sy[i] - sy[j]) < ry[i] + ry[j]) { hit = true; break; } }
          if (hit) continue;
          for (let a = r0; a <= r1; a++) for (let b = c0; b <= c1; b++) {
            if (nn === nItem.length) { const I = new Int32Array(nn * 2), X = new Int32Array(nn * 2); I.set(nItem); X.set(nNext); nItem = I; nNext = X; }
            nItem[nn] = i; nNext[nn] = head[a * cols + b]; head[a * cols + b] = nn++;
          }
        }
        on[i] = 1; if (wd) seenW.add(wd);
      }
      // 298 g "object permanent": a chunk preview stays drawn wherever the camera is; overlap only decides
      // its label. Planted `__domvecPlantCullPreviews`: hidden when overlapped, as before (the popping).
      chunks.forEach((e: any, c: number) => { e.on = !!on[N + c]; if (e.sp) e.sp.visible = (window as any).__domvecPlantCullPreviews ? e.on : true; });
      this.drawLabels(host, on, sx, sy, fs, camera, w, h);
      this.fading = true; this.shown = on.subarray(0, N); this.cullStats = { shown: on.reduce((s, x) => s + x, 0), ms: +(performance.now() - t0).toFixed(2) };
    }
    if (!this.fading) return;
    let any = false; const fieldPlant = (window as any).__domvecPlantNoCull === "field";
    for (const { pts, idx } of this.featPts) {  // fade toward the target, ~120 ms
      const A = pts.geometry.getAttribute("vis") as THREE.BufferAttribute, a = A.array as Float32Array; let ch = false;
      for (let j = 0; j < idx.length; j++) { const k = idx[j], t = this.featText[k] || this.featGone.has(k) ? 0 : fieldPlant ? this.shown[k] || 0 : this.lit ? this.lit[k] : 1; if (a[j] !== t) { a[j] = Math.abs(t - a[j]) < 0.13 ? t : a[j] + (t - a[j]) * 0.13; ch = true; } }
      if (ch) { A.needsUpdate = true; any = true; }
    }
    this.fading = any;
  }
  /** Words are text, never pictures of text (user, 2026-12-13): every word the cull kept, and each
   *  chunk preview's words under its images, as real DOM text over the canvas. Rebuilt only when the
   *  camera moved. Planted `__domvecPlantWordTiles`: no labels (words only as texture tiles). */
  labelStats = { words: 0, chunks: 0 };
  /** Atlas off (UMAP view): no atlas text may stay on screen. */
  clearLabels(): void { if (this.labelBox?.firstChild && !(window as any).__domvecPlantStaleLabels) { this.labelBox.innerHTML = ""; this.wordSpans.clear(); this.wordBox = null; this.chunkBox = null; this.cullKey = ""; this.labelStats = { words: 0, chunks: 0 }; } }
  private drawLabels(host: HTMLElement, on: Uint8Array, sx: Float32Array, sy: Float32Array, fs: Float32Array, camera: THREE.Camera, w: number, h: number): void {
    if (!this.labelBox) {
      const d = document.createElement("div"); d.className = "domvec-atlas-labels";
      d.style.cssText = "position:absolute;inset:0;pointer-events:none;overflow:hidden;font-family:var(--font-interface);";
      const box = host.tagName === "CANVAS" ? host.parentElement! : host;
      if (getComputedStyle(box).position === "static") box.style.position = "relative";
      box.appendChild(d); this.labelBox = d;
    }
    const parts: string[] = [], esc = (x: string) => x.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" } as any)[c]);
    let nw = 0, nc = 0;
    if (!(window as any).__domvecPlantWordTiles) {
      // Words the packing kept (fixed priority; see cullFeatures). They never overlap, so they stay legible.
      // Pooled spans moved by transform (scale for size): rebuilding thousands of spans as HTML took 24 ms a
      // camera move close up. Planted `__domvecPlantLabelRebuild`: the old innerHTML rebuild.
      const rebuild = !!(window as any).__domvecPlantLabelRebuild;
      if (!this.wordBox || !this.wordBox.isConnected) { this.wordBox = document.createElement("div"); this.labelBox.prepend(this.wordBox); this.wordSpans.clear(); }
      const seen = new Set<number>();
      for (let k = 0; k < on.length; k++) if (on[k] && this.featWord[k]) {
        nw++;
        const op = this.wordOp(k);
        if (rebuild) { parts.push(`<span style="position:absolute;left:${sx[k].toFixed(0)}px;top:${sy[k].toFixed(0)}px;transform:translate(-50%,-50%);font-size:${fs[k].toFixed(0)}px;opacity:${op};color:#f2f2f6;white-space:nowrap;text-shadow:0 0 2px #000,0 0 4px #000,0 0 8px #000">${esc(this.featWord[k])}</span>`); continue; }
        let el = this.wordSpans.get(k);
        if (!el) {
          el = document.createElement("span"); el.textContent = this.featWord[k];
          el.style.cssText = "position:absolute;left:0;top:0;font-size:16px;color:#f2f2f6;white-space:nowrap;text-shadow:0 0 2px #000,0 0 4px #000,0 0 8px #000;transform-origin:0 0;will-change:transform;transition:opacity 160ms linear";
          this.wordBox.appendChild(el); this.wordSpans.set(k, el);
        }
        const sc = fs[k] / 16;
        el.style.transform = `translate(${sx[k].toFixed(1)}px,${sy[k].toFixed(1)}px) scale(${sc.toFixed(3)}) translate(-50%,-50%)`;
        el.style.opacity = op; if (el.style.display) el.style.display = ""; seen.add(k);
      }
      for (const [k, el] of this.wordSpans) if (!seen.has(k) && el.style.display !== "none") el.style.display = "none";
      for (const e of this.previews.values() as any) {
        if (!e.on || !e.label || !e.at) continue;
        const v = new THREE.Vector3().copy(e.at); v.y -= e.sp ? e.sp.scale.y / 2 : 6; v.applyMatrix4(this.group.matrixWorld).project(camera);  // the image's bottom edge
        nc++; parts.push(`<span style="position:absolute;left:${((v.x + 1) * w / 2).toFixed(0)}px;top:${((1 - v.y) * h / 2 + 2).toFixed(0)}px;transform:translateX(-50%);font-size:13px;color:#fff;background:rgba(0,0,0,.6);padding:1px 5px;border-radius:3px;white-space:nowrap">${esc(e.label)}</span>`);
      }
    }
    if (!this.chunkBox || !this.chunkBox.isConnected) { this.chunkBox = document.createElement("div"); this.labelBox.appendChild(this.chunkBox); }
    this.chunkBox.innerHTML = parts.join(""); this.labelStats = { words: nw, chunks: nc };
  }
  /** 305: "same samples read finer". Resting on a drawn sample reads every drawn sample against it on 16, then 64, then
   *  256 of their own coordinates (unbridged: the bridge draws, it never matches). What belongs with it clears up where it
   *  already is and the rest recedes; nothing is added, moved or swapped. Planted `__domvecPlantContactShuffled`: each
   *  sample read by another one's coordinates. `__domvecPlantContactSwaps`: what does not belong is taken away. */
  private featC: (Int8Array | null)[] = []; private featStand = new Set<number>(); private featRaw: string[] = []; private lit: Float32Array | null = null; private contactT: number[] = [];
  contactStats: any = { on: -1, read: 0, lit: 0, ms: 0 };
  private wordOp(k: number): string { return ((this.isLo(k) ? 0.5 : 1) * (this.lit ? Math.max(0.35, Math.min(1, this.lit[k])) : 1)).toFixed(2); }
  private contactAt(k: number | null): void {
    if ((k ?? -1) === this.contactStats.on) return;
    this.contactT.forEach((t) => window.clearTimeout(t)); this.contactT = []; this.unlikeEl?.remove(); this.unlikeEl = null;
    this.contactStats = { on: k ?? -1, read: 0, lit: 0, ms: 0 };
    if (k === null || !this.featC[k]) { this.contactStats.on = -1; this.light(null); return; }
    READINGS.forEach((_, i) => { const go = () => this.readContact(k, i); if (i) this.contactT.push(window.setTimeout(go, i * 180)); else go(); });
    this.contactT.push(window.setTimeout(() => void this.showUnlike(k), READINGS.length * 180));
  }
  private light(lit: Float32Array | null): void {
    this.lit = lit; this.fading = true;
    for (const [k, el] of this.wordSpans) el.style.opacity = this.wordOp(k);
  }
  /** Each reading's unit vectors, each kind (picture, word, stand-in) centred on what is drawn of it: without the centring
   *  the 16-coordinate reading lit 0.12 of the contact's page, not 0.21. Made when the field changes, not under the cursor. */
  private readings: Float32Array[] = [];
  private kindOf(i: number): number { return this.featStand.has(i) ? 2 : this.featText[i]; }
  private makeReadings(): void {
    const N = this.featC.length;
    this.readings = READINGS.map(([d]) => {
      const X = new Float32Array(N * d), mean = new Float64Array(3 * d), n = [0, 0, 0];
      const unit = (i: number) => { let s = 0; for (let j = i * d; j < i * d + d; j++) s += X[j] * X[j]; s = 1 / Math.sqrt(s || 1); for (let j = i * d; j < i * d + d; j++) X[j] *= s; };
      this.featC.forEach((c, i) => { if (!c) return; for (let j = 0; j < d; j++) X[i * d + j] = c[j]; unit(i); const g = this.kindOf(i); n[g]++; for (let j = 0; j < d; j++) mean[g * d + j] += X[i * d + j]; });
      this.featC.forEach((c, i) => { if (!c) return; const g = this.kindOf(i); for (let j = 0; j < d; j++) X[i * d + j] -= mean[g * d + j] / n[g]; unit(i); });
      return X;
    });
  }
  private readContact(k: number, r: number): void {
    const t0 = performance.now(), N = this.featC.length, S = new Float32Array(N), [d, over] = READINGS[r];
    if (this.readings[r]?.length !== N * d) this.makeReadings();
    const X = this.readings[r], shuffled = !!(window as any).__domvecPlantContactShuffled, n = [0, 0, 0], m = [0, 0, 0], v = [0, 0, 0];
    for (let i = 0; i < N; i++) {
      const o = shuffled ? (i * 7919 + 13) % N : i; if (!this.featC[o] || this.featGone.has(i) || i === k) { S[i] = NaN; continue; }
      let x = 0; for (let j = 0; j < d; j++) x += X[k * d + j] * X[o * d + j];
      const g = this.kindOf(i), e = x - m[g]; S[i] = x; n[g]++; m[g] += e / n[g]; v[g] += e * (x - m[g]);  // its standing is among its own kind
    }
    const lit = new Float32Array(N); let count = 0;
    for (let i = 0; i < N; i++) {
      const g = this.kindOf(i), bar = g === 1 ? over : 2, z = i === k ? 9 : Number.isNaN(S[i]) ? -9 : (S[i] - m[g]) / (Math.sqrt(v[g] / n[g]) || 1);
      if (z > bar && i !== k) count++;
      lit[i] = z > bar ? 1 + Math.min(1, z - bar) : (window as any).__domvecPlantContactSwaps ? 0 : 0.35;
    }
    this.light(lit); this.contactStats = { on: k, read: d, lit: count, ms: +(performance.now() - t0).toFixed(2) };
  }
  /** 306: "show unlike samples side by side". Is this place mixed? Its sample is, when more than one in twenty samples of its
   *  kind are likelier than it to stand among its 12 nearest there (another chunk's, its own kind). Then: the sample, and the
   *  neighbours least like anything already picked. Planted `__domvecPlantPlacesShuffled`: every sample at another one's place. */
  mixedAt(k: number): { ahead: number; show: number[] } {
    const X = this.readings[READINGS.length - 1], N = this.featC.length, kind = this.kindOf(k), shuffled = !!(window as any).__domvecPlantPlacesShuffled;
    const place = (i: number) => { const [p, v] = this.featAt.get(i)!, a = this.featPts[p].pts.geometry.getAttribute("position"); return [a.getX(v), a.getY(v), a.getZ(v)]; };
    const dot = (a: ArrayLike<number>, i: number) => { let s = 0; for (let j = 0; j < COORDS; j++) s += a[j] * X[i * COORDS + j]; return s; }, row = (i: number) => X.subarray(i * COORDS, i * COORDS + COORDS);
    const here = place(k), pool: number[] = [], far = new Map<number, number>();
    for (let i = 0; i < N; i++) if (i !== k && this.featC[i] && !this.featGone.has(i) && this.kindOf(i) === kind && this.featCid[i] !== this.featCid[k] && (kind !== 1 || this.featWord[i])) pool.push(i);
    pool.forEach((i, n) => { const p = place(shuffled ? pool[(n * 7919 + 13) % pool.length] : i); far.set(i, (p[0] - here[0]) ** 2 + (p[1] - here[1]) ** 2 + (p[2] - here[2]) ** 2); });
    const near = [...pool].sort((a, b) => far.get(a)! - far.get(b)!).slice(0, 12), mean = new Float32Array(COORDS), show = [k];
    for (const i of near) for (let j = 0; j < COORDS; j++) mean[j] += X[i * COORDS + j];
    const own = dot(mean, k); let ahead = 0; const isNear = new Set(near); for (const i of pool) if (!isNear.has(i) && dot(mean, i) > own) ahead++;
    while (show.length < 4) {
      let best = -1, low = 0.25;  // over 0.25 (1.5 sd among words) it is no longer unlike one already shown
      for (const i of near) { const s = Math.max(...show.map((q) => dot(row(q), i))); if (s < low) { low = s; best = i; } }
      if (best < 0) break; show.push(best);
    }
    return { ahead: ahead / Math.max(1, pool.length - near.length), show };
  }
  /** The words around a sample's word on its page, and whether a chunk's own note is already open there (A13: one at a time). */
  textOf: (cid: string) => Promise<string> = async () => ""; noteOpen: () => boolean = () => false;
  private unlikeEl: HTMLElement | null = null; private featUrl: string[] = [];
  private async showUnlike(k: number): Promise<void> {
    const { ahead, show } = this.mixedAt(k); this.contactStats.ahead = ahead;
    if (ahead <= 0.05 || show.length < 2 || this.noteOpen() || !this.labelBox) return;
    const texts = await Promise.all(show.map((i) => this.featText[i] ? this.textOf(this.featCid[i]).catch(() => "") : ""));
    if (this.contactStats.on !== k || this.noteOpen() || !this.restAt) return;
    const box = document.createElement("div"); box.className = "domvec-atlas-unlike";
    box.style.cssText = "position:absolute;z-index:5;padding:8px 10px;border-radius:8px;background:var(--background-primary);border:1px solid var(--background-modifier-border);color:var(--text-normal);font-size:12px;line-height:1.35";
    const head = box.createDiv({ text: "a mixed place: neighbours that are unlike" }); head.style.cssText = "color:var(--text-muted);margin-bottom:6px";
    const line = box.createDiv(); line.style.cssText = "display:flex;gap:12px";
    show.forEach((i, n) => {
      const it = line.createDiv({ cls: "domvec-atlas-unlike-item" }); it.dataset.sample = String(i); it.style.cssText = "width:128px;overflow-wrap:anywhere";
      if (this.featText[i]) {
        const w = this.featRaw[i], t = texts[n].replace(/\s+/g, " "), a = t.toLowerCase().indexOf(w.toLowerCase());
        it.createDiv({ text: w }).style.cssText = "font-size:15px;font-weight:600";
        if (a >= 0) it.createDiv({ text: (a > 36 ? "…" : "") + t.slice(Math.max(0, a - 36), a + w.length + 48) + (t.length > a + w.length + 48 ? "…" : "") });
      } else {
        const [p, v] = this.featAt.get(i)!, { pts } = this.featPts[p], u = (pts.material as THREE.ShaderMaterial).uniforms, im = u.map.value.image, s = Math.round(im.width * u.unit.value), slot = pts.geometry.getAttribute("slot").getX(v), cv = it.createEl("canvas");
        cv.width = cv.height = 128; cv.style.cssText = "width:128px;height:128px;border-radius:4px;display:block";
        cv.getContext("2d")!.drawImage(im, (slot % u.grid.value) * s, Math.floor(slot / u.grid.value) * s, s, s, 0, 0, 128, 128);
      }
      const site = /^https?:\/\/(?:www\.)?([^/]+)/.exec(this.featUrl[i] || "")?.[1]; if (site) it.createDiv({ text: site }).style.cssText = "color:var(--text-muted);margin-top:2px";
    });
    this.labelBox.appendChild(box); this.unlikeEl = box;
    const r = this.labelBox.getBoundingClientRect(), x = this.restAt.x - r.left, y = this.restAt.y - r.top, w = box.offsetWidth, h = box.offsetHeight;
    box.style.left = Math.max(4, x + 18 + w > r.width ? x - 18 - w : x + 18) + "px"; box.style.top = Math.max(4, Math.min(y + 18, r.height - h - 4)) + "px";
  }
  /** The drawn sample under the pointer: a word's box, else the nearest picture whose clear centre holds it. */
  sampleAt(x: number, y: number, camera: THREE.Camera, el: HTMLElement): number | null {
    for (const [k, sp] of this.wordSpans) { if (sp.style.display === "none") continue; const b = sp.getBoundingClientRect(); if (x >= b.left && x <= b.right && y >= b.top && y <= b.bottom) return k; }
    const r = el.getBoundingClientRect(), cam = camera as THREE.PerspectiveCamera, v = new THREE.Vector3(); let best: number | null = null, near = Infinity;
    const M = new THREE.Matrix4().multiplyMatrices(cam.matrixWorldInverse, this.group.matrixWorld);
    for (const { pts, idx } of this.featPts) {
      const P = pts.geometry.getAttribute("position"), sz = pts.geometry.getAttribute("sz");
      for (let j = 0; j < idx.length; j++) {
        const k = idx[j]; if (this.featText[k] || this.featGone.has(k)) continue;
        v.fromBufferAttribute(P as THREE.BufferAttribute, j).applyMatrix4(M); const depth = -v.z; if (depth <= 1) continue;
        v.applyMatrix4(cam.projectionMatrix); const d = Math.hypot((v.x + 1) / 2 * r.width + r.left - x, (1 - v.y) / 2 * r.height + r.top - y);
        if (d < near && d < Math.min(sz.getX(j) * 600 / depth, 384) * 0.25) { near = d; best = k; }
      }
    }
    return best;
  }
  /** Pointer over the field: read only where it rests (300 ms), so crossing the atlas changes nothing. `null`: it left. */
  private restT = 0; private restAt: { x: number; y: number } | null = null;
  point(at: { x: number; y: number } | null, camera?: THREE.Camera, el?: HTMLElement): void {
    window.clearTimeout(this.restT); this.restAt = at;
    if (!at) { this.contactAt(null); return; }
    this.restT = window.setTimeout(() => this.contactAt(this.sampleAt(at.x, at.y, camera!, el!)), 300);
  }

  /** Gridless diffusion's diff: features whose placement relaxed, moved in place. */
  applyFeatureDiff(d: any): void {
    d.i.forEach((k: number, j: number) => {
      const at = this.featAt.get(k); if (!at) return;
      const P = this.featPts[at[0]].pts.geometry.getAttribute("position") as THREE.BufferAttribute;
      P.setXYZ(at[1], ...this.toWorld(d.y.slice(j * 3, j * 3 + 3))); P.needsUpdate = true;
    });
    this.fieldStats.diffs++; this.fieldStats.moved += d.i.length;
  }

  private loadGen = 0;
  async load(radius: number): Promise<boolean> {
    const gen = ++this.loadGen;
    try {
      const man = (await requestUrl({ url: `${this.base}/manifest.json` })).json;
      // a newer load started while this one waited: it alone builds the levels (overlapping loads
      // each appended a full atlas -- 31 copies, 13,806 draw calls, 10 fps, 2026-12-13)
      if (gen !== this.loadGen) return false;
      const ext: number[] = man.extent;  // [lo xyz, hi xyz]
      const mid = [0, 1, 2].map((k) => (ext[k] + ext[k + 3]) / 2);
      const half = Math.max(...[0, 1, 2].map((k) => (ext[k + 3] - ext[k]) / 2)) || 1;
      this.frame = { mid, half, radius };
      // 297 b retired the voxel tiles; building them anyway held 1,783 hidden textures (122 MB GPU,
      // measured 2026-12-18). Only the frame is needed. Planted `__domvecPlantVoxelTiles` builds them.
      if (!(window as any).__domvecPlantVoxelTiles) return true;
      for (const L of man.levels as Level[]) {
        const g = new THREE.Group(); g.visible = false;
        const words = new THREE.Group(); words.visible = false;
        this.group.add(g);
        this.words.add(words);
        this.levels.push({ resolution: L.resolution, group: g, words });
        for (const c of L.cells) this.addCell(c, this.levels.length - 1);
        this.stats.tiles += L.cells.length;
      }
      this.stats.levels = this.levels.length;
      return this.levels.length > 0;
    } catch (e) {
      this.stats.error = String(e).slice(0, 160);
      return false;
    }
  }

  private frame = { mid: [0, 0, 0], half: 1, radius: 300 };
  fit: { mid: number[]; half: number[] } | null = null;
  /** ijk key -> the cell's sprite and word block, so a diff replaces exactly one cell. */
  private byKey = new Map<string, { sp: THREE.Sprite; w: CSS3DSprite | null }>();
  private addCell(c: Cell, li: number, png?: string): void {
    const Lv = this.levels[li], { mid, half, radius } = this.frame;
    const edge = (2 * radius) / Lv.resolution;  // one voxel, edge to edge like Carter's grid
    const asText = !(window as any).__domvecPlantTextCards;
    const opacity = 0.35 + 0.65 * Math.sqrt(c.density);
    const mat = new THREE.SpriteMaterial({ transparent: true, opacity, depthWrite: false });
    const sp = new THREE.Sprite(mat);
    sp.visible = false;  // shown when its picture lands
    sp.position.set(...(c.centre.map((v, k) => ((v - mid[k]) / half) * radius) as [number, number, number]));
    const blur = (window as any).__domvecPlantBlurTiles;
    sp.scale.set(edge * (blur ? 0.5 : 1), edge * (blur ? 0.5 : 1), 1);
    (sp as any).userData = { tile: c.tile, count: c.count, sound: c.sound || null, text: c.text || "", url: c.url || "", modality: c.modality || "", cid: (c as any).cid || "", members: (c as any).members || [] };
    Lv.group.add(sp);
    let w: CSS3DSprite | null = null;
    if (asText && c.modality === "text" && c.text) {
      // The words themselves. The sprite stays, drawing nothing, so hover and sound still find the cell.
      mat.opacity = 0; sp.visible = true;
      const div = document.createElement("div");
      div.className = "domvec-atlas-words";
      div.textContent = c.text.split(/\s+/).slice(0, 12).join(" ") + (c.text.split(/\s+/).length > 12 ? " …" : "");
      div.style.cssText = `width:${WORD_PX}px;font:13px/1.25 var(--font-text, serif);color:#f2efe8;opacity:${opacity.toFixed(2)};` +
        "pointer-events:none;overflow:hidden;max-height:" + WORD_PX + "px;text-shadow:0 0 3px #000";
      w = new CSS3DSprite(div);
      w.position.copy(sp.position);
      w.scale.setScalar(edge / WORD_PX);  // the text block spans one voxel, like a tile
      Lv.words.add(w);
      this.stats.textCells++;
    } else if (png) void this.textureFrom(Uint8Array.from(atob(png), (ch) => ch.charCodeAt(0)).buffer, sp, !!blur);
    else void this.texture(c.tile, sp, !!blur);
    this.byKey.set(`${li}:${c.ijk.join("_")}`, { sp, w });
  }

  /** 289 c: one streamed diff -> one cell replaced in place. The tile comes INSIDE the diff
   *  (base64), so applying it costs no fetch. Planted `__domvecPlantDiffReload`: every diff
   *  re-fetches the whole manifest, the full-rebuild path this replaces. */
  streamStats = { chunks: 0, refines: 0, fades: 0, diffs: 0, newCells: 0, lastApplyMs: 0, applyMs: [] as number[], latencyMs: [] as number[], reloads: 0, connected: false };
  private es: EventSource | null = null;
  stream(radius: number): void {
    if (this.es) return;
    // One stream per window, whatever happened to the last plugin instance: reloads leaked six,
    // and Chromium's six connections per host then queued every tile and /add request forever.
    (window as any).__domvecAtlasES?.close?.();
    this.es = (window as any).__domvecAtlasES = new EventSource(`${this.base}/stream`);
    this.es.addEventListener("hello", () => { this.streamStats.connected = true; });
    this.es.addEventListener("diff", (ev: MessageEvent) => {
      const t0 = performance.now(), d = JSON.parse(ev.data);
      if ((window as any).__domvecPlantDiffReload) {
        this.streamStats.reloads++;
        for (const L of this.levels) { this.group.remove(L.group); this.words.remove(L.words); }
        this.levels = []; this.byKey.clear(); this.stats.tiles = 0; this.stats.textCells = 0;
        void this.load(radius).then(() => { this.setActive(this.levels.length - 1); this.streamStats.diffs++; });
        return;
      }
      if (d.kind === "features") { this.applyFeatureDiff(d); this.noteApplied(d, t0); return; }
      if (d.kind === "field_add") { this.addFeatures(d.features || []); this.noteApplied(d, t0); return; }
      if (d.kind === "field_remove") { this.removeFeatures(String(d.cid)); this.noteApplied(d, t0); return; }
      if (d.kind === "chunk" || d.kind === "chunk_image" || d.kind === "chunk_move") { this.streamStats.chunks++; this.onChunk?.(d); this.noteApplied(d, t0); return; }
      if (d.kind === "refine" && !(window as any).__domvecPlantRefineBurst) { this.refineQ.push(d); return; }  // drained per frame
      this.applyDiff(d.cell, d.png_b64, this.levels.length - 1, d.fade_ms || 0);
      this.noteApplied(d, t0);
    });
    this.es.onerror = () => { this.streamStats.connected = false; };
  }
  /** 294 / NEXT19 r3: refine diffs are spread over frames -- at most 4 pictures and 12 words a frame --
   *  so a refine burst never stalls one. Planted `__domvecPlantRefineBurst`: applied as they arrive. */
  private refineQ: any[] = [];
  drainRefines(): void {
    let pics = 0, words = 0;
    while (this.refineQ.length) {
      const d = this.refineQ[0], text = d.cell.modality === "text";
      if (text ? words >= 12 : pics >= 4) break;
      this.refineQ.shift(); text ? words++ : pics++;
      const t0 = performance.now();
      this.applyDiff(d.cell, d.png_b64, this.levels.length - 1, d.fade_ms || 0);
      this.noteApplied(d, t0);
    }
  }
  private noteApplied(d: any, t0: number): void {
      if (d.kind === "refine") this.streamStats.refines++;
      const ms = performance.now() - t0;
      this.streamStats.diffs++; if (d.new_cell) this.streamStats.newCells++;
      this.streamStats.lastApplyMs = ms; this.streamStats.applyMs.push(ms);
      this.streamStats.latencyMs.push(Date.now() - d.t_server + ms);
      if (this.streamStats.applyMs.length > 500) { this.streamStats.applyMs.shift(); this.streamStats.latencyMs.shift(); }
  }
  /** 294 / r3: a refined cell cross-fades (old out, new in, smoothstep over fade_ms) instead of a
   *  hard swap -- r3's motion audit: hard swaps gave 45 blank gaps and 458 hard pops. The new
   *  sprite is added at opacity 0; the old one stays until its fade ends. Planted
   *  `__domvecPlantHardSwap`: the old hard swap. */
  private fades: { sp: THREE.Sprite; from: number; to: number; t0: number; ms: number; drop: boolean }[] = [];
  tickFades(now = performance.now()): void {
    if (!this.fades.length) return;
    this.fades = this.fades.filter((f) => {
      const k = Math.min(1, (now - f.t0) / f.ms), e = k * k * (3 - 2 * k);
      (f.sp.material as THREE.SpriteMaterial).opacity = f.from + (f.to - f.from) * e;
      if (k < 1) return true;
      if (f.drop) { f.sp.parent?.remove(f.sp); (f.sp.material as THREE.SpriteMaterial).map?.dispose(); f.sp.material.dispose(); }
      return false;
    });
  }
  applyDiff(c: Cell, png: string | undefined, li: number, fadeMs = 0): void {
    const key = `${li}:${c.ijk.join("_")}`, old = this.byKey.get(key), Lv = this.levels[li];
    if (!Lv) return;
    if (old) {
      if (!png && old.w === null && c.modality !== "text") {  // same picture: only the cell's data changed
        Object.assign((old.sp as any).userData, { count: c.count, members: (c as any).members || [], cid: (c as any).cid || "", url: c.url || "" });
        return;
      }
      const fade = fadeMs > 0 && !(window as any).__domvecPlantHardSwap && c.modality !== "text";
      if (fade) { (old.sp as any).userData = {}; this.fades.push({ sp: old.sp, from: (old.sp.material as THREE.SpriteMaterial).opacity, to: 0, t0: performance.now(), ms: fadeMs, drop: true }); this.streamStats.fades++; }
      else { Lv.group.remove(old.sp); (old.sp.material as THREE.SpriteMaterial).map?.dispose(); old.sp.material.dispose(); }
      if (old.w) {
        const w = old.w; this.stats.textCells--;
        if (fadeMs > 0 && !(window as any).__domvecPlantHardSwap) {  // words cross-fade too (CSS), no pop
          w.element.style.transition = `opacity ${fadeMs}ms ease`; w.element.style.opacity = "0"; this.streamStats.fades++;
          setTimeout(() => { Lv.words.remove(w); w.element.remove(); }, fadeMs);
        } else { Lv.words.remove(w); w.element.remove(); }
      }
    } else this.stats.tiles++;
    this.addCell(c, li, png);
    const sp = this.byKey.get(key)!.sp;
    if (old && fadeMs > 0 && !(window as any).__domvecPlantHardSwap && c.modality !== "text") {
      const m = sp.material as THREE.SpriteMaterial, target = m.opacity; m.opacity = 0;
      this.fades.push({ sp, from: 0, to: target, t0: performance.now(), ms: fadeMs, drop: false });
    }
    const nw = this.byKey.get(key)!.w;
    if (old && nw && fadeMs > 0 && !(window as any).__domvecPlantHardSwap) {
      const el = nw.element; el.style.opacity = "0"; el.style.transition = `opacity ${fadeMs}ms ease`;
      requestAnimationFrame(() => { el.style.opacity = ""; });
    }
    sp.visible = sp.visible || c.modality === "text";
    this.wordPose = "";  // words re-placed on the next frame
  }
  /** 291 a: a ring on the cell an ego note landed in -- the craft drawn as atlas cells. */
  marks = new Map<string, THREE.Sprite>();
  markCell(ijk: number[], label: string): boolean {
    const li = this.levels.length - 1, e = this.byKey.get(`${li}:${ijk.join("_")}`);
    if (!e) return false;
    const key = ijk.join("_");
    if (this.marks.has(key)) return true;
    const cv = document.createElement("canvas"); cv.width = cv.height = 64;
    const g = cv.getContext("2d")!; g.strokeStyle = "#ffd75e"; g.lineWidth = 5; g.beginPath(); g.arc(32, 32, 27, 0, Math.PI * 2); g.stroke();
    const ring = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(cv), transparent: true, depthWrite: false }));
    ring.position.copy(e.sp.position); ring.scale.copy(e.sp.scale).multiplyScalar(1.6); ring.renderOrder = 10;
    (ring as any).userData = { craft: label };
    this.levels[li].group.add(ring); this.marks.set(key, ring);
    return true;
  }
  private setActive(i: number): void { this.active = i; this.levels.forEach((L, k) => { L.group.visible = k === i && !this.field; L.words.visible = k === i && !this.field; }); }

  /** The tile under the pointer, in the active level. */
  private ray = new THREE.Raycaster();
  pick(x: number, y: number, camera: THREE.Camera, el: HTMLElement): any | null {
    const L = this.levels[this.active]; if (!L || !L.group.visible) return null;  // 297 b: hidden voxel tiles are not hovered; the graph's nodes are
    const r = el.getBoundingClientRect();
    this.ray.setFromCamera(new THREE.Vector2(((x - r.left) / r.width) * 2 - 1, -((y - r.top) / r.height) * 2 + 1), camera);
    const hit = this.ray.intersectObjects(L.group.children.filter((o) => o.visible && o.userData?.tile), false)[0];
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
    try {
      const get = () => this.slot(() => requestUrl({ url: `${this.base}/${path}` }));
      await this.textureFrom((await get().catch(() => get())).arrayBuffer, sp, blur);
    } catch { this.stats.failed++; }
  }
  private async textureFrom(buf: ArrayBuffer, sp: THREE.Sprite, blur: boolean): Promise<void> {
    const mat = sp.material as THREE.SpriteMaterial;
    try {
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

  setVisible(on: boolean): void {
    if (!on) this.point(null);
    this.group.visible = on;
    if (this.css) this.css.domElement.style.display = on ? "" : "none";
  }

  /** Draw the words over the WebGL canvas, from the same camera, every atlas frame. */
  renderWords(camera: THREE.Camera, host: HTMLElement): void {
    if (!this.stats.textCells) return;
    if (!this.css) {
      this.css = new CSS3DRenderer();
      const d = this.css.domElement;
      d.style.cssText = "position:absolute;inset:0;pointer-events:none;overflow:hidden";
      d.className = "domvec-atlas-wordlayer";
      // Beside the canvas, never inside it: a <canvas> renders none of its children (0 of 485 words showed).
      const box = host.tagName === "CANVAS" ? host.parentElement! : host;
      if (getComputedStyle(box).position === "static") box.style.position = "relative";
      box.appendChild(d);
    }
    const w = host.clientWidth, h = host.clientHeight;
    const sz = this.css.getSize();
    if (sz.width !== w || sz.height !== h) this.css.setSize(w, h);
    // A word block shrinks with its voxel to 1-2 px type at the framed distance -- "invisible
    // activations" (user, 2026-12-13). Floor: never under MIN_FONT px on screen. Planted
    // `__domvecPlantTinyWords`: no floor.
    const L = this.levels[this.active], cam = camera as THREE.PerspectiveCamera;
    // Lag (ATLAS-IN-VIEW frames p95 195 ms with 1,487 words): the DOM is only touched when the
    // camera, size or level changed, and only the MAX_WORDS nearest words are drawn.
    // Planted `__domvecPlantWordsEveryFrame`: every frame, every word, as before.
    const tiny = !!(window as any).__domvecPlantTinyWords, every = !!(window as any).__domvecPlantWordsEveryFrame;
    const pose = cam.matrixWorld.elements.map((x) => x.toFixed(1)).join(",") + `|${w}x${h}|${this.active}|${tiny}`;
    if (!every && pose === this.wordPose) return;
    this.wordPose = pose;
    this.stats.wordRenders++;
    if (L && cam.isPerspectiveCamera) {
      const near = every ? L.words.children : [...L.words.children]
        .map((o) => [o, o.position.distanceToSquared(cam.position)] as const).sort((a, b) => a[1] - b[1]);
      const k = h / (2 * Math.tan((cam.fov * Math.PI) / 360));  // screen px per world unit at distance 1
      const edge = (2 * 300) / L.resolution;
      // 288: nearest first, a word block is drawn only if its screen box misses every block
      // already drawn -- stacked blocks read as a grey smear. Planted `__domvecPlantWordOverlap`.
      const overlap = !!(window as any).__domvecPlantWordOverlap, boxes: number[][] = [], v = new THREE.Vector3();
      let shown = 0;
      if (every) for (const o of L.words.children) { o.visible = true; o.scale.setScalar(edge / WORD_PX); }
      else for (const [o] of near as any[]) {
        o.visible = false;
        if (shown >= MAX_WORDS) continue;
        v.copy(o.position).project(cam);
        if (v.z > 1 || Math.abs(v.x) > 1.1 || Math.abs(v.y) > 1.1) continue;
        const d = Math.max(1, o.position.distanceTo(cam.position));
        const s = tiny ? edge / WORD_PX : Math.max(edge / WORD_PX, (MIN_FONT / 13) * (d / k));
        o.scale.setScalar(s);
        const bw = WORD_PX * s * k / d, bh = bw * 0.4, x = (v.x + 1) / 2 * w - bw / 2, y = (1 - v.y) / 2 * h - bh / 2;
        if (!overlap && boxes.some((b) => x < b[2] && b[0] < x + bw && y < b[3] && b[1] < y + bh)) continue;
        boxes.push([x, y, x + bw, y + bh]); o.visible = true; shown++;
      }
      this.stats.wordsShown = shown;
    }
    this.css.render(this.words, camera);
  }

  dispose(): void { this.css?.domElement.remove(); this.css = null; this.es?.close(); this.es = null; }

  /** Carter's zoom: coarse grid far away, finer as the camera comes in. */
  updateLod(camera: THREE.Camera, radius: number): void {
    if (!this.levels.length) return;
    this.drainRefines(); this.tickFades();
    const d = camera.position.length() / radius;
    const want = d > 3 ? 0 : d > 1.6 ? Math.min(1, this.levels.length - 1) : this.levels.length - 1;
    if (want === this.active) return;
    this.levels.forEach((l, i) => { l.group.visible = i === want && !this.field; l.words.visible = i === want && !this.field; });  // 297 b: no voxel tiles under the features
    this.active = want;
    this.stats.activeResolution = this.levels[want].resolution;
    this.stats.visibleTiles = this.levels[want].group.children.length;
  }
}
