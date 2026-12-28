/**
 * A cell plays when its fence closes (PLUGIN_GOAL 324 d: "plays are automatic as soon as the fence closes").
 *
 * The cell a person typed in is closed when the cursor leaves it: past its closing fence, anywhere else in the note, or out of it. What
 * then happens is `play`'s: a wish is written, near-misses are snapped, the cell runs. Text that arrives by any other hand (the
 * writer, a snap, an undo, a run's output) closes nothing. Planted `__domvecPlantNoPlayOnClose`: it waits for a button;
 * `__domvecPlantPlayInside`: it plays while it is typed in.
 */
import { ViewPlugin, type EditorView, type ViewUpdate } from "@codemirror/view";
import type { Extension } from "@codemirror/state";
import { findFences, type Fence } from "./fences";

/** The closed Python cell whose code holds this 0-based line, or none. */
export function cellAt(text: string, line: number): Fence | null {
  const f = findFences(text).find((x) => line > x.openLine && line <= x.closeLine);
  if (!f || !/^py/.test(f.lang) || line === f.closeLine) return null;
  return /^\s*(`{3,}|~{3,})\s*$/.test(text.split("\n")[f.closeLine] || "") ? f : null;
}

/** Obsidian's lists for words of a note (tags on `#`, highlights on `==`) stay shut in a Python cell, where `#` begins a comment
 *  and they took the arrows and Enter (seen 2026-12-27). The core's list is wrapped where it hangs, and put back on unload. */
export function quietInCells(app: any): () => void {
  const undo: (() => void)[] = [];
  for (const s of app.workspace.editorSuggest?.suggests || []) {
    const was = s.onTrigger;
    if (typeof was !== "function" || s.sidecar || s.__domvecQuiet) continue;
    s.__domvecQuiet = true;
    s.onTrigger = function (at: any, editor: any, file: any) { return cellAt(editor.getValue(), at.line) ? null : was.call(this, at, editor, file); };
    undo.push(() => { delete s.onTrigger; delete s.__domvecQuiet; });
  }
  return () => undo.forEach((f) => f());
}

export const playStats = { closed: 0, last: null as any };
(window as any).__domvecPlayStats = playStats;

export function playOnClose(play: (view: EditorView, line: number) => void): Extension {
  return ViewPlugin.fromClass(class {
    typed = -1;   // where the opening fence line of the cell typed in begins
    update(u: ViewUpdate) {
      const out = u.focusChanged && !u.view.hasFocus;
      if (!u.docChanged && !u.selectionSet && !out) return;
      if (this.typed >= 0 && u.docChanged) this.typed = u.changes.mapPos(this.typed, 1);
      const state = u.state, at = state.doc.lineAt(state.selection.main.head).number - 1;
      const byHand = u.docChanged && u.transactions.some((t) => t.docChanged && ["input.type", "input.paste", "input.complete", "delete"].some((e) => t.isUserEvent(e)));
      if (!byHand && this.typed < 0) return;   // nearly every update ends here
      const text = state.doc.toString(), inside = cellAt(text, at);
      if (byHand && inside) {
        this.typed = state.doc.line(inside.openLine + 1).from;
        if ((window as any).__domvecPlantPlayInside) this.close(u.view, inside.openLine);
        return;
      }
      const line = this.typed < 0 ? -1 : state.doc.lineAt(Math.min(this.typed, state.doc.length)).number - 1;
      if (byHand && line < 0) {   // the closing fence itself was typed just now
        const f = findFences(text).find((x) => x.closeLine === at && x.closeLine > x.openLine + 1);
        const was = u.startState.doc.toString();
        if (!f || !/^py/.test(f.lang) || findFences(was).some((x) => x.openLine === f.openLine && x.closeLine === f.closeLine && x.body === f.body)) return;
        this.close(u.view, f.openLine);
        return;
      }
      if (line < 0 || (inside?.openLine === line && !out)) return;
      this.typed = -1;
      if (cellAt(text, line + 1)) this.close(u.view, line);
    }
    close(view: EditorView, line: number) {
      if ((window as any).__domvecPlantNoPlayOnClose) return;
      playStats.closed++; playStats.last = { line };
      window.setTimeout(() => play(view, line), 0);   // the editor is mid-update here
    }
  });
}
