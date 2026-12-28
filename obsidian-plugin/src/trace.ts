/**
 * What a person does in a notebook's browser, as code (PLUGIN_GOAL 324 d: "diffed into the same trace, with a record button, for
 * acts and all other 'things' ... they can erase irrelevant parts themselves, but also undo"). Each press, field and submit is one
 * line under the page's address in that browser's own ```browser fence, in the words a cell would use: `site.click("Go")`. It is the
 * note's text, so erasing a line is erasing text and the editor's undo brings it back. Only what the person does: a cell's acts are
 * its code already. The record button adds the pages opened and the words marked.
 *
 * The page's sensor reports an act by the name a reader sees; a password, a card field and what the browser filled in never leave it.
 *
 * In trie terms: an act names a control by its address's words, and the fence keeps those words, never the page's.
 */
import { browserFences, browserUnder } from "./outputs";

/** As the sensor says it: a press, a field typed in, a form sent, a page opened, words marked. */
export interface Act { kind: "click" | "fill" | "submit" | "go" | "read"; on: string; value?: string | number }

const q = (s: string) => JSON.stringify(s);

export function actLine(name: string, a: Act): string {
  const b = name || "browser";
  return a.kind === "fill" ? `${b}.fill(${q(a.on)}, ${q(String(a.value || ""))})` : a.kind === "submit" ? `${b}.submit()` : a.kind === "go" ? `${b}.go(${q(a.on)})`
    : a.kind === "read" ? `# ${a.on.replace(/\s+/g, " ")}` : `${b}.click(${q(a.on)}${a.value ? ", " + a.value : ""})`;
}

/** Where a browser fence's trace stands: [first line, the closing line). */
function span(lines: string[], fence: number): [number, number] {
  let end = fence + 1;
  while (end < lines.length && !/^`{3,}\s*$/.test(lines[end])) end++;
  const from = fence + 2 + (/^name:/.test(lines[fence + 2] || "") ? 1 : 0);
  return [Math.min(from, end), end];
}

/** The trace of that browser under the cell closing at `closeLine`, and the line of the note it begins at. */
export function traceOf(text: string, closeLine: number, name: string): { at: number; lines: string[] } {
  const lines = text.split("\n"), f = browserUnder(lines, closeLine, name);
  return f < 0 ? { at: -1, lines: [] } : { at: span(lines, f)[0], lines: lines.slice(...span(lines, f)) };
}

/** The change that puts one more act in: {line, remove, insert}. The same field typed in again takes the place of its last line; null
 *  where the browser has no fence yet. */
export function addAct(text: string, closeLine: number, name: string, a: Act): { line: number; remove: number; insert: string } | null {
  const lines = text.split("\n"), f = browserUnder(lines, closeLine, name);
  if (f < 0) return null;
  const [from, end] = span(lines, f), last = lines[end - 1], said = actLine(name, a);
  const again = end > from && (last === said && a.kind !== "click" || a.kind === "fill" && last.startsWith(actLine(name, { ...a, value: "" }).slice(0, -3)));
  return again ? { line: end - 1, remove: 1, insert: said } : { line: end, remove: 0, insert: said };
}

/** A run writes its output anew: what was done by hand in its browsers stays. */
export function keepTraces(block: string[], old: string[]): string[] {
  const had = new Map(browserFences(old).map((f) => [f.name, old.slice(...span(old, f.line))]));
  const out = block.slice();
  for (const f of browserFences(block).reverse()) {
    const [from, end] = span(out, f.line), was = had.get(f.name) || [];
    if (from === end && was.length) out.splice(from, 0, ...was);
  }
  return out;
}
