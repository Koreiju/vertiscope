/**
 * Grey text ahead of the cursor in a notebook cell (PLUGIN_GOAL 320, 12; 324 d, e: "always, as fast as it can"): how the line
 * goes on, by the small code model, and the likeliest name's siblings under it, as the reader drew them (`country.peru`, below
 * it `.romania`, `.botswana`). Tab takes the name, Tab again the rest of the line, a third Tab has the cell written on; the
 * up and down keys go through the siblings; Escape puts it away, typing on narrows it. No grey text in a comment, nor inside a line.
 * After a dot, `for`, `each`, `if`, `len` and `print` may be typed too: Tab puts them around the value (`rows.for` is
 * `for row in rows:`; 328), and the grey text says so before.
 * An empty cell shows the five names it may start from (324 g), the same the writer reads, gone at the first key.
 *
 * In trie terms: the names are the open page's own (its columns, headings, fields, links), read by the note's kernel
 * from the same list the model's hooks choose from (`cell_hooks.offers`, by way of `/code_intel` op `offers`).
 * Nothing is run, pressed or typed to find out.
 */
import { Decoration, EditorView, WidgetType, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import { Prec, StateEffect, StateField, type Range, type EditorState, type Extension } from "@codemirror/state";
import type { FenceCursorContext } from "./fencecode";

interface Offer { trigger: string; start: number; typed: string; hint: string; options: Record<string, string>; endings?: Record<string, [string, string]>; over?: number; many?: boolean }
/** `from`: where the name being typed begins; `at`: the cursor. No names: the hint alone is shown. `rest`: how the line goes on
 *  after the first name. `cell`: the line is done, and Tab would have the cell written on.
 *  `starts`: the cell is empty. `over`: the names that stand around the value, each with its code, and how far before `from` it begins. */
export interface Ghost { over?: { back: number; code: Record<string, string> }; from: number; at: number; typed: string; names: string[]; hint: string; dot: boolean; rest?: string; cell?: boolean; starts?: boolean }

/** What an empty cell may start from: the names of `ego_prompt.md`, which the writer reads, one call each. */
export const STARTS = [["search(\"words\")", "pages read, the web and your notes"], ["soup(\"https://…\")", "read a page"], ["web.browser(\"https://…\")", "open a browser"],
  ["ego.open(\"Title\")", "open a notebook"], ["model.load(\"chat\")", "ask a small model"], ["# in plain words", "have it written"]] as const;
const startsText = STARTS.map(([call, does]) => call.padEnd(26) + does).join("\n");

const setGhost = StateEffect.define<Ghost | null>();
const LATE = 250; // ms a list waits for the model to say which of it, and how the line goes on
const PAUSE = 90; // ms after a key: shorter asks for every letter of a word typed at speed

const fold = (s: string) => s.toLowerCase();
const narrowed = (names: string[], typed: string, over?: Ghost["over"]) => names.filter((n) => fold(n).startsWith(fold(typed)) && (n !== typed || !!over?.code[n]));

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
    if (g.starts) return tr.docChanged || head !== g.at ? null : g;
    if (!tr.docChanged) return tr.selection && head !== g.at ? null : g;
    // Typed on: the same offer, narrowed where it stands, so the grey text does not blink at every letter.
    let on = head > g.at;
    tr.changes.iterChanges((fA) => { if (fA !== g.at) on = false; });
    if (g.cell) return on && /^\s*#/.test(tr.state.doc.lineAt(head).text) ? { ...g, from: head, at: head } : null; // a wish still being said
    const typed = tr.state.sliceDoc(g.from, head), names = on ? narrowed(g.names, typed, g.over) : [], line = (g.names[0] || "") + (g.rest || "");
    if (names.length) return { ...g, at: head, typed, names, rest: names[0] === g.names[0] ? g.rest : "" };
    return on && line.length > typed.length && line.startsWith(typed) ? goesOn(head, line.slice(typed.length)) : null;
  },
  provide: (f) => EditorView.decorations.from(f, (g): DecorationSet => {
    if (!g) return Decoration.none;
    if (g.starts) return Decoration.set(Decoration.widget({ widget: new Grey(startsText, "domvec-ghost-more"), side: 1 }).range(g.at));
    const around = g.over?.code[g.names[0]], rest = (g.names[0] || "").slice(g.typed.length) + (around ? "  \u21e5 " + around.split("\n")[0] : ""), out: Range<Decoration>[] = [];
    if (rest || g.rest || g.cell) out.push(Decoration.widget({ widget: new Grey(g.cell ? "  \u21e5 write the cell" : clip(rest, 48) + clip(g.rest || "", 90), g.cell || g.rest !== undefined ? "domvec-ghost domvec-ghost-line" : "domvec-ghost"), side: 1 }).range(g.at));
    const more = g.names.slice(1, 5).map((n) => (g.dot ? "." : "") + clip(n, 28));
    if (g.hint) more.push("(" + g.hint + ")");
    if (more.length) out.push(Decoration.widget({ widget: new Grey(more.join("\n"), "domvec-ghost-more"), side: -1 }).range(g.from - (g.dot ? 1 : 0)));
    return Decoration.set(out, true);
  }),
});

/** A line that goes on with `line`: its first name, then the rest. */
function goesOn(at: number, line: string): Ghost {
  const name = line.match(/^\W*\w+/)?.[0] ?? line;
  return { from: at, at, typed: "", names: [name], hint: "", dot: false, rest: line.slice(name.length) };
}

export const ghostStats = { asked: 0, shown: 0, taken: 0, put_away: 0, last_ms: 0, near_ms: 0 };
(window as any).__domvecGhost = ghostStats;

/** The ghost at the cursor, or null. */
export const ghostAt = (state: EditorState): Ghost | null => state.field(field, false) ?? null;

/** Tab: the offered name stands in place of what was typed of it, and the rest of the line stays offered; then the rest; then the cell. */
export function takeGhost(view: EditorView, writeOn?: (view: EditorView) => void): boolean {
  const g = ghostAt(view.state);
  if (g?.cell && writeOn) { view.dispatch({ effects: setGhost.of(null) }); writeOn(view); return true; }
  if (!g?.names.length) return false;
  const around = g.over?.code[g.names[0]];
  if (around) {   // it stands around the value; a list's own row is where the typing goes on
    const from = g.from - g.over!.back, pad = /^\s*/.exec(view.state.doc.lineAt(from).text)![0], text = around.replace(/\n/g, "\n" + pad);
    view.dispatch({ changes: { from, to: g.at, insert: text }, selection: { anchor: from + (/^\[\w+/.exec(text)?.[0].length ?? text.length) }, effects: setGhost.of(null), userEvent: "input.complete" });
    ghostStats.taken++;
    return true;
  }
  const quoted = !g.dot && g.rest === undefined, name = !quoted ? g.names[0] : g.names[0].replace(/\\/g, "\\\\").replace(new RegExp(view.state.sliceDoc(g.from - 1, g.from), "g"), "\\$&");
  const at = g.from + name.length, after = view.state.doc.lineAt(g.at).to === g.at;
  const next: Ghost | null = g.rest ? { from: at, at, typed: "", names: [g.rest], hint: "", dot: false, rest: "" }
    : g.rest === "" && !g.dot && after ? { from: at, at, typed: "", names: [], hint: "", dot: false, cell: true } : null;
  view.dispatch({ changes: { from: g.from, to: g.at, insert: name }, selection: { anchor: at }, effects: setGhost.of(next), userEvent: "input.complete" });
  ghostStats.taken++;
  return true;
}

/** Up and down: another of the listed names stands first. */
export function turnGhost(view: EditorView, by: 1 | -1): boolean {
  const g = ghostAt(view.state);
  if (!g || g.names.length < 2) return false;
  view.dispatch({ effects: setGhost.of({ ...g, names: by > 0 ? [...g.names.slice(1), g.names[0]] : [g.names[g.names.length - 1], ...g.names.slice(0, -1)], rest: g.rest === undefined ? undefined : "" }) });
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

export function ghostExtension(ask: (view: EditorView, fc: FenceCursorContext) => Promise<Offer | null>, near: (view: EditorView, fc: FenceCursorContext) => Promise<string>, fenceAt: (s: EditorState, p?: number) => FenceCursorContext | null): Extension {
  const waiting = new WeakMap<EditorView, number>();
  const keys = Prec.highest(EditorView.domEventHandlers({   // ahead of every keymap: the note's own takes the arrows
    keydown: (e, view) => (e.key === "ArrowDown" || e.key === "ArrowUp") && !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey && turnGhost(view, e.key === "ArrowDown" ? 1 : -1),
  }));
  // An empty cell the cursor stands in, by a key or a click. The line is looked at first: a fence is searched for only on a blank one.
  const empty = (view: EditorView) => {
    const s = view.state, head = s.selection.main.head;
    if (!s.selection.main.empty || s.doc.lineAt(head).text.trim() || !view.hasFocus || (window as any).__domvecPlantNoNear) return false;
    const fc = fenceAt(s, head);
    return !!fc?.isPython && fc.closed && !fc.fence.body.trim();
  };
  return [field, keys, EditorView.updateListener.of((u: ViewUpdate) => {
    if ((u.selectionSet || u.docChanged || u.focusChanged) && !ghostAt(u.state) && empty(u.view)) {
      const view = u.view, at = u.state.selection.main.head;
      window.clearTimeout(waiting.get(view));
      waiting.set(view, window.setTimeout(() => {
        if (view.state.selection.main.head === at && !ghostAt(view.state) && empty(view)) view.dispatch({ effects: setGhost.of({ from: at, at, typed: "", names: [], hint: "", dot: false, starts: true }) });
      }, PAUSE));
      return;
    }
    // Only the reader's own typing asks: not a note that loads, a cell that writes its result, or a taken name.
    const typed = u.transactions.some((t) => t.docChanged && (t.isUserEvent("input") || t.isUserEvent("delete")) && !t.isUserEvent("input.complete"));
    if (!u.docChanged || !typed && !u.view.hasFocus || u.transactions.some((t) => t.isUserEvent("input.complete"))) return;
    const view = u.view;
    window.clearTimeout(waiting.get(view));
    if ((window as any).__domvecPlantNoGhost || ghostAt(view.state)) return; // narrowed where it stands
    waiting.set(view, window.setTimeout(async () => {
      const state = view.state, head = state.selection.main.head;
      const line = state.doc.lineAt(head), before = line.text.slice(0, head - line.from);
      if (!state.selection.main.empty) return;
      const fc = fenceAt(state, head);
      if (!fc?.isPython) return;
      const t0 = performance.now(), here = () => view.state.doc === state.doc && view.state.selection.main.head === head; // not typed on meanwhile
      if (/^\s*#\s*\S/.test(before)) {   // a wish: its words are the person's, the cell under it may be written
        if (line.to === head && /^\s*```/.test(state.doc.line(Math.min(state.doc.lines, line.number + 1)).text)) view.dispatch({ effects: setGhost.of({ from: head, at: head, typed: "", names: [], hint: "", dot: false, cell: true }) });
        return;
      }
      const listed = /\.\w*$|["'][^"']*$/.test(before), goes = line.to === head && !(window as any).__domvecPlantNoNear;
      ghostStats.asked++;
      const on = goes ? near(view, fc).then((s) => { ghostStats.near_ms = Math.round(performance.now() - t0); return s; }, () => "") : Promise.resolve("");
      const got = listed ? await ask(view, fc).catch(() => null) : null;
      ghostStats.last_ms = Math.round(performance.now() - t0);
      if (!here()) return;
      const ends = (window as any).__domvecPlantNoEndings ? [] : Object.keys(got?.endings || {}), own = Object.keys(got?.options || {});
      // around a list they come first; around anything else once their first letter is typed
      const over = ends.length ? { back: got!.over!, code: Object.fromEntries(ends.map((k) => [k, got!.endings![k][0]])) } : undefined;
      const names = got ? narrowed(got.many ? [...ends, ...own] : got.typed ? [...own, ...ends] : own, got.typed, over) : [], dot = got?.trigger === "after a dot";
      const show = (g: Ghost) => { ghostStats.shown++; view.dispatch({ effects: setGhost.of(g) }); };
      if (got && !dot) {   // in a string the page's own words stand alone
        if (names.length || !got.typed && got.hint) show({ from: head - got.typed.length, at: head, typed: got.typed, names, hint: got.hint, dot });
        return;
      }
      // One picture, not two: the list waits a moment for the model, and a model that comes later changes nothing that stands.
      const said = names.length ? await Promise.race([on, new Promise<null>((r) => window.setTimeout(() => r(null), LATE))]) : await on;
      if (!here()) return;
      if (!names.length) { if (said) show(goesOn(head, said)); return; }
      const word = got!.typed + (said?.match(/^\w*\(?/)?.[0] ?? ""), first = names.find((n) => n === word || n === word.replace(/\($/, ""));
      show({ from: head - got!.typed.length, at: head, typed: got!.typed, names: first ? [first, ...names.filter((n) => n !== first)] : names, hint: got!.hint, dot, over, rest: first && !over?.code[first] ? (got!.typed + said).slice(first.length) : "" });
    }, PAUSE));
  })];
}
