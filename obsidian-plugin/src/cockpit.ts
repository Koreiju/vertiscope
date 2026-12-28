/**
 * The ego card: `domvec/ego.md`, a plain reference notebook (PLUGIN_GOAL 207 c:
 * "We represent the ego then as a notebook example"), docked on the 2D plane
 * over the 3D graph (items 50, 52-53) as ONE card (item 54).
 *
 * The slate dialect it was built on -- fields bound both ways to the agent and
 * the search, `{ref}` reveals, folds, graph form, sliders -- is DELETED
 * (182-186, 193-194, 213, 2026-12-06 "delete ... the slate dialect"). A note
 * that still carries the old fields is rewritten to the notebook once.
 */
import { decorateCard } from "./slots";
import { edgeResizable } from "./edgeresize";
import { App, MarkdownView, TFile } from "obsidian";
import { fitToContent, makeDraggable, type PlaceStats } from "./planecard";

const SIZE_KEY = "domvec-plane-card:ego:size";
export const COCKPIT_PATH = "domvec/ego.md";
/** Remembered: the ego card lives on the plane (items 52-53). */
const DOCKED_KEY = "domvec-cockpit-on-plane";

/** Default ego system prompt (`G-452`): how a model writes cells. Fences are the
 *  tooling (252): a routine is code in an ordinary fence over the plugin's API. */
// 279: one prompt, shared with the sidecar (bundled as text).
import EGO_PROMPT from "../../domvec/ego_prompt.md";
export const DEFAULT_EGO_SYSTEM_PROMPT = String(EGO_PROMPT).trim();

const BT3 = "`".repeat(3);

/** `domvec/ego.md` as a plain reference notebook (`G-458`; PLUGIN_GOAL 207 c). */
export const EGO_NOTEBOOK_TEXT = [
  "# ego",
  "",
  "What every cell and every model in this vault starts from. Six names are ready: `search` (everywhere at once), `world` (the web), `ego` (your notes), `web` (browsers), `soup` (pages) and `model`. Say in a comment what a cell should do and leave the cell: it is written and run. Grey text ahead of the cursor is taken with Tab. Ask in a chat cell to have the steps written and run.",
  "",
  `${BT3}python`,
  "ego.pages()",
  BT3,
  "",
  "## System prompt",
  "",
  DEFAULT_EGO_SYSTEM_PROMPT,
  "",
].join("\n");

const WORKED = "## Cells that worked", KEPT = 40;
const WORKED_SAYS = "Cells the chat wrote that ran and were left as they were. New cells are written from the ones nearest to what is asked. Delete one and it is forgotten.";

/** The `## System prompt` section of `domvec/ego.md`, else the default (`G-452`). */
export function extractEgoSystemPrompt(text: string): string {
  const lines = String(text || "").split(/\r?\n/);
  const idx = lines.findIndex((l) => /^##\s+System prompt\s*$/i.test(l.trim()));
  if (idx < 0) return DEFAULT_EGO_SYSTEM_PROMPT;
  const buf: string[] = [];
  let inFence = false;
  for (let i = idx + 1; i < lines.length; i++) {
    const tr = lines[i].trim();
    if (/^(`{3,}|~{3,})/.test(tr)) inFence = !inFence;
    if (!inFence && /^##\s+/.test(tr)) break;
    buf.push(lines[i]);
  }
  return buf.join("\n").trim() || DEFAULT_EGO_SYSTEM_PROMPT;
}

/** A note still in the deleted slate form (frontmatter `domvec: slate`). */
export function isSlate(app: App, file: TFile | null): boolean {
  if (!file) return false;
  const fm = app.metadataCache.getFileCache(file)?.frontmatter;
  return !!fm && String(fm.domvec || "") === "slate";
}

export interface CockpitHost {
  /** The 3D graph view, if open. */
  graph(): any;
  webSearch(q: string): boolean;
  ref(name: string): Promise<any>;
}

export class Cockpit {
  stats = { opened: 0 };
  desk: (() => any) | null = null;
  constructor(private app: App, private host: CockpitHost) {}

  file(): TFile | null {
    const f = this.app.vault.getAbstractFileByPath(COCKPIT_PATH);
    return f instanceof TFile ? f : null;
  }

  private egoSysCache = DEFAULT_EGO_SYSTEM_PROMPT;
  egoSystemPrompt(): string {
    if ((window as any).__domvecPlantNoEgoSystemPrompt) return "";
    const v = this.view();
    if (v?.editor) return (this.egoSysCache = extractEgoSystemPrompt(v.editor.getValue()));
    const f = this.file();
    if (f) void this.app.vault.cachedRead(f).then((t) => { this.egoSysCache = extractEgoSystemPrompt(t); }).catch(() => undefined);
    return this.egoSysCache || DEFAULT_EGO_SYSTEM_PROMPT;
  }

  /** 324 g: a chat's cell that ran clean and was left as it was is kept, by itself; later cells are written from the nearest
   *  (`cell_writer.worked`). Planted `__domvecPlantKeepNone`. */
  async keep(note: string, cell: string): Promise<void> {
    const f = this.file(), stands = "```python\n" + cell.trim() + "\n```";
    if (!f || (window as any).__domvecPlantKeepNone || note.startsWith("domvec-checks/") && !(window as any).__domvecCheckKeeps) return;   // a check's cells teach nothing
    await this.app.vault.process(f, (t) => {
      const [before, after] = t.split("\n" + WORKED + "\n");
      if (t.includes(stands)) return t;
      const kept = after === undefined ? [] : after.match(/^```python\n[\s\S]*?\n```$/gm) || [];
      if (after !== undefined && kept.length < KEPT) return t.trimEnd() + "\n\n" + stands + "\n";
      if (after === undefined) return t.trimEnd() + "\n\n" + WORKED + "\n\n" + WORKED_SAYS + "\n\n" + stands + "\n";
      return before + "\n" + WORKED + "\n" + after.replace(kept[0] + "\n\n", "").trimEnd() + "\n\n" + stands + "\n";   // full: the oldest goes
    });
  }

  /** A note still carrying the deleted cockpit fields (slate frontmatter, or `view` + `throttle`). */
  static isLegacyViewCockpit(text: string): boolean {
    if (/^---\r?\ndomvec:\s*slate/m.test(text || "")) return true;
    return /^\s*view\s*(=|\t)/m.test(text || "") && /^\s*throttle\s*(=|\t)/m.test(text || "");
  }

  /** Legacy text to the notebook, keeping its system prompt and its `## <Type> cells` sections. */
  static toNotebookExample(text: string): string {
    const sys = extractEgoSystemPrompt(text || "");
    const tail: string[] = [];
    const lines = String(text || "").replace(/\r\n/g, "\n").split("\n");
    for (let i = 0; i < lines.length;) {
      if (/^##\s+(?!System prompt\b).+/i.test(lines[i].trim())) {
        const start = i++;
        while (i < lines.length && !/^##\s+/.test(lines[i].trim())) i++;
        tail.push(lines.slice(start, i).join("\n").trim());
      } else i++;
    }
    const base = EGO_NOTEBOOK_TEXT.replace(DEFAULT_EGO_SYSTEM_PROMPT, sys).trimEnd();
    return tail.length ? `${base}\n\n${tail.join("\n\n")}\n` : `${base}\n`;
  }

  /** Open the ego note, creating it on first use, on the plane when a graph is open. */
  async open(): Promise<MarkdownView | null> {
    let f = this.file();
    if (!f) {
      if (!this.app.vault.getAbstractFileByPath("domvec")) await this.app.vault.createFolder("domvec").catch(() => undefined);
      f = await this.app.vault.create(COCKPIT_PATH, EGO_NOTEBOOK_TEXT);
    }
    let text = await this.app.vault.read(f);
    if (Cockpit.isLegacyViewCockpit(text)) { text = Cockpit.toNotebookExample(text); await this.app.vault.modify(f, text); }
    else if (!/^##\s+System prompt\s*$/m.test(text) && !(window as any).__domvecPlantNoEgoSystemPrompt) {
      text = text.replace(/\s*$/, "") + `\n\n## System prompt\n\n${DEFAULT_EGO_SYSTEM_PROMPT}\n`;
      await this.app.vault.modify(f, text);
    }
    this.egoSysCache = extractEgoSystemPrompt(text);
    void this.desk?.()?.pruneEgoLinks?.();
    const onPlane = await this.dock();
    this.stats.opened++;
    if (onPlane) return onPlane;
    let leaf = this.leaf();
    if (!leaf) {
      leaf = this.app.workspace.getRightLeaf(false) || this.app.workspace.getLeaf("split");
      await leaf.openFile(f, { state: { mode: "source", source: false } } as any);
    }
    this.app.workspace.revealLeaf(leaf);
    return leaf.view instanceof MarkdownView ? leaf.view : null;
  }

  /** The ego card ON the 2D plane (52-53): one card, its own leaf, draggable, resizable. */
  planeLeaf: any = null;
  card: HTMLElement | null = null;
  plantSidebar = false;
  dockStats = { docked: 0, undocked_sidebar: 0 };
  placeStats: PlaceStats = { drags: 0, clamped: 0 };
  egoFoldStats = { folded: 0 };
  private undrag: (() => void) | null = null;

  async dock(): Promise<MarkdownView | null> {
    if (this.plantSidebar) return null;
    const g = this.host.graph();
    const plane: HTMLElement | null = g && typeof g.plane === "function" ? g.plane() : null;
    const f = this.file();
    if (!plane || !f) return null;
    if (this.planeLeaf && this.card && plane.contains(this.card) && this.planeLeaf.view?.file?.path === COCKPIT_PATH) {
      this.card.removeClass("is-collapsed");
      return this.planeLeaf.view instanceof MarkdownView ? this.planeLeaf.view : null;
    }
    this.undock();
    // ONE ego card: a reload's leftovers and a plane card of the same note go.
    for (const old of Array.from(plane.querySelectorAll(".domvec-cockpit-card"))) old.remove();
    if (!(window as any).__domvecPlantTwoEgo) { try { (window as any).__domvecPlane?.closePath?.(COCKPIT_PATH); } catch { /* none */ } }
    const Leaf = (this.app.workspace as any).activeLeaf?.constructor ?? (this.app.workspace.getMostRecentLeaf() as any)?.constructor;
    if (!Leaf) return null;
    const card = plane.createDiv({ cls: "domvec-plane-card domvec-cockpit-card" });
    const leaf = new Leaf(this.app);
    card.appendChild(leaf.containerEl);
    await leaf.openFile(f, { state: { mode: "source", source: false } });
    this.planeLeaf = leaf;
    this.card = card;
    // Closed, the ego is its craft node; a click on that node opens it again (240).
    const x = card.createSpan({ cls: "domvec-plane-cell-tool is-exit domvec-ego-fold", text: "×" });
    x.title = "close this card (its craft node opens it again)";
    x.style.cssText = "position:absolute;top:4px;right:8px;z-index:6;cursor:pointer";
    x.onmousedown = (e) => e.stopPropagation();
    x.onclick = (e) => { e.preventDefault(); e.stopPropagation(); this.egoFoldStats.folded++; this.undock(true); };
    const undrag = makeDraggable(card, plane, "domvec-plane-card:ego", this.placeStats);
    decorateCard(card, f.path);
    try {
      const sz = JSON.parse(window.localStorage.getItem(SIZE_KEY) || "null");
      card.style.width = sz && sz.w >= 360 ? `${sz.w}px` : "460px";
      card.style.height = sz && sz.h >= 320 ? `${sz.h}px` : "420px";
    } catch { /* a convenience only */ }
    card.dataset.maxH = String(parseFloat(card.style.height) || 420);
    const unedge = edgeResizable(card, { onEnd: () => {
      card.dataset.maxH = String(card.offsetHeight);
      try { window.localStorage.setItem(SIZE_KEY, JSON.stringify({ w: card.offsetWidth, h: card.offsetHeight })); } catch { /* a convenience */ }
    } });
    const unfit = fitToContent(card, this.placeStats);
    this.undrag = () => { unfit(); unedge(); undrag?.(); };
    for (const l of this.app.workspace.getLeavesOfType("markdown")) {
      if ((l.view as any)?.file?.path === COCKPIT_PATH) { l.detach(); this.dockStats.undocked_sidebar++; }
    }
    this.dockStats.docked++;
    try { window.localStorage.setItem(DOCKED_KEY, "1"); } catch { /* a convenience */ }
    return leaf.view instanceof MarkdownView ? leaf.view : null;
  }

  undock(forget = false): void {
    this.undrag?.(); this.undrag = null;
    try { this.planeLeaf?.detach(); } catch { /* gone */ }
    this.card?.remove();
    this.planeLeaf = null;
    this.card = null;
    if (forget) { try { window.localStorage.removeItem(DOCKED_KEY); } catch { /* a convenience */ } }
  }

  leaf(): any {
    if (this.planeLeaf && this.card?.isConnected && this.planeLeaf.view?.file?.path === COCKPIT_PATH) return this.planeLeaf;
    return this.app.workspace.getLeavesOfType("markdown").find((l: any) => l.view?.file?.path === COCKPIT_PATH) || null;
  }

  view(): MarkdownView | null {
    const l = this.leaf();
    return l && l.view instanceof MarkdownView ? l.view : null;
  }

  /** A note deleted or renamed: its ego membership follows. */
  async noteGone(path: string): Promise<void> {
    if (!/\.md$/i.test(path) || path === COCKPIT_PATH) return;
    void this.desk?.()?.detachFromEgo?.(path);
  }
  async noteMoved(oldPath: string, newPath: string): Promise<void> {
    if (!/\.md$/i.test(oldPath) || oldPath === COCKPIT_PATH) return;
    const desk = this.desk?.();
    if (desk && (await desk.detachFromEgo?.(oldPath)) && !newPath.startsWith("domvec-checks/")) await desk.attachToEgo?.(newPath);
  }

  /** Every 250 ms: one ego card, and the card back on the plane when it was lost. */
  private dockCheckAt = 0;
  sync(): void {
    if (this.card?.isConnected && !(window as any).__domvecPlantTwoEgo) { const d: any = (window as any).__domvecPlane; if (d?.panelOf?.(COCKPIT_PATH)) d.closePath(COCKPIT_PATH); }
    const now = Date.now();
    if (this.plantSidebar || now - this.dockCheckAt < 2000) return;
    this.dockCheckAt = now;
    const inSidebar = this.app.workspace.getLeavesOfType("markdown").some((l: any) => l.view?.file?.path === COCKPIT_PATH);
    let remembered = false;
    try { remembered = window.localStorage.getItem(DOCKED_KEY) === "1"; } catch { /* a convenience */ }
    const lost = (!!this.planeLeaf || remembered) && !this.card?.isConnected;
    const g = this.host.graph();
    if ((inSidebar || lost) && g && typeof g.plane === "function" && g.plane()) void this.dock();
  }

  unload(): void { this.undock(); }
}
