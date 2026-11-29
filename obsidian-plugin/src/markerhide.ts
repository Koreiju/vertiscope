/**
 * The nb-output marker lines (outputs.ts) are bookkeeping, not prose. Live
 * Preview drew them as four wrapped lines above a one-line output
 * (2026-11-28 screenshot). Each marker line gets a class that hides it,
 * except while the cursor is on it, so it can still be edited.
 * Plant: window.__domvecPlantMarkersVisible leaves them drawn.
 */
import { Decoration, DecorationSet, EditorView, ViewPlugin, ViewUpdate } from "@codemirror/view";
import { RangeSetBuilder } from "@codemirror/state";

const MARKER = /^\s*<!--\s*\/?nb-output(\s[^>]*)?\s*-->\s*$/;
// A pin's address line (`<!-- cid:... -->`, browser.ts / the clipboard note):
// the clipboard card drew three wrapped lines of it per pin (screenshot,
// 2026-11-29). Plant: window.__domvecPlantCidMarkersVisible.
const CID = /^\s*<!--\s*cid:[0-9a-zA-Z:_-]+\s*-->\s*$/;
const hide = Decoration.line({ class: "domvec-nb-marker" });

function build(view: EditorView): DecorationSet {
  const b = new RangeSetBuilder<Decoration>();
  const w = window as any;
  if (w.__domvecPlantMarkersVisible && w.__domvecPlantCidMarkersVisible) return b.finish();
  const isMarker = (t: string) => (!w.__domvecPlantMarkersVisible && MARKER.test(t))
    || (!w.__domvecPlantCidMarkersVisible && CID.test(t));
  const doc = view.state.doc;
  const cursorLines = new Set(view.state.selection.ranges.map((r) => doc.lineAt(r.head).number));
  for (const { from, to } of view.visibleRanges) {
    let pos = from;
    while (pos <= to) {
      const line = doc.lineAt(pos);
      if (!cursorLines.has(line.number) && isMarker(line.text)) b.add(line.from, line.from, hide);
      pos = line.to + 1;
    }
  }
  return b.finish();
}

export const markerHide = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) { this.decorations = build(view); }
    update(u: ViewUpdate) {
      if (u.docChanged || u.viewportChanged || u.selectionSet) this.decorations = build(u.view);
    }
  },
  { decorations: (v) => v.decorations },
);
