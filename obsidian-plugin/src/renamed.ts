/**
 * A name renamed where a cell makes it (PLUGIN_GOAL 324 h: "names first, no model"): while the cursor is still on that line, the
 * new name stands small and grey over each later use of the old one. Tab puts it into the first of them, Tab again into the
 * next; Escape, or leaving the line, puts the rest away. Which uses are meant is the notebook's own rule, a name means what the
 * nearest cell above made (`dataflow.uses`). Planted `__domvecPlantNoRenamed`: nothing is offered.
 *
 * In trie terms: the uses are the addresses that read the one that was renamed.
 */
import { Decoration, EditorView, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import { StateEffect, StateField, type EditorState, type Extension } from "@codemirror/state";

const { isolateHistory } = (require as any)("@codemirror/commands");

interface Use { from: number; to: number }
/** `line`: where the line that makes the name begins. `uses`: null until they are known. */
interface Renamed { was: string; line: number; uses: Use[] | null }
const setRenamed = StateEffect.define<Renamed | null>();
const PAUSE = 350;   // ms after a key: a name half typed is not looked for

/** The name a line makes: `x = ...`, `def x(`, `class X`. shortcut: `a, b = ...` and `for x in` are not looked at, until they are missed. */
const MADE = /^(?:([A-Za-z_]\w*)(?=\s*=(?!=))|(?:def|class)\s+([A-Za-z_]\w*))/;
const madeAt = (state: EditorState, at: number): string => { const m = MADE.exec(state.doc.lineAt(Math.min(at, state.doc.length)).text); return m?.[1] || m?.[2] || ""; };

const field = StateField.define<Renamed | null>({
  create: () => null,
  update(r, tr) {
    for (const e of tr.effects) if (e.is(setRenamed)) return e.value;
    if (!r) return null;
    const line = tr.changes.mapPos(r.line, -1);
    if (tr.state.doc.lineAt(tr.state.selection.main.head).from !== line) return null;
    if (!tr.docChanged) return r;
    const uses = r.uses?.map((u) => ({ from: tr.changes.mapPos(u.from, 1), to: tr.changes.mapPos(u.to, -1) })).filter((u) => tr.state.sliceDoc(u.from, u.to) === r.was) ?? null;
    return { ...r, line, uses };
  },
  provide: (f) => EditorView.decorations.compute([f, "doc"], (state): DecorationSet => {
    const r = state.field(f), now = r?.uses?.length ? madeAt(state, r.line) : "";
    if (!r || !now || now === r.was) return Decoration.none;
    // drawn over the word from no room of its own: no line moves
    return Decoration.set(r.uses!.map((u) => Decoration.mark({ class: "domvec-renamed", attributes: { "data-to": now } }).range(u.from, u.to)));
  }),
});

export const renamedStats = { offered: 0, taken: 0 };
(window as any).__domvecRenamed = renamedStats;

/** Tab on the line that was renamed: the next use takes the new name. */
export function tabRenamed(view: EditorView): boolean {
  const r = view.state.field(field, false), now = r && madeAt(view.state, r.line), use = r?.uses?.[0];
  if (!r || !use || !now || now === r.was) return false;
  view.dispatch({ changes: { ...use, insert: now }, annotations: isolateHistory.of("full"), userEvent: "input.complete" });
  renamedStats.taken++;
  return true;
}

/** Escape: the rest stay as they are. */
export function dropRenamed(view: EditorView): boolean {
  if (!view.state.field(field, false)?.uses?.length) return false;
  view.dispatch({ effects: setRenamed.of(null) });
  return true;
}

/** `uses`: 0-based lines and columns where the note still reads `was`; `inCell`: whether a place stands in a Python cell. */
export function renamedExtension(uses: (text: string, line: number, was: string) => Promise<{ line: number; col: number }[]>, inCell: (state: EditorState, at: number) => boolean): Extension {
  const waiting = new WeakMap<EditorView, number>();
  return [field, EditorView.updateListener.of((u: ViewUpdate) => {
    if (!u.docChanged || (window as any).__domvecPlantNoRenamed) return;
    if (!u.transactions.some((t) => (t.isUserEvent("input") || t.isUserEvent("delete")) && !t.isUserEvent("input.complete"))) return;
    const view = u.view, head = u.state.selection.main.head, line = u.state.doc.lineAt(head).from, now = u.state.field(field);
    // the name as it was before the first key of this change of it
    const before = u.startState.doc.lineAt(u.startState.selection.main.head), was = now?.was || (u.startState.doc.lines === u.state.doc.lines && before.from === line ? madeAt(u.startState, before.from) : "");
    if (!was || !now && madeAt(u.state, line) === was || !inCell(u.state, head)) return;
    window.clearTimeout(waiting.get(view));
    if (!now) queueMicrotask(() => view.dispatch({ effects: setRenamed.of({ was, line, uses: null }) }));
    waiting.set(view, window.setTimeout(async () => {
      const r = view.state.field(field), doc = view.state.doc;
      if (!r || !madeAt(view.state, r.line) || madeAt(view.state, r.line) === r.was) return;
      const got = await uses(doc.toString(), doc.lineAt(r.line).number - 1, r.was).catch(() => []);
      if (view.state.doc !== doc || view.state.field(field) !== r) return;   // typed on meanwhile
      if (got.length) renamedStats.offered++;
      view.dispatch({ effects: setRenamed.of({ ...r, uses: got.map((x) => { const from = doc.line(x.line + 1).from + x.col; return { from, to: from + r.was.length }; }) }) });
    }, PAUSE));
  })];
}
