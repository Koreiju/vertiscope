/**
 * What a name holds, in grey at the end of the line that made it, once its cell has run (PLUGIN_GOAL 328, "values beside lines"):
 * `rows = page.table.rows` and then `12 rows: Country, Seats`. Gone as soon as the line says something else, or its cell stops.
 * The words are the kernel's (`cell_writer.beside`); the writing model can read the same ones as a comment there. Nothing is
 * written into the note. Planted `__domvecPlantNoBeside`: nothing is shown.
 *
 * In trie terms: a few words of the addresses the name holds, beside the line that read them.
 */
import { Decoration, EditorView, WidgetType, type DecorationSet } from "@codemirror/view";
import { StateEffect, StateField, type Extension } from "@codemirror/state";
import { findFences } from "./fences";

interface Said { from: number; to: number; text: string; said: string }
const setSaid = StateEffect.define<{ from: number; to: number; said: Said[] }>();

class Value extends WidgetType {
  constructor(readonly said: string) { super(); }
  eq(o: Value) { return o.said === this.said; }
  toDOM() {
    const el = document.createElement("span");
    el.className = "domvec-beside";
    el.textContent = this.said;
    return el;
  }
  ignoreEvent() { return true; }
}

const field = StateField.define<Said[]>({
  create: () => [],
  update(all, tr) {
    if (tr.docChanged) all = all.map((s) => ({ ...s, from: tr.changes.mapPos(s.from, 1), to: tr.changes.mapPos(s.to, -1) }))
      .filter((s) => s.to > s.from && tr.state.doc.lineAt(s.from).to === s.to && tr.state.sliceDoc(s.from, s.to) === s.text);
    for (const e of tr.effects) if (e.is(setSaid)) all = [...all.filter((s) => s.to < e.value.from || s.from > e.value.to), ...e.value.said];
    return all;
  },
  provide: (f) => EditorView.decorations.compute([f], (state): DecorationSet =>
    Decoration.set(state.field(f).map((s) => Decoration.widget({ widget: new Value(s.said), side: 2 }).range(s.to)), true)),
});

/** The cell whose fence opens at `openLine` ran: what its lines made ({line of the cell, from 1: a few words}); nothing: it stopped. */
export function showBeside(view: EditorView | undefined, openLine: number, said: Record<string, string> | null | undefined): void {
  if (!view || view.state.field(field, false) === undefined) return;
  const doc = view.state.doc, cell = findFences(doc.toString()).find((f) => f.openLine === openLine);
  if (!cell) return;
  const lines = (window as any).__domvecPlantNoBeside ? [] : Object.entries(said || {}).map(([n, words]) => ({ line: openLine + Number(n) + 1, words })).filter((x) => x.line <= cell.closeLine);
  view.dispatch({ effects: setSaid.of({
    from: doc.line(openLine + 1).from, to: doc.line(cell.closeLine + 1).to,
    said: lines.map(({ line, words }) => { const l = doc.line(line); return { from: l.from, to: l.to, text: l.text, said: words }; }),
  }) });
}

export const besideExtension: Extension = field;
