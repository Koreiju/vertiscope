/**
 * One even beat for every drawing loop of the plugin and of the graph library in it (330: "a lot of jagged snapping").
 * On a 240 Hz screen each loop drew 240 times a second, more than the laptop's own graphics chip can: its frames came 4, 37, 25,
 * 4 ms apart, and a steady flight looked jagged. Drawn at every refresh that comes 13 ms or more after the last: 60 a second at
 * 240, 120 or 60 Hz, 72 at 144. The build puts these in the place of `requestAnimationFrame` (esbuild.config.mjs).
 * Planted `__domvecPlantEveryFrame`: at every refresh, as it was.
 */
const waiting = new Map<number, FrameRequestCallback>();
let last = -1e9, asked = 0, raf = 0;

const beat = (t: number): void => {
  raf = 0;
  if (t - last < 13 && t >= last && !(globalThis as any).__domvecPlantEveryFrame) { raf = globalThis.requestAnimationFrame(beat); return; }
  last = t;
  const now = [...waiting];
  for (const [id, fn] of now) {
    if (!waiting.delete(id)) continue;            // cancelled by one before it
    try { fn(t); } catch (e) { reportError(e); }  // one loop's fault does not stop the others, as the browser has it
  }
};
export function pacedFrame(fn: FrameRequestCallback): number {
  waiting.set(++asked, fn);
  raf ||= globalThis.requestAnimationFrame(beat);
  return asked;
}
export function cancelPacedFrame(id: number): void { waiting.delete(id); }
