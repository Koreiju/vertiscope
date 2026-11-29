/**
 * Item 201: "clicking on the node compiles the markdown in sequence over the
 * node containment on the specialized ``` syntax and rendered cells".
 *
 * A note whose cells were pulled out holds a `[title](path)` line where each
 * cell was. Compiled, each such line whose target is a pulled-out CELL note
 * (`domvec: cell` frontmatter) is replaced by that cell's body -- its own
 * frontmatter and `# title` dropped -- in place, so the note reads in
 * sequence again. Recursive (a cell may itself hold pulled cells), with a
 * depth bound and a cycle guard. Any other link stays a link.
 *
 * Trie: reads the notes' text by path (the vault address); writes nothing.
 */

export interface CellSource {
  /** The text of the note at `path` when it is a pulled-out cell; else null. */
  cellText(path: string): string | null;
}

const LINK_LINE = /^\s*\[([^\]]*)\]\(([^)]+)\)\s*$/;

/** A cell note's body: frontmatter and its leading `# title` removed. */
export function cellBody(text: string): string {
  let t = text.replace(/\r\n/g, "\n");
  if (t.startsWith("---\n")) {
    const end = t.indexOf("\n---", 4);
    if (end >= 0) t = t.slice(t.indexOf("\n", end + 4) + 1);
  }
  const lines = t.split("\n");
  while (lines.length && !lines[0].trim()) lines.shift();
  if (lines.length && /^#\s/.test(lines[0])) lines.shift();
  while (lines.length && !lines[0].trim()) lines.shift();
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  return lines.join("\n");
}

export interface Compiled { text: string; inlined: number; }

export function compileNote(text: string, src: CellSource, depth = 0, seen: Set<string> = new Set()): Compiled {
  let inlined = 0;
  const out: string[] = [];
  for (const line of text.replace(/\r\n/g, "\n").split("\n")) {
    const m = LINK_LINE.exec(line);
    if (!m || depth > 8) { out.push(line); continue; }
    let path = m[2];
    try { path = decodeURI(path); } catch { /* keep as written */ }
    const body = seen.has(path) ? null : src.cellText(path);
    if (body === null) { out.push(line); continue; }
    const inner = compileNote(cellBody(body), src, depth + 1, new Set([...seen, path]));
    out.push(inner.text);
    inlined += 1 + inner.inlined;
  }
  return { text: out.join("\n"), inlined };
}
