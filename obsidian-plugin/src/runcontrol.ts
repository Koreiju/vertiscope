/**
 * PLUGIN_GOAL 276: one play / pause / stop control in two scopes -- the whole notebook
 * (global) and one cell (local). "Same button": both scopes are this one class.
 *
 * - play: a cell runs once. Only a cell that ends in what is LEFT (`browser.open(...)`, or
 *   the rest of a list, `todo[1:]`) runs again, until `[]` or until a run changes nothing (311 a:
 *   any list used to repeat 12 times, so a cell that showed its papers searched the web 24 times);
 *   the notebook plays every python cell top to bottom, each with that cycle.
 * - pause: the cell in flight finishes; nothing after it starts. play resumes from there.
 * - stop: the cell in flight is interrupted (its kernel keeps its variables) and the
 *   run forgets its place.
 *
 * In trie terms: reads `vault://note#cell n` addresses (the fences) and writes only the
 * readouts the ordinary run path writes.
 */
export type RunState = "idle" | "playing" | "paused";

export interface CellRef { line: number; code: string }

export interface RunHostLike {
  cells(note: string): Promise<CellRef[]>;
  run(note: string, cell: CellRef): Promise<any>;
  interrupt(note: string): Promise<boolean>;
}

/** The cell ends in what is left to do, and its readout is a non-empty list. */
export function unfinished(reply: any, code: string): boolean {
  if (!reply || reply.ok === false) return false;
  const last = code.trim().split("\n").pop() || "";
  if (!/^browser\.open\(|^\w+\[\d+:\]\s*(#.*)?$/.test(last)) return false;
  const v = String(reply.value ?? "").trim();
  return v.startsWith("[") && v.endsWith("]") && v !== "[]";
}

/** A run's pop-up: one short line. The result itself is under the cell (312 b). */
export function runLine(ok: boolean, shown: string, notes: string[] = []): string {
  const cut = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1).trimEnd() + "…" : s);
  const said = ok && (shown.includes("\n") || shown.length > 40) ? "done" : cut(shown.replace(/\s+/g, " "), 80);
  return said + (notes.length ? ` (${cut(notes.join("; ").replace(/\s+/g, " "), 60)})` : "");
}

export class RunControl {
  state: RunState = "idle";
  /** Index of the next cell to run in a notebook play (resume point after pause). */
  next = 0;
  stats = { plays: 0, cells: 0, cycles: 0, paused: 0, stopped: 0 };
  private stopFlag = false;
  private pauseFlag = false;
  onChange: (s: RunState) => void = () => {};

  private host: RunHostLike;
  readonly note: string;
  readonly line: number | null;
  private maxCycles: number;
  constructor(host: RunHostLike, note: string, line: number | null = null, maxCycles = 12) {
    this.host = host; this.note = note; this.line = line; this.maxCycles = maxCycles;
  }

  private set(s: RunState) { this.state = s; this.onChange(s); }

  async play(): Promise<void> {
    if (this.state === "playing") return;
    this.stopFlag = this.pauseFlag = false;
    this.set("playing"); this.stats.plays++;
    let failed = false;   // a traceback stops the notebook at its cell, where the next play goes on (324 d)
    try {
      const all = await this.host.cells(this.note);
      const todo = this.line === null ? all : all.filter((c) => c.line === this.line);
      if (this.line !== null) this.next = 0;
      while (this.next < todo.length) {
        // Re-read each time: an earlier cell's readout shifts the later fences' lines.
        const fresh = this.line === null ? (await this.host.cells(this.note))[this.next]
          : (await this.host.cells(this.note)).find((c) => c.code === todo[0].code);
        if (!fresh) break;
        for (let i = 0, was = ""; i < this.maxCycles; i++) {
          const r = await this.host.run(this.note, fresh);
          this.stats.cells++;
          failed = !!r && r.ok === false;
          if (this.stopFlag || !unfinished(r, fresh.code) || r.value === was) break;
          was = r.value;
          this.stats.cycles++;
          if (this.pauseFlag) break;
        }
        if (this.stopFlag) { this.next = 0; this.stats.stopped++; break; }
        if (failed) { this.stats.stopped++; break; }
        this.next++;
        if (this.pauseFlag) { this.stats.paused++; this.set("paused"); return; }
      }
      if (!this.stopFlag && !failed) this.next = 0;
    } finally {
      if ((this.state as RunState) === "playing") this.set("idle");
    }
  }

  pause(): void { if (this.state === "playing") this.pauseFlag = true; }

  async stop(): Promise<void> {
    if (this.state === "idle") return;
    this.stopFlag = true;
    if (this.state === "paused") { this.next = 0; this.stats.stopped++; this.set("idle"); return; }
    await this.host.interrupt(this.note);
  }
}
