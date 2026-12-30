/**
 * After a cell runs, the cells BELOW it that read what it made run again, in order (`G-380`; PLUGIN_GOAL 167 f, 324 e: "only
 * below, never above"). In trie terms: a notebook is a `vault://<vault>/<note>` page whose fenced cells (`#cell <n>`) make and
 * read names; `POST /dataflow` says which read this one's. Another notebook's names are its own: `ego.open("Title").name`.
 */
import { TFile, type App } from "obsidian";
import { cellSource, findFences } from "./fences";
import type { RunRequest } from "./runbutton";

export interface DataflowHost {
  app: App;
  settings: { sidecar: string };
  onRunFence(req: RunRequest): Promise<any>;
}

export class DataflowRun {
  stats = { plans: 0, reran: 0, refused: 0, failed: 0, last: null as any };
  /** Planted (`G-380`): a run never re-runs its readers -- they stay stale. */
  plantNoRerun = false;
  private active = new Set<string>();

  constructor(
    private host: DataflowHost,
    private noteText: (path: string) => Promise<string>,
    private mark: (path: string, marks: { line: number; message: string }[]) => void = () => undefined,
  ) {}

  /** Called after a cell's run; returns a short status note or `""`. */
  async after(req: RunRequest, reply: any): Promise<string> {
    const note = req.path;
    if (!note || this.plantNoRerun || this.active.has(note)) return "";
    if (!reply || !reply.ok || !/^(python|py|python3)$/i.test(String(req.lang || "").toLowerCase())) return "";
    const markdown = await this.noteText(note);
    const base = this.host.settings.sidecar.replace(/\/+$/, "");
    let plan: any;
    try {
      const r = await fetch(base + "/dataflow", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Domvec-Client": "obsidian-plugin" },
        body: JSON.stringify({ markdown, line: req.line, note: (window as any).__domvecPlantNoWait ? "" : note }),
      });
      plan = await r.json();
    } catch {
      return "";
    }
    this.stats.plans++;
    if (plan.problems && plan.problems.length) {
      this.mark(note, plan.problems.flatMap((p: any) => (p.open_lines || []).map((line: number) => ({ line, message: p.message || p.kind }))));
      this.stats.refused++;
      this.stats.last = { note, problems: plan.problems };
      return "not re-run: " + plan.problems.map((p: any) => p.message || p.kind).join("; ");
    }
    this.mark(note, []);

    const todo: any[] = plan.rerun || [];
    if (!todo.length) {
      this.stats.last = { note, line: req.line, rerun: [] };
      return "";
    }
    const ran: number[] = [];
    this.active.add(note);
    try {
      for (const t of todo) {
        const code = cellSource(t.source);
        const now = findFences(await this.noteText(note)).filter((x) => x.lang.toLowerCase().startsWith("py") && cellSource(x.body) === code);
        const f = now.find((x) => x.openLine === t.open_line) || (now.length === 1 ? now[0] : null);
        if (!f) { this.stats.failed++; break; }
        const r = await this.host.onRunFence({ path: note, lang: "python", code, line: f.openLine, refs: f.refs, quiet: true } as any);
        if (!r || !r.ok) { this.stats.failed++; break; }
        ran.push(t.open_line);
        this.stats.reran++;
      }
    } finally {
      this.active.delete(note);
    }
    this.stats.last = { note, line: req.line, rerun: todo.map((t) => t.open_line), ran, ms: plan.ms };
    return `re-ran ${ran.length} reading ${(plan.defs || []).join(", ")}`;
  }
}

export async function noteTextOf(app: App, path: string, views: () => any[]): Promise<string> {
  const v = views().find((x) => x?.file?.path === path && x.editor);
  if (v) return v.editor.getValue();
  const f = app.vault.getAbstractFileByPath(path);
  return f instanceof TFile ? app.vault.cachedRead(f) : "";
}
