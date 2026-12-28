/**
 * Chunk fences read again when they are left, and cross-notebook reactivity (`G-426`, `G-451`, `G-453`; PLUGIN_GOAL 194,
 * 201 b/d/f). A Python cell is played by `playcell.ts` alone (324 d): played from here as well it ran twice, and a cell the cursor
 * only rested in ran because another cell's output was written.
 *
 * In trie terms:
 * - Each note is a `vault://<vault>/<note>` page whose fenced ` ```python ` and
 *   ` ```tool ` blocks are addressed cells (`#cell <k>`).
 * - A note read by `Vault.read` runs its readers' cells again when it changes.
 */
import type { App, TFile } from "obsidian";
import { cellSource, findFences, type Fence } from "./fences";
import type { RunRequest } from "./runbutton";

const PY = /^(python|py|python3)$/i;
const CHUNK = /^chunk$/i;

interface DirtyCell {
  file: TFile;
  openLine: number;
  code: string;
}

export class ChunkExit {
  stats = { chunk_exits: 0, last: "" };
  onChunkFenceExit: ((file: TFile, fence: Fence) => Promise<any>) | null = null;
  private dirty = new Map<string, DirtyCell>();

  onEdit(editor: any, file: TFile | null): void {
    if (!file || !editor) return;
    const at = editor.getCursor().line;
    const val = editor.getValue();
    const fence = findFences(val).find((f) => f.openLine <= at && at <= f.closeLine && CHUNK.test(f.lang));
    if (!fence) {
      // Edit occurred outside fences: if this file had any dirty fence, flush it now.
      void this.flushOutside(editor, file);
      return;
    }
    const key = file.path + "#" + fence.openLine;
    this.dirty.set(key, {
      file,
      openLine: fence.openLine,
      code: cellSource(fence.body),
    });
  }

  /** Called when the cursor moves or editor blurs: runs any dirty fence the cursor has left (`G-449`, `G-453`). */
  async flushOutside(editor: any, file: TFile | null, blurred = false): Promise<void> {
    if (!this.dirty.size) return;
    const curLine = (!blurred && editor && typeof editor.getCursor === "function") ? editor.getCursor().line : -1;
    const curText = editor && typeof editor.getValue === "function" ? editor.getValue() : "";
    const curFences = curText ? findFences(curText) : [];

    for (const [key, item] of [...this.dirty.entries()]) {
      if (file && item.file.path !== file.path) continue;
      const liveFence = curFences.find((x) => x.openLine === item.openLine && CHUNK.test(x.lang))
        || curFences.find((x) => cellSource(x.body) === item.code && CHUNK.test(x.lang));
      if (!blurred && liveFence && curLine >= liveFence.openLine && curLine <= liveFence.closeLine) {
        // Cursor is still inside this fence window: keep waiting!
        continue;
      }
      this.dirty.delete(key);
      if (!liveFence || !this.onChunkFenceExit) continue;
      this.stats.chunk_exits++;
      this.stats.last = key;
      await this.onChunkFenceExit(item.file, liveFence);
    }
  }
}

const READ = /Vault\.read\(\s*["']([^"'\n]+)["']/g;
const SKIP = /^(build|\.trash|domvec\/chunks|\.obsidian|docs)\//;

export class CrossRun {
  stats = { indexed: 0, edges: 0, reran: 0, last: "" };
  plantOff = false;
  delayMs = 900;
  /** target path -> reader paths (`Vault.read`). */
  readers = new Map<string, Set<string>>();
  private reads = new Map<string, Set<string>>();
  private timers = new Map<string, number>();
  private running = new Set<string>();

  constructor(
    private app: App,
    private run: (req: RunRequest) => Promise<any>,
  ) {}

  static targetOf(reader: string, ref: string): string {
    const p = ref.startsWith("/") ? ref.slice(1) : (reader.includes("/") ? reader.replace(/\/[^/]*$/, "/") : "") + ref;
    return p.endsWith(".md") ? p : p + ".md";
  }

  reindex(path: string, text: string): void {
    for (const t of this.reads.get(path) || []) this.readers.get(t)?.delete(path);
    const ts = new Set<string>();
    for (const m of text.matchAll(READ)) ts.add(CrossRun.targetOf(path, m[1]));
    if (ts.size) this.reads.set(path, ts); else this.reads.delete(path);
    for (const t of ts) { if (!this.readers.has(t)) this.readers.set(t, new Set()); this.readers.get(t)!.add(path); }
    this.stats.edges = [...this.readers.values()].reduce((n, s) => n + s.size, 0);
  }

  async build(): Promise<void> {
    for (const f of this.app.vault.getMarkdownFiles()) {
      if (SKIP.test(f.path)) continue;
      const t = await this.app.vault.cachedRead(f);
      if (t.includes("Vault.read(")) this.reindex(f.path, t);
      this.stats.indexed++;
    }
  }

  /** A note was written: re-index it, then re-run cells in notes that `Vault.read` it. */
  async onModify(file: TFile): Promise<void> {
    if (SKIP.test(file.path) || file.extension !== "md") return;
    this.reindex(file.path, await this.app.vault.cachedRead(file));
    if (this.plantOff || this.running.has(file.path)) return;
    for (const reader of this.readers.get(file.path) || []) {
      if (reader === file.path) continue;
      window.clearTimeout(this.timers.get(reader));
      this.timers.set(reader, window.setTimeout(() => void this.rerun(reader, file.path), this.delayMs));
    }
  }

  private async rerun(reader: string, target: string): Promise<void> {
    this.timers.delete(reader);
    const f = this.app.vault.getAbstractFileByPath(reader) as TFile | null;
    if (!f || this.running.has(reader)) return;
    const cells = findFences(await this.app.vault.read(f)).filter((c) => PY.test(c.lang)
      && [...c.body.matchAll(READ)].some((m) => CrossRun.targetOf(reader, m[1]) === target));
    this.running.add(reader);
    try {
      for (const c of cells) {
        this.stats.reran++;
        this.stats.last = reader + "#" + c.openLine + " <- " + target;
        await this.run({ lang: c.lang, code: cellSource(c.body), line: c.openLine, path: reader, refs: c.refs, quiet: true } as any);
      }
    } finally { window.setTimeout(() => this.running.delete(reader), 1500); }
  }
}

export const TOOL_READS: Record<string, RegExp> = {
  browser: /\bWebBrowser\s*\.\s*(url|title|chunks|controls)\b/,
  chat: /\bChat\s*\.\s*messages\b/,
  terminal: /\bTerminal\s*\.\s*last\b/,
  search: /\bSearch\s*\.\s*last\b/,
};

export class ToolRun {
  stats = { indexed: 0, readers: 0, views: 0, reran: 0, last: "" };
  plantOff = false;
  delayMs = 900;
  readers = new Map<string, Set<string>>();
  private timer = new Map<string, number>();
  private running = new Set<string>();
  constructor(private app: App, private run: (req: RunRequest) => Promise<any>, private isOpen: (path: string) => boolean = () => true) {}

  reindex(path: string, text: string): void {
    if (/^docs\//.test(path)) return;
    for (const [tool, re] of Object.entries(TOOL_READS)) {
      if (!this.readers.has(tool)) this.readers.set(tool, new Set());
      const reads = findFences(text).some((c) => PY.test(c.lang) && re.test(c.body));
      if (reads) this.readers.get(tool)!.add(path); else this.readers.get(tool)!.delete(path);
    }
    this.stats.readers = [...this.readers.values()].reduce((n, s) => n + s.size, 0);
  }

  async build(): Promise<void> {
    for (const f of this.app.vault.getMarkdownFiles()) {
      if (SKIP.test(f.path)) continue;
      const t = await this.app.vault.cachedRead(f);
      if (t.includes("WebBrowser") || t.includes("Chat.") || t.includes("Terminal.") || t.includes("Search.")) this.reindex(f.path, t);
      this.stats.indexed++;
    }
  }

  async onModify(file: TFile): Promise<void> {
    if (SKIP.test(file.path) || file.extension !== "md") return;
    this.reindex(file.path, await this.app.vault.cachedRead(file));
  }

  onView(tool: string, detail = ""): void {
    this.stats.views++;
    if (this.plantOff) return;
    window.clearTimeout(this.timer.get(tool));
    this.timer.set(tool, window.setTimeout(() => void this.rerunAll(tool, detail), this.delayMs));
  }

  private async rerunAll(tool: string, detail: string): Promise<void> {
    const re = TOOL_READS[tool];
    for (const reader of [...(this.readers.get(tool) || [])]) {
      const f = this.app.vault.getAbstractFileByPath(reader) as TFile | null;
      if (!f || this.running.has(reader) || !this.isOpen(reader)) continue;
      if (tool === "chat" && detail && reader !== detail) continue;
      this.running.add(reader);
      try {
        for (const c of findFences(await this.app.vault.read(f)).filter((c) => PY.test(c.lang) && re.test(c.body))) {
          await this.run({ lang: c.lang, code: cellSource(c.body), line: c.openLine, path: reader, refs: c.refs, quiet: true } as any);
          this.stats.reran++; this.stats.last = reader + "#" + c.openLine + " <- " + tool + " " + detail;
        }
      } finally { this.running.delete(reader); }
    }
  }
}
