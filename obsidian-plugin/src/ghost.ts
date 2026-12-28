/**
 * Grey text ahead of the cursor in a notebook cell (PLUGIN_GOAL 320, 12): the rest of the likeliest name, and its
 * siblings under it, as the reader drew them (`country.peru`, below it `.romania`, `.botswana`). Tab takes it, Escape
 * puts it away, typing on narrows it.
 *
 * In trie terms: the names are the open page's own (its columns, headings, fields, links), read by the note's kernel
 * from the same list the model's hooks choose from (`cell_hooks.offers`, by way of `/code_intel` op `offers`).
 * Nothing is run, pressed or typed to find out.
 */
import { Decoration, EditorView, WidgetType, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import { StateEffect, StateField, type Range, type EditorState, type Extension } from "@codemirror/state";
import type { FenceCursorContext } from "./fencecode";

interface Offer { trigger: string; start: number; typed: string; hint: string; options: Record<string, string> }
/** `from`: where the name being typed begins; `at`: the cursor. No names: the hint alone is shown. */
export interface Ghost { from: number; at: number; typed: string; names: string[]; hint: string; dot: boolean }

const setGhost = StateEffect.define<Ghost | null>();
const PAUSE = 90; // ms after a key: shorter asks for every letter of a word typed at speed

const fold = (s: string) => s.toLowerCase();
const narrowed = (names: string[], typed: string) => names.filter((n) => fold(n).startsWith(fold(typed)) && n !== typed);

class Grey extends WidgetType {
  constructor(readonly text: string, readonly cls: string) { super(); }
  eq(o: Grey) { return o.text === this.text && o.cls === this.cls; }
  toDOM() {
    const el = document.createElement("span");
    el.className = this.cls;
    el.setAttribute("aria-hidden", "true");
    // The siblings hang from a point without width, over the lines below, so that they never push, wrap or move a line.
    (this.cls === "domvec-ghost-more" ? el.createSpan() : el).textContent = this.text;
    return el;
  }
  ignoreEvent() { return true; }
}

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + "…" : s);

const field = StateField.define<Ghost | null>({
  create: () => null,
  update(g, tr) {
    for (const e of tr.effects) if (e.is(setGhost)) return e.value;
    if (!g) return null;
    const head = tr.state.selection.main.head;
    if (!tr.docChanged) return tr.selection && head !== g.at ? null : g;
    // Typed on: the same offer, narrowed where it stands, so the grey text does not blink at every letter.
    let on = head > g.at;
    tr.changes.iterChanges((fA) => { if (fA !== g.at) on = false; });
    const typed = tr.state.sliceDoc(g.from, head), names = on ? narrowed(g.names, typed) : [];
    return names.length ? { ...g, at: head, typed, names } : null;
  },
  provide: (f) => EditorView.decorations.from(f, (g): DecorationSet => {
    if (!g) return Decoration.none;
    const rest = (g.names[0] || "").slice(g.typed.length), out: Range<Decoration>[] = [];
    if (rest) out.push(Decoration.widget({ widget: new Grey(clip(rest, 48), "domvec-ghost"), side: 1 }).range(g.at));
    const more = g.names.slice(1, 5).map((n) => (g.dot ? "." : "") + clip(n, 28));
    if (g.hint) more.push("(" + g.hint + ")");
    if (more.length) out.push(Decoration.widget({ widget: new Grey(more.join("\n"), "domvec-ghost-more"), side: -1 }).range(g.from - (g.dot ? 1 : 0)));
    return Decoration.set(out, true);
  }),
});

export const ghostStats = { asked: 0, shown: 0, taken: 0, put_away: 0, last_ms: 0 };
(window as any).__domvecGhost = ghostStats;

/** The ghost at the cursor, or null. */
export const ghostAt = (state: EditorState): Ghost | null => state.field(field, false) ?? null;

/** Tab: the offered name stands in place of what was typed of it. */
export function takeGhost(view: EditorView): boolean {
  const g = ghostAt(view.state);
  if (!g?.names.length) return false;
  const name = g.dot ? g.names[0] : g.names[0].replace(/\\/g, "\\\\").replace(new RegExp(view.state.sliceDoc(g.from - 1, g.from), "g"), "\\$&");
  view.dispatch({ changes: { from: g.from, to: g.at, insert: name }, selection: { anchor: g.from + name.length }, effects: setGhost.of(null), userEvent: "input.complete" });
  ghostStats.taken++;
  return true;
}

/** The list a choice is made from while the model writes: its own word stands, the others under it. */
export function showGhost(view: EditorView, from: number, at: number, typed: string, names: string[]): void {
  view.dispatch({ effects: setGhost.of({ from, at, typed, names: [typed, ...names.filter((n) => n !== typed)], hint: "", dot: false }) });
}

/** Escape: gone until something else is typed. */
export function dropGhost(view: EditorView): boolean {
  if (!ghostAt(view.state)) return false;
  view.dispatch({ effects: setGhost.of(null) });
  ghostStats.put_away++;
  return true;
}

export function ghostExtension(ask: (view: EditorView, fc: FenceCursorContext) => Promise<Offer | null>, fenceAt: (s: EditorState, p?: number) => FenceCursorContext | null): Extension {
  const waiting = new WeakMap<EditorView, number>();
  return [field, EditorView.updateListener.of((u: ViewUpdate) => {
    // Only the reader's own typing asks: not a note that loads, a cell that writes its result, or a taken name.
    const typed = u.transactions.some((t) => t.docChanged && (t.isUserEvent("input") || t.isUserEvent("delete")) && !t.isUserEvent("input.complete"));
    if (!u.docChanged || !typed && !u.view.hasFocus || u.transactions.some((t) => t.isUserEvent("input.complete"))) return;
    const view = u.view;
    window.clearTimeout(waiting.get(view));
    if ((window as any).__domvecPlantNoGhost || ghostAt(view.state)) return; // narrowed where it stands
    waiting.set(view, window.setTimeout(async () => {
      const state = view.state, head = state.selection.main.head;
      const before = state.doc.lineAt(head).text.slice(0, head - state.doc.lineAt(head).from);
      if (!state.selection.main.empty || !/\.\w*$|["'][^"']*$/.test(before)) return;
      const fc = fenceAt(state, head);
      if (!fc?.isPython) return;
      const t0 = performance.now();
      ghostStats.asked++;
      const got = await ask(view, fc).catch(() => null);
      ghostStats.last_ms = Math.round(performance.now() - t0);
      if (!got || view.state.doc !== state.doc || view.state.selection.main.head !== head) return; // typed on meanwhile
      const names = narrowed(Object.keys(got.options), got.typed);
      if (!names.length && (got.typed || !got.hint)) return;
      ghostStats.shown++;
      view.dispatch({ effects: setGhost.of({ from: head - got.typed.length, at: head, typed: got.typed, names, hint: got.hint, dot: got.trigger === "after a dot" }) });
    }, PAUSE));
  })];
}
