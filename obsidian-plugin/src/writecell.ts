/**
 * A cell that ends in a comment is written by the small model, before the reader's eyes (PLUGIN_GOAL 324, 2 and 4).
 *
 * The sidecar's `/cell_write` types; where the helpers have a list, the list stands at the cursor (the same grey list the
 * reader gets) while JEV picks from it, and the pick is written in place. Then each snap is its own undo step, and stands
 * behind the cell as `was → now ↶`: a click puts that one back and leaves the others.
 *
 * In trie terms: the lists are the open page's own names, read by the note's kernel; it writes one cell of vault://note.
 */
import { Decoration, EditorView, WidgetType, type DecorationSet } from "@codemirror/view";
import { StateEffect, StateField, type Extension } from "@codemirror/state";
import { findFences } from "./fences";
import { showGhost } from "./ghost";

// Resolved at run time from the editor Obsidian ships; it has no types here.
const { isolateHistory } = (require as any)("@codemirror/commands");

export interface Change { snap: string; at: number; was: string; now: string; why: string }
export interface Step {
  cell: string; written?: string; changes?: Change[]; done?: boolean; error?: string;
  asks?: { start: number; end: number; said: string; what: string; options: Record<string, string> };
  choice?: { said: string; took: string | null };
}

/** The cell ends with a wish: a comment with nothing under it. */
export const isWish = (code: string): boolean => /^\s*#\s*\S/.test(code.trimEnd().split("\n").pop() || "");

interface Mended { from: number; to: number; was: string; now: string; why: string }
const setMended = StateEffect.define<Mended[]>();

class Snaps extends WidgetType {
  constructor(readonly of: Mended[]) { super(); }
  eq(o: Snaps) { return JSON.stringify(o.of) === JSON.stringify(this.of); }
  toDOM(view: EditorView) {
    const el = document.createElement("span");
    el.className = "domvec-snaps";
    const show = (s: string) => (s.length > 28 ? s.slice(0, 27) + "…" : s) || "·";
    for (const m of this.of) {
      const b = el.createEl("button", { text: `${show(m.was)} → ${show(m.now)} ↶`, attr: { type: "button", title: m.why + ". Click to put it back." } });
      b.addEventListener("mousedown", (e) => e.preventDefault());
      b.addEventListener("click", (e) => {
        e.preventDefault(); e.stopPropagation();
        const all = view.state.field(mended, false) || [], one = all.find((x) => x.from === m.from && x.now === m.now);
        if (!one || view.state.sliceDoc(one.from, one.to) !== one.now) return;
        view.dispatch({ changes: { from: one.from, to: one.to, insert: one.was }, annotations: isolateHistory.of("full"), effects: setMended.of(all.filter((x) => x !== one)), userEvent: "input.unsnap" });
      });
    }
    return el;
  }
  ignoreEvent() { return true; }
}

const mended = StateField.define<Mended[]>({
  create: () => [],
  update(have, tr) {
    let now = have;
    if (tr.docChanged && have.length) {   // one the reader has typed over, or undone, is no longer offered
      now = have.map((m) => ({ ...m, from: tr.changes.mapPos(m.from, 1), to: tr.changes.mapPos(m.to, -1) }))
        .filter((m) => m.from <= m.to && tr.state.sliceDoc(m.from, m.to) === m.now);
    }
    for (const e of tr.effects) if (e.is(setMended)) now = e.value.map((m) => ({ ...m, from: tr.changes.mapPos(m.from, 1), to: tr.changes.mapPos(m.to, -1) }));
    return now;
  },
  provide: (f) => EditorView.decorations.compute([f, "doc"], (state): DecorationSet => {
    const have = state.field(f);
    if (!have.length) return Decoration.none;
    let line = state.doc.lineAt(have[have.length - 1].to);
    while (line.number < state.doc.lines && !/^\s*```/.test(line.text)) line = state.doc.line(line.number + 1);
    return Decoration.set([Decoration.widget({ widget: new Snaps(have), side: 1 }).range(line.to)]);
  }),
});

export const writeCellExtension: Extension = mended;

export const writeStats = { asked: 0, written: 0, choices: 0, changed: 0, stopped: 0, last: null as any };
(window as any).__domvecWriteStats = writeStats;

/** The smallest change that makes `was` into `now`. */
function between(was: string, now: string) {
  let a = 0, z = 0;
  while (a < was.length && a < now.length && was[a] === now[a]) a++;
  while (z < was.length - a && z < now.length - a && was[was.length - 1 - z] === now[now.length - 1 - z]) z++;
  return { from: a, to: was.length - z, insert: now.slice(a, now.length - z) };
}

/** Put `changes` into the cell `body` that begins at `from`; what it holds then. Each snap stands alone in the undo history, last first, and in the list behind the cell. */
export function snapIn(view: EditorView, from: number, body: string, changes: Change[]): string {
  const list: Mended[] = [];
  for (const c of changes) {
    const at = from + c.at;
    for (const m of list) if (m.from >= at + c.was.length) { m.from += c.now.length - c.was.length; m.to += c.now.length - c.was.length; }
    view.dispatch({ changes: { from: at, to: at + c.was.length, insert: c.now }, annotations: isolateHistory.of("full"), userEvent: "input.snap" });
    list.push({ from: at, to: at + c.now.length, was: c.was, now: c.now, why: c.why });
    body = body.slice(0, c.at) + c.now + body.slice(c.at + c.was.length);
  }
  writeStats.changed += list.length;
  if (list.length) view.dispatch({ effects: setMended.of(list.sort((a, b) => a.from - b.from)) });
  return body;
}

const LOOK = 260;   // ms a list stands before the pick is written: shorter is a flicker
const wait = (ms: number) => new Promise((r) => window.setTimeout(r, ms));

/** Write on in the cell whose fence opens at `line`; what it holds then. It ends early when the reader edits the cell, whose words stay, or on `halt`: null. */
export async function writeCell(view: EditorView, line: number, steps: (above: string, cell: string, on: (s: Step) => Promise<void>, stop: AbortSignal) => Promise<void>, halt?: AbortSignal): Promise<string | null> {
  const text = view.state.doc.toString(), fence = findFences(text).find((f) => f.openLine === line);
  if (!fence) return null;
  writeStats.asked++;
  const t0 = performance.now(), stop = new AbortController(), log: any[] = [];
  halt?.addEventListener("abort", () => stop.abort());
  let cur = fence.body.replace(/\n$/, ""), from = view.state.doc.line(line + 2).from, first = true;
  const put = (next: string, more: any = {}) => {
    if (view.state.sliceDoc(from, from + cur.length) !== cur) {   // moved by an edit above, or edited itself
      const now = findFences(view.state.doc.toString()).find((f) => f.body.replace(/\n$/, "") === cur);
      if (!now) { stop.abort(); return false; }
      from = view.state.doc.line(now.openLine + 2).from;
    }
    const c = between(cur, next);
    if (c.from === c.to && !c.insert && !more.effects) return true;
    view.dispatch({ changes: { from: from + c.from, to: from + c.to, insert: c.insert }, userEvent: "input.write", ...(first ? { annotations: isolateHistory.of("before") } : {}), ...more });
    first = false; cur = next;
    return true;
  };
  const on = async (s: Step) => {
    if (stop.signal.aborted) return;
    if (s.error) throw new Error(s.error);
    if (!s.done) {
      if (!put(s.cell.replace(/\n+$/, "") || cur)) return;
      if (s.choice) { writeStats.choices++; log.push({ said: s.choice.said, took: s.choice.took }); }
      if (s.asks) {
        showGhost(view, from + Math.min(s.asks.start, cur.length), from + Math.min(s.asks.end, cur.length), s.asks.said, Object.keys(s.asks.options));
        await wait(LOOK);
      }
      return;
    }
    if (!put(s.written || s.cell)) return;
    cur = snapIn(view, from, cur, s.changes || []);
  };
  try { await steps(text.split("\n").slice(0, line).join("\n"), cur, on, stop.signal); } catch (e) { if (!stop.signal.aborted) throw e; }
  if (stop.signal.aborted) writeStats.stopped++; else writeStats.written++;
  writeStats.last = { ms: Math.round(performance.now() - t0), cell: cur, choices: log };
  return stop.signal.aborted ? null : cur;
}
