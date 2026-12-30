/**
 * SceneBatch -- every node and edge of the 3D view in THREE draw calls.
 *
 * Design: `.design/L3-design/pg-062.render.{uml,api}.md`, `.design/L4-arch/
 * pg-062.render.md`. The claim it serves ([[L1.pg-062.render]]): the 3D view
 * draws every stored chunk of an open page within a frame budget -- the user
 * ruled "Everything stored" ([[Q.001]]), so the cost comes out of HOW the scene
 * is drawn, not out of what is drawn. Measured before this: ~1,800 draw calls a
 * frame at 2,467 nodes, one per node and per link, and Obsidian's timers ran
 * 3-5x late while the forum streamed.
 *
 *   opaque quads      spheres (a lit impostor) and pictures (an atlas cell)
 *   translucent quads streaming nodes, drawn after, no depth write
 *   line batch        every edge
 *
 * It READS the layout and never writes it (the D-38 lesson: the pane owns the
 * live arrays). Picking stays with 3d-force-graph: each node keeps an
 * invisible proxy object that is raycast but never drawn.
 */
import * as THREE from "three";
import { pictureFit } from "./fitcolour";

const ATLAS = 4096;
const CELL = 128;
const PER_ROW = ATLAS / CELL;               // 32 cells a row, 1,024 in the page
/** Pictures decoded at once. Unbounded, 23k nodes asked for every picture in
 *  the corpus in one frame and Obsidian froze (2026-10-11). */
const MAX_LOADS = 4;
/** A decoded picture: an `<img>` or an `ImageBitmap`. */
export type Picture = CanvasImageSource & { width: number; height: number };

const VERT = `
attribute vec3 iOffset;
attribute float iSize;
attribute vec4 iColor;
attribute vec4 iUv;
// Display-only scale with the camera's distance (G-206: smaller at full view).
uniform float uZoom;
uniform float uNear;
uniform float uNearMin;
uniform float uNearPow;
uniform float uPxView;
uniform float uMaxPicPx;
uniform float uMinPicPx;
uniform float uMaxShownPx;
uniform float uLitPx;
uniform float uLitMinPx;
uniform float uRestMinPx;
uniform float uOldTiers;
float nearK(float z, float size) { return uNear > 0.0 ? clamp(pow(max(-z / (uNear * max(size, 1e-3)), 0.0), uNearPow), uNearMin, 1.0) : 1.0; }
varying vec2 vCorner;
varying vec4 vColor;
varying vec4 vUv;
void main() {
  vCorner = position.xy;
  vColor = iColor;
  vUv = iUv;
  vec4 mv = modelViewMatrix * vec4(iOffset, 1.0);
  // Camera-facing: the quad's corners are laid out in VIEW space.
  // A PICTURE keeps its size at every zoom: it is being presented (2026-10-17:
  // "hovering over nodes shows no image overlays in the chunk view"); only
  // orbs (iUv.z < 0) draw smaller at full view (G-206).
  // PLUGIN_GOAL 152: near the camera, nodes AND pictures shrink -- clumping
  // answered by locally shrinking, not by moving anything.
  float s = iSize * (iUv.z < 0.0 ? uZoom : 1.0) * nearK(mv.z, iSize);
  if (iUv.z >= 0.0 && uPxView > 0.0) {
    float vDepth = max(-mv.z, 0.1);
    // Three tiers, each limit an on-screen WIDTH in px (PLUGIN_GOAL 161: "a
    // better upper limit but also a better midpoint"). The quad spans -1..1,
    // so s is the HALF-width: before 161 every limit drew at twice its number.
    // iColor.g names the tier:
    // - presented, 3: the hovered picture, uMinPicPx..uMaxShownPx;
    // - lit, 2: a shown search result or a hover's neighbour, uLitMinPx..uLitPx
    //   (the midpoint: a band, so a lit picture reads as lit);
    // - every other picture, 1: at most uMaxPicPx;
    // - 0: at its own size, as its orb is. In between: on its way.
    // Before 161 "presented" was any picture with glow (iColor.r > 1.05), so
    // every lit picture drew in the presented range. Planted uOldTiers: as before.
    float px = uOldTiers > 0.5 ? vDepth * uPxView : 0.5 * vDepth * uPxView;
    float g = uOldTiers > 0.5 ? (iColor.r > 1.05 ? 3.0 : 1.0) : iColor.g;
    // A resting picture keeps a readable floor (2026-12-12: "a lot of chunk nodes are very small": far pictures shrank to 2 px specks).
    float s1 = uMaxPicPx > 0.0 ? clamp(s, uRestMinPx * px, max(uMaxPicPx, uRestMinPx) * px) : s;
    float s2 = uLitPx > 0.0 ? clamp(s, uLitMinPx * px, max(uLitPx, uLitMinPx) * px) : s1;
    float s3 = uMinPicPx > 0.0 ? clamp(s, uMinPicPx * px, max(uMaxShownPx, uMinPicPx) * px) : s2;
    s = g < 1.0 ? mix(s, s1, g) : g < 2.0 ? mix(s1, s2, g - 1.0) : mix(s2, s3, min(g, 3.0) - 2.0);
  }
  mv.xy += position.xy * s;
  gl_Position = projectionMatrix * mv;
}`;

const FRAG = `
uniform sampler2D atlas;
uniform float uHue;
// The colour coordinates turned about the grey axis by uHue (PLUGIN_GOAL 83:
// "rotates both cartesian and color coordinates ... whenever there is no user
// activity"). 0 is the fit's own colour.
vec3 turnHue(vec3 c, float a) {
  const vec3 k = vec3(0.57735027);
  float ca = cos(a);
  return c * ca + cross(k, c) * sin(a) + k * dot(k, c) * (1.0 - ca);
}
varying vec2 vCorner;
varying vec4 vColor;
varying vec4 vUv;
void main() {
  if (vUv.z < 0.0) {
    // No picture: a sphere impostor, lit from the upper left.
    float r2 = dot(vCorner, vCorner);
    if (r2 > 1.0) discard;
    vec3 n = vec3(vCorner, sqrt(1.0 - r2));
    float l = 0.38 + 0.62 * max(dot(n, normalize(vec3(-0.35, 0.55, 0.75))), 0.0);
    // A search result's own light (PLUGIN_GOAL 88): vUv.x is its glow, 0 for
    // every other node -- brightened from within, with a white core.
    float g = vUv.x;
    vec3 base = uHue == 0.0 ? vColor.rgb : clamp(turnHue(vColor.rgb, uHue), 0.0, 1.0);
    gl_FragColor = vec4(base * l * (1.0 + 1.4 * g) + g * 0.45 * pow(n.z, 3.0), vColor.a);
  } else {
    vec2 t = vCorner * 0.5 + 0.5;
    vec4 c = texture2D(atlas, vec2(mix(vUv.x, vUv.z, t.x), mix(vUv.y, vUv.w, t.y)));
    if (c.a < 0.04) discard;
    // A hovered picture keeps its image and glows at its rim without washing
    // out light-background diagrams to white.
    float hg = min(max(vColor.r - 1.0, 0.0), 1.0);
    float edge = smoothstep(0.86, 1.0, max(abs(vCorner.x), abs(vCorner.y)));
    gl_FragColor = vec4(mix(c.rgb, vec3(0.75, 0.88, 1.0), edge * hg * 0.55), c.a * vColor.a);
  }
  #include <colorspace_fragment>
}`;

/** A picture's size tier, carried in iColor.g (161): 3 presented (the hovered
 *  node's), 2 lit (any glow: a shown result, a hover's neighbour), 1 the rest. */
/** The picture widths on screen, px (161): the one place they are set. */
// lit is a BAND, litMin..lit: a cap alone left the lit pictures at their
// own 4-7 px, as small as any other (seen 2026-11-15).
export const PIC_PX = { restMin: 10, rest: 28, litMin: 28, lit: 56, shownMin: 72, shownMax: 144 };

export function picTier(n: any, glow: number): number { return n && n.hovered ? 3 : glow > 0.05 ? 2 : 1; }

/** Point lights the glass is lit by: the shown search results (item 88). */
export const MAX_LIGHTS = 16;

const GLASS_VERT = `
attribute vec3 iOffset;
attribute float iSize;
attribute vec4 iColor;
attribute vec4 iUv;
varying vec4 vMat;
uniform float uZoom;
uniform float uNear;
uniform float uNearMin;
uniform float uNearPow;
float nearK(float z, float size) { return uNear > 0.0 ? clamp(pow(max(-z / (uNear * max(size, 1e-3)), 0.0), uNearPow), uNearMin, 1.0) : 1.0; }
varying vec2 vCorner;
varying vec3 vCenterW;
varying float vR;
varying vec4 vTint;
void main() {
  vCorner = position.xy;
  vTint = iColor;
  vMat = iUv.y > 0.5 ? vec4(iUv.y - 1.0, mod(iUv.w, 16.0) / 15.0, floor(iUv.w / 16.0) / 15.0, 1.0) : vec4(0.3, 0.0, 0.0, 0.0);
  vec4 w = modelMatrix * vec4(iOffset, 1.0);
  vCenterW = w.xyz;
  vec4 mv = viewMatrix * w;
  vR = iSize * uZoom * nearK(mv.z, iSize);
  mv.xy += position.xy * iSize * uZoom * nearK(mv.z, iSize);
  gl_Position = projectionMatrix * mv;
}`;

// A lens, not a ball (PLUGIN_GOAL 88: "colorless but still applying a glassy
// lens material effect"): almost clear at its centre, a fresnel rim at its
// edge, and each result's point light reflected off it as a highlight -- the
// "point source light ... that reflects off the glassy lensing". Computed per
// fragment on the impostor's own sphere normal, in WORLD space, so the lights
// are uniforms set when the results change, not every frame.
const GLASS_FRAG = `
uniform vec3 uLightPos[${MAX_LIGHTS}];
uniform vec3 uLightCol[${MAX_LIGHTS}];
uniform float uLightI[${MAX_LIGHTS}];
uniform int uLights;
uniform float uFall;
uniform float uHue;
uniform float uBright;
uniform float uFinish;
varying vec2 vCorner;
varying vec3 vCenterW;
varying float vR;
varying vec4 vTint;
varying vec4 vMat;
vec3 turnHue(vec3 c, float a) {
  const vec3 k = vec3(0.57735027);
  float ca = cos(a);
  return c * ca + cross(k, c) * sin(a) + k * dot(k, c) * (1.0 - ca);
}
void main() {
  float r2 = dot(vCorner, vCorner);
  if (r2 > 1.0) discard;
  vec3 nV = vec3(vCorner, sqrt(1.0 - r2));
  vec3 n = normalize((vec4(nV, 0.0) * viewMatrix).xyz);
  vec3 P = vCenterW + n * vR;
  vec3 V = normalize(cameraPosition - P);
  float fres = pow(1.0 - max(dot(n, V), 0.0), 3.0);
  // The orb's own colour and how much it glows (iColor.a): 1 for the default
  // glowing orb (2026-10-11: "standardize the latent glowing glass orbs as the
  // default"), 0 for the colourless lens a search turns the rest into.
  float glow = vTint.a;
  vec3 tint = uHue == 0.0 ? vTint.rgb : clamp(turnHue(vTint.rgb, uHue), 0.0, 1.0);
  vec3 glassC = mix(vec3(0.82, 0.88, 1.0), tint, min(glow, 1.0));
  // uBright (2026-10-12: "the nodes could be a little larger/brighter by
  // default ... so that I see more color"): the orb's own colour and its
  // glow's opacity, scaled.
  vec3 col = glassC * (0.05 + 0.55 * fres) + tint * glow * uBright * (0.10 + 0.30 * (1.0 - fres));
  float a = 0.05 + 0.42 * fres + 0.20 * uBright * min(glow, 2.5);
  // Material (vMat: roughness, metalness, iridescence): iridescence a thin-film
  // hue sweep on the rim; metalness tints highlights with the body colour.
  col += vMat.w * vMat.z * fres * fres * 0.18 * (0.5 + 0.5 * cos(6.2832 * (fres * 1.5 + vec3(0.0, 0.33, 0.67))));
  float shin = mix(120.0, 6.0, vMat.x);
  vec3 specC = mix(vec3(1.0), tint, vMat.y);
  // The finish without a search's lights (325: roughness and metalness drew nothing in the plain view): a key light and a
  // soft sky, held to the viewer, mirrored sharply by a smooth orb and broadly by a rough one, in its own colour if metal.
  vec3 Rv = reflect(-(viewMatrix * vec4(V, 0.0)).xyz, nV);
  float key = pow(max(dot(Rv, vec3(-0.451, 0.702, 0.551)), 0.0), shin) * mix(1.1, 0.25, vMat.x);
  float soft = 0.08 + 0.7 * vMat.x;
  float sky = smoothstep(-soft, soft, Rv.y - 0.05);
  col += uFinish * vMat.w * specC * (key + sky * (0.05 + 0.5 * vMat.y));
  a += uFinish * vMat.w * (0.6 * key + 0.45 * vMat.y);
  for (int i = 0; i < ${MAX_LIGHTS}; i++) {
    if (i >= uLights) break;
    vec3 L = uLightPos[i] - P;
    float d = length(L);
    L /= max(d, 1e-4);
    float att = uLightI[i] / (1.0 + (d / uFall) * (d / uFall));
    float spec = pow(max(dot(reflect(-L, n), V), 0.0), shin) * (40.0 / shin + 0.3);
    float lens = pow(max(dot(-L, V), 0.0), 6.0) * (1.0 - fres);
    col += uLightCol[i] * (1.7 * spec * specC + 0.35 * fres * max(dot(n, L), 0.0) + 0.3 * lens) * att;
    a += (0.7 * spec + 0.12 * lens) * att;
  }
  gl_FragColor = vec4(col, clamp(a, 0.0, 0.92));
  #include <colorspace_fragment>
}`;

// **The liminal glow** (G-207, 2026-10-17: "a liminal diffuse-glow effect to
// our chunk nodes since they're currently pretty small and only reflect light
// rays through each other rather than something truly 'latent and luminal'
// where we can see the chunk nodes as brightness points"). A soft additive
// halo in the orb's own colour, drawn from the GLASS mesh's own instance
// buffers -- no slots of its own, so it cannot fall out of step -- at the
// orb's size times uHaloK but never under uMinPx on screen: a chunk too small
// to draw as a sphere still shows as a point of light.
const HALO_VERT = `
attribute vec3 iOffset;
attribute float iSize;
attribute vec4 iColor;
uniform float uZoom;
uniform float uHaloK;
uniform float uNear;
uniform float uNearMin;
uniform float uNearPow;
float nearK(float z, float size) { return uNear > 0.0 ? clamp(pow(max(-z / (uNear * max(size, 1e-3)), 0.0), uNearPow), uNearMin, 1.0) : 1.0; }
uniform float uMinPx;
uniform float uPxView;
varying vec2 vCorner;
varying vec4 vTint;
void main() {
  vCorner = position.xy;
  vTint = iColor;
  vec4 mv = modelViewMatrix * vec4(iOffset, 1.0);
  float s = max(iSize * uZoom * uHaloK * nearK(mv.z, iSize), uMinPx * max(-mv.z, 0.0) * uPxView);
  mv.xy += position.xy * s;
  gl_Position = projectionMatrix * mv;
}`;
const HALO_FRAG = `
uniform float uHue;
uniform float uHaloI;
uniform float uCore;
varying vec2 vCorner;
varying vec4 vTint;
vec3 turnHue(vec3 c, float a) {
  const vec3 k = vec3(0.57735027);
  float ca = cos(a);
  return c * ca + cross(k, c) * sin(a) + k * dot(k, c) * (1.0 - ca);
}
void main() {
  float r2 = dot(vCorner, vCorner);
  if (r2 > 1.0) discard;
  // Power vs diffuse (2026-10-17: "broader and less concentrated at their
  // centers, or a more smooth rolloff"): a broad (1 - r^2)^2 that reaches
  // zero smoothly at the edge, mixed with a little concentrated core by
  // uCore. The first gaussian clipped every orb's centre at 255.
  float diffuse = (1.0 - r2) * (1.0 - r2);
  float core = exp(-14.0 * r2);
  float f = mix(diffuse, core, uCore);
  vec3 tint = uHue == 0.0 ? vTint.rgb : clamp(turnHue(vTint.rgb, uHue), 0.0, 1.0);
  vec3 c = mix(tint, vec3(1.0), 0.12 * core);
  gl_FragColor = vec4(c * f * uHaloI * min(vTint.a, 1.5), 1.0);
}`;

/** The projector's material channels (hsv[3..5]: roughness, metalness,
 *  iridescence) packed into an orb's free uv slots: y = 1 + roughness (0 = none),
 *  w = metal15 + 16 * irid15. Planted `__domvecPlantNoWorldMaterial`: none. */
export function matPack(n: any): [number, number] {
  const h = n?.hsv;
  if (!h || h.length < 6 || (globalThis as any).__domvecPlantNoWorldMaterial) return [0, 0];
  const q = (x: number) => Math.round(Math.min(1, Math.max(0, x)) * 15);
  return [1 + Math.min(1, Math.max(0, h[3])), q(h[4]) + 16 * q(h[5])];
}

/** A shader of the batch's for ONE orb: its place is the mesh's, its size the mesh's scale. */
const alone = (vert: string) => vert.replace("attribute vec3 iOffset;", "#define iOffset vec3(0.0)")
  .replace("attribute float iSize;", "#define iSize length(modelMatrix[0].xyz)").replace(/attribute vec4 i(Color|Uv);/g, "uniform vec4 i$1;");
const ORB_QUAD = new THREE.BufferGeometry();
ORB_QUAD.setAttribute("position", new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]), 3));
ORB_QUAD.setIndex([0, 1, 2, 0, 2, 3]);

interface Mesh {
  geo: THREE.InstancedBufferGeometry;
  mesh: THREE.Mesh;
  offset: THREE.InstancedBufferAttribute;
  size: THREE.InstancedBufferAttribute;
  color: THREE.InstancedBufferAttribute;
  uv: THREE.InstancedBufferAttribute;
  cap: number;
}

/** What the pane tells the batch about one node, per frame. */
export interface NodeLook {
  /** Half the drawn extent: the sphere's radius, or half a picture's edge. */
  half: number;
  /** Streaming (translucent) or not. */
  translucent: boolean;
  alpha: number;
  color: string;
  /** A picture's src, when the node shows one. */
  picture?: string;
  /** Drawn as glass: colourless, a lens lit by the search's lights (item 88). */
  glass?: boolean;
  /** A search result's own brightness, 0..1 (item 88). */
  glow?: number;
  /** Its alpha with no pointer near: given, it goes over to its light (`SceneBatch.lit`). */
  rest?: number;
  /** How far a picture is shown, 0..3: `picTier`, or on its way there. */
  tier?: number;
}

/**
 * A piece has ONE place, given at once (PLUGIN_GOAL 141, 145: "one correct answer"): where the fit and the spacing pass put it. Its
 * picture was there in the same frame, and with every page that came in the world jumped, by up to 928 px (334). Now the picture
 * goes over to the place in 0.45 s: `goOver` before the place is written, `placeOf` wherever a piece is drawn, `goOn` once a frame.
 * Its size likewise (`sizeOf`): a new spacing, or a page's own, made orbs 3 to 50 times as large in one frame.
 * On a clock of its own, 34 ms a frame at most, so a frame that takes long is no jump. Planted `__domvecPlantPiecesJump`.
 */
const over = new Set<any>();
let clock = 0, clockAt = 0;
type Place = { x: number; y: number; z: number };
/** How much of the way is left for what began then. */
const left = (since: number) => { const e = Math.min(1, (clock - since) / 450); return 1 - e * e * (3 - 2 * e); };
export function placeOf(n: any): Place {
  const o = n.__off; if (!o) return n;
  const w = left(o[3]);
  return { x: n.x + o[0] * w, y: n.y + o[1] * w, z: (n.z || 0) + o[2] * w };
}
/** How large it is drawn now; `to`: how large it is to be. */
function sizeOf(n: any, to?: number): number {
  const s = n.__size, now = s ? s[0] + (s[1] - s[0]) * left(s[2]) : to ?? 0;             // [to, from, since]
  if (to === undefined || (s && Math.abs(to - s[0]) <= 0.01 * s[0])) return now;
  const at = !!s && !(globalThis as any).__domvecPlantPiecesJump;
  n.__size = [to, at ? now : to, clock]; if (at) over.add(n);
  return at ? now : to;
}
/** Before it is given another place. `from`: where and how large it was drawn as a node of the layout before this one. */
export function goOver(n: any, x: number, y: number, z: number, from?: number[]): void {
  if ((!from && n.__bi === undefined) || (globalThis as any).__domvecPlantPiecesJump) return;      // not drawn yet: it appears there
  const p = placeOf(n), d = from ? [from[0] - x, from[1] - y, from[2] - z] : [p.x - x, p.y - y, (p.z || 0) - z];
  if (!d.every(Number.isFinite)) return;
  if (from && from[3] > 0) n.__size = [from[3], from[3], clock];
  if (Math.hypot(d[0], d[1], d[2]) < 1e-6) { n.__off = undefined; return; }
  n.__off = [...d, clock]; over.add(n);
}
/** True while a picture is on its way: the pieces are to be drawn again. */
export function goOn(): boolean {
  const now = performance.now(), going = over.size > 0; clock += Math.min(34, now - clockAt); clockAt = now;
  for (const n of over) {
    if (n.__off && clock - n.__off[3] >= 450) n.__off = undefined;
    if (!n.__off && !(n.__size && clock - n.__size[2] < 450)) over.delete(n);
  }
  return going;
}

/** What the pointer lights, shows or darkens: alpha, glow and tier, where they go and where they came from. */
interface Lit { to: number[]; from: number[]; at: number; rest: number }
const litNow = (s: Lit): number[] => { const w = Math.exp(-(clock - s.at) / 70); return s.to.map((x, i) => x + (s.from[i] - x) * w); };

export class SceneBatch {
  private opaque: Mesh;
  private clear: Mesh;
  private glass: Mesh;
  /** The glass orbs' glow (G-207): the glass geometry, an additive material. */
  private halo: THREE.Mesh;
  private lines: THREE.LineSegments;
  private linePos: THREE.BufferAttribute;
  private lineCol: THREE.BufferAttribute;
  private lineCap = 0;
  private atlas: THREE.DataTexture;
  private atlasReady = false;
  private cells = new Map<string, number>();       // src -> cell index
  /**
   * The atlas is 1,024 cells and nothing ever gave one back (G-145,
   * 2026-11-16): chunk view holds 4,001 pictures on screen, so after 1,024
   * distinct ones every hover asked for a cell, was refused (`atlasFull`
   * 2,653) and stayed a glass orb -- "image hovering stops working". A cell is
   * now HELD by every drawn node writing its uv (`hold`), and a full atlas
   * takes back the least recently asked-for cell that no drawn node holds. A
   * held cell is never reused, so no node can draw another node's picture.
   * Planted `plantNoEvict`: full is full, as before.
   */
  private holders = new Map<string, number>();     // src -> drawn nodes holding its cell
  private recent = new Map<string, number>();      // src -> cell, least recently asked first
  private holdGen = 0;
  plantNoEvict = false;
  private pending = new Set<string>();              // src queued or being decoded
  /** Pictures that would not load: never asked for again (2026-10-11, the
   *  freeze -- every frame re-requested every failed picture). */
  private failed = new Set<string>();
  /** Decodes waiting their turn, and how many are running (`MAX_LOADS`). */
  private queue: string[] = [];
  private queueAt = 0;
  private inFlight = 0;
  plantFifoLoads = false;
  /** The glass orbs' colour and glow, scaled (2026-10-12, PLUGIN_GOAL 115). */
  nodeBright = 1.4;
  /** A link's opacity (was 0.25): links visible, the nodes' colour first. */
  linkAlpha = 0.14;
  /** Links longer than this are not drawn (set by the view from the cloud's size). */
  maxLinkLen = Infinity;
  linkStats = { drawn: 0, hidden: 0, cap: 0 };
  /** Links not drawn this sync because an end was not drawn. */
  undrawnLinkSkips = 0;
  /** Some links are on their way to another strength. */
  linksGoOver = false; private linksAt = 0;
  /** (For the tracker, which imports nothing.) */
  placeOf = placeOf;
  sizeOf = sizeOf;
  /** Pieces whose light is on its way: the view draws them again each frame. */
  lits = new Set<any>();
  /**
   * The look as it is drawn now. What the pointer lights goes over in about 0.2 s: with the world drifting under it, the pieces near
   * it changed many times a second, and each change was a step from 10 px to 28, from orb to picture, from lit to dark (336: "at a
   * higher frequency with more billboards open"). A picture comes out of its orb and goes back into it.
   * Planted `__domvecPlantLightsCut`: at once.
   */
  private lit(n: any, lk: NodeLook): NodeLook {
    let s: Lit | undefined = n.__lit;
    if (lk.rest === undefined || n.__bi === undefined || (globalThis as any).__domvecPlantLightsCut) { n.__lit = n.__look = undefined; this.lits.delete(n); return lk; }
    const pic = lk.picture, glow = lk.glow || 0;
    if (!s && !n.hovered && !glow && lk.alpha === lk.rest && !pic === !n.__bpic) return lk;           // as it was, and is
    const to = [lk.alpha, glow, pic && this.cells.has(pic) ? picTier(n, glow) : 0], from = s ? litNow(s) : [lk.rest, 0, n.__bpic ? 1 : 0];
    if (!s || to.some((x, i) => Math.abs(x - s!.to[i]) > 0.01)) s = n.__lit = { to, from, at: clock, rest: lk.rest };
    let now = litNow(s!);
    if (now.some((x, i) => Math.abs(x - to[i]) > 0.02)) this.lits.add(n);
    else { now = to; this.lits.delete(n); if (!glow && lk.alpha === lk.rest && to[2] < 2) n.__lit = undefined; }
    if (pic) { n.__look = lk; return { ...lk, alpha: now[0], glow: now[1], tier: now[2] }; }
    if (n.__look && n.__bpic && now[2] > 0.1) return { ...n.__look, glow: now[1], tier: now[2] };
    n.__look = undefined;
    return { ...lk, alpha: now[0] };
  }
  /** Every link's strength: its own, and more at an end whose node glows (row 69), whatever the view (249: "all links are things we
   *  see"). One whose node drew under 3 px was faded out until 334: with the whole world in view all 8,900 were, and a small change
   *  of size or zoom put them all on or off. One with a new strength (a search dims the rest) goes over to it. */
  drawLinkStrength(): void {
    const lc = this.lineCol.array as Float32Array, glow = (globalThis as any).__domvecPlantLinkAlphaFixed ? null : this.glowOf, faded = !!(globalThis as any).__domvecPlantLinksFaded;
    const now = performance.now(), share = 1 - Math.exp(-Math.min(34, now - this.linksAt) / 150); this.linksAt = now; this.linksGoOver = false;
    const at = (n: any) => { if (!n.__lit) return Math.min(1, glow!(n)); const v = litNow(n.__lit); return Math.min(1, Math.max(0, v[1], (v[0] - n.__lit.rest) / 1.5)); };
    this.drawnLinks.forEach((l: any, j) => {
      if (l.color || typeof l.memory === "boolean") return;       // a strength of its own
      if (l.__a !== l.__want) { l.__a += (l.__want - l.__a) * share; if (Math.abs(l.__want - l.__a) < 2e-4) l.__a = l.__want; else this.linksGoOver = true; }
      const a = faded ? 0 : l.__a, q = j * 8;
      lc[q + 3] = glow ? a + (1 - a) * at(l.source) : a; lc[q + 7] = glow ? a + (1 - a) * at(l.target) : a;
    });
    this.lineCol.needsUpdate = true;
  }
  /** A node's hover glow, 0..1 (set by the graph); links brighten by it (row 69). */
  glowOf: ((n: any) => number) | null = null;
  /** A link's opacity set in place (a memory-link toggle), no resync. */
  setLinkAlpha(l: any, a: number): boolean {
    const i = this.drawnLinks.indexOf(l);
    if (i < 0) return false;
    const c = this.lineCol.array as Float32Array;
    c[i * 8 + 3] = a; c[i * 8 + 7] = a;
    l.__a = l.__want = a;
    this.lineCol.needsUpdate = true;
    return true;
  }
  /** Shown/hidden changes of any link, counted (flicker). */
  linkFlips = 0;
  setBright(b: number): void {
    this.nodeBright = b;
    const m: any = this.glass && (this.glass.mesh.material as any);
    if (m && m.uniforms && m.uniforms.uBright) m.uniforms.uBright.value = b;
  }
  /** Planted: every picture fetched at once and failures retried each frame. */
  plantUnthrottled = false;
  /** Planted: a picture not loaded yet draws as the old opaque sphere. */
  plantSphereFallback = false;
  /** Planted: a mesh change defers to a full sync, as before. */
  plantNoMove = false;
  /** G-145: the incremental patch looks pictures up without starting a decode. */
  plantPatchNoDecode = false;
  /** G-145: a patch re-sends whole instance buffers. */
  plantFullUpload = false;
  /** Instance attributes with a whole-buffer upload not yet drawn. */
  private fullPend = new Set<THREE.BufferAttribute>();
  uploadStats = { ranges: 0, partPatches: 0, fullPatches: 0 };
  loadStats = { started: 0, placed: 0, failed: 0, maxInFlight: 0, evicted: 0, dropped: 0 };
  /** Atlas occupancy: cells used, cells some drawn node holds. */
  atlasStats(): { cells: number; held: number; recent: number } {
    return { cells: this.cells.size, held: this.holders.size, recent: this.recent.size };
  }
  /** Told when a picture lands in the atlas: what is drawn has changed. */
  onPlaced: ((src: string) => void) | null = null;
  private nextCell = 0;
  private colours = new Map<string, THREE.Color>();
  lastStats = { drawCalls: 3, opaque: 0, translucent: 0, glass: 0, spheres: 0, pending_pictures: 0, lines: 0, atlasCells: 0, atlasFull: 0, syncMs: 0 };

  constructor(private scene: THREE.Scene, private renderer: THREE.WebGLRenderer,
              private load: (src: string) => Promise<Picture | null>) {
    this.atlas = new THREE.DataTexture(new Uint8Array(4), 1, 1);   // replaced on first use
    this.opaque = this.makeMesh(512, false);
    this.clear = this.makeMesh(128, true);
    this.glass = this.makeMesh(128, true, true);
    this.lines = this.makeLines(1024);
    this.linePos = this.lines.geometry.getAttribute("position") as THREE.BufferAttribute;
    this.lineCol = this.lines.geometry.getAttribute("color") as THREE.BufferAttribute;
    this.halo = this.makeHalo();
    scene.add(this.opaque.mesh, this.clear.mesh, this.glass.mesh, this.halo, this.lines);
  }

  /** Glow on screen: the halo's factor on the orb, its floor in pixels, its intensity. */
  // 2026-10-17: "way too low glow" at 3.2 / 5 px / 0.55; then "broader and
  // less concentrated at their centers": wider, a lower peak, mostly diffuse.
  haloK = 6;
  haloMinPx = 12;
  haloI = 0.75;
  /** 0 all diffuse, 1 all concentrated core. */
  haloCore = 0.15;
  private makeHalo(): THREE.Mesh {
    const mat = new THREE.ShaderMaterial({
      vertexShader: HALO_VERT, fragmentShader: HALO_FRAG,
      uniforms: { uNear: { value: 0 }, uNearMin: { value: this.nearMin }, uNearPow: { value: this.nearPow }, uZoom: { value: this.zoom }, uHaloK: { value: this.haloK }, uMinPx: { value: this.haloMinPx },
                  uPxView: { value: 0.002 }, uHue: { value: 0 }, uHaloI: { value: this.haloI }, uCore: { value: this.haloCore } },
      transparent: true, depthWrite: false, depthTest: true,
      // Colour ADDED, alpha left alone. The canvas is transparent over the
      // pane, and AdditiveBlending also added the halo's alpha: its faint
      // fringe turned opaque and nearly black over the pane's grey -- a dark
      // disc round every node (2026-10-17: "dark halo rings around the
      // nodes"). With alpha untouched the glow adds to whatever is behind.
      // Glows ADD where they meet: the strongest alone was tried and dimmed the
      // view (326: "light up the glow effect back to its original luminosity").
      blending: THREE.CustomBlending, blendEquation: THREE.AddEquation,
      blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor,
      blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor,
    });
    const m = new THREE.Mesh(this.glass.geo, mat);
    m.frustumCulled = false;
    // FIRST, before every node: a picture drawn after it covers the light it
    // added -- a presented image is not washed out by glows around or in
    // front of it (2026-10-17: "the hovered node images should occlude other
    // light sources"). The glass orbs, drawn later, sit over their own glow.
    m.renderOrder = 0;
    (m as any).__batch = true;
    m.raycast = () => {};
    return m;
  }
  /** Pixels -> view-space units at unit depth, for the halo's floor: 2 / (H * P[1][1]). */
  setViewport(heightPx: number, projYY: number, widthPx = 0, areaPx = 0, haloPx = 0): void {
    const u = (this.halo.material as THREE.ShaderMaterial).uniforms;
    if (heightPx > 0 && projYY > 0) {
      const pxv = 2 / (heightPx * projYY);
      u.uPxView.value = pxv;
      for (const m of [this.opaque, this.clear] as any[]) {
        const mu = m?.mesh?.material?.uniforms;
        if (mu?.uPxView) mu.uPxView.value = pxv;
        if (mu?.uMinPicPx) { mu.uMinPicPx.value = this.presentMinPx; mu.uMaxPicPx.value = this.picMaxPx; if (mu.uMaxShownPx) mu.uMaxShownPx.value = this.presentMaxPx;
                             if (mu.uLitPx) mu.uLitPx.value = this.litPx; if (mu.uLitMinPx) mu.uLitMinPx.value = this.litMinPx; if (mu.uRestMinPx) mu.uRestMinPx.value = (globalThis as any).__domvecPlantTinyRest ? 0 : PIC_PX.restMin; if (mu.uOldTiers) mu.uOldTiers.value = this.plantOldPicTiers ? 1 : 0; }
      }
    }
    // PLUGIN_GOAL 137(6), seen 2026-11-08: at the full 60,927-node chunk
    // view every node's additive halo (never under `haloMinPx` across) summed
    // to white -- the cloud read as one mass however the nodes were spaced.
    // The glow is now divided by how many halos stack on a pixel: N halos
    // of at least that floor over the canvas. A few hundred nodes keep the
    // full glow; tens of thousands each glow faintly and the sum stays a
    // picture. Planted `__domvecPlantHaloCrowd`: full glow regardless.
    const n = this.glass.geo.instanceCount;
    if (widthPx > 0 && heightPx > 0 && n > 0) {
      const r = this.haloMinPx / 2;
      const area = areaPx > 0 ? Math.min(areaPx, widthPx * heightPx) : widthPx * heightPx;
      const stack = (haloPx > 0 ? haloPx : n * Math.PI * r * r) / area;
      const want = (globalThis as any).__domvecPlantHaloCrowd ? 1 : Math.min(1, this.haloStack / Math.max(stack, 1e-6)), was = this.haloCrowd, now = performance.now();
      // A zoom has its glow at once. Where the crowding changes by a leap (a page came in, the view was recentred) the sky goes over
      // to its new strength in about a second, by the same share in every frame (333: 200 pieces dimmed it sixfold between two frames). Planted `__domvecPlantGlowCut`.
      if (was.n && Math.abs(Math.log(want / was.k)) > 0.15 && !(globalThis as any).__domvecPlantGlowCut && !(globalThis as any).__domvecPlantLateGlow) this.glowEases = now + 1000;
      const k = now < this.glowEases ? was.k * (want / was.k) ** (1 - Math.exp(-Math.min(34, now - this.glowAt) / 200)) : want;
      this.glowAt = now;
      u.uHaloI.value = this.haloI * k;
      this.haloCrowd = { n, stack: Math.round(stack * 100) / 100, k: Math.round(k * 1e4) / 1e4 };
    }
  }
  /** Halos a pixel may carry at full glow before the glow is divided (137(6)). */
  haloStack = 3;
  haloCrowd = { n: 0, stack: 0, k: 1 };
  private glowEases = 0; private glowAt = performance.now();
  /** PLUGIN_GOAL 152: nearer than `d` world units to the camera, a node or
   *  picture is drawn at (distance / d) of its size, never under `nearMin`.
   *  0 turns it off. Set every frame from the camera's focus distance. */
  nearMin = 0.4;
  /** Pictures on screen, as drawn WIDTHS in px (161): every picture at most
   *  picMaxPx; a LIT one (a shown result, a hover's neighbour) at most litPx,
   *  the midpoint; the PRESENTED one (the hover's) presentMinPx..presentMaxPx.
   *  Before 161 these drew at twice their number, and every lit picture in the
   *  presented range: 128-280 px, a ring of them round a hover. */
  picMaxPx = PIC_PX.rest;
  litPx = PIC_PX.lit;
  litMinPx = PIC_PX.litMin;
  presentMinPx = PIC_PX.shownMin;
  presentMaxPx = PIC_PX.shownMax;
  /** Planted (161): the old tiers -- presented = any glow, limits drawn at 2x. */
  plantOldPicTiers = false;
  /**
   * Every drawn picture's on-screen WIDTH in px and its tier, for the checks
   * (161). This is the vertex shader's size arithmetic over the same uniforms
   * and instance data. It is a mirror, so it must change WITH the shader: a
   * change to one is a change to both.
   */
  picturePx(camera: THREE.Camera, each?: (n: any, px: number) => void): { tier: number; px: number; id: string }[] {
    const out: { tier: number; px: number; id: string }[] = [];
    const v = new THREE.Vector3();
    for (const [k, m] of [[0, this.opaque], [1, this.clear]] as [number, Mesh][]) {
      const u: any = (m.mesh.material as THREE.ShaderMaterial).uniforms;
      if (!u || !u.uPxView) continue;
      const near = u.uNear.value, nmin = u.uNearMin.value, npow = u.uNearPow.value, pxv = u.uPxView.value;
      const old = u.uOldTiers && u.uOldTiers.value > 0.5;
      for (let i = 0; i < m.geo.instanceCount; i++) {
        if (m.uv.getZ(i) < 0) continue;                      // an orb, not a picture
        v.set(m.offset.getX(i), m.offset.getY(i), m.offset.getZ(i)).applyMatrix4(m.mesh.matrixWorld).applyMatrix4(camera.matrixWorldInverse);
        if (v.z >= 0) continue;                              // behind the camera
        const size = m.size.getX(i);
        const nk = near > 0 ? Math.min(1, Math.max(nmin, Math.pow(Math.max(-v.z / (near * Math.max(size, 1e-3)), 0), npow))) : 1;
        let s = size * nk;
        const depth = Math.max(-v.z, 0.1), px = (old ? 1 : 0.5) * depth * pxv;
        const g = old ? (m.color.getX(i) > 1.05 ? 3 : 1) : m.color.getY(i), shown = g > 2.5, lit = g > 1.5 && !shown;
        const within = (lo: number, hi: number, or: number) => (hi > 0 ? Math.min(Math.max(s, lo * px), Math.max(hi, lo) * px) : or);
        const s1 = within(u.uRestMinPx ? u.uRestMinPx.value : 0, u.uMaxPicPx.value, s), s2 = within(u.uLitMinPx.value, u.uLitPx.value, s1), s3 = within(u.uMinPicPx.value, u.uMaxShownPx.value, s2);
        s = g < 1 ? s + (s1 - s) * g : g < 2 ? s1 + (s2 - s1) * (g - 1) : s2 + (s3 - s2) * (Math.min(g, 3) - 2);
        const n = this.slots[k][i];
        if (n) each?.(n, 2 * s / (depth * pxv));
        out.push({ tier: shown ? 3 : lit ? 2 : 1, px: Math.round(2 * s / (depth * pxv)), id: n ? String(n.id).slice(0, 24) : "" });
      }
    }
    return out;
  }
  /** The curve: (distance / d) ^ nearPow. 0.5 (PLUGIN_GOAL 159: "node
   *  shrinking should respond a lot more farther away since we'd appreciate
   *  less occlusion of our nodes at closer proximities"; "a little too much
   *  shrinkage") starts from further out and shrinks gently, with a higher
   *  floor; 1 with nearMin 0.25 was 152's straight line. */
  nearPow = 0.5;
  nearD = 0;
  setNear(d: number): void {
    this.nearD = d;
    const set = (m: any) => { const u = m?.material?.uniforms; if (u?.uNear) { u.uNear.value = d; u.uNearMin.value = this.nearMin; if (u.uNearPow) u.uNearPow.value = this.nearPow; } };
    set(this.halo);
    for (const m of [this.opaque, this.clear, this.glass] as any[]) if (m) set(m.mesh);
  }
  setHalo(on: boolean): void { this.halo.visible = on && this.glass.mesh.visible; this.haloOn = on; }
  /** Tune the glow live: size factor, pixel floor, intensity, core share. */
  tuneHalo(t: { k?: number; minPx?: number; i?: number; core?: number }): void {
    const u = (this.halo.material as THREE.ShaderMaterial).uniforms;
    if (t.k !== undefined) u.uHaloK.value = this.haloK = t.k;
    if (t.minPx !== undefined) u.uMinPx.value = this.haloMinPx = t.minPx;
    if (t.i !== undefined) u.uHaloI.value = this.haloI = t.i;
    if (t.core !== undefined) u.uCore.value = this.haloCore = t.core;
  }
  private haloOn = true;

  /** One orb outside the batch, drawn as the batch draws its own (325: the ego's travel with the vehicle): the same two
   *  shaders on the world's LIVE uniforms. [glow, glass], to stand in a mesh whose scale is the orb's radius. */
  orb(color: THREE.Color, hsv?: ArrayLike<number> | null): THREE.Mesh[] {
    const [my, mw] = matPack({ hsv }), own = { iColor: { value: new THREE.Vector4(color.r, color.g, color.b, 1) }, iUv: { value: new THREE.Vector4(0, my, -1, mw) }, uZoom: { value: 1 }, uNear: { value: 0 }, uHaloK: { value: 2.5 } };   // near the camera and close together: a narrower glow than the world's 6
    return [this.halo, this.glass.mesh].map((from) => {
      const of = from.material as THREE.ShaderMaterial, mat = of.clone();
      mat.vertexShader = alone(of.vertexShader); mat.uniforms = { ...of.uniforms, ...own };
      const m = new THREE.Mesh(ORB_QUAD, mat);
      m.frustumCulled = false; m.raycast = () => {};
      return m;
    });
  }

  private material(translucent: boolean, glass = false): THREE.ShaderMaterial {
    if (glass) {
      return new THREE.ShaderMaterial({
        vertexShader: GLASS_VERT, fragmentShader: GLASS_FRAG,
        uniforms: {
          uLightPos: { value: Array.from({ length: MAX_LIGHTS }, () => new THREE.Vector3()) },
          uLightCol: { value: Array.from({ length: MAX_LIGHTS }, () => new THREE.Vector3()) },
          uLightI: { value: new Array(MAX_LIGHTS).fill(0) },
          uLights: { value: 0 },
          uFall: { value: 60 },
          uHue: { value: 0 },
          uBright: { value: this.nodeBright }, uFinish: { value: 1 },
          uZoom: { value: this.zoom },
          uNear: { value: 0 }, uNearMin: { value: this.nearMin }, uNearPow: { value: this.nearPow },
        },
        transparent: true, depthWrite: false,
      });
    }
    return new THREE.ShaderMaterial({
      vertexShader: VERT, fragmentShader: FRAG,
      uniforms: { atlas: { value: this.atlas }, uHue: { value: 0 }, uZoom: { value: this.zoom }, uNear: { value: 0 }, uNearMin: { value: this.nearMin }, uNearPow: { value: this.nearPow }, uPxView: { value: 0.002 }, uMaxPicPx: { value: this.picMaxPx }, uMinPicPx: { value: this.presentMinPx }, uMaxShownPx: { value: this.presentMaxPx }, uLitPx: { value: this.litPx }, uLitMinPx: { value: this.litMinPx }, uRestMinPx: { value: PIC_PX.restMin }, uOldTiers: { value: 0 } },
      transparent: translucent, depthWrite: !translucent,
    });
  }

  private makeMesh(cap: number, translucent: boolean, glass = false): Mesh {
    const geo = new THREE.InstancedBufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]), 3));
    geo.setIndex([0, 1, 2, 0, 2, 3]);
    const attr = (n: number) => {
      const a = new THREE.InstancedBufferAttribute(new Float32Array(cap * n), n);
      a.setUsage(THREE.DynamicDrawUsage);
      return a;
    };
    const m: Mesh = { geo, mesh: null as any, offset: attr(3), size: attr(1), color: attr(4), uv: attr(4), cap };
    geo.setAttribute("iOffset", m.offset); geo.setAttribute("iSize", m.size);
    geo.setAttribute("iColor", m.color); geo.setAttribute("iUv", m.uv);
    geo.instanceCount = 0;
    m.mesh = new THREE.Mesh(geo, this.material(translucent, glass));
    m.mesh.frustumCulled = false;           // instances span the whole cloud
    m.mesh.renderOrder = glass ? 3 : translucent ? 2 : 1;
    (m.mesh as any).__batch = true;          // not a node: never picked
    m.mesh.raycast = () => {};
    // Drawn: whatever full upload was pending has gone to the GPU.
    m.mesh.onAfterRender = () => { for (const a of [m.offset, m.size, m.color, m.uv]) this.fullPend.delete(a); };
    return m;
  }

  /**
   * Every instance of `a` to the GPU. Any slot ranges a patch left are
   * dropped first: three uploads ONLY the ranges when there are some.
   */
  private full(a: THREE.BufferAttribute): void {
    a.clearUpdateRanges();
    a.needsUpdate = true;
    this.fullPend.add(a);
  }

  /**
   * Only the slots a patch wrote (G-145, 2026-11-16). The patch flagged all
   * four attributes of every touched mesh, and of ALL THREE meshes whenever a
   * node moved: each picture landing re-sent ~65k instances, and a trusted
   * hover sweep at 65,131 nodes spent 5.1 s in `bufferSubData`. Under a full
   * upload still pending the slots ride along with it. Planted
   * `plantFullUpload`: whole buffers, as before.
   */
  private part(a: THREE.BufferAttribute, slots: number[]): void {
    if (this.plantFullUpload || this.fullPend.has(a) || slots.length > 4096) { this.full(a); return; }
    for (const i of slots) a.addUpdateRange(i * a.itemSize, a.itemSize);
    a.needsUpdate = true;
    this.uploadStats.ranges += slots.length;
  }

  private grow(m: Mesh, need: number): void {
    if (need <= m.cap) return;
    let cap = m.cap;
    while (cap < need) cap *= 2;
    const re = (a: THREE.InstancedBufferAttribute) => {
      const b = new THREE.InstancedBufferAttribute(new Float32Array(cap * a.itemSize), a.itemSize);
      b.setUsage(THREE.DynamicDrawUsage);
      return b;
    };
    m.offset = re(m.offset); m.size = re(m.size); m.color = re(m.color); m.uv = re(m.uv);
    m.geo.setAttribute("iOffset", m.offset); m.geo.setAttribute("iSize", m.size);
    m.geo.setAttribute("iColor", m.color); m.geo.setAttribute("iUv", m.uv);
    m.cap = cap;
  }

  private makeLines(cap: number): THREE.LineSegments {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(new Float32Array(cap * 6), 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute("color", new THREE.BufferAttribute(new Float32Array(cap * 8), 4).setUsage(THREE.DynamicDrawUsage));
    geo.setDrawRange(0, 0);
    const mat = new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false });
    const l = new THREE.LineSegments(geo, mat);
    l.name = "world";
    l.frustumCulled = false;
    l.renderOrder = 0;
    l.raycast = () => {};
    this.lineCap = cap;
    return l;
  }

  private colour(css: string): THREE.Color {
    let c = this.colours.get(css);
    if (!c) {
      try { c = new THREE.Color(css || "#9aa0a6"); } catch { c = new THREE.Color("#9aa0a6"); }
      this.colours.set(css, c);
      // Cleared only past what a corpus can hold: at 4,096 a 23k-node graph
      // of distinct hues re-parsed every colour every frame (1.9 s in 7).
      if (this.colours.size > 1 << 17) this.colours.clear();
    }
    return c;
  }

  /** The atlas page, allocated on the GPU once; pictures are copied into cells. */
  private ensureAtlas(): void {
    if (this.atlasReady) return;
    const tex = new THREE.DataTexture(null as any, ATLAS, ATLAS, THREE.RGBAFormat);
    // Storage only: `dataReady = false` makes three allocate the page on the
    // GPU (texStorage2D) and upload nothing -- no 64 MB array in the heap.
    tex.source.dataReady = false;
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.magFilter = THREE.LinearFilter;
    tex.minFilter = THREE.LinearFilter;
    tex.generateMipmaps = false;
    tex.needsUpdate = true;
    this.renderer.initTexture(tex);
    this.atlas.dispose();
    this.atlas = tex;
    (this.opaque.mesh.material as THREE.ShaderMaterial).uniforms.atlas.value = tex;
    (this.clear.mesh.material as THREE.ShaderMaterial).uniforms.atlas.value = tex;
    this.atlasReady = true;
  }

  /** The cell a picture occupies, starting its decode if it has none yet. */
  private cellOf(src: string): number | undefined {
    const c = this.cells.get(src);
    if (c !== undefined) {
      if (!this.plantNoEvict) { this.recent.delete(src); this.recent.set(src, c); }
      return c;
    }
    if (this.pending.has(src)) {
      // Asked for again while still queued: to the TOP of the stack, so the
      // picture under the pointer now is not buried under the sweep that
      // first queued it (two of three hovered pictures took 5 s, 2026-10-17).
      if (!this.plantFifoLoads) {
        const at = this.queue.lastIndexOf(src);
        if (at >= 0 && at < this.queue.length - 4) { this.queue.splice(at, 1); this.queue.push(src); }
      }
      return undefined;
    }
    if (this.failed.has(src) && !this.plantUnthrottled) return undefined;
    if (this.nextCell >= PER_ROW * PER_ROW && (this.plantNoEvict || this.cells.size <= this.holders.size)) {
      this.lastStats.atlasFull++; return undefined;   // every cell is drawn: nothing to take back
    }
    this.pending.add(src);
    this.queue.push(src);
    this.pump();
    return undefined;
  }

  /** Take back the least recently asked-for cell no drawn node holds. */
  private evict(): number | undefined {
    for (const [src, cell] of this.recent) {
      if (this.holders.get(src)) continue;
      this.recent.delete(src);
      this.cells.delete(src);
      this.loadStats.evicted++;
      return cell;
    }
    return undefined;
  }

  /** Node `n` now draws `src`'s cell (or none): the holder counts follow. */
  private hold(n: any, src: string | undefined): void {
    if (n.__bgen === this.holdGen && n.__bsrc) {
      const k = (this.holders.get(n.__bsrc) || 0) - 1;
      if (k > 0) this.holders.set(n.__bsrc, k); else this.holders.delete(n.__bsrc);
    }
    n.__bsrc = src; n.__bgen = this.holdGen;
    if (src) this.holders.set(src, (this.holders.get(src) || 0) + 1);
  }

  /** Start queued decodes up to `MAX_LOADS` at once. */
  private pump(): void {
    const cap = this.plantUnthrottled ? Infinity : MAX_LOADS;
    while (this.inFlight < cap && this.queueAt < this.queue.length) {
      // NEWEST first (2026-10-17): the picture under the pointer now is the
      // one being presented; first-in-first-out left it behind every picture
      // the pointer had swept past (3 of 6 hovered pictures still pending
      // after 8 s). Planted `plantFifoLoads`: the old order.
      const src = this.plantFifoLoads ? this.queue[this.queueAt++] : (this.queue.pop() as string);
      this.inFlight++;
      this.loadStats.started++;
      this.loadStats.maxInFlight = Math.max(this.loadStats.maxInFlight, this.inFlight);
      void this.load(src).then((img) => this.place(src, img), () => this.place(src, null));
    }
    if (this.queueAt > 256 && this.queueAt * 2 > this.queue.length) {
      this.queue = this.queue.slice(this.queueAt); this.queueAt = 0;
    }
  }

  /** A decode finished: copy it into the next cell, or remember it failed. */
  private place(src: string, img: Picture | null): void {
    this.inFlight--;
    this.pending.delete(src);
    try {
      if (!img) { this.failed.add(src); this.loadStats.failed++; return; }
      const at = pictureFit((img as any).naturalWidth || img.width || CELL, (img as any).naturalHeight || img.height || CELL, CELL);
      if (!at) { this.failed.add(src); return; }
      let cell: number | undefined;
      if (this.nextCell < PER_ROW * PER_ROW) cell = this.nextCell++;
      else if (!this.plantNoEvict) cell = this.evict();
      if (cell === undefined) { this.loadStats.dropped++; return; }
      this.ensureAtlas();
      // Fit the picture into its cell, aspect kept, on a small canvas the
      // GPU copies into the atlas page (never a re-upload of the page).
      const cv = document.createElement("canvas");
      cv.width = CELL; cv.height = CELL;
      const g = cv.getContext("2d");
      if (!g) return;
      g.drawImage(img, at.x, at.y, at.w, at.h);
      const small = new THREE.CanvasTexture(cv);
      small.flipY = false;
      small.colorSpace = THREE.SRGBColorSpace;
      const x = (cell % PER_ROW) * CELL, y = Math.floor(cell / PER_ROW) * CELL;
      try { this.renderer.copyTextureToTexture(small, this.atlas, null, new THREE.Vector2(x, y)); }
      catch { /* context lost: the cell stays a sphere */ }
      small.dispose();
      this.cells.set(src, cell);
      this.recent.set(src, cell);
      this.loadStats.placed++;
      this.onPlaced?.(src);
    } finally {
      if (img && typeof (img as any).close === "function") (img as any).close();
      this.pump();
    }
  }

  /** One frame: every node and edge written into the three batches. */
  sync(nodes: any[], links: any[], look: (n: any) => NodeLook | null,
       lineAlpha: ((l: any) => number) | null = null): void {
    const t0 = performance.now();
    this.grow(this.opaque, nodes.length);
    this.grow(this.clear, nodes.length);
    this.grow(this.glass, nodes.length);
    let no = 0, nt = 0, ng = 0, spheres = 0, pendingPics = 0;
    this.slots = [[], [], []];
    // A full sync rewrites every slot: the holder counts start again.
    this.holdGen++; this.holders.clear(); this.lits.clear();
    this.syncedNodes = nodes; this.syncedCount = nodes.length;
    const drawn: any[] = [];
    // 2026-11-30 ("they seem like links on empty web nodes"): a node the look
    // gives nothing to draw is skipped, but its links were drawn to its empty
    // place. A link is drawn only when BOTH its ends were drawn this sync.
    // Planted `__domvecPlantLinksToUndrawn`: any link with finite ends.
    const drawnNodes = new Set<any>(); let undrawnSkip = 0;
    for (const n of nodes) {
      if (!Number.isFinite(n.x) || !Number.isFinite(n.y)) continue;
      const as = look(n);
      if (!as) continue;
      const lk = this.lit(n, as);
      let cell: number | undefined;
      if (lk.picture) cell = this.cellOf(lk.picture);
      // A picture not in the atlas yet (or never: it failed) is the node's
      // glowing orb meanwhile, not the old opaque sphere (2026-10-11: "still
      // seeing older nodes" -- 282 url icons drew as flat spheres until their
      // pictures landed). Planted: the old fallback.
      const pending = !!lk.picture && cell === undefined && !lk.translucent && !this.plantSphereFallback;
      const toGlass = lk.glass || pending;
      const m = toGlass ? this.glass : lk.translucent ? this.clear : this.opaque;
      const i = toGlass ? ng++ : lk.translucent ? nt++ : no++;
      n.__bm = toGlass ? 2 : lk.translucent ? 1 : 0; n.__bi = i; n.__bpic = cell !== undefined;
      this.hold(n, cell !== undefined ? lk.picture : undefined);
      this.slots[n.__bm][i] = n;
      drawnNodes.add(n);
      { const p = placeOf(n); m.offset.setXYZ(i, p.x, p.y, p.z || 0); }
      m.size.setX(i, sizeOf(n, lk.half));
      const col = this.colour(lk.color);
      if (pending) { pendingPics++; { const [my, mw] = matPack(n); m.uv.setXYZW(i, 0, my, -1, mw); } m.color.setXYZW(i, col.r, col.g, col.b, 1); continue; }
      if (!toGlass && !lk.translucent && cell === undefined) spheres++;     // the old opaque material
      if (cell !== undefined) {
        const u0 = (cell % PER_ROW) / PER_ROW, v0 = Math.floor(cell / PER_ROW) / PER_ROW;
        // Row 0 of the atlas is the picture's top: the quad's top corner reads v0.
        m.uv.setXYZW(i, u0, v0 + 1 / PER_ROW, u0 + 1 / PER_ROW, v0);
        const pg = lk.glow || 0;
        m.color.setXYZW(i, 1 + pg, lk.tier ?? picTier(n, pg), 1, lk.alpha);
        n.imgLoaded = true;
      } else {
        { const [my, mw] = matPack(n); m.uv.setXYZW(i, lk.glow || 0, my, -1, mw); }
        m.color.setXYZW(i, col.r, col.g, col.b, lk.alpha);
      }
    }
    for (const [m, count] of [[this.opaque, no], [this.clear, nt], [this.glass, ng]] as [Mesh, number][]) {
      m.geo.instanceCount = count;
      this.full(m.offset); this.full(m.size); this.full(m.color); this.full(m.uv);
    }
    // Edges.
    if (links.length > this.lineCap) {
      let cap = this.lineCap;
      while (cap < links.length) cap *= 2;
      this.lines.geometry.setAttribute("position", new THREE.BufferAttribute(new Float32Array(cap * 6), 3).setUsage(THREE.DynamicDrawUsage));
      this.lines.geometry.setAttribute("color", new THREE.BufferAttribute(new Float32Array(cap * 8), 4).setUsage(THREE.DynamicDrawUsage));
      this.linePos = this.lines.geometry.getAttribute("position") as THREE.BufferAttribute;
      this.lineCol = this.lines.geometry.getAttribute("color") as THREE.BufferAttribute;
      this.lineCap = cap;
    }
    let nl = 0, ids: Map<any, any> | null = null;
    // A link just made names its ends by id until the engine has looked them up, some frames later. Left out until then, the tree of
    // a page was gone for a quarter of a second at each redraw, and came back (334, 336). Planted `__domvecPlantLinksById`.
    const end = (x: any) => (typeof x === "object" || (globalThis as any).__domvecPlantLinksById ? x : (ids ??= new Map(nodes.map((n) => [n.id, n]))).get(x) ?? x);
    for (const l of links) {
      const s = l.source = end(l.source), t = l.target = end(l.target);
      if (typeof s !== "object" || typeof t !== "object" || !s || !t) continue;
      if (!Number.isFinite(s.x) || !Number.isFinite(t.x)) continue;
      if (!(globalThis as any).__domvecPlantLinksToUndrawn && (!drawnNodes.has(s) || !drawnNodes.has(t))) { undrawnSkip++; continue; }
      drawn.push(l);
      const sp = placeOf(s), tp = placeOf(t);
      this.linePos.setXYZ(nl * 2, sp.x, sp.y, sp.z || 0);
      // The same hidden state the per-frame pass keeps: this path wrote long
      // links in full and the next frame collapsed them -- a blink every
      // sync (2026-11-07, "a TON of flickering links").
      const hid = !(globalThis as any).__domvecPlantSyncUncapped && ((l as any).__long
        || (Number.isFinite(this.maxLinkLen) && (t.x - s.x) ** 2 + (t.y - s.y) ** 2 + ((t.z || 0) - (s.z || 0)) ** 2 > this.maxLinkLen ** 2));
      if (hid) (l as any).__long = true;
      if (hid) this.linePos.setXYZ(nl * 2 + 1, sp.x, sp.y, sp.z || 0);
      else this.linePos.setXYZ(nl * 2 + 1, tp.x, tp.y, tp.z || 0);
      // 3d-force-graph's own link colour (#f0f0f0) at the pane's linkOpacity;
      // during a search, the pane says how much of an edge to draw (item 88).
      // A MEMORY link (PLUGIN_GOAL 135(d): "Solid computational links can be
      // turned on and off with a gesture ... semi translucent or solid"):
      // solid when on, faint when switched off.
      const want = (l as any).memory === true ? 0.95 : (l as any).memory === false ? 0.05 : (lineAlpha ? lineAlpha(l) : this.linkAlpha);
      // A search dims every link but those between its results: they go over to it, as they do back (334: all of them went out in
      // one frame). `drawLinkStrength` carries `__a` on to `__want`. Planted `__domvecPlantSizeCut`: at once.
      const a = l.color || typeof (l as any).memory === "boolean" || (l as any).__a === undefined || (globalThis as any).__domvecPlantSizeCut ? want : (l as any).__a;
      (l as any).__a = a; (l as any).__want = want; if (a !== want) this.linksGoOver = true;
      // A typed edge (G-241: a code CALLS / INHERITS) carries its own colour.
      if (l.color) {
        const c = this.colour(l.color), la = l.alpha ?? 0.85;
        this.lineCol.setXYZW(nl * 2, c.r, c.g, c.b, la);
        this.lineCol.setXYZW(nl * 2 + 1, c.r, c.g, c.b, la);
      } else if (!(globalThis as any).__domvecPlantFlatLinks && (s.color || t.color)) {
        // A GRADIENT between its ends (PLUGIN_GOAL 224 b: "the edges should
        // also interpolate over the colors rotating between linked nodes"):
        // each end in its node's colour, re-read at every sync, so the line
        // follows the nodes' colours as they change. Planted
        // `__domvecPlantFlatLinks`: one flat grey, as before.
        const cs = this.colour(s.color || t.color), ct = this.colour(t.color || s.color);
        this.lineCol.setXYZW(nl * 2, cs.r, cs.g, cs.b, a);
        this.lineCol.setXYZW(nl * 2 + 1, ct.r, ct.g, ct.b, a);
      } else {
        this.lineCol.setXYZW(nl * 2, 0.87, 0.87, 0.87, a);
        this.lineCol.setXYZW(nl * 2 + 1, 0.87, 0.87, 0.87, a);
      }
      nl++;
    }
    this.lines.geometry.setDrawRange(0, nl * 2);
    this.linePos.needsUpdate = true;
    this.lineCol.needsUpdate = true;
    this.drawnLinks = drawn; this.undrawnLinkSkips = undrawnSkip;
    this.drawLinkStrength();
    // Planted: every full redraw showed all links at another strength for one frame, four times a second (334).
    if ((globalThis as any).__domvecPlantSyncFlash) { const c = this.lineCol.array as Float32Array; for (let j = 0; j < nl; j++) c[j * 8 + 3] = c[j * 8 + 7] = 0.9; this.linksGoOver = true; }
    this.lastStats = { drawCalls: ng ? 4 : 3, opaque: no, translucent: nt, glass: ng, spheres, pending_pictures: pendingPics, lines: nl, atlasCells: this.nextCell,
                       atlasFull: this.lastStats.atlasFull, syncMs: Math.round((performance.now() - t0) * 100) / 100 };
  }

  /** What the last full sync laid out: the node array and its length, and
   *  the edges in the order their vertices were written. */
  private syncedNodes: any[] | null = null;
  private syncedCount = 0;
  private drawnLinks: any[] = [];
  positionStats = { runs: 0, refused: 0, nodes: 0, last_ms: 0 };

  /** The drawn instances as typed arrays, per mesh (opaque, clear, glass):
   *  position, drawn half-size, and the node in each slot -- for a scan that
   *  reads no node object until it has to (`GraphView.refreshDetail`). */
  scanSource(): { off: Float32Array; size: Float32Array; count: number; slots: any[] }[] {
    return [this.opaque, this.clear, this.glass].map((m, k) => ({
      off: m.offset.array as Float32Array, size: m.size.array as Float32Array,
      count: Math.min(m.geo.instanceCount, this.slots[k].length), slots: this.slots[k] }));
  }

  /**
   * A POSITION change only -- the forces ticked -- written into the slots and
   * edge vertices the last full sync laid out, with no look computed
   * (2026-10-30, item 44: "memory degradation/latency lag significantly block
   * smooth functionality in the full chunk view"). Measured at 59,941 nodes:
   * a full sync 57.8 ms p50, 33 ms of it the look of every node, and every
   * engine tick asked for one -- under 17 frames a second while the layout
   * moved. False when the layout is not the one last synced (a node added or
   * removed, a new array): that needs the full sync.
   */
  positions(nodes: any[]): boolean {
    if (nodes !== this.syncedNodes || nodes.length !== this.syncedCount) { this.positionStats.refused++; return false; }
    const t0 = performance.now();
    let k = 0;
    // Straight into the typed arrays: `setXYZ` is a checked call per vertex,
    // and at 60k nodes and 50k edges it cost 26.7 ms of the pass.
    const off = [this.opaque.offset.array, this.clear.offset.array, this.glass.offset.array] as Float32Array[];
    const slots = this.slots, sizes = [this.opaque, this.clear, this.glass].map((m) => m.size.array as Float32Array);
    let sized = false;
    for (let j = 0; j < nodes.length; j++) {
      const n = nodes[j], bm = n.__bm, bi = n.__bi;
      if (bi === undefined || slots[bm]?.[bi] !== n) continue;
      const p = placeOf(n), x = p.x, y = p.y;
      if (!Number.isFinite(x) || !Number.isFinite(y)) { this.positionStats.refused++; return false; }
      const a = off[bm], o = bi * 3;
      a[o] = x; a[o + 1] = y; a[o + 2] = p.z || 0;
      if (n.__size && clock - n.__size[2] < 600) { sizes[bm][bi] = sizeOf(n); sized = true; }      // (a little longer: the last frame draws it whole)
      k++;
    }
    const lp = this.linePos.array as Float32Array, links = this.drawnLinks;
    // NO LONG LINKS (2026-11-07, ruled): a link longer than `maxLinkLen` is
    // not drawn -- its segment collapses onto its source. Streamed chunks
    // projected to their meaning's place stayed linked to their tree parent
    // across the map, a spider web from every hub.
    const cap = this.maxLinkLen, cap2 = cap * cap, flick = !!(globalThis as any).__domvecPlantLinkFlicker;
    let hidden = 0;
    const lc = this.lineCol.array as Float32Array;
    const gradient = !(globalThis as any).__domvecPlantFlatLinks && !(globalThis as any).__domvecPlantSyncOnlyColours;
    let recoloured = false;
    for (let j = 0, o = 0; j < links.length; j++, o += 6) {
      const s = placeOf(links[j].source), t = placeOf(links[j].target);
      const dx = t.x - s.x, dy = t.y - s.y, dz = (t.z || 0) - (s.z || 0);
      lp[o] = s.x; lp[o + 1] = s.y; lp[o + 2] = s.z || 0;
      // Hysteresis (2026-11-07: "a TON of flickering links"): hidden past the
      // cap, shown again only under 85% of it -- a link near the cap no
      // longer blinks as its ends drift.
      const d2 = dx * dx + dy * dy + dz * dz, L: any = links[j];
      if (flick) L.__long = d2 > cap2;
      else if (L.__long) { if (d2 < cap2 * 0.7225) L.__long = false; }
      else if (d2 > cap2) L.__long = true;
      if (L.__long !== L.__was) { L.__was = L.__long; this.linkFlips++; }
      if (L.__long) { lp[o + 3] = s.x; lp[o + 4] = s.y; lp[o + 5] = s.z || 0; hidden++; }
      else { lp[o + 3] = t.x; lp[o + 4] = t.y; lp[o + 5] = t.z || 0; }
      // 230 b: the gradient follows its ends' colours every frame, not only
      // at a sync. Alpha is kept as the sync set it. An untyped link only.
      const a = L.source.color, b = L.target.color;
      if (gradient && !L.color && (a || b)) {
        const cs = this.colour(a || b), ct = this.colour(b || a), q = j * 8;
        lc[q] = cs.r; lc[q + 1] = cs.g; lc[q + 2] = cs.b;
        lc[q + 4] = ct.r; lc[q + 5] = ct.g; lc[q + 6] = ct.b;
        recoloured = true;
      }
    }
    if (recoloured) this.lineCol.needsUpdate = true;
    this.linkStats = { drawn: links.length - hidden, hidden, cap: Math.round(cap * 10) / 10 };
    for (const m of [this.opaque, this.clear, this.glass]) { this.full(m.offset); if (sized) this.full(m.size); }
    this.linePos.needsUpdate = true;
    this.positionStats = { runs: this.positionStats.runs + 1, refused: this.positionStats.refused, nodes: k,
                           last_ms: Math.round((performance.now() - t0) * 100) / 100 };
    return true;
  }

  /**
   * The lights the glass is lit by, in WORLD space: one per shown search
   * result, brightest first, at most `MAX_LIGHTS` (item 88). `fall` is the
   * distance at which a light has fallen to half.
   */
  lightStats = { lights: 0, fall: 0 };
  setLights(lights: { at: [number, number, number]; color: string; intensity: number }[], fall: number): void {
    const u = (this.glass.mesh.material as THREE.ShaderMaterial).uniforms;
    const use = lights.slice(0, MAX_LIGHTS);
    use.forEach((l, i) => {
      (u.uLightPos.value[i] as THREE.Vector3).set(l.at[0], l.at[1], l.at[2]);
      const c = this.colour(l.color);
      (u.uLightCol.value[i] as THREE.Vector3).set(c.r, c.g, c.b);
      u.uLightI.value[i] = l.intensity;
    });
    u.uLights.value = use.length;
    u.uFall.value = Math.max(1e-3, fall);
    this.lightStats = { lights: use.length, fall: Math.round(fall * 10) / 10 };
  }

  /** Display-only size factor with the camera's distance (G-206). */
  zoom = 1;
  setZoom(f: number): void {
    if (Math.abs(f - this.zoom) < 1e-4) return;
    this.zoom = f;
    for (const m of [this.opaque.mesh, this.clear.mesh, this.glass.mesh, this.halo]) {
      const u = (m.material as THREE.ShaderMaterial).uniforms;
      if (u.uZoom) u.uZoom.value = f;
    }
  }

  /** The colours' turn about the grey axis, radians (item 83). */
  hue = 0;
  setHue(a: number): void {
    this.hue = a;
    for (const m of [this.opaque, this.clear, this.glass]) (m.mesh.material as THREE.ShaderMaterial).uniforms.uHue.value = a;
    (this.halo.material as THREE.ShaderMaterial).uniforms.uHue.value = a;
  }

  /**
   * A LOOK change for a few nodes, written into their slots in place -- not a
   * full sync of every node (2026-10-11: "node hover and image/glow features
   * ... have a noticeably slow latency": a glow change re-synced all 22,663
   * nodes, 13.8 ms, to change about 64). Only colour and glow move; a node
   * whose look would change pass (glass/opaque/clear) or picture-ness is left
   * for the next full sync, and says so in the return value.
   */
  patchStats = { patches: 0, nodes: 0, deferred: 0, moved: 0, last_ms: 0 };
  /** The node in each instance slot, per mesh (opaque, clear, glass), as of the last sync. */
  private slots: any[][] = [[], [], []];
  private meshOf(k: number): Mesh { return k === 2 ? this.glass : k === 1 ? this.clear : this.opaque; }
  /** Write one node's look into slot `i` of `m`. */
  private writeSlot(m: Mesh, i: number, n: any, lk: NodeLook, cell: number | undefined, pending: boolean): void {
    { const p = placeOf(n); m.offset.setXYZ(i, p.x, p.y, p.z || 0); }
    m.size.setX(i, sizeOf(n, lk.half));
    if (cell !== undefined) {
      const u0 = (cell % PER_ROW) / PER_ROW, v0 = Math.floor(cell / PER_ROW) / PER_ROW;
      m.uv.setXYZW(i, u0, v0 + 1 / PER_ROW, u0 + 1 / PER_ROW, v0);
      m.color.setXYZW(i, 1 + (lk.glow || 0), lk.tier ?? picTier(n, lk.glow || 0), 1, lk.alpha);
    } else {
      const col = this.colour(lk.color);
      { const [my, mw] = matPack(n); m.uv.setXYZW(i, pending ? 0 : (lk.glow || 0), my, -1, mw); }
      m.color.setXYZW(i, col.r, col.g, col.b, pending ? 1 : lk.alpha);
    }
  }
  /** The slots this patch wrote, per mesh (null outside a patch). */
  private dirty: Map<Mesh, number[]> | null = null;
  private mark(m: Mesh, i: number): void {
    if (!this.dirty) return;
    const l = this.dirty.get(m);
    if (l) l.push(i); else this.dirty.set(m, [i]);
  }
  /** Move a node's instance to another mesh: swap-remove, then append. */
  private moveSlot(n: any, to: number): boolean {
    const from = this.meshOf(n.__bm), dst = this.meshOf(to);
    const i = n.__bi, last = from.geo.instanceCount - 1;
    if (i > last || this.slots[n.__bm][i] !== n || dst.geo.instanceCount + 1 > dst.cap) return false;
    if (i !== last) {
      const other = this.slots[n.__bm][last];
      for (const a of [from.offset, from.size, from.color, from.uv]) {
        for (let c = 0; c < a.itemSize; c++) (a.array as Float32Array)[i * a.itemSize + c] = (a.array as Float32Array)[last * a.itemSize + c];
      }
      this.slots[n.__bm][i] = other; if (other) other.__bi = i;
      this.mark(from, i);
    }
    // (A full destination was refused above: `grow` reallocates WITHOUT
    // copying -- it precedes a full sync -- so that is the full sync's job.)
    this.slots[n.__bm].length = last;
    from.geo.instanceCount = last;
    const j = dst.geo.instanceCount;
    dst.geo.instanceCount = j + 1;
    this.slots[to][j] = n;
    n.__bm = to; n.__bi = j;
    return true;
  }
  patch(nodes: Iterable<any>, look: (n: any) => NodeLook | null): number {
    const t0 = performance.now();
    let done = 0, deferred = 0, moved = 0;
    this.dirty = new Map();
    for (const n of nodes) {
      if (n.__bi === undefined) { deferred++; continue; }
      const as = look(n);
      if (!as) { deferred++; continue; }
      const lk = this.lit(n, as);
      // `cellOf`, not `cells.get` (G-145, 2026-11-16): a picture revealed by
      // the hover reaches the batch only through this patch, and `cells.get`
      // never queues its decode -- a trusted 40-move sweep at 65,132 nodes
      // revealed 2,189 pictures and started 0 decodes, so every one stayed a
      // glass orb. Planted `plantPatchNoDecode`: as before.
      const cell = lk.picture ? (this.plantPatchNoDecode ? this.cells.get(lk.picture) : this.cellOf(lk.picture)) : undefined;
      const pending = !!lk.picture && cell === undefined && !lk.translucent && !this.plantSphereFallback;
      const want = (lk.glass || pending) ? 2 : lk.translucent ? 1 : 0;
      if (want !== n.__bm) {
        // Revealed or hidden picture, hover in or out: the node changes mesh.
        if (this.plantNoMove || !this.moveSlot(n, want)) { deferred++; continue; }
        moved++;
      }
      const m = this.meshOf(want);
      const i = n.__bi;
      if (i >= m.geo.instanceCount) { deferred++; continue; }
      this.writeSlot(m, i, n, lk, cell, pending);
      n.__bpic = cell !== undefined;
      this.hold(n, cell !== undefined ? lk.picture : undefined);
      this.mark(m, i);
      done++;
    }
    // Planted: as before, a move re-sends every mesh, touched or not.
    if (this.plantFullUpload && moved) for (const m of [this.opaque, this.clear, this.glass]) if (!this.dirty.has(m)) this.dirty.set(m, []);
    for (const [m, slots] of this.dirty) {
      for (const a of [m.offset, m.size, m.color, m.uv]) this.part(a, slots);
      if (this.plantFullUpload || slots.length > 4096) this.uploadStats.fullPatches++; else this.uploadStats.partPatches++;
    }
    this.dirty = null;
    this.patchStats = { patches: this.patchStats.patches + 1, nodes: this.patchStats.nodes + done,
                        deferred: this.patchStats.deferred + deferred, moved: this.patchStats.moved + moved,
                        last_ms: Math.round((performance.now() - t0) * 100) / 100 };
    return deferred;
  }

  setVisible(on: boolean): void {
    this.opaque.mesh.visible = on;
    this.clear.mesh.visible = on;
    this.glass.mesh.visible = on;
    this.halo.visible = on && this.haloOn;
    this.lines.visible = on;
  }

  dispose(): void {
    this.scene.remove(this.opaque.mesh, this.clear.mesh, this.glass.mesh, this.halo, this.lines);
    for (const m of [this.opaque, this.clear, this.glass]) { m.geo.dispose(); (m.mesh.material as THREE.Material).dispose(); }
    (this.halo.material as THREE.Material).dispose();      // its geometry is the glass mesh's
    this.lines.geometry.dispose(); (this.lines.material as THREE.Material).dispose();
    this.atlas.dispose();
  }
}
