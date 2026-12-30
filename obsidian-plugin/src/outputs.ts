/**
 * A cell's output, stored in the note itself.
 *
 * Step 4 of `NOTEBOOK_PANEL_DESIGN` §6. §1 chose this shape over an `.ipynb`
 * sidecar and the reason is the whole architecture: output written into the `.md`
 * IS markdown the trie already holds, so `P-N5`/`P-N6` — notebooks chunked and
 * diff-updated like webpages — come free rather than needing a second ingest
 * path. A sidecar file would be two sources of truth for one document.
 *
 * The on-disk shape, immediately after the cell's closing fence:
 *
 *     ```python
 *     print(6 * 7)
 *     ```
 *     <!-- nb-output hash=<sha256> count=3 status=ok -->
 *     ````text
 *     42
 *     ````
 *     <!-- /nb-output -->
 *
 * **The markers are HTML comments, and that is load-bearing.** Verified in the
 * running app rather than assumed: Obsidian hides them in reading view while
 * rendering everything between them, so the note shows its output and not its
 * bookkeeping, and any other markdown renderer — GitHub, a PDF export — does the
 * same. That is what lets the output be ordinary note content and metadata at
 * once.
 *
 * **`hash` is the exact source, not a content-blind digest.** `CLAUDE.md` 5b:
 * `subtree_hash` folds in a normalised token multiset and answers "is this the
 * same content?"; `exact_hash` folds in the exact value and answers "does this
 * draw the same?". An output is a projection and prints values verbatim, so it
 * must key on the exact spelling — a cell whose string literal changed is a
 * different cell, and a content-blind hash would serve the old output for it.
 * `fences.cellSource` is that exact spelling, which is why both rendering paths
 * had to be made to agree on it in step 2.
 */

/** Opens a stored output. Attributes are `key=value`, space separated. */
const OPEN = /^\s*<!--\s*nb-output\s+([^>]*?)\s*-->\s*$/;
/** Closes it. */
const CLOSE = /^\s*<!--\s*\/nb-output\s*-->\s*$/;

export interface OutputBlock {
  /** 0-based line of the opening marker. */
  readonly openLine: number;
  /** 0-based line of the closing marker. */
  readonly closeLine: number;
  readonly attrs: Record<string, string>;
}

/** Parse `hash=abc count=2 status=ok` into a record. */
function parseAttrs(raw: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  for (const part of raw.split(/\s+/)) {
    if (!part) continue;
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    attrs[part.slice(0, eq)] = part.slice(eq + 1).replace(/^"|"$/g, "");
  }
  return attrs;
}

/**
 * The output block that belongs to a cell closing at `afterLine`, if any.
 *
 * Found POSITIONALLY — the next non-blank line after the cell's closing fence —
 * rather than by an id stored in both places. Two reasons: an output belongs
 * immediately after its cell, which is where a reader expects to see it, and an
 * id in the marker would have to survive the reader copying a cell, at which
 * point two cells would claim one output. Position cannot be duplicated.
 */
/**
 * A note's text made into `next` in its open editor, as one change of what differs, so the cursor and undo survive. The page
 * stays where the reader has it: Obsidian's own `replaceRange` pulls it back to the text cursor, wherever that was left, at
 * every result (seen in the first film of a whole notebook, 333). A cursor on the screen that the change would push away is
 * kept there; one above the change stays by itself, and asking for it would scroll the note to its top. Planted
 * `__domvecPlantPullBack`.
 */
export function putText(cm: any, next: string): void {
  const before: string = cm.state.doc.toString();
  if (next === before) return;
  let a = 0, b = 0;
  while (a < before.length && a < next.length && before[a] === next[a]) a++;
  while (b < before.length - a && b < next.length - a && before[before.length - 1 - b] === next[next.length - 1 - b]) b++;
  const head = cm.state.selection.main.head, at = head > a ? cm.coordsAtPos(head) : null, page = cm.scrollDOM.getBoundingClientRect();
  const seen = !!at && at.top > page.top + 5 && at.bottom < page.bottom - 5;    // whole: one half under the edge would be pulled in
  cm.dispatch({ changes: { from: a, to: before.length - b, insert: next.slice(a, next.length - b) }, scrollIntoView: seen || !!(globalThis as any).__domvecPlantPullBack });
}

export function outputAfter(lines: string[], afterLine: number): OutputBlock | null {
  let i = afterLine + 1;
  while (i < lines.length && lines[i].trim() === "") i++;
  if (i >= lines.length) return null;
  const open = OPEN.exec(lines[i]);
  if (!open) return null;
  for (let j = i + 1; j < lines.length; j++) {
    if (CLOSE.test(lines[j])) {
      return { openLine: i, closeLine: j, attrs: parseAttrs(open[1]) };
    }
  }
  // An opener with no closer is a truncated write or a hand-edit. Treated as
  // absent rather than as extending to the end of the note: claiming every line
  // below it would mean the next write deleted the rest of the document.
  return null;
}

/** The SHA-256 of a cell's exact source, as hex. */
export async function hashCell(source: string): Promise<string> {
  const bytes = new TextEncoder().encode(source);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * A fence long enough to hold `body` verbatim.
 *
 * CommonMark closes a fence with at least as many backticks as opened it, so a
 * body containing ``` needs a longer one. Without this, a cell that printed a
 * markdown snippet would end its own output block early and the rest of the
 * output would land in the note as live markdown.
 */
function fenceFor(body: string): string {
  let longest = 0;
  for (const run of body.match(/`+/g) || []) longest = Math.max(longest, run.length);
  return "`".repeat(Math.max(4, longest + 1));
}

export interface CellResult {
  ok?: boolean;
  stdout?: string;
  stderr?: string;
  value?: string | null;
  /** The value as markdown, when it is a piece of a page (312 c): shown as it reads, not as code. */
  markdown?: string | null;
  error?: string;
  count?: number;
}

/**
 * What a cell's result looks like in the note.
 *
 * Everything the cell produced, in the order a reader expects it: what it
 * printed, what it complained about, then what it evaluated to. An empty result
 * is still written, as `status=ok` with no body, because the ABSENCE of an
 * output block means "never run" and a reader needs to tell that from "ran, said
 * nothing".
 */
export function renderOutput(result: CellResult, hash: string, opened: Array<string | Opened> = []): string[] {
  const parts: string[] = [];
  const md = result.error ? "" : (result.markdown || "").trim();
  if (!md && result.stdout && result.stdout.trim()) parts.push(  // `markdown` holds what was printed too, in order (312 e)
    result.stdout.replace(/\n+$/, ""));
  if (result.stderr && result.stderr.trim()) parts.push(result.stderr.replace(/\n+$/, ""));
  if (result.error) parts.push(result.error.replace(/\n+$/, ""));
  else if (result.value && !md) parts.push(result.value);

  const status = result.error ? "error" : "ok";
  // `format`: `markdown` when the value is a piece of a page, so its links are
  // links in the note and the note's own soup finds them; `text` otherwise.
  //
  // `text` is also the right DEFAULT rather than a placeholder: stdout is
  // preformatted by nature. A cell printing aligned columns must not have them
  // reflowed, and markdown would do exactly that.
  const attrs = [`hash=${hash}`, `count=${result.count ?? 0}`,
                 `status=${status}`, `format=${md ? "markdown" : "text"}`];
  const head = `<!-- nb-output ${attrs.join(" ")} -->`;
  // 277: pages the cell opened are produced as an interactive fence, not a line of text --
  // the last one live (```browser, its url on line 1), any earlier ones as links above it.
  const live: string[] = [];
  const by = new Map<string, string[]>();   // each browser's pages: a named one keeps a fence of its own (312 e)
  for (const o of opened) {
    const { url, name = "" } = typeof o === "string" ? { url: o } as Opened : o;
    if (/^https?:/i.test(url)) by.set(name, [...(by.get(name) || []).filter((u) => u !== url), url]);
  }
  const earlier = Array.from(by.values()).flatMap((pages) => pages.slice(0, -1));
  if (earlier.length) live.push(earlier.map((u) => `[${u.replace(/^https?:\/\/(www\.)?/, "").slice(0, 60)}](${u})`).join(" · "));
  for (const [name, pages] of by) live.push(...browserBlock(pages[pages.length - 1], name));
  if (md) live.unshift("", ...md.split("\n"), "");
  if (!parts.length) return [head, ...live, "<!-- /nb-output -->"];

  const body = parts.join("\n");
  const fence = fenceFor(body);
  return [head, `${fence}text`, ...body.split("\n"), fence, ...live, "<!-- /nb-output -->"];
}

/**
 * Put `block` after the cell closing at `closeLine`, replacing any block there.
 *
 * Returns the whole new document. Whole-document rather than a ranged edit
 * because the caller hands this to `Vault.process`, which is read-modify-write
 * under one lock — the only way to avoid losing a keystroke the reader typed
 * while the cell was running.
 */
export function withOutput(text: string, closeLine: number,
                           block: string[]): string {
  const lines = text.split("\n");
  const existing = outputAfter(lines, closeLine);
  if (existing) {
    // A re-run keeps how the reader had it: expanded, or hidden (312 d).
    if (existing.attrs.view) block = [withView(block[0], existing.attrs.view as OutputView), ...block.slice(1)];
    lines.splice(existing.openLine, existing.closeLine - existing.openLine + 1,
                 ...block);
  } else {
    lines.splice(closeLine + 1, 0, ...block);
  }
  return lines.join("\n");
}

/**
 * Whether a stored output was produced by this source.
 *
 * `false` for a missing block too, which reads oddly until you ask what the
 * caller does with it: it marks an output as not-for-this-code, and an output
 * that does not exist is not for this code either.
 */
export function isStale(block: OutputBlock | null, hash: string): boolean {
  return !block || block.attrs.hash !== hash;
}

/** How an output is shown: in a scrollable window, at full length, or as one line (312 d). */
export type OutputView = "window" | "full" | "hidden";

/** An opening marker with its view set. `window` is the default and is not written. */
export function withView(marker: string, view: OutputView): string {
  const bare = marker.replace(/\s+view=\S+/, "");
  return view === "window" ? bare : bare.replace(/\s*-->\s*$/, ` view=${view} -->`);
}

/**
 * Every markdown output in a note: its marker's line and the lines its markdown takes
 * (0-based, inclusive), without what the cell printed (a fence above) and without the page
 * it opened (a ```browser fence below), which stay as they are.
 */
export function markdownOutputs(lines: string[]): Array<{ openLine: number; from: number; to: number; view: OutputView }> {
  const out: Array<{ openLine: number; from: number; to: number; view: OutputView }> = [];
  for (let i = 0; i < lines.length; i++) {
    const open = OPEN.exec(lines[i]);
    if (!open) continue;
    const attrs = parseAttrs(open[1]);
    let close = i + 1;
    while (close < lines.length && !CLOSE.test(lines[close])) close++;
    if (close >= lines.length) break;  // no closer: a truncated write, left alone (see outputAfter)
    if (attrs.format === "markdown") {
      let from = i + 1, to = close - 1;
      const printed = /^(`{4,})text$/.exec(lines[from] || "");
      if (printed) { do from++; while (from < close && lines[from] !== printed[1]); from++; }
      const live = lines.indexOf("```browser", from);
      if (live >= 0 && live < close) to = live - 1;
      if (to >= from && lines.slice(from, to + 1).some((l) => l.trim())) {
        out.push({ openLine: i, from, to, view: attrs.view === "full" || attrs.view === "hidden" ? attrs.view : "window" });
      }
    }
    i = close;
  }
  return out;
}

/** A page a cell opened, and the named browser it opened in ("" or none: the note's own). */
export interface Opened { url: string; name?: string }

/** A ```browser fence: its page, then the name of its browser when it has one. */
export function browserBlock(url: string, name = ""): string[] {
  return ["```browser", url, ...(name ? ["name: " + name] : []), "```"];
}

/** Every ```browser fence of a note, with its page and its browser's name. A body of `cid: ...` is a ```chunk fence with its
 *  first word changed (326): the page that chunk is on, `<url>#<cid>`, or no page yet when the cid stands alone. */
export function browserFences(lines: string[]): Array<{ line: number; url: string; name: string; cid: string }> {
  const out: Array<{ line: number; url: string; name: string; cid: string }> = [];
  for (let i = 0; i < lines.length; i++) {
    if (!/^`{3,}browser\s*$/.test(lines[i])) continue;
    const first = (lines[i + 1] || "").trim(), of = /^cid:\s*(?:(\S+:\/\/\S*)#)?([^\s#]+)$/i.exec(first);
    out.push({ line: i, url: of ? of[1] || "" : first, cid: of?.[2] || "", name: /^name:\s*(.+?)\s*$/.exec(lines[i + 2] || "")?.[1] || "" });
  }
  return out;
}

/** 326: the note with a second browser on `url` in a cell of its own, after the block closing at `closeLine` and its output:
 *  its name follows the first one's, and a later cell calls it by that name. */
export function withBranch(text: string, closeLine: number, name: string, url: string): { at: number; insert: string; name: string } {
  const lines = text.split("\n"), base = (name || "browser").replace(/\W+/g, "_").replace(/_\d+$/, "").replace(/^(?=\d)/, "_");
  let n = 2;
  while (new RegExp("\\b" + base + "_" + n + "\\b").test(text)) n++;
  const out = outputAfter(lines, closeLine), at = (out ? out.closeLine : closeLine) + 1;
  return { at, name: base + "_" + n, insert: ["", "```python", `${base}_${n} = web.browser(${JSON.stringify(url)})`, "```", ""].join("\n") };
}

/** 312 d: the browser that shows what the cell closing at `closeLine` does: the first of that name below
 *  it, before the next python cell. Its opening line, or -1. */
export function browserUnder(lines: string[], closeLine: number, name = ""): number {
  const next = lines.findIndex((l, i) => i > closeLine && /^`{3,}(py|python)\b/.test(l));
  return browserFences(lines).find((f) => f.name === name && f.line > closeLine && (next < 0 || f.line < next))?.line ?? -1;
}

/** Whether a note's line stands in a cell's output. */
export function inOutput(lines: string[], line: number): boolean {
  for (let i = Math.min(line, lines.length - 1); i >= 0; i--) if (/^<!-- \/?nb-output/.test(lines[i])) return !lines[i].startsWith("<!-- /");
  return false;
}

/** 324 f: the browsers a cell uses, by the names its code says, each with the last page it had there, else above ("" for none). */
export function browsersOf(lines: string[], cell: { openLine: number; closeLine: number; body: string }): Array<{ name: string; url: string }> {
  const all = browserFences(lines), names = new Set(all.map((f) => f.name));
  for (const m of lines.join("\n").matchAll(/^\s*(\w+)\s*=\s*web\.browser\(/gm)) names.add(m[1]);
  const uses = (n: string) => (n ? new RegExp("\\b" + n + "\\b") : names.has("browser") ? /\bworld\.web\(/ : /\bworld\.web\(|(?<![.\w])browser\b/).test(cell.body);
  return [...new Set([...names, ""])].filter(uses).map((name) => {
    const own = browserUnder(lines, cell.closeLine, name), above = all.filter((f) => f.name === name && f.line < cell.openLine).pop();
    return { name, url: all.find((f) => f.line === own)?.url || above?.url || "" };
  });
}

/** 312 d: the note with a browser under that cell on `url`, so a running cell's first page is seen as it
 *  opens. In the cell's own output (a new one, `status=running`, when it has none); the run's output
 *  replaces it. */
export function withBrowser(text: string, closeLine: number, url: string, name = ""): string {
  const lines = text.split("\n");
  if (browserUnder(lines, closeLine, name) >= 0) return text;
  const fence = browserBlock(url, name);
  let at = closeLine + 1;
  while (at < lines.length && !lines[at].trim()) at++;
  const end = /^<!-- nb-output /.test(lines[at] || "") ? lines.indexOf("<!-- /nb-output -->", at) : -1;
  if (end >= 0) lines.splice(end, 0, ...fence);
  else lines.splice(closeLine + 1, 0, "<!-- nb-output hash=running count=0 status=running format=text -->", ...fence, "<!-- /nb-output -->");
  return lines.join("\n");
}

/** 312 e: the note with the named browser's fence on the page it now shows. */
export function withBrowserPage(text: string, name: string, url: string): string {
  const lines = text.split("\n"), f = browserFences(lines).find((x) => x.name === name);
  if (f && url && !f.cid) lines[f.line + 1] = url;
  return lines.join("\n");
}
