/**
 * A cell's markdown output in a window (PLUGIN_GOAL 312 d): scrollable by default, so the
 * chain of cells stays in sight; expanded, it takes its full length in the notebook; hidden,
 * it is one line. The rendering is Obsidian's own, as it was without the window.
 *
 * Which of the three is kept on the output's own marker (`view=full|hidden`, outputs.ts), so
 * a tab, a card on the plane and the reading view agree, and a re-run keeps it. In trie terms:
 * reads the note's output, writes nothing into its content.
 *
 * With the cursor inside the output the markdown source shows, as Live Preview does elsewhere.
 * Planted `__domvecPlantNoOutputWindow`: outputs at full length, as before.
 */
import { App, Component, MarkdownPostProcessorContext, MarkdownRenderer, TFile, editorLivePreviewField } from "obsidian";
import { EditorState, RangeSetBuilder, StateField } from "@codemirror/state";
import { Decoration, DecorationSet, EditorView, WidgetType } from "@codemirror/view";
import { OutputView, markdownOutputs, withView } from "./outputs";

/** A link that a scroll brings under a resting pointer opens no preview: the pointer has to move (333: previews flashed by while
 *  a long table was read down). The browser says "over" for both, with the place of the last move when nothing moved. Planted
 *  `__domvecPlantScrollPreview`. */
function onlyByHand(box: HTMLElement): void {
  const w = window as any;
  if (!w.__domvecMouseOn) { w.__domvecMouseOn = true; window.addEventListener("mousemove", (e) => { w.__domvecMouse = [e.clientX, e.clientY]; }, { capture: true, passive: true }); }
  box.addEventListener("mouseover", (e) => {
    const [x, y] = w.__domvecMouse || [], link = (e.target as HTMLElement).closest("a");
    if (!link || !e.isTrusted || e.clientX !== x || e.clientY !== y || w.__domvecPlantScrollPreview) return;
    e.stopPropagation();
    const moved = (m: MouseEvent) => { if (m.clientX === x && m.clientY === y) return; done(); link.dispatchEvent(new MouseEvent("mouseover", { bubbles: true, clientX: m.clientX, clientY: m.clientY })); };
    const done = () => { link.removeEventListener("mousemove", moved); link.removeEventListener("mouseleave", done); };
    link.addEventListener("mousemove", moved); link.addEventListener("mouseleave", done);
  }, true);
}

/** The bar and the state class on `root`; `box` holds the rendered markdown. */
function dress(root: HTMLElement, box: HTMLElement, view: OutputView, rows: number, onView: (v: OutputView) => void): void {
  onlyByHand(box);
  const bar = root.createDiv({ cls: "domvec-out-bar" });
  root.prepend(bar);
  const show = (v: OutputView) => {
    root.dataset.view = v;
    bar.empty();
    const button = (text: string, to: OutputView, tip: string) => {
      const b = bar.createEl("button", { text, attr: { "aria-label": tip } });
      b.addEventListener("click", (e) => { e.preventDefault(); e.stopPropagation(); show(to); onView(to); });
      return b;
    };
    if (v === "hidden") { button(`show output (${rows})`, "window", "Show this output"); return; }
    if (v === "full") button("minimize", "window", "Back to a scrollable window");
    else {
      const grow = button("expand", "full", "Show all of it in the notebook");
      // Nothing to expand when it all fits. Measured once drawn: the markdown renders after this.
      const fits = () => { if (box.clientHeight) grow.toggle(box.scrollHeight > box.clientHeight + 2); };
      new ResizeObserver(fits).observe(box);
      window.setTimeout(fits, 300);
    }
    button("hide", "hidden", "Hide this output");
  };
  show(view);
}

class OutputWidget extends WidgetType {
  constructor(private app: App, private md: string, private view: OutputView, private path: string) { super(); }
  eq(o: OutputWidget): boolean { return o.md === this.md && o.view === this.view && o.path === this.path; }
  get estimatedHeight(): number { return this.view === "hidden" ? 26 : 286; }
  toDOM(cm: EditorView): HTMLElement {
    const root = document.createElement("div");
    root.className = "domvec-out";
    const box = root.createDiv({ cls: "domvec-out-md markdown-rendered" });
    dress(root, box, this.view, this.md.split("\n").filter((l) => /^(\d+\.|[-*+]) /.test(l)).length || this.md.split("\n").length, (v) => {
      const doc = cm.state.doc, at = doc.lineAt(cm.posAtDOM(root)).number - 1;
      const out = markdownOutputs(doc.toString().split("\n")).find((o) => o.from <= at && at <= o.to);
      if (!out) return;
      const line = doc.line(out.openLine + 1);
      cm.dispatch({ changes: { from: line.from, to: line.to, insert: withView(line.text, v) } });
    });
    const owner = new Component();
    owner.load();
    (root as any).domvecOwner = owner;
    void MarkdownRenderer.render(this.app, this.md, box, this.path, owner).then(() => cm.requestMeasure());
    return root;
  }
  destroy(dom: HTMLElement): void { (dom as any).domvecOwner?.unload?.(); }
  /** Scrolling, selecting and following a link in the window are the window's own, not the editor's. */
  ignoreEvent(): boolean { return true; }
}

/** Live Preview, in every editor: tabs and the plane's cards. */
export function outputWindows(app: App, pathOf: (state: EditorState) => string) {
  const build = (state: EditorState): DecorationSet => {
    if ((window as any).__domvecPlantNoOutputWindow || !state.field(editorLivePreviewField, false)) return Decoration.none;
    const doc = state.doc, text = doc.toString();
    if (!text.includes("format=markdown")) return Decoration.none;
    const lines = text.split("\n"), b = new RangeSetBuilder<Decoration>();
    for (const o of markdownOutputs(lines)) {
      const from = doc.line(o.from + 1).from, to = doc.line(o.to + 1).to;
      if (state.selection.ranges.some((r) => r.from <= to && r.to >= from)) continue;
      b.add(from, to, Decoration.replace({ block: true,
        widget: new OutputWidget(app, lines.slice(o.from, o.to + 1).join("\n").trim(), o.view, pathOf(state)) }));
    }
    return b.finish();
  };
  return StateField.define<DecorationSet>({
    create: build,
    update: (v, tr) => (tr.docChanged || tr.selection || tr.effects.length ? build(tr.state) : v),
    provide: (f) => EditorView.decorations.from(f),
  });
}

/** Reading view: the same window around the section the output renders as. */
export function readingOutputWindows(app: App) {
  return (el: HTMLElement, ctx: MarkdownPostProcessorContext): void => {
    if ((window as any).__domvecPlantNoOutputWindow) return;
    const at = ctx.getSectionInfo(el);
    if (!at || !at.text.includes("format=markdown") || !el.firstElementChild || el.querySelector(".domvec-out")) return;
    const out = markdownOutputs(at.text.split("\n")).find((o) => o.from <= at.lineStart && at.lineEnd <= o.to);
    if (!out) return;
    const root = document.createElement("div"), box = root.createDiv({ cls: "domvec-out-md" });
    root.className = "domvec-out";
    box.append(...Array.from(el.childNodes));
    el.append(root);
    dress(root, box, out.view, box.querySelectorAll("li").length || 1, (v) => {
      const f = app.vault.getAbstractFileByPath(ctx.sourcePath), now = ctx.getSectionInfo(el);
      if (!(f instanceof TFile) || !now) return;
      void app.vault.process(f, (text) => {
        const lines = text.split("\n");
        const o = markdownOutputs(lines).find((x) => x.from <= now.lineStart && now.lineEnd <= x.to);
        if (o) lines[o.openLine] = withView(lines[o.openLine], v);
        return lines.join("\n");
      });
    });
  };
}
