/**
 * Instanced 3D procedural PBR glyph layer for activation-atlas / domvec.
 *
 * Drop-in replacement for `domvec/obsidian-plugin/src/unitlayer.ts`
 * (`UnitPointLayer` + `parseUnitId`), implementing the Multi-Channel UMAP ->
 * 3D Procedural PBR Renderer Specification (v2.0: sections 1.2-1.4, 2.5, 6, 7,
 * 8, 9, 10.2, 10.4, 11.4).
 *
 * Key invariants:
 * - GPU instancing via two `THREE.InstancedMesh` LOD pools (high-detail 320-tri
 *   icosphere foreground + low-detail 80-tri icosphere background) with
 *   identical 11-float (44-byte) `THREE.InstancedInterleavedBuffer` layouts
 *   (`aColor` vec3, `aMaterialA` vec4, `aMaterialB` vec4) and +/-10% distance
 *   hysteresis.
 * - Color management via `THREE.ColorManagement.enabled = true` and sRGB ->
 *   linear conversion on CPU (`THREE.SRGBColorSpace`); zero `pow(..., 2.2)`
 *   anywhere in TS or GLSL.
 * - Per-instance PBR material driven by each node's `hsv` array
 *   `[h, s, v, roughness, metalness, iridescence]` matching
 *   `domvec/obsidian/layout.py MATERIAL_CHANNELS`.
 * - Spherical Harmonic vertex displacement (`evalHarmonicDisplacement`) with
 *   exact finite-difference tangent normals and view-space distance decay.
 * - Emissive glow preserved (`totalEmissiveRadiance`), and nearby glowing nodes
 *   act as dynamic `THREE.PointLight`s from a fixed zero-recompile pool so
 *   surrounding PBR glyphs catch their light through Three.js's physical BRDF.
 * - Planted arm (`plantUniformMaterial = true` or
 *   `globalThis.__domvecPlantUniformPbrMaterial`): collapses all instances to
 *   one uniform flat dielectric material for verifier non-vacuity testing.
 */
import * as THREE from "three";

THREE.ColorManagement.enabled = true;

const UNIT = /^(.+)\|([tp])(\d+)$/;
const NOT_CHUNK = /^(page:|path:|file:|kg:)/;

/** Matches `domvec/obsidian/layout.py MATERIAL_CHANNELS`. */
export const MATERIAL_CHANNELS = ["roughness", "metalness", "iridescence"] as const;

/** Interleaved float stride per instance (11 floats = 44 bytes; spec §1.4 & §2.5). */
export const INTERLEAVED_STRIDE = 11;
export const ATTR_OFFSET_COLOR = 0;      // vec3 (floats 0..2, bytes 0..11)
export const ATTR_OFFSET_MAT_A = 3;      // vec4 (floats 3..6, bytes 12..27)
export const ATTR_OFFSET_MAT_B = 7;      // vec4 (floats 7..10, bytes 28..43)

export const DEFAULT_LOD_SPLIT_DIST = 90.0;
export const LOD_HYSTERESIS_RATIO = 0.10; // +/-10% deadband (spec §10.4)
export const DEFAULT_MAX_GLOW_LIGHTS = 6;
export const MAX_GLOW_LIGHTS_HARD = 8;

const DEFAULT_TOKEN_RADIUS = 0.38;
const DEFAULT_PATCH_RADIUS = 0.48;

const UNIFORM_PLANT_MATERIAL = {
  basis: 0.5,
  freq: 0.25,
  warp: 0.0,
  roughness: 0.5,
  metalness: 0.0,
  shAmp: 0.0,
  emissive: 0.35,
  iridescence: 0.0,
} as const;

/** `<cid>|t<i>` / `<cid>|p<i>` -> its parts, else null. */
export function parseUnitId(id: string): { parent: string; kind: "t" | "p"; index: number } | null {
  const m = UNIT.exec(String(id));
  if (!m || NOT_CHUNK.test(m[1])) return null;
  return { parent: m[1], kind: m[2] as "t" | "p", index: Number(m[3]) };
}

export interface PbrGlyphOptions {
  /** Maximum visible units when LOD capping is active (default `UnitPointLayer.CAP = 8192`). */
  cap?: number;
  /** Initial per-pool instance capacity before dynamic growth (default `256`). */
  initialCapacity?: number;
  /** World-space camera distance threshold between high and low LOD pools (default `90`). */
  lodSplitDist?: number;
  /** Base radius for text token glyphs in world units (default `0.38`). */
  tokenRadius?: number;
  /** Base radius for image patch glyphs in world units (default `0.48`). */
  patchRadius?: number;
  /** Global glyph scale multiplier applied solely in `instanceMatrix` (default `1.0`). */
  glyphScale?: number;
  /** Maximum pooled `THREE.PointLight`s driven by nearby glowing nodes (default `6`, max `8`). */
  maxGlowLights?: number;
  /** World-space range of each nearby glowing-node light (default `48`). */
  glowLightDistance?: number;
  /** Intensity multiplier for nearby glowing-node lights (default `6.0`). */
  glowLightIntensity?: number;
  /** Minimum spatial separation between selected glowing-node lights (default `10`). */
  minGlowLightSpacing?: number;
  /** Enable Voronoi basis evaluation in high-LOD fragment shader (default `true`). */
  useVoronoi?: boolean;
  /** Use Voronoi F2-F1 crisp cell-border mode (default `false`). */
  voronoiEdge?: boolean;
  /** Enable mobile feature tier (disables Voronoi, warp, Toksvig; caps fBm to 2 octaves). */
  mobilePrecision?: boolean;
  /** Buffer usage hint: `THREE.DynamicDrawUsage` (default for LOD updates) or `StaticDrawUsage`. */
  bufferUsage?: THREE.Usage;
  /** Global SH displacement amplitude scale (default `1.0`). */
  shAmplitude?: number;
  /** Global bump strength scale (default `0.35`). */
  bumpScale?: number;
  /** Global emissive radiance multiplier (default `1.2`). */
  emissiveScale?: number;
  /** View-space distance where SH displacement starts fading (default `40`). */
  shNearDist?: number;
  /** View-space distance where SH displacement reaches zero (default `220`). */
  shFarDist?: number;
  /** Object-space procedural pattern frequency `[min, max]` (default `[2.0, 48.0]`). */
  frequencyRange?: [number, number];
}

export interface GlowLightSource {
  position: [number, number, number];
  /** Linear RGB `[r, g, b]` or CSS hex color string. */
  color: [number, number, number] | string;
  /** Relative glow strength (typical `0.35..2.0`). */
  intensity: number;
}

export interface PbrMaterialValues {
  basis: number;       // U1: aMaterialA.x in [0, 1]
  freq: number;        // U2: aMaterialA.y in [0, 1]
  warp: number;        // U3: aMaterialA.z in [0, 1]
  roughness: number;   // U4: aMaterialA.w in [0.05, 0.95]
  metalness: number;   // U5: aMaterialB.x in [0, 1]
  shAmp: number;       // U6: aMaterialB.y in [0, 1]
  emissive: number;    // U7: aMaterialB.z in [0, 1]
  iridescence: number; // U8: aMaterialB.w in [0, 1] (domvec MATERIAL_CHANNELS[2])
}

export interface PbrGlyphStats {
  // Drop-in UnitPointLayer fields
  parents: number;
  units: number;
  visible: number;
  tokens: number;
  patches: number;
  ms: number;
  // Additive PBR / LOD / light telemetry
  highLod: number;
  lowLod: number;
  glowLights: number;
  drawCalls: number;
  materialVariance: number;
  uniqueMaterialBuckets: number;
  plantedUniformMaterial: boolean;
}

export interface ShaderVariantConfig {
  lowLod: boolean;
  useVoronoi: boolean;
  voronoiEdge: boolean;
  mobilePrecision: boolean;
}

interface GlyphRecord {
  id: string;
  parent: string;
  kind: "t" | "p";
  index: number;
  pos: [number, number, number];
  /** Linear RGB albedo converted via Three.js ColorManagement (no pow 2.2). */
  color: THREE.Color;
  /** Raw sanitized material channels from node `hsv[3..]`. */
  rawHsv: number[] | null;
}

interface LodPool {
  name: "high" | "low";
  detail: number;
  capacity: number;
  mesh: THREE.InstancedMesh;
  geometry: THREE.IcosahedronGeometry;
  material: THREE.MeshPhysicalMaterial;
  data: Float32Array;
  interleaved: THREE.InstancedInterleavedBuffer;
  instanceToId: string[];
}

function clamp01(x: number): number {
  if (!Number.isFinite(x)) return 0;
  return x < 0 ? 0 : x > 1 ? 1 : x;
}

function clamp(x: number, lo: number, hi: number): number {
  if (!Number.isFinite(x)) return lo;
  return x < lo ? lo : x > hi ? hi : x;
}

function finiteOr(arr: number[] | null | undefined, idx: number, fallback: number): number {
  if (!arr || idx >= arr.length) return fallback;
  const v = arr[idx];
  return Number.isFinite(v) ? v : fallback;
}

/**
 * Convert `[hDeg, s, v]` (HSV) into a linear-working-space `THREE.Color` using
 * Three.js's built-in sRGB -> linear color management (IEC 61966-2-1 transfer,
 * strictly avoiding manual `pow(..., 2.2)` per spec §1.3).
 */
export function hsvToLinearColor(
  hsv: number[] | null | undefined,
  kind: "t" | "p",
  fallback = "#9aa0a6",
  target = new THREE.Color(),
): THREE.Color {
  if (!hsv || hsv.length < 3 || !Number.isFinite(hsv[0]) || !Number.isFinite(hsv[1]) || !Number.isFinite(hsv[2])) {
    // With THREE.ColorManagement.enabled = true, CSS hex is parsed as sRGB and
    // stored in linear working space automatically.
    target.set(fallback);
    if (kind === "p") {
      // Subtle lift in sRGB space before re-linearizing so patches separate from tokens.
      const sr = clamp01(target.r);
      const sg = clamp01(target.g);
      const sb = clamp01(target.b);
      target.setRGB(Math.min(1, sr * 1.12), Math.min(1, sg * 1.12), Math.min(1, sb * 1.12));
    }
    return target;
  }

  const h = (((hsv[0] % 360) + 360) % 360) / 60;
  let s = clamp01(hsv[1]);
  // Spec §3.1: clamp V in [0.15, 0.90] so dark glyphs keep bump shadows and
  // bright glyphs do not clip specular highlights.
  let v = clamp(hsv[2], 0.15, 0.90);
  if (kind === "p") {
    s = Math.min(1.0, s * 1.08);
    v = Math.min(0.90, v + 0.06);
  }

  const c = v * s;
  const x = c * (1 - Math.abs((h % 2) - 1));
  const m = v - c;
  let r = 0, g = 0, b = 0;
  if (h < 1) { r = c; g = x; b = 0; }
  else if (h < 2) { r = x; g = c; b = 0; }
  else if (h < 3) { r = 0; g = c; b = x; }
  else if (h < 4) { r = 0; g = x; b = c; }
  else if (h < 5) { r = x; g = 0; b = c; }
  else { r = c; g = 0; b = x; }

  // Exact sRGB -> linear via Three.js ColorManagement (no pow(2.2)).
  target.setRGB(r + m, g + m, b + m, THREE.SRGBColorSpace);
  return target;
}

/**
 * Derive the 8 normalized `[0, 1]` procedural PBR channels from a node's `hsv`
 * array `[h, s, v, roughness, metalness, iridescence, ...]`.
 *
 * When `plantUniform` is true (planted arm: all instances one material), every
 * instance collapses to `UNIFORM_PLANT_MATERIAL`.
 */
export function unpackMaterialChannels(
  hsv: number[] | null | undefined,
  kind: "t" | "p",
  isFirstParent: boolean,
  plantUniform: boolean,
): PbrMaterialValues {
  if (plantUniform) {
    return { ...UNIFORM_PLANT_MATERIAL };
  }

  const roughness = clamp(finiteOr(hsv, 3, 0.45), 0.05, 0.95);
  const metalness = clamp01(finiteOr(hsv, 4, 0.10));
  const iridescence = clamp01(finiteOr(hsv, 5, 0.0));

  // Extended pattern channels U1..U3 and SH amplitude U6 either come directly
  // from optional UMAP dims hsv[6..9] or derive smoothly from MATERIAL_CHANNELS
  // so every node's roughness / metalness / iridescence has cohesive micro-detail
  // and silhouette expression without hard branches.
  const basis = clamp01(finiteOr(hsv, 6, 0.15 + 0.70 * iridescence + 0.15 * metalness));
  const freq = clamp01(finiteOr(hsv, 7, 0.15 + 0.65 * roughness));
  const warp = clamp01(finiteOr(hsv, 8, 0.10 + 0.75 * iridescence));
  const shDefault = 0.08 + 0.55 * iridescence + (kind === "p" ? 0.18 : 0.0);
  const shAmp = clamp01(finiteOr(hsv, 9, shDefault));

  // Emissive glow is always kept (base >= 0.35 matching domvec streaming orbs),
  // boosted for focused/hovered (`first`) parents so they shine and drive bloom.
  const baseGlow = clamp01(0.35 + 0.25 * iridescence);
  const emissive = isFirstParent ? clamp01(baseGlow + 0.55) : baseGlow;

  return { basis, freq, warp, roughness, metalness, shAmp, emissive, iridescence };
}

/**
 * Shared sine-free procedural GLSL library + Spherical Harmonic displacement
 * (Spec §7, §8, §9). Uses zero `pow(..., 2.2)` and zero `sin()` inside hashes.
 */
export const PBR_GLSL_COMMON = /* glsl */ `
// --- PBR Glyph Procedural Core (Spec v2.0 §§7-9, sine-free, ColorManagement linear) ---
vec3 pbrHash33(vec3 p3) {
  p3 = fract(p3 * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yxz + 33.33);
  return fract((p3.xxy + p3.yxx) * p3.zyx);
}

float pbrHash13(vec3 p) {
  return pbrHash33(p).x;
}

float pbrValueNoise3D(vec3 p) {
  vec3 i = floor(p);
  vec3 f = fract(p);
  vec3 u = f * f * (3.0 - 2.0 * f);
  float n000 = pbrHash13(i + vec3(0.0, 0.0, 0.0));
  float n100 = pbrHash13(i + vec3(1.0, 0.0, 0.0));
  float n010 = pbrHash13(i + vec3(0.0, 1.0, 0.0));
  float n110 = pbrHash13(i + vec3(1.0, 1.0, 0.0));
  float n001 = pbrHash13(i + vec3(0.0, 0.0, 1.0));
  float n101 = pbrHash13(i + vec3(1.0, 0.0, 1.0));
  float n011 = pbrHash13(i + vec3(0.0, 1.0, 1.0));
  float n111 = pbrHash13(i + vec3(1.0, 1.0, 1.0));
  return mix(
    mix(mix(n000, n100, u.x), mix(n010, n110, u.x), u.y),
    mix(mix(n001, n101, u.x), mix(n011, n111, u.x), u.y),
    u.z
  ) * 2.0 - 1.0;
}

#ifdef USE_VORONOI
float pbrVoronoi3D(vec3 x) {
  vec3 n = floor(x);
  vec3 f = fract(x);
  float minDist = 8.0;
  float secondDist = 8.0;
  for (int k = -1; k <= 1; k++) {
    for (int j = -1; j <= 1; j++) {
      for (int i = -1; i <= 1; i++) {
        vec3 g = vec3(float(i), float(j), float(k));
        vec3 o = pbrHash33(n + g);
        vec3 r = g + o - f;
        float d = dot(r, r);
        if (d < minDist) {
          secondDist = minDist;
          minDist = d;
        } else if (d < secondDist) {
          secondDist = d;
        }
      }
    }
  }
  #ifdef VORONOI_EDGE
    return clamp(sqrt(secondDist) - sqrt(minDist), 0.0, 1.0);
  #else
    return clamp(sqrt(minDist), 0.0, 1.0);
  #endif
}
#endif

float pbrBandLimitedFbm(vec3 p, float w) {
  float value = 0.0;
  float amp = 0.5;
  float freq = 1.0;
  #if defined(LOW_LOD) || defined(MOBILE_PRECISION)
    const int MAX_OCTAVES = 2;
  #else
    const int MAX_OCTAVES = 5;
  #endif
  for (int i = 0; i < MAX_OCTAVES; i++) {
    float nyquistWeight = 1.0 - smoothstep(0.25, 0.75, w * freq);
    if (nyquistWeight <= 0.001) break;
    value += amp * nyquistWeight * pbrValueNoise3D(p * freq);
    freq *= 2.02;
    amp *= 0.5;
  }
  return value;
}

float pbrBandLimitedWave(float phase, float w) {
  return sin(phase) * exp(-0.5 * w * w);
}

float evalHarmonicDisplacement(vec3 dir, float uHarmonicParam) {
  float y20  = 0.31539 * (3.0 * dir.z * dir.z - 1.0);
  float y22  = 0.54627 * (dir.x * dir.x - dir.y * dir.y);
  float y2m2 = 1.09255 * (dir.x * dir.y);
  float lobeMix = mix(y20, y22 + 0.5 * y2m2, smoothstep(0.2, 0.8, uHarmonicParam));
  return uHarmonicParam * 0.35 * lobeMix;
}
`;

const FRAGMENT_EVALUATORS = /* glsl */ `
float evaluatePatternHeight(
  highp vec3 objPos,
  float uBasis,
  float uFreq,
  float uWarp,
  float uSeed,
  out highp float outPixelWidth
) {
  float scale = mix(uFrequencyRange.x, uFrequencyRange.y, uFreq);
  highp vec3 p = (objPos + vec3(uSeed * 17.3)) * scale;
  outPixelWidth = length(fwidth(p));

  #ifdef MOBILE_PRECISION
    highp vec3 pWarped = p;
  #else
    float warpFilter = 1.0 - smoothstep(0.2, 0.8, outPixelWidth);
    vec3 warpOffset = vec3(
      pbrValueNoise3D(p * 0.5 + vec3(0.0, 13.1, 7.4)),
      pbrValueNoise3D(p * 0.5 + vec3(5.2, 0.0, 19.8)),
      pbrValueNoise3D(p * 0.5 + vec3(11.7, 3.9, 0.0))
    );
    highp vec3 pWarped = p + (uWarp * 2.5 * warpFilter) * warpOffset;
  #endif

  float w0 = 1.0 - smoothstep(0.0, 0.5, uBasis);
  float w2 = smoothstep(0.5, 1.0, uBasis);
  float w1 = 1.0 - w0 - w2;

  float hVoronoi = 0.5;
  #if defined(USE_VORONOI) && !defined(LOW_LOD) && !defined(MOBILE_PRECISION)
    float voronoiFade = 1.0 - smoothstep(0.25, 0.75, outPixelWidth);
    if (w0 > 0.001 && voronoiFade > 0.001) {
      hVoronoi = mix(0.5, pbrVoronoi3D(pWarped), voronoiFade);
    }
  #endif

  float hFbm = 0.5;
  if (w1 > 0.001) {
    hFbm = pbrBandLimitedFbm(pWarped, outPixelWidth) * 0.5 + 0.5;
  }

  float hWave = 0.5;
  if (w2 > 0.001) {
    float phase = (pWarped.x + pWarped.y + pWarped.z) * 3.14159265;
    hWave = pbrBandLimitedWave(phase, outPixelWidth * 3.14159265) * 0.5 + 0.5;
  }

  return clamp(w0 * hVoronoi + w1 * hFbm + w2 * hWave, 0.0, 1.0);
}

highp vec3 perturbNormalFromHeight(highp vec3 N, highp vec3 viewPos, highp float height, float bumpStrength) {
  highp vec3 dPosX = dFdx(viewPos);
  highp vec3 dPosY = dFdy(viewPos);
  highp float dHx = dFdx(height);
  highp float dHy = dFdy(height);
  highp vec3 r1 = cross(dPosY, N);
  highp vec3 r2 = cross(N, dPosX);
  highp float det = dot(dPosX, r1);
  float signDet = det < 0.0 ? -1.0 : 1.0;
  highp vec3 surfGrad = signDet * (dHx * r1 + dHy * r2);
  highp vec3 perturbed = abs(det) * N - bumpStrength * surfGrad;
  highp float len2 = dot(perturbed, perturbed);
  return len2 > 1e-12 ? perturbed * inversesqrt(len2) : N;
}
`;

export function buildVariantCacheKey(v: ShaderVariantConfig): string {
  return [
    "pbr-glyph-v2",
    v.lowLod ? "LOW_LOD" : "HIGH_LOD",
    v.useVoronoi && !v.lowLod && !v.mobilePrecision ? "VOR1" : "VOR0",
    v.voronoiEdge ? "EDGE1" : "EDGE0",
    v.mobilePrecision ? "MOB1" : "MOB0",
  ].join(":");
}

/**
 * Patch a Three.js `MeshPhysicalMaterial` shader pair (`onBeforeCompile` hook)
 * with §6.1 / §7 / §8 / §9 procedural PBR injections.
 *
 * Exported separately so unit tests can inspect and validate the compiled GLSL
 * strings directly against `THREE.ShaderLib.physical` without requiring a live
 * browser WebGL context.
 */
export function patchPbrGlyphShader(
  shader: { vertexShader: string; fragmentShader: string; uniforms: Record<string, THREE.IUniform> },
  variant: ShaderVariantConfig,
  customUniforms: Record<string, THREE.IUniform>,
): void {
  Object.assign(shader.uniforms, customUniforms);

  const defineLines: string[] = ["#define USE_EMISSIVE"];
  if (variant.lowLod) defineLines.push("#define LOW_LOD");
  if (variant.useVoronoi && !variant.lowLod && !variant.mobilePrecision) defineLines.push("#define USE_VORONOI");
  if (variant.voronoiEdge) defineLines.push("#define VORONOI_EDGE");
  if (variant.mobilePrecision) defineLines.push("#define MOBILE_PRECISION");
  const definesBlock = defineLines.join("\n") + "\n";

  // --- Vertex shader injections (§6.1, §7.1-7.3) ---
  const vertCommon = /* glsl */ `
${definesBlock}
attribute vec3 aColor;
attribute vec4 aMaterialA;
attribute vec4 aMaterialB;
uniform float uSHAmplitude;
uniform float uNearDist;
uniform float uFarDist;
uniform vec4 uChannelMaskB;
varying highp vec3 vObjectPos;
varying vec3 vGlyphColor;
varying vec4 vMatA;
varying vec4 vMatB;
${PBR_GLSL_COMMON}
`;

  const vertNormal = /* glsl */ `
#include <beginnormal_vertex>
vec3 pbrDir = normalize(position);
#ifdef USE_INSTANCING
  vec4 pbrMvCenter = modelViewMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
#else
  vec4 pbrMvCenter = modelViewMatrix * vec4(0.0, 0.0, 0.0, 1.0);
#endif
float pbrDistFade = 1.0 - smoothstep(uNearDist, uFarDist, -pbrMvCenter.z);
float pbrShAmp = clamp(aMaterialB.y * uChannelMaskB.y, 0.0, 1.0) * uSHAmplitude * pbrDistFade;
float pbrShDisp0 = evalHarmonicDisplacement(pbrDir, pbrShAmp);
if (pbrShAmp > 1e-4) {
  vec3 pbrUp = abs(pbrDir.y) < 0.999 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);
  vec3 pbrT1 = normalize(cross(pbrDir, pbrUp));
  vec3 pbrT2 = normalize(cross(pbrDir, pbrT1));
  float pbrEps = 1e-3;
  vec3 pbrD1 = normalize(pbrDir + pbrEps * pbrT1);
  vec3 pbrD2 = normalize(pbrDir + pbrEps * pbrT2);
  vec3 pbrP0 = pbrDir * (1.0 + pbrShDisp0);
  vec3 pbrP1 = pbrD1 * (1.0 + evalHarmonicDisplacement(pbrD1, pbrShAmp));
  vec3 pbrP2 = pbrD2 * (1.0 + evalHarmonicDisplacement(pbrD2, pbrShAmp));
  objectNormal = normalize(cross(pbrP1 - pbrP0, pbrP2 - pbrP0));
}
`;

  const vertBegin = /* glsl */ `
#include <begin_vertex>
transformed = pbrDir * (1.0 + pbrShDisp0);
vObjectPos = position;
vGlyphColor = aColor;
vMatA = aMaterialA;
vMatB = aMaterialB;
`;

  // --- Fragment shader injections (§6.1, §5.1, §8, §9) ---
  const fragCommon = /* glsl */ `
${definesBlock}
uniform vec2 uFrequencyRange;
uniform float uBumpScale;
uniform float uPatternStrength;
uniform float uEmissiveScale;
uniform vec4 uChannelMaskA;
uniform vec4 uChannelMaskB;
varying highp vec3 vObjectPos;
varying vec3 vGlyphColor;
varying vec4 vMatA;
varying vec4 vMatB;
${PBR_GLSL_COMMON}
${FRAGMENT_EVALUATORS}
`;

  const fragColor = /* glsl */ `
#include <color_fragment>
highp float pbrPixelWidth = 0.0;
float pbrBasis = clamp(vMatA.x * uChannelMaskA.x, 0.0, 1.0);
float pbrFreq = clamp(vMatA.y * uChannelMaskA.y, 0.0, 1.0);
float pbrWarp = clamp(vMatA.z * uChannelMaskA.z, 0.0, 1.0);
float pbrSeed = fract(vMatB.w + dot(vGlyphColor, vec3(0.31, 0.57, 0.12)));
highp float pbrHeight = evaluatePatternHeight(vObjectPos, pbrBasis, pbrFreq, pbrWarp, pbrSeed, pbrPixelWidth);
float pbrCavityAO = mix(1.0, smoothstep(0.0, 0.3, pbrHeight), uPatternStrength);
diffuseColor.rgb *= vGlyphColor * pbrCavityAO;
`;

  const fragRoughness = /* glsl */ `
#include <roughnessmap_fragment>
float pbrBaseRough = clamp(mix(0.5, vMatA.w, uChannelMaskA.w), 0.05, 0.95);
roughnessFactor = clamp(pbrBaseRough + (0.5 - pbrHeight) * 0.25 * uPatternStrength, 0.04, 0.96);
`;

  const fragMetalness = /* glsl */ `
#include <metalnessmap_fragment>
metalnessFactor = clamp(vMatB.x * uChannelMaskB.x, 0.0, 1.0);
`;

  const fragNormalMaps = /* glsl */ `
#include <normal_fragment_maps>
if (uBumpScale > 0.0 && uPatternStrength > 0.0) {
  float pbrBumpStrength = (uBumpScale * uPatternStrength) / mix(1.0, 4.0, pbrFreq);
  normal = perturbNormalFromHeight(normal, -vViewPosition, pbrHeight, pbrBumpStrength);
}
#ifndef MOBILE_PRECISION
{
  highp vec3 pbrDNdx = dFdx(normal);
  highp vec3 pbrDNdy = dFdy(normal);
  float pbrNormalVar = max(dot(pbrDNdx, pbrDNdx), dot(pbrDNdy, pbrDNdy));
  float pbrKernelRough2 = min(2.0 * pbrNormalVar, 0.18);
  float pbrAlpha = clamp(roughnessFactor, 0.04, 0.96);
  roughnessFactor = clamp(sqrt(clamp(pbrAlpha * pbrAlpha + pbrKernelRough2, 0.0, 1.0)), 0.04, 0.96);
}
#endif
`;

  const fragEmissive = /* glsl */ `
#include <emissivemap_fragment>
#ifdef USE_EMISSIVE
  totalEmissiveRadiance += vGlyphColor * (clamp(vMatB.z * uChannelMaskB.z, 0.0, 1.0) * uEmissiveScale);
#endif
`;

  const fragPhysical = /* glsl */ `
#include <lights_physical_fragment>
material.roughness = clamp(material.roughness, 0.04, 0.96);
#ifdef USE_IRIDESCENCE
  float pbrIrid = clamp(vMatB.w * uChannelMaskB.w, 0.0, 1.0);
  material.iridescence = pbrIrid;
  material.iridescenceThickness = mix(iridescenceThicknessMinimum, iridescenceThicknessMaximum, pbrIrid);
#endif
`;

  const replaceOrThrow = (src: string, tag: string, replacement: string): string => {
    if (!src.includes(tag)) {
      throw new Error(`PbrGlyphLayer: expected Three.js shader chunk ${tag} not found`);
    }
    return src.replace(tag, replacement);
  };

  shader.vertexShader = replaceOrThrow(shader.vertexShader, "#include <common>", `#include <common>\n${vertCommon}`);
  shader.vertexShader = replaceOrThrow(shader.vertexShader, "#include <beginnormal_vertex>", vertNormal);
  shader.vertexShader = replaceOrThrow(shader.vertexShader, "#include <begin_vertex>", vertBegin);

  shader.fragmentShader = replaceOrThrow(shader.fragmentShader, "#include <common>", `#include <common>\n${fragCommon}`);
  shader.fragmentShader = replaceOrThrow(shader.fragmentShader, "#include <color_fragment>", fragColor);
  shader.fragmentShader = replaceOrThrow(shader.fragmentShader, "#include <roughnessmap_fragment>", fragRoughness);
  shader.fragmentShader = replaceOrThrow(shader.fragmentShader, "#include <metalnessmap_fragment>", fragMetalness);
  shader.fragmentShader = replaceOrThrow(shader.fragmentShader, "#include <normal_fragment_maps>", fragNormalMaps);
  shader.fragmentShader = replaceOrThrow(shader.fragmentShader, "#include <emissivemap_fragment>", fragEmissive);
  shader.fragmentShader = replaceOrThrow(shader.fragmentShader, "#include <lights_physical_fragment>", fragPhysical);
}

/**
 * Instanced PBR glyph layer — drop-in replacement for `domvec`'s `UnitPointLayer`.
 */
export class PbrGlyphLayer {
  static CAP = 8192;

  private scene: THREE.Scene;
  private kids = new Map<string, Map<string, GlyphRecord>>();
  private prevLod = new Map<string, "high" | "low">();
  private pools: Record<"high" | "low", LodPool>;
  private glowLightPool: THREE.PointLight[] = [];
  private externalGlowLights: GlowLightSource[] = [];
  private opts: Required<PbrGlyphOptions>;

  // Scratch math objects reused across rebuilds (zero per-frame heap churn).
  private tmpMat = new THREE.Matrix4();
  private tmpPos = new THREE.Vector3();
  private tmpQuat = new THREE.Quaternion();
  private tmpScale = new THREE.Vector3();
  private tmpColor = new THREE.Color();

  dirty = false;
  /** Planted (inherited from `UnitPointLayer`): draw every child without CAP limit. */
  plantNoLod = false;
  /** Planted arm: collapse all instances to one uniform flat dielectric material. */
  plantUniformMaterial = false;

  lastStats: PbrGlyphStats = {
    parents: 0,
    units: 0,
    visible: 0,
    tokens: 0,
    patches: 0,
    ms: 0,
    highLod: 0,
    lowLod: 0,
    glowLights: 0,
    drawCalls: 0,
    materialVariance: 0,
    uniqueMaterialBuckets: 0,
    plantedUniformMaterial: false,
  };

  constructor(scene: THREE.Scene, options: PbrGlyphOptions = {}) {
    this.scene = scene;
    THREE.ColorManagement.enabled = true;
    this.opts = {
      cap: options.cap ?? PbrGlyphLayer.CAP,
      initialCapacity: Math.max(16, options.initialCapacity ?? 256),
      lodSplitDist: options.lodSplitDist ?? DEFAULT_LOD_SPLIT_DIST,
      tokenRadius: options.tokenRadius ?? DEFAULT_TOKEN_RADIUS,
      patchRadius: options.patchRadius ?? DEFAULT_PATCH_RADIUS,
      glyphScale: options.glyphScale ?? 1.0,
      maxGlowLights: clamp(Math.floor(options.maxGlowLights ?? DEFAULT_MAX_GLOW_LIGHTS), 0, MAX_GLOW_LIGHTS_HARD),
      glowLightDistance: options.glowLightDistance ?? 48.0,
      glowLightIntensity: options.glowLightIntensity ?? 6.0,
      minGlowLightSpacing: options.minGlowLightSpacing ?? 10.0,
      useVoronoi: options.useVoronoi ?? true,
      voronoiEdge: options.voronoiEdge ?? false,
      mobilePrecision: options.mobilePrecision ?? false,
      bufferUsage: options.bufferUsage ?? THREE.DynamicDrawUsage,
      shAmplitude: options.shAmplitude ?? 1.0,
      bumpScale: options.bumpScale ?? 0.35,
      emissiveScale: options.emissiveScale ?? 1.2,
      shNearDist: options.shNearDist ?? 40.0,
      shFarDist: options.shFarDist ?? 220.0,
      frequencyRange: options.frequencyRange ?? [2.0, 48.0],
    };

    // High LOD: IcosahedronGeometry(1, 3) = 320 tris (162 unique verts in Three r185).
    // Low LOD:  IcosahedronGeometry(1, 1) = 80 tris  (42 unique verts in Three r185).
    this.pools = {
      high: this.createPool("high", 3, this.opts.initialCapacity),
      low: this.createPool("low", 1, this.opts.initialCapacity),
    };

    // Fixed zero-recompile pool of nearby glowing-node PointLights.
    for (let i = 0; i < this.opts.maxGlowLights; i++) {
      const light = new THREE.PointLight(0xffffff, 0, this.opts.glowLightDistance, 1.6);
      light.name = `domvec-pbr-glow-light-${i}`;
      scene.add(light);
      this.glowLightPool.push(light);
    }
  }

  private createUniforms(): Record<string, THREE.IUniform> {
    return {
      uSHAmplitude: { value: this.opts.shAmplitude },
      uNearDist: { value: this.opts.shNearDist },
      uFarDist: { value: this.opts.shFarDist },
      uFrequencyRange: { value: new THREE.Vector2(this.opts.frequencyRange[0], this.opts.frequencyRange[1]) },
      uBumpScale: { value: this.opts.bumpScale },
      uPatternStrength: { value: 1.0 },
      uEmissiveScale: { value: this.opts.emissiveScale },
      uChannelMaskA: { value: new THREE.Vector4(1, 1, 1, 1) },
      uChannelMaskB: { value: new THREE.Vector4(1, 1, 1, 1) },
    };
  }

  private createMaterial(lowLod: boolean): THREE.MeshPhysicalMaterial {
    const variant: ShaderVariantConfig = {
      lowLod,
      useVoronoi: this.opts.useVoronoi,
      voronoiEdge: this.opts.voronoiEdge,
      mobilePrecision: this.opts.mobilePrecision,
    };
    const cacheKey = buildVariantCacheKey(variant);
    const uniforms = this.createUniforms();

    // Base diffuse/emissive are multiplied/added per-instance in linear space.
    // `iridescence: 1.0` enables `#define USE_IRIDESCENCE` on MeshPhysicalMaterial,
    // which is then overridden per-instance in `lights_physical_fragment` by `vMatB.w`.
    const mat = new THREE.MeshPhysicalMaterial({
      color: new THREE.Color(1, 1, 1),
      emissive: new THREE.Color(0, 0, 0),
      roughness: 1.0,
      metalness: 1.0,
      iridescence: 1.0,
      iridescenceIOR: 1.35,
      iridescenceThicknessRange: [120, 480],
    });
    mat.userData.uniforms = uniforms;
    mat.userData.variant = variant;
    mat.customProgramCacheKey = () => cacheKey;
    mat.onBeforeCompile = (shader: {
      vertexShader: string;
      fragmentShader: string;
      uniforms: Record<string, THREE.IUniform>;
    }) => {
      patchPbrGlyphShader(shader, variant, mat.userData.uniforms);
      mat.userData.shader = shader;
    };
    return mat;
  }

  private createPool(name: "high" | "low", detail: number, capacity: number): LodPool {
    const geometry = new THREE.IcosahedronGeometry(1, detail);
    const data = new Float32Array(capacity * INTERLEAVED_STRIDE);
    const interleaved = new THREE.InstancedInterleavedBuffer(data, INTERLEAVED_STRIDE);
    interleaved.setUsage(this.opts.bufferUsage);

    // Identical interleaved attribute layout on BOTH LOD pools (spec §1.4, §2.5, §10.4).
    geometry.setAttribute("aColor", new THREE.InterleavedBufferAttribute(interleaved, 3, ATTR_OFFSET_COLOR));
    geometry.setAttribute("aMaterialA", new THREE.InterleavedBufferAttribute(interleaved, 4, ATTR_OFFSET_MAT_A));
    geometry.setAttribute("aMaterialB", new THREE.InterleavedBufferAttribute(interleaved, 4, ATTR_OFFSET_MAT_B));

    const material = this.createMaterial(name === "low");
    const mesh = new THREE.InstancedMesh(geometry, material, capacity);
    mesh.count = 0;
    mesh.name = `domvec-pbr-glyphs-${name}`;
    mesh.instanceMatrix.setUsage(this.opts.bufferUsage);
    this.scene.add(mesh);

    return { name, detail, capacity, mesh, geometry, material, data, interleaved, instanceToId: [] };
  }

  private ensurePoolCapacity(poolName: "high" | "low", needed: number): LodPool {
    const cur = this.pools[poolName];
    if (needed <= cur.capacity) return cur;
    let nextCap = cur.capacity;
    while (nextCap < needed) nextCap *= 2;
    this.scene.remove(cur.mesh);
    cur.geometry.dispose();
    cur.material.dispose();
    const grown = this.createPool(poolName, cur.detail, nextCap);
    this.pools[poolName] = grown;
    return grown;
  }

  /**
   * Drop-in `UnitPointLayer.upsert`: registers or updates `<cid>|t<i>` / `<cid>|p<i>`
   * with world-space `pos` and `hsv = [h, s, v, roughness?, metalness?, iridescence?, ...]`.
   */
  upsert(id: string, pos: number[], hsv?: number[] | null, fallback = "#9aa0a6"): boolean {
    const u = parseUnitId(id);
    if (!u || !pos || pos.length < 3 || !Number.isFinite(pos[0]) || !Number.isFinite(pos[1]) || !Number.isFinite(pos[2])) {
      return false;
    }
    let m = this.kids.get(u.parent);
    if (!m) {
      m = new Map();
      this.kids.set(u.parent, m);
    }
    const color = hsvToLinearColor(hsv, u.kind, fallback, new THREE.Color());
    const rawHsv = hsv ? hsv.slice() : null;
    m.set(id, {
      id,
      parent: u.parent,
      kind: u.kind,
      index: u.index,
      pos: [pos[0], pos[1], pos[2]],
      color,
      rawHsv,
    });
    this.dirty = true;
    return true;
  }

  /** Drop-in `UnitPointLayer.removeIds`: deletes unit IDs or entire parent chunks. */
  removeIds(ids: Iterable<string>): void {
    for (const raw of ids) {
      const id = String(raw);
      const u = parseUnitId(id);
      if (u) {
        const parentMap = this.kids.get(u.parent);
        if (parentMap?.delete(id)) {
          this.prevLod.delete(id);
          if (parentMap.size === 0) this.kids.delete(u.parent);
          this.dirty = true;
        }
      } else {
        const removed = this.kids.get(id);
        if (removed) {
          for (const kidId of removed.keys()) this.prevLod.delete(kidId);
          this.kids.delete(id);
          this.dirty = true;
        }
      }
    }
  }

  /** Drop-in `UnitPointLayer.isExpanded`. */
  isExpanded(cid: string): boolean {
    return (this.kids.get(cid)?.size || 0) > 0;
  }

  /** Optional external glowing emitters (e.g. hovered/search-result chunk nodes from graph.ts). */
  setExternalGlowLights(sources: GlowLightSource[]): void {
    this.externalGlowLights = sources.slice();
    this.dirty = true;
  }

  /** Update global shader uniforms without recompilation (spec §6.2 & §10.5). */
  setUniforms(partial: Partial<{
    shAmplitude: number;
    bumpScale: number;
    patternStrength: number;
    emissiveScale: number;
    shNearDist: number;
    shFarDist: number;
    frequencyRange: [number, number];
    channelMaskA: [number, number, number, number];
    channelMaskB: [number, number, number, number];
  }>): void {
    for (const pool of [this.pools.high, this.pools.low]) {
      const u = pool.material.userData.uniforms as Record<string, THREE.IUniform>;
      if (partial.shAmplitude !== undefined) u.uSHAmplitude.value = partial.shAmplitude;
      if (partial.bumpScale !== undefined) u.uBumpScale.value = partial.bumpScale;
      if (partial.patternStrength !== undefined) u.uPatternStrength.value = partial.patternStrength;
      if (partial.emissiveScale !== undefined) u.uEmissiveScale.value = partial.emissiveScale;
      if (partial.shNearDist !== undefined) u.uNearDist.value = partial.shNearDist;
      if (partial.shFarDist !== undefined) u.uFarDist.value = partial.shFarDist;
      if (partial.frequencyRange !== undefined) {
        (u.uFrequencyRange.value as THREE.Vector2).set(partial.frequencyRange[0], partial.frequencyRange[1]);
      }
      if (partial.channelMaskA !== undefined) (u.uChannelMaskA.value as THREE.Vector4).set(...partial.channelMaskA);
      if (partial.channelMaskB !== undefined) (u.uChannelMaskB.value as THREE.Vector4).set(...partial.channelMaskB);
    }
  }

  /** Read-only accessors for inspection, picking (`instanceToId`), and tests. */
  getPools(): { high: THREE.InstancedMesh; low: THREE.InstancedMesh } {
    return { high: this.pools.high.mesh, low: this.pools.low.mesh };
  }

  getInstanceId(pool: "high" | "low", instanceId: number): string | null {
    return this.pools[pool].instanceToId[instanceId] ?? null;
  }

  getGlowLights(): readonly THREE.PointLight[] {
    return this.glowLightPool;
  }

  private isUniformPlanted(): boolean {
    return this.plantUniformMaterial || Boolean((globalThis as any).__domvecPlantUniformPbrMaterial);
  }

  /**
   * Drop-in `UnitPointLayer.rebuild`:
   * 1. Priority-selects visible units (`first` parents always, then parents nearest camera up to CAP).
   * 2. Buckets visible units into `high` (320-tri) and `low` (80-tri) `InstancedMesh` pools
   *    using +/-10% distance hysteresis around `lodSplitDist`.
   * 3. Packs `instanceMatrix` (sole owner of scale) and stride-11 `InstancedInterleavedBuffer`
   *    (`aColor`, `aMaterialA`, `aMaterialB`), calls `.needsUpdate = true` and `.computeBoundingSphere()`.
   * 4. Places the pooled `THREE.PointLight`s at the top nearby glowing nodes.
   */
  rebuild(camera: THREE.Camera, first: string[], parentPos: (cid: string) => number[] | null): void {
    const t0 = performance.now();
    const cam = (camera as any).position as THREE.Vector3;
    const plantedUniform = this.isUniformPlanted();

    const firstSet = new Set(first.filter((c) => this.kids.has(c)));
    const order = [...firstSet];
    const rest = [...this.kids.keys()]
      .filter((c) => !firstSet.has(c))
      .map((c) => {
        const p = parentPos(c);
        const d = p ? Math.hypot(p[0] - cam.x, p[1] - cam.y, p[2] - cam.z) : Infinity;
        return [c, d] as [string, number];
      })
      .sort((a, b) => a[1] - b[1])
      .map(([c]) => c);

    const cap = this.plantNoLod ? Infinity : Math.min(this.opts.cap, PbrGlyphLayer.CAP);
    const enterHigh = this.opts.lodSplitDist * (1 - LOD_HYSTERESIS_RATIO);
    const exitHigh = this.opts.lodSplitDist * (1 + LOD_HYSTERESIS_RATIO);

    let totalUnits = 0;
    for (const m of this.kids.values()) totalUnits += m.size;

    const highList: { rec: GlyphRecord; mat: PbrMaterialValues }[] = [];
    const lowList: { rec: GlyphRecord; mat: PbrMaterialValues }[] = [];

    // Aggregate per-parent glowing cluster summaries for nearby-node lighting.
    interface GlowCandidate {
      x: number; y: number; z: number;
      r: number; g: number; b: number;
      glow: number;
      priority: number;
      dist: number;
    }
    const glowCandidates: GlowCandidate[] = [];

    let visible = 0;
    let tokens = 0;
    let patches = 0;

    // Track per-instance material spread (variance + quantized distinct buckets).
    let roughSum = 0, roughSq = 0;
    let metalSum = 0, metalSq = 0;
    let iridSum = 0, iridSq = 0;
    const matBuckets = new Set<string>();

    for (const cid of [...order, ...rest]) {
      if (visible >= cap) break;
      const isFirst = firstSet.has(cid);
      const group = this.kids.get(cid)!;

      let gx = 0, gy = 0, gz = 0;
      let gr = 0, gg = 0, gb = 0;
      let gMaxGlow = 0;
      let gCount = 0;

      for (const rec of group.values()) {
        if (visible >= cap) break;
        const mat = unpackMaterialChannels(rec.rawHsv, rec.kind, isFirst, plantedUniform);
        const dist = Math.hypot(rec.pos[0] - cam.x, rec.pos[1] - cam.y, rec.pos[2] - cam.z);

        // LOD bucket with +/-10% distance hysteresis (spec §10.4).
        let bucket: "high" | "low";
        if (isFirst) {
          bucket = "high";
        } else {
          const prev = this.prevLod.get(rec.id);
          if (prev === "high") bucket = dist > exitHigh ? "low" : "high";
          else if (prev === "low") bucket = dist < enterHigh ? "high" : "low";
          else bucket = dist <= this.opts.lodSplitDist ? "high" : "low";
        }
        this.prevLod.set(rec.id, bucket);

        if (bucket === "high") highList.push({ rec, mat });
        else lowList.push({ rec, mat });

        visible++;
        if (rec.kind === "t") tokens++;
        else patches++;

        roughSum += mat.roughness; roughSq += mat.roughness * mat.roughness;
        metalSum += mat.metalness; metalSq += mat.metalness * mat.metalness;
        iridSum += mat.iridescence; iridSq += mat.iridescence * mat.iridescence;
        matBuckets.add(
          `${Math.round(mat.roughness * 15)}:${Math.round(mat.metalness * 15)}:${Math.round(mat.iridescence * 15)}`,
        );

        gx += rec.pos[0]; gy += rec.pos[1]; gz += rec.pos[2];
        gr += rec.color.r; gg += rec.color.g; gb += rec.color.b;
        if (mat.emissive > gMaxGlow) gMaxGlow = mat.emissive;
        gCount++;
      }

      if (gCount > 0 && gMaxGlow > 0.05) {
        const cx = gx / gCount, cy = gy / gCount, cz = gz / gCount;
        const dist = Math.hypot(cx - cam.x, cy - cam.y, cz - cam.z);
        const r = gr / gCount, g = gg / gCount, b = gb / gCount;
        const normDist = dist / Math.max(1, this.opts.glowLightDistance);
        const score = (gMaxGlow * (isFirst ? 3.0 : 1.0)) / (1.0 + normDist * normDist);
        glowCandidates.push({ x: cx, y: cy, z: cz, r, g, b, glow: gMaxGlow, priority: score, dist });
      }
    }

    // Also include explicit external glowing nodes (e.g. hovered/search-result chunks).
    for (const ext of this.externalGlowLights) {
      if (!ext || ext.intensity <= 0) continue;
      const [ex, ey, ez] = ext.position;
      if (!Number.isFinite(ex) || !Number.isFinite(ey) || !Number.isFinite(ez)) continue;
      if (typeof ext.color === "string") this.tmpColor.set(ext.color);
      else this.tmpColor.setRGB(ext.color[0], ext.color[1], ext.color[2]);
      const dist = Math.hypot(ex - cam.x, ey - cam.y, ez - cam.z);
      const normDist = dist / Math.max(1, this.opts.glowLightDistance);
      const score = (ext.intensity * 4.0) / (1.0 + normDist * normDist);
      glowCandidates.push({
        x: ex, y: ey, z: ez,
        r: this.tmpColor.r, g: this.tmpColor.g, b: this.tmpColor.b,
        glow: ext.intensity,
        priority: score,
        dist,
      });
    }

    // Write both LOD pools with identical interleaved layouts & bounding spheres.
    this.writePool("high", highList);
    this.writePool("low", lowList);

    // Sync uniform pattern mask (planted arm disables procedural modulation too).
    const patternStrength = plantedUniform ? 0.0 : 1.0;
    for (const pool of [this.pools.high, this.pools.low]) {
      (pool.material.userData.uniforms as Record<string, THREE.IUniform>).uPatternStrength.value = patternStrength;
    }

    // Update nearby glowing-node point lights (zero add/remove -> zero recompile).
    const activeLights = this.updateGlowLights(glowCandidates);

    const invN = visible > 0 ? 1 / visible : 0;
    const varR = visible > 0 ? Math.max(0, roughSq * invN - (roughSum * invN) ** 2) : 0;
    const varM = visible > 0 ? Math.max(0, metalSq * invN - (metalSum * invN) ** 2) : 0;
    const varI = visible > 0 ? Math.max(0, iridSq * invN - (iridSum * invN) ** 2) : 0;
    const materialVariance = Number((varR + varM + varI).toFixed(6));

    this.dirty = false;
    this.lastStats = {
      parents: this.kids.size,
      units: totalUnits,
      visible,
      tokens,
      patches,
      ms: Math.round((performance.now() - t0) * 10) / 10,
      highLod: highList.length,
      lowLod: lowList.length,
      glowLights: activeLights,
      drawCalls: (highList.length > 0 ? 1 : 0) + (lowList.length > 0 ? 1 : 0),
      materialVariance,
      uniqueMaterialBuckets: matBuckets.size,
      plantedUniformMaterial: plantedUniform,
    };
  }

  private writePool(
    poolName: "high" | "low",
    items: { rec: GlyphRecord; mat: PbrMaterialValues }[],
  ): void {
    const pool = this.ensurePoolCapacity(poolName, items.length);
    const data = pool.data;
    const ids = pool.instanceToId;
    ids.length = items.length;

    const gScale = this.opts.glyphScale;
    this.tmpQuat.identity();

    for (let i = 0; i < items.length; i++) {
      const { rec, mat } = items[i];
      ids[i] = rec.id;

      // Apply glyph scale strictly inside instanceMatrix (spec §1.4: never double-scale).
      const radius = (rec.kind === "p" ? this.opts.patchRadius : this.opts.tokenRadius) * gScale;
      this.tmpPos.set(rec.pos[0], rec.pos[1], rec.pos[2]);
      this.tmpScale.set(radius, radius, radius);
      this.tmpMat.compose(this.tmpPos, this.tmpQuat, this.tmpScale);
      pool.mesh.setMatrixAt(i, this.tmpMat);

      const base = i * INTERLEAVED_STRIDE;
      // aColor (linear RGB)
      data[base + 0] = rec.color.r;
      data[base + 1] = rec.color.g;
      data[base + 2] = rec.color.b;
      // aMaterialA: U1 basis, U2 freq, U3 warp, U4 roughness
      data[base + 3] = mat.basis;
      data[base + 4] = mat.freq;
      data[base + 5] = mat.warp;
      data[base + 6] = mat.roughness;
      // aMaterialB: U5 metalness, U6 shAmp, U7 emissive, U8 iridescence
      data[base + 7] = mat.metalness;
      data[base + 8] = mat.shAmp;
      data[base + 9] = mat.emissive;
      data[base + 10] = mat.iridescence;
    }

    pool.mesh.count = items.length;
    pool.mesh.instanceMatrix.needsUpdate = true;
    pool.interleaved.needsUpdate = true;
    // Spec §1.4: recompute bounding sphere after instanceMatrix updates.
    pool.mesh.computeBoundingSphere();
  }

  private updateGlowLights(
    candidates: { x: number; y: number; z: number; r: number; g: number; b: number; glow: number; priority: number }[],
  ): number {
    if (this.glowLightPool.length === 0) return 0;
    candidates.sort((a, b) => b.priority - a.priority);

    const minSepSq = this.opts.minGlowLightSpacing * this.opts.minGlowLightSpacing;
    const chosen: typeof candidates = [];
    for (const c of candidates) {
      if (chosen.length >= this.glowLightPool.length) break;
      let tooClose = false;
      for (const prev of chosen) {
        const dx = c.x - prev.x, dy = c.y - prev.y, dz = c.z - prev.z;
        if (dx * dx + dy * dy + dz * dz < minSepSq) {
          tooClose = true;
          break;
        }
      }
      if (!tooClose) chosen.push(c);
    }

    for (let i = 0; i < this.glowLightPool.length; i++) {
      const light = this.glowLightPool[i];
      if (i < chosen.length) {
        const c = chosen[i];
        light.position.set(c.x, c.y, c.z);
        // c.r/g/b are already linear RGB; default setRGB writes working linear space directly.
        light.color.setRGB(c.r, c.g, c.b);
        light.distance = this.opts.glowLightDistance;
        light.intensity = c.glow * this.opts.glowLightIntensity;
      } else {
        light.intensity = 0;
      }
    }
    return chosen.length;
  }

  /** Drop-in `UnitPointLayer.dispose`: frees GPU geometries, materials, and pooled lights (§11.4). */
  dispose(): void {
    for (const pool of [this.pools.high, this.pools.low]) {
      this.scene.remove(pool.mesh);
      pool.geometry.dispose();
      pool.material.dispose();
      pool.instanceToId.length = 0;
    }
    for (const light of this.glowLightPool) {
      this.scene.remove(light);
      if (typeof (light as any).dispose === "function") (light as any).dispose();
    }
    this.glowLightPool.length = 0;
    this.externalGlowLights.length = 0;
    this.kids.clear();
    this.prevLod.clear();
  }
}

/** Drop-in alias matching `domvec/obsidian-plugin/src/unitlayer.ts`. */
export { PbrGlyphLayer as UnitPointLayer };
