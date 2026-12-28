/**
 * A cell that stopped at a name that is not there (PLUGIN_GOAL 324 d: "a stopped cell: plain words, then a pick"): the few that
 * are there stand in grey under the line it stopped at, nearest first, from the same list the writing model chooses from
 * (`cell_writer.stopped`). Press one, or Tab with the cursor on that line for the first: it stands in the code and the cell plays
 * again. Gone as soon as the line says something else. Planted `__domvecPlantNoStopPick`: the traceback alone.
 *
 * In trie terms: the names are the addresses the open page has; the one asked for is an address it has not.
 */
import { Decoration, EditorView, WidgetType, type DecorationSet } from "@codemirror/view";
import { StateEffect, StateField, type Extension } from "@codemirror/state";
import { findFences } from "./fences";

/** What the kernel says: the 1-based line of the cell's code, the word as written there, and what could stand for it. */
export interface Stop { line: number; said: string; options: Record<string, string> }
interface Stood extends Stop { from: number; to: number }
const setStop = StateEffect.define<Stood | null>();
type Take = (view: EditorView, from: number, to: number, name: string) => void;
let take: Take = () => {};

class Picks extends WidgetType {
  constructor(readonly s: Stood) { super(); }
  eq(o: Picks) { return o.s.from === this.s.from && Object.keys(o.s.options).join("\n") === Object.keys(this.s.options).join("\n"); }
  toDOM(view: EditorView) {
    const el = document.createElement("div");
    el.className = "domvec-stopped";
    for (const [name, words] of Object.entries(this.s.options)) {
      const a = el.appendChild(document.createElement("a"));
      a.textContent = name; a.title = words;
      if (/, \d+$/.test(name)) { a.addClass("is-which"); a.createSpan({ text: words }); }   // several say the same: where each stands tells them apart
      a.addEventListener("mousedown", (e) => e.preventDefault());
      a.addEventListener("click", (e) => { e.preventDefault(); e.stopPropagation(); pickStop(view, name); });
    }
    return el;
  }
  ignoreEvent() { return true; }
}

const field = StateField.define<Stood | null>({
  create: () => null,
  update(s, tr) {
    for (const e of tr.effects) if (e.is(setStop)) return e.value;
    if (!s || !tr.docChanged) return s;
    const from = tr.changes.mapPos(s.from, 1), to = tr.changes.mapPos(s.to, -1);
    return to > from && tr.state.sliceDoc(from, to) === s.said ? { ...s, from, to } : null;
  },
  provide: (f) => EditorView.decorations.compute([f], (state): DecorationSet => {
    const s = state.field(f);
    return s ? Decoration.set([Decoration.mark({ class: "domvec-stopped-at" }).range(s.from, s.to), Decoration.widget({ widget: new Picks(s), side: 1, block: true }).range(state.doc.lineAt(s.from).to)]) : Decoration.none;
  }),
});

/** The cell whose fence opens at `openLine` stopped there; null: it has not, or runs again. */
export function showStop(view: EditorView | undefined, openLine: number, stop: Stop | null | undefined): void {
  if (!view || view.state.field(field, false) === undefined) return;
  const cell = findFences(view.state.doc.toString()).find((f) => f.openLine === openLine), n = openLine + (stop?.line || 0) + 1;
  const line = stop && cell && n <= cell.closeLine && !(window as any).__domvecPlantNoStopPick ? view.state.doc.line(n) : null, at = line ? line.text.indexOf(stop!.said) : -1;
  const now = line && at >= 0 ? { ...stop!, from: line.from + at, to: line.from + at + stop!.said.length } : null;
  if (now || view.state.field(field)) view.dispatch({ effects: setStop.of(now) });
}

/** The name stands in the code, and the cell plays again. False: nothing stopped here. */
export function pickStop(view: EditorView, name?: string): boolean {
  const s = view.state.field(field, false), pick = s && (name ?? Object.keys(s.options)[0]);
  if (!s || !pick) return false;
  take(view, s.from, s.to, pick);
  return true;
}

/** Tab with the cursor on the line it stopped at. */
export function tabStop(view: EditorView): boolean {
  const s = view.state.field(field, false), doc = view.state.doc;
  return !!s && doc.lineAt(view.state.selection.main.head).number === doc.lineAt(s.from).number && pickStop(view);
}

export function stoppedExtension(taken: Take): Extension { take = taken; return field; }
