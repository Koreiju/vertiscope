/** The colour the fit gave (`hsv[0..2]`), as CSS. The fit says hue, saturation and VALUE; written into `hsl()` as they stood,
 *  a value of 0.9 was a lightness of 90% and nearly every orb read white (281: "the bland color issue"; 325). The value is
 *  lifted into the upper half, so that no orb is near black (B-240d). Planted `__domvecPlantHsvAsHsl`: as it stood. */
export function fitColour(hsv: ArrayLike<number>): string {
  const h = hsv[0], s = hsv[1];
  if ((globalThis as any).__domvecPlantHsvAsHsl) return `hsl(${h.toFixed(1)}, ${(s * 100).toFixed(0)}%, ${(hsv[2] * 100).toFixed(0)}%)`;
  const v = 0.5 + 0.5 * hsv[2], l = v * (1 - s / 2);
  return `hsl(${h.toFixed(1)}, ${(l > 0 && l < 1 ? (v - l) / Math.min(l, 1 - l) * 100 : 0).toFixed(0)}%, ${(l * 100).toFixed(0)}%)`;
}

/** How a picture of `iw` x `ih` sits in a node's square cell: its shape kept, a clear pixel left all round so that the pictures
 *  beside it in the atlas do not show at its edge. Null for a strip (a site's row of sprites, a dotted rule): squeezed into a
 *  square it is a line across the graph (326: "stale dotted line panel ... with bad borders"). Planted `__domvecPlantStrips`. */
export function pictureFit(iw: number, ih: number, cell: number): { x: number; y: number; w: number; h: number } | null {
  const plant = !!(globalThis as any).__domvecPlantStrips, room = plant ? cell : cell - 2;
  if (!plant && Math.max(iw, ih) > 6 * Math.min(iw, ih)) return null;
  const k = Math.min(room / iw, room / ih), w = Math.max(1, Math.round(iw * k)), h = Math.max(1, Math.round(ih * k));
  return { x: (cell - w) / 2, y: (cell - h) / 2, w, h };
}

/** The colours a snapshot's words are drawn in, with how many letters each has; `own` for words that name none. The outermost colour is
 *  often no word's (DuckDuckGo in the dark: rgb(34,34,34) outside, light words inside, a hidden menu in dark ones). */
export function inksOf(doc: Document, own: string): Map<string, number> {
  const said = new Map<string, number>();
  const walk = (el: Element, ink: string) => {
    ink = (el as HTMLElement).style?.color || ink;
    for (const n of Array.from(el.childNodes)) {
      const k = n.nodeType === 3 ? (n.textContent || "").trim().length : 0;
      if (n.nodeType === 1) walk(n as Element, ink);
      else if (k) said.set(ink, (said.get(ink) || 0) + k);
    }
  };
  walk(doc.body, own);
  return said;
}
