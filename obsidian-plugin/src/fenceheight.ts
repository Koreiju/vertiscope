/**
 * Steady cells (2026-11-30: "flickering at the very bottom of the cell panel
 * which keeps hiding the '+' buttons" ... "i dont think that counts as a
 * pass. i was watching. pretty jittery").
 *
 * The editor's live preview draws a fence as its cell only while the fence is
 * near the viewport; off it, the fence falls back to its few source lines, so
 * every tool / browser cell entering or leaving the viewport moved the note's
 * height by its own (140-315 px measured on one card), and everything below
 * it jumped. Here those fences are block widgets over the WHOLE note, each
 * carrying the height it last drew at as its estimate, so the height map the
 * editor scrolls against matches what is drawn. A fence holding the cursor is
 * left as source, for editing.
 *
 * In trie terms: nothing read or written changes -- the fence's text is the
 * cell's address as before; only where the editor believes it ends.
 *
 * Planted `__domvecPlantFenceViewportOnly`: the viewport-only drawing.
 */
import { App, MarkdownRenderChild, editorInfoField } from "obsidian";
import { EditorState, Prec, RangeSetBuilder, StateField } from "@codemirror/state";
import { Decoration, DecorationSet, EditorView, WidgetType } from "@codemirror/view";
import { findFences } from "./fences";

type Processor = (src: string, el: HTMLElement, ctx: any) => any;

export const fenceHeightStats = { widgets: 0, drawn: 0, measured: 0 };
(window as any).__domvecFenceHeights = fenceHeightStats;
const heights = new Map<string, number>();
/** Per fence kind, the last height drawn: the estimate for a cell not yet measured. */
const langHeights = new Map<string, number>();

class FenceCellWidget extends WidgetType {
  private kids: MarkdownRenderChild[] = [];
  private ro: ResizeObserver | null = null;
  constructor(readonly key: string, readonly lang: string, readonly src: string, readonly path: string,
              readonly openLine: number, private run: Processor) { super(); }
  eq(o: FenceCellWidget): boolean { return o.key === this.key && o.openLine === this.openLine; }
  get estimatedHeight(): number { return heights.get(this.key) ?? langHeights.get(this.lang) ?? -1; }
  toDOM(): HTMLElement {
    const el = document.createElement("div");
    el.className = "domvec-fence-steady block-language-" + this.lang;
    const held = heights.get(this.key) ?? langHeights.get(this.lang);
    if (held) el.style.minHeight = held + "px";
    const ctx = {
      sourcePath: this.path,
      getSectionInfo: () => ({ lineStart: this.openLine, lineEnd: this.openLine, text: "" }),
      addChild: (c: MarkdownRenderChild) => { this.kids.push(c); c.load(); },
    };
    fenceHeightStats.drawn++;
    // The held height stays until the cell has drawn back to it (a browser
    // cell's page mounts after its processor returns), 2 s at most.
    let holding = !!held;
    const release = () => { if (holding) { holding = false; el.style.minHeight = ""; } };
    void Promise.resolve(this.run(this.src, el, ctx)).finally(() => { window.setTimeout(release, 2000); });
    this.ro = new ResizeObserver(() => {
      if (holding) {
        // natural height under the hold: the children's extent
        let natural = 0; for (const c of Array.from(el.children)) natural += (c as HTMLElement).offsetHeight || 0;
        if (held && natural >= held - 2) release();
        return;
      }
      const h = el.offsetHeight;
      if (h > 0) { heights.set(this.key, h); langHeights.set(this.lang, h); fenceHeightStats.measured++; }
    });
    this.ro.observe(el);
    return el;
  }
  destroy(): void {
    this.ro?.disconnect(); this.ro = null;
    for (const k of this.kids) { try { k.unload(); } catch { /* gone */ } }
    this.kids = [];
  }
  ignoreEvent(): boolean { return true; }
}

export function steadyFenceField(app: App, processors: Record<string, Processor>) {
  const langs = Object.keys(processors);
  const build = (state: EditorState): DecorationSet => {
    if ((window as any).__domvecPlantFenceViewportOnly) return Decoration.none;
    const doc = state.doc, text = doc.toString();
    if (!langs.some((l) => text.includes("```" + l))) return Decoration.none;
    let path = "";
    try { path = state.field(editorInfoField)?.file?.path || ""; } catch { /* not a note */ }
    const cur = doc.lineAt(state.selection.main.head).number - 1;
    const b = new RangeSetBuilder<Decoration>();
    for (const f of findFences(text)) {
      const lang = f.lang.toLowerCase();
      if (!processors[lang]) continue;
      if (cur >= f.openLine && cur <= f.closeLine) continue;
      if (f.closeLine + 1 > doc.lines) continue;
      const from = doc.line(f.openLine + 1).from, to = doc.line(f.closeLine + 1).to;
      const key = path + "#" + lang + "#" + f.body;
      b.add(from, to, Decoration.replace({ block: true, widget: new FenceCellWidget(key, lang, f.body, path, f.openLine, processors[lang]) }));
      fenceHeightStats.widgets++;
    }
    return b.finish();
  };
  return Prec.high(StateField.define<DecorationSet>({
    create: (s) => build(s),
    update: (v, tr) => (tr.docChanged || tr.selection ? build(tr.state) : v),
    provide: (f) => EditorView.decorations.from(f),
  }));
}
