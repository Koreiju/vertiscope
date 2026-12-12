/**
 * Pure Carter et al. (2019) Multimodal Activation Atlas layer for domvec / activation-atlas.
 *
 * Drop-in replacement for `domvec/obsidian-plugin/src/atlaslayer.ts`
 * (`constructor(scene)`, `show(data, radius)`, `pointAt(clientX, clientY, camera, el)`,
 * `setVisible`, `clear`, `dispose`, `stats`), implementing `PLUGIN_GOAL 261-263` and
 * `domvec/docs/ATLAS_RESEARCH.md` ("Design: the Carter atlas, faithfully"):
 *
 * - Pure grid of crisp exemplar icons per occupied cell over the atlas's fixed 3D frame:
 *   - `vision`: native-resolution image patch crop fetched via domvec's same-origin proxy
 *     `GET /atlas/icon?url=...`
 *   - `language` / `code`: legible auto-fitted token text rendered onto a high-DPI canvas
 *   - `audio`: crisp waveform glyph on canvas, with WebAudio preview on hover
 * - Sized monotonically by cell activation `count` (dense interior cells fill their cell;
 *   sparse edge cells shrink cleanly — Carter et al.'s density cue).
 * - Fixed orientation in the atlas's own 3D frame (object-permanent, non-billboarded).
 * - NO glow, NO PBR/physical materials, NO point cloud, NO links.
 * - Multi-resolution LOD by camera distance: coarse level globally, finer levels emerging
 *   on zoom-in with hysteresis deadband.
 * - O(delta) incremental cell updates via `patchCells(resolution, touched)` for streaming.
 * - Planted arm (`plantUniformSize` / `globalThis.__domvecPlantUniformAtlasSize`): renders
 *   every cell at one identical icon size regardless of `count` for verifier non-vacuity.
 */

import * as THREE from "three";

THREE.ColorManagement.enabled = true;

export type AtlasModality = "vision" | "language" | "code" | "audio";

export interface AtlasCrop {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface AtlasCell {
  id: string;
  /** Cell centre in atlas unit frame [-1, 1]^3 (or [x, y] -> z = 0). */
  xyz: number[];
  /** Optional integer grid indices [gx, gy, gz]. */
  grid?: number[];
  /** Number of activation pieces landing in this cell. */
  count: number;
  /** Modality of the cell's nearest-to-mean exemplar. */
  modality: AtlasModality;
  /** Source chunk id for domvec hover text preview (`graph.ts:9224`). */
  cid: string;
  /** Token span / short label for language, code, or audio cards. */
  text?: string;
  /** Longer preview snippet for hover tooltip/popover. */
  preview?: string;
  /** Remote or local image URL for vision exemplar (proxied through `/atlas/icon?url=`). */
  image_url?: string;
  /** Patch crop box within `image_url` (normalized 0..1 or pixel coordinates > 1). */
  crop?: AtlasCrop | [number, number, number, number];
  /** Normalized audio waveform samples (-1..1) for audio glyph and WebAudio playback. */
  waveform?: number[];
  /** Optional audio clip URL for WebAudio playback on hover. */
  audio_url?: string;
  /** Optional fundamental pitch (Hz) for synthetic WebAudio preview when `audio_url` is absent. */
  audio_hz?: number;
  /** Optional sample rate for waveform buffer playback (default 16000). */
  audio_sr?: number;
  /** Provenance: exemplar retrieval (default) vs optimization-based feature viz. */
  source?: "exemplar" | "optimized";
  /** Optional level/resolution hint when cells arrive in a flat array. */
  resolution?: number;
  level?: number;
}

export interface AtlasLevel {
  /** Grid resolution per axis (smaller = coarser, e.g. 6, 12, 24). */
  resolution: number;
  /** Occupied cells at this resolution. */
  cells: AtlasCell[];
  /** Optional cell spacing in unit atlas coordinates (defaults to `2 / resolution`). */
  pitch?: number;
}

export interface CarterAtlasData {
  levels?: AtlasLevel[];
  cells?: AtlasCell[];
  resolution?: number;
  error?: string;
  sidecar_base?: string;
  epoch?: number;
  seq?: number;
}

export interface CarterAtlasOptions {
  /** Base URL of the domvec sidecar serving `GET /atlas/icon?url=...` (default `""` for relative or global `__domvecSidecarBase`). */
  sidecarBase?: string;
  /** Planted arm: force every cell to render at one uniform size regardless of `count`. */
  plantUniformSize?: boolean;
  /** Canvas pixel size for crisp exemplar textures (default `256`). */
  iconPx?: number;
  /** Auto-play WebAudio when hovering an audio cell via `pointAt()` (default `false`; domvec can also call `playAudio(cell)` directly). */
  autoPlayHoverAudio?: boolean;
  /** LOD hysteresis fraction to avoid flicker near zoom boundaries (default `0.08`). */
  lodHysteresis?: number;
}

export interface CarterAtlasStats {
  levels: number;
  activeLevel: number;
  activeResolution: number;
  cells: number;
  visibleCells: number;
  byModality: Record<AtlasModality, number>;
  imagesLoaded: number;
  imagesFailed: number;
  minScale: number;
  maxScale: number;
  sizeSpread: number;
  plantedUniformSize: boolean;
  error: string;
}

/** Uniform cell fill ratio used by the planted arm (density sizing disabled). */
export const UNIFORM_PLANT_SCALE = 0.68;

/** Carter edge-shrink bounds as fractions of cell pitch. */
export const MIN_CELL_FILL = 0.55;
export const MAX_CELL_FILL = 0.97;

/** Default texture resolution per exemplar icon (square px). */
export const DEFAULT_ICON_PX = 256;

const VALID_MODALITIES = new Set<AtlasModality>(["vision", "language", "code", "audio"]);

function normalizeModality(raw: unknown, cell?: Partial<AtlasCell>): AtlasModality {
  const s = String(raw || "").toLowerCase();
  if (VALID_MODALITIES.has(s as AtlasModality)) return s as AtlasModality;
  if (s === "image" || s === "patch" || s === "p" || cell?.image_url) return "vision";
  if (s === "sound" || s === "speech" || s === "music" || cell?.waveform?.length || cell?.audio_url) return "audio";
  if (s === "python" || s === "ts" || s === "js" || s === "source") return "code";
  return "language";
}

/**
 * Carter et al. (2019) density-driven icon size ratio in `[MIN_CELL_FILL, MAX_CELL_FILL]`.
 *
 * Uses log-compressed count so dense core clusters fill their grid cell (~0.94)
 * while sparse boundary cells shrink cleanly (~0.28), leaving natural whitespace at
 * the atlas edges without glow or point clouds.
 *
 * When `plantedUniform` is true, returns `UNIFORM_PLANT_SCALE` for every count.
 */
export function cellDensityScale(
  count: number,
  minCount: number,
  maxCount: number,
  plantedUniform = false,
): number {
  if (plantedUniform) return UNIFORM_PLANT_SCALE;
  const c = Math.max(1, Number(count) || 1);
  const lo = Math.max(1, Number(minCount) || 1);
  const hi = Math.max(lo, Number(maxCount) || lo);
  if (hi <= lo) return 0.78;
  const t = Math.max(0, Math.min(1, Math.log1p(c - lo) / Math.log1p(hi - lo)));
  return MIN_CELL_FILL + (MAX_CELL_FILL - MIN_CELL_FILL) * Math.pow(t, 0.75);
}

/**
 * Choose active LOD level index (`0` = coarsest, `levelCount - 1` = finest) from
 * camera distance normalized by atlas radius (`dist / radius`), with ±hysteresis.
 */
export function selectLodLevel(
  normDist: number,
  levelCount: number,
  currentLevel = 0,
  hysteresis = 0.08,
): number {
  if (levelCount <= 1) return 0;
  const cur = Math.max(0, Math.min(levelCount - 1, currentLevel));
  const d = Number.isFinite(normDist) ? Math.max(0, normDist) : 3.0;
  // Thresholds separating level k (coarser) from level k+1 (finer).
  // For 2 levels: [1.65]; for 3 levels: [2.15, 1.30]; generalized smoothly on [1.15, 2.35].
  const thresholds: number[] = [];
  const lo = 1.15;
  const hi = levelCount === 2 ? 1.65 : 2.25;
  for (let k = 0; k < levelCount - 1; k++) {
    const frac = levelCount === 2 ? 0 : k / (levelCount - 2);
    thresholds.push(hi - frac * (hi - lo));
  }
  let target = cur;
  // Move finer when zoomed inside threshold * (1 - hysteresis)
  while (target < levelCount - 1 && d < thresholds[target] * (1 - hysteresis)) {
    target++;
  }
  // Move coarser when zoomed outside threshold * (1 + hysteresis)
  while (target > 0 && d > thresholds[target - 1] * (1 + hysteresis)) {
    target--;
  }
  return target;
}

/**
 * Route remote `http(s)` vision exemplar URLs through domvec's same-origin proxy
 * `GET /atlas/icon?url=...` (sidecar.py, 4 MB cap, `image/*` only).
 * Local `/atlas/icon`, `/media/`, loopback, `data:`, and `blob:` URLs pass through unchanged.
 */
export function iconProxyUrl(rawUrl: string, sidecarBase = ""): string {
  const u = String(rawUrl || "").trim();
  if (!u) return "";
  if (/^(data:image\/|blob:|\/atlas\/icon\?|\/media\/)/i.test(u)) return u;
  if (/^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?\//i.test(u)) return u;
  if (!/^https?:\/\//i.test(u)) return "";
  const base = String(sidecarBase || "").replace(/\/+$/, "");
  return `${base}/atlas/icon?url=${encodeURIComponent(u)}`;
}

/**
 * Resolve a crop rectangle into source image pixel coordinates `(sx, sy, sw, sh)`.
 * Supports normalized `[0..1]` boxes, pixel boxes (`> 1`), or default center-square cover crop.
 */
export function resolveCropRect(
  crop: AtlasCell["crop"],
  imgW: number,
  imgH: number,
): { sx: number; sy: number; sw: number; sh: number } {
  const W = Math.max(1, imgW);
  const H = Math.max(1, imgH);
  if (crop) {
    const [cx, cy, cw, ch] = Array.isArray(crop)
      ? crop
      : [crop.x, crop.y, crop.w, crop.h];
    if (Number.isFinite(cx) && Number.isFinite(cy) && cw > 0 && ch > 0) {
      const normalized = cx >= 0 && cy >= 0 && cx <= 1 && cy <= 1 && cw <= 1 && ch <= 1;
      const sx = Math.max(0, Math.min(W - 1, Math.round(normalized ? cx * W : cx)));
      const sy = Math.max(0, Math.min(H - 1, Math.round(normalized ? cy * H : cy)));
      const sw = Math.max(1, Math.min(W - sx, Math.round(normalized ? cw * W : cw)));
      const sh = Math.max(1, Math.min(H - sy, Math.round(normalized ? ch * H : ch)));
      return { sx, sy, sw, sh };
    }
  }
  const side = Math.min(W, H);
  return {
    sx: Math.floor((W - side) / 2),
    sy: Math.floor((H - side) / 2),
    sw: side,
    sh: side,
  };
}

/**
 * Word-wrap a token span into at most `maxLines` crisp lines for canvas typography.
 */
export function wrapTextLines(raw: string, maxCharsPerLine: number, maxLines = 3): string[] {
  const clean = String(raw || "").replace(/\s+/g, " ").trim();
  if (!clean) return [""];
  const words = clean.split(" ");
  const lines: string[] = [];
  let cur = "";
  for (const w of words) {
    if (!cur) {
      cur = w.length > maxCharsPerLine ? w.slice(0, Math.max(1, maxCharsPerLine - 1)) + "…" : w;
      continue;
    }
    if (cur.length + 1 + w.length <= maxCharsPerLine) {
      cur += " " + w;
    } else {
      lines.push(cur);
      if (lines.length >= maxLines) {
        const last = lines[lines.length - 1];
        if (!last.endsWith("…")) {
          lines[lines.length - 1] = last.slice(0, Math.max(1, maxCharsPerLine - 1)) + "…";
        }
        return lines;
      }
      cur = w.length > maxCharsPerLine ? w.slice(0, Math.max(1, maxCharsPerLine - 1)) + "…" : w;
    }
  }
  if (cur && lines.length < maxLines) lines.push(cur);
  return lines;
}

/**
 * Render a crisp, high-contrast language or code exemplar tile onto a 2D canvas.
 * Clean paper/slate ground, sharp dark typography, zero glow.
 */
/** A pastel ground that varies smoothly over the atlas frame: hue by angle in x/y,
 *  lightness by z -- so adjacent cells share a colour and regions read at a glance. */
export function groundOf(xyz: number[]): string {
  const [x = 0, y = 0, z = 0] = xyz || [];
  const h = Math.round(((Math.atan2(y, x) / (2 * Math.PI)) * 360 + 360) % 360);
  const l = Math.round(80 + 8 * Math.max(-1, Math.min(1, z)));
  return `hsl(${h}, 55%, ${l}%)`;
}

export function renderTextIcon(
  ctx: CanvasRenderingContext2D,
  size: number,
  text: string,
  modality: "language" | "code",
  ground = "",
): void {
  const isCode = modality === "code";
  const label = String(text || "").replace(/\s+/g, " ").trim() || (isCode ? "code" : "text");

  // Crisp neutral ground (Carter paper aesthetic, high legibility against dark or light scenes)
  // A ground tinted by the cell's place in the atlas (Carter: neighbours read as one region).
  ctx.fillStyle = ground || (isCode ? "#eef2f7" : "#f7f6f1");
  ctx.fillRect(0, 0, size, size);

  // Subtle 2px outer hairline + modality left/top keyline (no glow, no heavy chrome)
  ctx.strokeStyle = isCode ? "#cbd5e1" : "#d6d3cb";
  ctx.lineWidth = Math.max(2, Math.round(size * 0.012));
  ctx.strokeRect(1, 1, size - 2, size - 2);

  if (isCode) {
    ctx.fillStyle = "#2563eb";
    ctx.fillRect(0, 0, Math.max(5, Math.round(size * 0.032)), size);
  } else {
    ctx.fillStyle = "#475569";
    ctx.fillRect(0, 0, size, Math.max(4, Math.round(size * 0.022)));
  }

  // Pick largest readable font size that fits cleanly in 1-3 lines via measured width
  const len = label.length;
  let fontSize: number;
  let maxChars: number;
  let maxLines: number;
  if (len <= 11 && !label.includes(" ")) {
    fontSize = Math.round(size * (isCode ? 0.22 : 0.24));
    maxChars = 12;
    maxLines = 1;
  } else if (len <= 18) {
    fontSize = Math.round(size * (isCode ? 0.175 : 0.195));
    maxChars = 12;
    maxLines = 2;
  } else if (len <= 34) {
    fontSize = Math.round(size * (isCode ? 0.135 : 0.15));
    maxChars = 15;
    maxLines = 3;
  } else {
    fontSize = Math.round(size * (isCode ? 0.11 : 0.125));
    maxChars = 18;
    maxLines = 3;
  }

  const family = isCode
    ? 'ui-monospace, "Cascadia Mono", Consolas, Menlo, monospace'
    : 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
  const lines = wrapTextLines(label, maxChars, maxLines);

  ctx.fillStyle = isCode ? "#0f172a" : "#111111";
  ctx.font = `700 ${fontSize}px ${family}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";

  // Scale down proportionally if any wrapped line exceeds horizontal padding
  const padX = Math.round(size * 0.085);
  const maxWidth = size - padX * 2;
  let widest = 0;
  for (const ln of lines) widest = Math.max(widest, ctx.measureText(ln).width);
  if (widest > maxWidth && widest > 0) {
    fontSize = Math.max(15, Math.floor(fontSize * (maxWidth / widest)));
    ctx.font = `700 ${fontSize}px ${family}`;
  }

  const lineH = Math.round(fontSize * 1.24);
  const totalH = lineH * lines.length;
  const startY = (size - totalH) / 2 + lineH / 2 + (isCode ? 0 : 2);
  const cx = isCode ? Math.round(size * 0.515) : Math.round(size / 2);
  for (let i = 0; i < lines.length; i++) {
    ctx.fillText(lines[i], cx, startY + i * lineH, maxWidth);
  }
}

/** Deterministic fallback waveform when an audio cell has no explicit sample array. */
function fallbackWaveform(seedText: string, n = 40): number[] {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < seedText.length; i++) {
    h ^= seedText.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  const f1 = 1.5 + (h % 7) * 0.45;
  const f2 = 4.0 + ((h >>> 8) % 9) * 0.65;
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    const u = i / Math.max(1, n - 1);
    const env = Math.sin(Math.PI * u);
    const v = env * (0.65 * Math.sin(u * Math.PI * 2 * f1) + 0.35 * Math.sin(u * Math.PI * 2 * f2));
    out.push(Math.max(-1, Math.min(1, v)));
  }
  return out;
}

/**
 * Render a crisp waveform glyph for an audio exemplar cell onto a 2D canvas.
 */
export function renderAudioIcon(
  ctx: CanvasRenderingContext2D,
  size: number,
  waveform: number[] | undefined,
  label?: string,
): void {
  ctx.fillStyle = "#f9f4eb";
  ctx.fillRect(0, 0, size, size);

  ctx.strokeStyle = "#d6c8b0";
  ctx.lineWidth = Math.max(2, Math.round(size * 0.012));
  ctx.strokeRect(1, 1, size - 2, size - 2);

  // Subtle warm top keyline identifying audio modality
  ctx.fillStyle = "#b45309";
  ctx.fillRect(0, 0, size, Math.max(4, Math.round(size * 0.025)));

  const samples = (waveform && waveform.length >= 4)
    ? waveform
    : fallbackWaveform(label || "audio", 40);

  const hasLabel = !!(label && label.trim());
  const midY = Math.round(size * (hasLabel ? 0.42 : 0.50));
  const maxAmp = Math.round(size * (hasLabel ? 0.27 : 0.34));
  const padX = Math.round(size * 0.10);
  const usableW = size - padX * 2;

  // Baseline
  ctx.strokeStyle = "#cbd5e1";
  ctx.lineWidth = Math.max(1, Math.round(size * 0.008));
  ctx.beginPath();
  ctx.moveTo(padX, midY);
  ctx.lineTo(size - padX, midY);
  ctx.stroke();

  // Downsample to crisp bars (20..32 bars so bars remain solid even at small edge scales)
  const bars = Math.min(30, Math.max(16, samples.length));
  const step = samples.length / bars;
  const slotW = usableW / bars;
  const barW = Math.max(3, Math.floor(slotW * 0.72));

  let peak = 0;
  const mags: number[] = [];
  for (let b = 0; b < bars; b++) {
    const i0 = Math.floor(b * step);
    const i1 = Math.max(i0 + 1, Math.floor((b + 1) * step));
    let m = 0;
    for (let j = i0; j < i1 && j < samples.length; j++) m = Math.max(m, Math.abs(samples[j]));
    mags.push(m);
    if (m > peak) peak = m;
  }
  const norm = peak > 1e-4 ? 1 / peak : 1;

  for (let b = 0; b < bars; b++) {
    const a = Math.min(1, mags[b] * norm);
    const h = Math.max(4, Math.round(a * maxAmp));
    const x = Math.round(padX + b * slotW + (slotW - barW) / 2);
    ctx.fillStyle = a > 0.72 ? "#b45309" : "#1e293b";
    ctx.fillRect(x, midY - h, barW, h * 2);
  }

  if (hasLabel) {
    const short = wrapTextLines(label!, 14, 1)[0];
    const fs = Math.round(size * 0.135);
    ctx.fillStyle = "#111827";
    ctx.font = `700 ${fs}px system-ui, -apple-system, "Segoe UI", sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(short, Math.round(size / 2), Math.round(size * 0.83), size - padX * 1.6);
  }
}

/**
 * Neutral placeholder drawn on a vision tile while its `/atlas/icon?url=` crop loads
 * (or if the remote host fails). Never blank/invisible.
 */
export function renderVisionPlaceholder(
  ctx: CanvasRenderingContext2D,
  size: number,
  label?: string,
): void {
  ctx.fillStyle = "#e8e8e4";
  ctx.fillRect(0, 0, size, size);
  ctx.strokeStyle = "#c8c8c2";
  ctx.lineWidth = Math.max(2, Math.round(size * 0.012));
  ctx.strokeRect(1, 1, size - 2, size - 2);
  if (label && label.trim()) {
    const short = wrapTextLines(label, 14, 2);
    const fs = Math.round(size * 0.11);
    ctx.fillStyle = "#475569";
    ctx.font = `600 ${fs}px system-ui, -apple-system, sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const lh = Math.round(fs * 1.25);
    const y0 = (size - lh * short.length) / 2 + lh / 2;
    for (let i = 0; i < short.length; i++) {
      ctx.fillText(short[i], Math.round(size / 2), y0 + i * lh, size * 0.84);
    }
  }
}

interface BuiltCell {
  cell: AtlasCell;
  mesh: THREE.Mesh;
  material: THREE.MeshBasicMaterial;
  texture: THREE.CanvasTexture | null;
  canvas: HTMLCanvasElement | null;
  scale: number;
}

interface BuiltLevel {
  resolution: number;
  pitch: number;
  group: THREE.Group;
  cells: Map<string, BuiltCell>;
  meshes: THREE.Mesh[];
  minCount: number;
  maxCount: number;
}

function makeCanvas(size: number): HTMLCanvasElement | null {
  if (typeof document === "undefined" || typeof document.createElement !== "function") return null;
  const c = document.createElement("canvas");
  c.width = size;
  c.height = size;
  return c;
}

export class AtlasLayer {
  group = new THREE.Group();
  /** Exposed flat list of cells in the active level (mirrors old `points` inspection). */
  cells: AtlasCell[] = [];
  /** Planted arm: render every cell at one uniform icon size regardless of `count`. */
  plantUniformSize = false;
  stats: CarterAtlasStats = {
    levels: 0,
    activeLevel: 0,
    activeResolution: 0,
    cells: 0,
    visibleCells: 0,
    byModality: { vision: 0, language: 0, code: 0, audio: 0 },
    imagesLoaded: 0,
    imagesFailed: 0,
    minScale: 0,
    maxScale: 0,
    sizeSpread: 0,
    plantedUniformSize: false,
    error: "",
  };

  private levels: BuiltLevel[] = [];
  private activeLevel = 0;
  private radius = 1;
  private sidecarBase = "";
  private iconPx = DEFAULT_ICON_PX;
  private autoPlayHoverAudio = false;
  private lodHysteresis = 0.08;
  private sharedGeo: THREE.PlaneGeometry | null = null;
  private lodSentinel: THREE.Mesh | null = null;
  private loadGeneration = 0;
  private audioCtx: AudioContext | null = null;
  private audioSrc: AudioBufferSourceNode | null = null;
  private lastHoveredId = "";

  constructor(scene: THREE.Scene, opts: CarterAtlasOptions = {}) {
    this.group.name = "domvec-atlas";
    this.group.visible = false;
    this.plantUniformSize = !!opts.plantUniformSize;
    this.iconPx = Math.max(64, Math.min(512, opts.iconPx ?? DEFAULT_ICON_PX));
    this.autoPlayHoverAudio = !!opts.autoPlayHoverAudio;
    this.lodHysteresis = opts.lodHysteresis ?? 0.08;
    this.sidecarBase = opts.sidecarBase !== undefined
      ? opts.sidecarBase
      : (typeof window !== "undefined" && (window as any).__domvecSidecarBase) || "";

    // Zero-cost sentinel so zoom-level LOD updates automatically inside unmodified render loops.
    const sGeo = new THREE.BufferGeometry();
    sGeo.setAttribute("position", new THREE.BufferAttribute(new Float32Array(3), 3));
    const sMat = new THREE.MeshBasicMaterial({ visible: false });
    this.lodSentinel = new THREE.Mesh(sGeo, sMat);
    this.lodSentinel.name = "domvec-atlas-lod-sentinel";
    this.lodSentinel.frustumCulled = false;
    this.lodSentinel.onBeforeRender = (_r, _s, cam) => {
      if (this.group.visible && this.levels.length > 1) this.updateLod(cam);
    };
    this.group.add(this.lodSentinel);

    scene.add(this.group);
  }

  private isPlantedUniform(): boolean {
    return this.plantUniformSize || !!(globalThis as any).__domvecPlantUniformAtlasSize;
  }

  private resolveSidecarBase(data?: CarterAtlasData | null): string {
    if (data?.sidecar_base !== undefined) return data.sidecar_base;
    if (this.sidecarBase) return this.sidecarBase;
    if (typeof window !== "undefined" && (window as any).__domvecSidecarBase) {
      return String((window as any).__domvecSidecarBase);
    }
    return "";
  }

  /**
   * Build the pure Carter activation atlas from `/atlas/cells` data.
   * `radius` scales unit coordinates `[-1, 1]^3` into the world frame.
   */
  show(data: CarterAtlasData | null, radius: number): void {
    this.clear();
    const planted = this.isPlantedUniform();
    this.stats.plantedUniformSize = planted;
    this.stats.error = data?.error || (data ? "" : "no reply");
    if (!data) return;

    this.radius = Number.isFinite(radius) && radius > 0 ? radius : 1;
    const proxyBase = this.resolveSidecarBase(data);
    const rawLevels = this.extractLevels(data);
    if (!rawLevels.length) return;

    this.sharedGeo = new THREE.PlaneGeometry(1, 1);
    const gen = ++this.loadGeneration;

    // Sort coarsest (lowest resolution) -> finest (highest resolution)
    rawLevels.sort((a, b) => a.resolution - b.resolution);

    for (let li = 0; li < rawLevels.length; li++) {
      const spec = rawLevels[li];
      const pitch = spec.pitch && spec.pitch > 0 ? spec.pitch : 2 / Math.max(1, spec.resolution);
      const grp = new THREE.Group();
      grp.name = `domvec-atlas-level-${spec.resolution}`;
      grp.visible = li === 0;

      const built: BuiltLevel = {
        resolution: spec.resolution,
        pitch,
        group: grp,
        cells: new Map(),
        meshes: [],
        minCount: Infinity,
        maxCount: 0,
      };

      for (const c of spec.cells) {
        const cnt = Math.max(1, Number(c.count) || 1);
        if (cnt < built.minCount) built.minCount = cnt;
        if (cnt > built.maxCount) built.maxCount = cnt;
      }
      if (!Number.isFinite(built.minCount)) built.minCount = 1;
      if (built.maxCount < built.minCount) built.maxCount = built.minCount;

      for (const rawCell of spec.cells) {
        this.upsertCellInLevel(built, rawCell, proxyBase, gen, planted);
      }

      this.group.add(grp);
      this.levels.push(built);
    }

    this.activeLevel = 0;
    this.syncActiveLevelStats();
  }

  /**
   * Incremental O(delta) streaming update: re-icons and resizes only touched cells
   * at `resolution` (or level index when `resolution < levels.length` and no exact
   * resolution matches), matching Carter streaming diff semantics (`PLUGIN_GOAL 263`).
   */
  patchCells(resolution: number, touched: AtlasCell[]): number {
    if (!touched || !touched.length || !this.levels.length) return 0;
    const lvl = this.levels.find((l) => l.resolution === resolution)
      ?? (resolution >= 0 && resolution < this.levels.length ? this.levels[resolution] : null);
    if (!lvl) return 0;

    const planted = this.isPlantedUniform();
    const proxyBase = this.resolveSidecarBase(null);
    let rangeChanged = false;
    for (const c of touched) {
      const cnt = Math.max(1, Number(c.count) || 1);
      if (cnt < lvl.minCount) { lvl.minCount = cnt; rangeChanged = true; }
      if (cnt > lvl.maxCount) { lvl.maxCount = cnt; rangeChanged = true; }
    }

    for (const c of touched) {
      this.upsertCellInLevel(lvl, c, proxyBase, this.loadGeneration, planted);
    }
    if (rangeChanged) {
      for (const bc of lvl.cells.values()) {
        const fill = cellDensityScale(bc.cell.count, lvl.minCount, lvl.maxCount, planted);
        const s = lvl.pitch * this.radius * fill;
        bc.scale = s;
        bc.mesh.scale.set(s, s, 1);
      }
    }
    this.syncActiveLevelStats();
    return touched.length;
  }

  private extractLevels(data: CarterAtlasData): AtlasLevel[] {
    if (Array.isArray(data.levels) && data.levels.length > 0) {
      return data.levels
        .filter((l) => l && Array.isArray(l.cells) && l.cells.length > 0)
        .map((l) => ({
          resolution: Math.max(1, Number(l.resolution) || Math.round(Math.cbrt(l.cells.length)) || 8),
          cells: l.cells,
          pitch: l.pitch,
        }));
    }
    if (Array.isArray(data.cells) && data.cells.length > 0) {
      const byRes = new Map<number, AtlasCell[]>();
      const fallbackRes = Math.max(1, Number(data.resolution) || 10);
      for (const c of data.cells) {
        const r = Math.max(1, Number(c.resolution ?? c.level ?? fallbackRes));
        let arr = byRes.get(r);
        if (!arr) { arr = []; byRes.set(r, arr); }
        arr.push(c);
      }
      return Array.from(byRes.entries()).map(([resolution, cells]) => ({ resolution, cells }));
    }
    return [];
  }

  private upsertCellInLevel(
    lvl: BuiltLevel,
    raw: AtlasCell,
    proxyBase: string,
    gen: number,
    planted: boolean,
  ): void {
    const xyz = Array.isArray(raw.xyz) ? raw.xyz : [0, 0, 0];
    const modality = normalizeModality(raw.modality, raw);
    const cell: AtlasCell = {
      ...raw,
      id: String(raw.id || `${lvl.resolution}:${raw.cid || "cell"}:${lvl.cells.size}`),
      xyz: [Number(xyz[0]) || 0, Number(xyz[1]) || 0, Number(xyz[2]) || 0],
      count: Math.max(1, Number(raw.count) || 1),
      modality,
      cid: String(raw.cid || ""),
    };

    const existing = lvl.cells.get(cell.id);
    if (existing) {
      this.disposeBuiltCell(lvl, existing);
    }

    const fill = cellDensityScale(cell.count, lvl.minCount, lvl.maxCount, planted);
    const size = lvl.pitch * this.radius * fill;
    const { texture, canvas } = this.buildIconTexture(cell, proxyBase, gen);

    // Pure Carter material: unlit, no glow, no specular/PBR, fixed color fidelity
    const mat = new THREE.MeshBasicMaterial({
      map: texture,
      color: texture ? 0xffffff : this.fallbackSolidColor(cell.modality),
      side: THREE.DoubleSide,
      toneMapped: false,
    });

    const mesh = new THREE.Mesh(this.sharedGeo!, mat);
    mesh.position.set(
      cell.xyz[0] * this.radius,
      cell.xyz[1] * this.radius,
      cell.xyz[2] * this.radius,
    );
    // Fixed orientation in the atlas frame (never billboarded)
    mesh.rotation.set(0, 0, 0);
    mesh.scale.set(size, size, 1);
    mesh.userData.atlasCell = cell;

    lvl.group.add(mesh);
    lvl.meshes.push(mesh);
    lvl.cells.set(cell.id, { cell, mesh, material: mat, texture, canvas, scale: size });
  }

  private fallbackSolidColor(mod: AtlasModality): number {
    switch (mod) {
      case "vision": return 0xd4d4ce;
      case "code": return 0xeef2f7;
      case "audio": return 0xf9f4eb;
      default: return 0xf7f6f1;
    }
  }

  private buildIconTexture(
    cell: AtlasCell,
    proxyBase: string,
    gen: number,
  ): { texture: THREE.CanvasTexture | null; canvas: HTMLCanvasElement | null } {
    const canvas = makeCanvas(this.iconPx);
    if (!canvas) return { texture: null, canvas: null };
    const ctx = canvas.getContext("2d");
    if (!ctx) return { texture: null, canvas: null };

    const px = this.iconPx;
    if (cell.modality === "language" || cell.modality === "code") {
      renderTextIcon(ctx, px, cell.text || cell.preview || cell.cid, cell.modality, groundOf(cell.xyz));
    } else if (cell.modality === "audio") {
      renderAudioIcon(ctx, px, cell.waveform, cell.text || cell.preview);
    } else {
      renderVisionPlaceholder(ctx, px, cell.text);
    }

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 8;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.generateMipmaps = true;
    tex.needsUpdate = true;

    if (cell.modality === "vision" && cell.image_url) {
      const proxied = iconProxyUrl(cell.image_url, proxyBase);
      if (proxied && typeof Image !== "undefined") {
        const img = new Image();
        img.crossOrigin = "anonymous";
        img.onload = () => {
          if (gen !== this.loadGeneration) return;
          const w = img.naturalWidth || img.width;
          const h = img.naturalHeight || img.height;
          if (!(w > 0 && h > 0)) {
            this.stats.imagesFailed++;
            return;
          }
          const { sx, sy, sw, sh } = resolveCropRect(cell.crop, w, h);
          // Transparent icons (svg, png favicons) drew as black silhouettes: lay the cell's ground first.
          ctx.fillStyle = groundOf(cell.xyz);
          ctx.fillRect(0, 0, px, px);
          ctx.imageSmoothingEnabled = true;
          ctx.imageSmoothingQuality = "high";
          ctx.drawImage(img, sx, sy, sw, sh, 2, 2, px - 4, px - 4);
          // Crisp 2px neutral border separating adjacent vision patches cleanly
          ctx.strokeStyle = "rgba(20, 20, 20, 0.28)";
          ctx.lineWidth = 2;
          ctx.strokeRect(1, 1, px - 2, px - 2);
          tex.needsUpdate = true;
          this.stats.imagesLoaded++;
        };
        img.onerror = () => {
          if (gen !== this.loadGeneration) return;
          this.stats.imagesFailed++;
        };
        img.src = proxied;
      } else if (!proxied) {
        this.stats.imagesFailed++;
      }
    }

    return { texture: tex, canvas };
  }

  /**
   * Switch active resolution level based on camera distance to the atlas centre.
   * Coarse level is shown globally; finer cells emerge smoothly as the camera zooms in.
   */
  updateLod(camera: THREE.Camera): number {
    if (this.levels.length <= 1) return 0;
    const center = new THREE.Vector3();
    this.group.getWorldPosition(center);
    const camPos = new THREE.Vector3();
    camera.getWorldPosition(camPos);
    const normDist = camPos.distanceTo(center) / Math.max(this.radius, 1e-6);
    const next = selectLodLevel(normDist, this.levels.length, this.activeLevel, this.lodHysteresis);
    if (next !== this.activeLevel) {
      this.activeLevel = next;
      for (let i = 0; i < this.levels.length; i++) {
        this.levels[i].group.visible = i === this.activeLevel;
      }
      this.syncActiveLevelStats();
    }
    return this.activeLevel;
  }

  private syncActiveLevelStats(): void {
    const byModality: Record<AtlasModality, number> = { vision: 0, language: 0, code: 0, audio: 0 };
    let totalCells = 0;
    for (const lvl of this.levels) {
      totalCells += lvl.cells.size;
      for (const bc of lvl.cells.values()) byModality[bc.cell.modality]++;
    }
    const cur = this.levels[this.activeLevel] || null;
    this.cells = cur ? Array.from(cur.cells.values()).map((bc) => bc.cell) : [];

    let minScale = Infinity;
    let maxScale = 0;
    if (cur) {
      for (const bc of cur.cells.values()) {
        if (bc.scale < minScale) minScale = bc.scale;
        if (bc.scale > maxScale) maxScale = bc.scale;
      }
    }
    if (!Number.isFinite(minScale)) minScale = 0;

    this.stats = {
      ...this.stats,
      levels: this.levels.length,
      activeLevel: this.activeLevel,
      activeResolution: cur ? cur.resolution : 0,
      cells: totalCells,
      visibleCells: cur ? cur.cells.size : 0,
      byModality,
      minScale: +minScale.toFixed(4),
      maxScale: +maxScale.toFixed(4),
      sizeSpread: minScale > 0 ? +(maxScale / minScale).toFixed(4) : 0,
      plantedUniformSize: this.isPlantedUniform(),
      error: this.levels.length ? "" : this.stats.error,
    };
  }

  /**
   * Raycast the currently visible Carter LOD level under `(clientX, clientY)`.
   * Returns the hit `AtlasCell` (carrying `.cid`, `.text`, `.preview`, `.modality`,
   * `.waveform`, `.audio_url`) so domvec can display its text preview and play its sound.
   */
  pointAt(
    clientX: number,
    clientY: number,
    camera: THREE.Camera,
    el: HTMLElement,
  ): AtlasCell | null {
    if (!this.group.visible || !this.levels.length) return null;
    this.updateLod(camera);
    const cur = this.levels[this.activeLevel];
    if (!cur || !cur.meshes.length) return null;

    const r = el.getBoundingClientRect();
    if (!(r.width > 0 && r.height > 0)) return null;
    const ndc = new THREE.Vector2(
      ((clientX - r.left) / r.width) * 2 - 1,
      -((clientY - r.top) / r.height) * 2 + 1,
    );
    const rc = new THREE.Raycaster();
    rc.setFromCamera(ndc, camera);
    const hit = rc.intersectObjects(cur.meshes, false)[0];
    const cell = (hit?.object?.userData?.atlasCell as AtlasCell | undefined) || null;

    if (cell) {
      if (this.autoPlayHoverAudio && cell.modality === "audio" && cell.id !== this.lastHoveredId) {
        void this.playAudio(cell);
      }
      this.lastHoveredId = cell.id;
    } else {
      if (this.lastHoveredId) this.stopAudio();
      this.lastHoveredId = "";
    }
    return cell;
  }

  /**
   * Play an audio cell's snippet via WebAudio (`audio_url` if present, else a short
   * click-free playback synthesized from `cell.waveform` / `cell.audio_hz`).
   */
  async playAudio(cell: AtlasCell): Promise<boolean> {
    if (!cell || cell.modality !== "audio") return false;
    const Ctor: typeof AudioContext | undefined =
      typeof window !== "undefined"
        ? ((window as any).AudioContext || (window as any).webkitAudioContext)
        : undefined;
    if (!Ctor) return false;
    this.stopAudio();
    try {
      if (!this.audioCtx) this.audioCtx = new Ctor();
      if (this.audioCtx.state === "suspended") await this.audioCtx.resume();
      const ctx = this.audioCtx;
      let buf: AudioBuffer | null = null;

      if (cell.audio_url && typeof fetch === "function") {
        const resp = await fetch(cell.audio_url);
        if (resp.ok) {
          const arr = await resp.arrayBuffer();
          buf = await ctx.decodeAudioData(arr);
        }
      }

      if (!buf) {
        const sr = ctx.sampleRate || 22050;
        const durSec = 0.35;
        const n = Math.max(256, Math.floor(sr * durSec));
        buf = ctx.createBuffer(1, n, sr);
        const out = buf.getChannelData(0);
        const wf = (cell.waveform && cell.waveform.length >= 4)
          ? cell.waveform
          : fallbackWaveform(cell.text || cell.cid || "audio", 40);
        const baseHz = Math.max(80, Math.min(2000, Number(cell.audio_hz) || 330));
        for (let i = 0; i < n; i++) {
          const t = i / sr;
          const u = i / n;
          const fade = Math.min(1, u / 0.08) * Math.min(1, (1 - u) / 0.15);
          const idx = Math.min(wf.length - 1, Math.floor(u * wf.length));
          const env = 0.25 + 0.75 * Math.abs(wf[idx]);
          out[i] = 0.22 * fade * env * Math.sin(2 * Math.PI * baseHz * t);
        }
      }

      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.connect(ctx.destination);
      src.onended = () => { if (this.audioSrc === src) this.audioSrc = null; };
      this.audioSrc = src;
      src.start();
      return true;
    } catch {
      return false;
    }
  }

  stopAudio(): void {
    if (this.audioSrc) {
      try { this.audioSrc.stop(); } catch { /* already stopped */ }
      try { this.audioSrc.disconnect(); } catch { /* disconnected */ }
      this.audioSrc = null;
    }
  }

  setVisible(on: boolean): void {
    this.group.visible = on;
    if (!on) {
      this.stopAudio();
      this.lastHoveredId = "";
    }
  }

  private disposeBuiltCell(lvl: BuiltLevel, bc: BuiltCell): void {
    lvl.group.remove(bc.mesh);
    const idx = lvl.meshes.indexOf(bc.mesh);
    if (idx >= 0) lvl.meshes.splice(idx, 1);
    bc.texture?.dispose();
    bc.material.dispose();
    lvl.cells.delete(bc.cell.id);
  }

  clear(): void {
    this.loadGeneration++;
    this.stopAudio();
    this.lastHoveredId = "";
    for (const lvl of this.levels) {
      for (const bc of Array.from(lvl.cells.values())) {
        this.disposeBuiltCell(lvl, bc);
      }
      this.group.remove(lvl.group);
    }
    this.levels = [];
    this.cells = [];
    this.activeLevel = 0;
    if (this.sharedGeo) {
      this.sharedGeo.dispose();
      this.sharedGeo = null;
    }
    this.stats = {
      levels: 0,
      activeLevel: 0,
      activeResolution: 0,
      cells: 0,
      visibleCells: 0,
      byModality: { vision: 0, language: 0, code: 0, audio: 0 },
      imagesLoaded: 0,
      imagesFailed: 0,
      minScale: 0,
      maxScale: 0,
      sizeSpread: 0,
      plantedUniformSize: this.isPlantedUniform(),
      error: "",
    };
  }

  dispose(): void {
    this.clear();
    if (this.lodSentinel) {
      this.lodSentinel.geometry.dispose();
      (this.lodSentinel.material as THREE.Material).dispose();
      this.group.remove(this.lodSentinel);
      this.lodSentinel = null;
    }
    if (this.audioCtx) {
      void this.audioCtx.close().catch(() => undefined);
      this.audioCtx = null;
    }
    this.group.parent?.remove(this.group);
  }
}

export { AtlasLayer as CarterAtlasLayer };
