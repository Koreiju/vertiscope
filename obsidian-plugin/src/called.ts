/**
 * What a cell calls besides a browser, standing directly below it while it is the active cell (PLUGIN_GOAL 324 f: "a neat way of
 * 'playing out' the interactions of interfaces"): another notebook, scrolled to what is read from it, and a model, with what it
 * was asked and what it said, as it says it; and the notebook a cell writes. `place.ts` keeps the room and says when; the line of code that calls it is what stays.
 *
 * In trie terms: the called notebook is a `vault://` address of its own, drawn here, read only; nothing is written by it.
 */
import { Component, MarkdownRenderer, TFile, type App } from "obsidian";

export interface Called { kind: "note" | "model"; said: string; wants: string[] }

/** The notebooks and models a cell uses: opened in it, or by a name a cell above (or itself) gave one. `wants`: what it reads of a notebook. */
export function calledIn(text: string, cell: { openLine: number; closeLine: number; body: string }): Called[] {
  const upTo = text.split("\n").slice(0, cell.closeLine).join("\n"), named = new Map<string, Called>(), out = new Map<string, Called>();
  const of = (call: string, said: string): Called => ({ kind: call === "ego.open" ? "note" : "model", said, wants: [] });
  const add = (c: Called, wants: string[]) => {
    const key = c.kind + ":" + c.said.toLowerCase(), have = out.get(key) || { ...c, wants: [] };
    have.wants = [...new Set([...have.wants, ...wants])];
    out.set(key, have);
  };
  for (const m of upTo.matchAll(/^[ \t]*(\w+)\s*=\s*(.*)$/gm)) {
    const call = /^(ego\.open|model\.load)\(\s*(["'])([^"'\n]+)\2\s*\)\s*(?:#.*)?$/.exec(m[2]);
    if (call) named.set(m[1], of(call[1], call[3])); else named.delete(m[1]);   // the name means something else from here on
  }
  const body = cell.body.replace(/#.*$/gm, "");
  for (const m of body.matchAll(/\b(ego\.open|model\.load)\(\s*(["'])([^"'\n]+)\2\s*\)(?:\.(\w+))?/g)) add(of(m[1], m[3]), m[4] ? [m[4]] : []);
  for (const m of body.matchAll(/\bego\.note\(\s*(["'])([^"'\n]+)\1/g)) add({ kind: "note", said: m[2], wants: [] }, []);
  const bare = body.replace(/(["'])(?:(?!\1)[^\n])*\1/g, '""');
  for (const [name, c] of named) {
    if (!new RegExp("(?<![.\\w])" + name + "\\b").test(bare)) continue;
    add(c, [...bare.matchAll(new RegExp("(?<![.\\w])" + name + "\\.(\\w+)", "g"))].map((m) => m[1]));
  }
  return [...out.values()];
}

/** A note as it is drawn here: its browsers and chats as a line, for a second live one would be another browser, another chat. */
export const quietNote = (md: string): string => md.replace(/^---\n[\s\S]*?\n---\n/, "").replace(/^<!-- \/?nb-output.*-->\n?/gm, "")
  .replace(/^```(browser|chat|agent)\b[^\n]*\n([\s\S]*?)^```[ \t]*$/gm, (_m, kind, body) => `*${kind} · ${String(body).split("\n")[0].slice(0, 100)}*`);

export interface CalledHost { app: App; fileOf: (title: string) => TFile | null; seen: (model: string) => Promise<{ card: string; seen: { asks: string; says: string }[] } | null> }

export class CalledBox {
  containerEl: HTMLElement;
  private body: HTMLElement;
  private drawn = "";
  private part = new Component();
  private file: TFile | null = null;
  private host: CalledHost;
  private what: Called;
  constructor(host: CalledHost, parent: HTMLElement, what: Called) {
    this.host = host; this.what = what;
    this.containerEl = parent.createDiv({ cls: "domvec-called is-placed is-" + what.kind });
    const head = this.containerEl.createDiv({ cls: "domvec-called-head", text: what.said });
    this.body = this.containerEl.createDiv({ cls: "domvec-called-body" });
    this.part.load();
    if (what.kind === "note") {
      this.file = host.fileOf(what.said);
      head.addEventListener("click", () => { if (this.file) void host.app.workspace.getLeaf("tab").openFile(this.file); });
      this.part.registerEvent(host.app.vault.on("modify", (f) => { if (f === this.file) void this.look(); }));
    }
    void this.look();
  }
  /** Draw it as it is now; `wants` moves the notebook to what is read from it. */
  async look(what?: Called): Promise<void> {
    if (what) this.what = what;
    if (this.what.kind === "model") {
      const got = await this.host.seen(this.what.said).catch(() => null), now = JSON.stringify(got);
      if (!got || now === this.drawn) return;
      this.drawn = now;
      this.containerEl.querySelector(".domvec-called-head")!.textContent = got.card;
      this.body.empty();
      for (const s of got.seen) {
        const row = this.body.createDiv({ cls: "domvec-called-row" });
        row.createSpan({ cls: "domvec-called-asks", text: s.asks, attr: { title: s.asks } });
        row.createSpan({ cls: "domvec-called-says", text: s.says, attr: { title: s.says } });
      }
      this.body.scrollTop = this.body.scrollHeight;
      return;
    }
    const f = (this.file ||= this.host.fileOf(this.what.said));
    if (!f) { this.body.setText("no notebook of that name yet"); return; }
    const md = quietNote(await this.host.app.vault.cachedRead(f));
    if (md !== this.drawn) {
      this.drawn = md;
      const next = createDiv({ cls: "markdown-rendered" });
      await MarkdownRenderer.render(this.host.app, md, next, f.path, this.part);
      this.body.replaceChildren(next);
    }
    const last = this.what.wants[this.what.wants.length - 1];
    const at = last && Array.from(this.body.querySelectorAll<HTMLElement>("pre")).reverse().find((p) => new RegExp("^\\s*(?:def\\s+|class\\s+)?" + last + "\\b\\s*(?:=[^=]|\\()", "m").test(p.textContent || ""));
    if (at) this.body.scrollTop = Math.max(0, at.offsetTop - this.body.offsetTop - 8);
  }
  unload(): void { this.part.unload(); this.containerEl.remove(); }
}
