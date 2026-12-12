/**
 * PLUGIN_GOAL 276: one play / pause / stop control in two scopes -- the whole notebook
 * (global) and one cell (local). "Same button": both scopes are this one class.
 *
 * - play: a cell runs, and while its readout is an unfinished list (a step that returns
 *   what is still waiting, e.g. `browser.open`) it runs again, until it returns `[]`;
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

/** A readout that says the step has more to do: a non-empty list printed as `[...]`. */
export function unfinished(reply: any): boolean {
  if (!reply || reply.ok === false) return false;
  const v = String(reply.value ?? "").trim();
  return v.startsWith("[") && v.endsWith("]") && v !== "[]";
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
    try {
      const all = await this.host.cells(this.note);
      const todo = this.line === null ? all : all.filter((c) => c.line === this.line);
      if (this.line !== null) this.next = 0;
      while (this.next < todo.length) {
        // Re-read each time: an earlier cell's readout shifts the later fences' lines.
        const fresh = this.line === null ? (await this.host.cells(this.note))[this.next]
          : (await this.host.cells(this.note)).find((c) => c.code === todo[0].code);
        if (!fresh) break;
        for (let i = 0; i < this.maxCycles; i++) {
          const r = await this.host.run(this.note, fresh);
          this.stats.cells++;
          if (this.stopFlag || !unfinished(r)) break;
          this.stats.cycles++;
          if (this.pauseFlag) break;
        }
        if (this.stopFlag) { this.next = 0; this.stats.stopped++; break; }
        this.next++;
        if (this.pauseFlag) { this.stats.paused++; this.set("paused"); return; }
      }
      if (!this.stopFlag) this.next = 0;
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
