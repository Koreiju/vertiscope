/**
 * The browser cell INSIDE a notebook -- `G-36`'s second host.
 *
 * "the webbrowser notebook cells should be actual electron browser cells,
 * resizable within the notebook, as well as allowing it to resize along with
 * the rest of the notebook within its panel window" -- and "the completeness
 * of functionalities are the same" as the standalone cell.
 *
 * So this is not a second browser. A ```` ```browser ```` fence (its first
 * line the url) is rendered as the SAME `BrowserView` the standalone pane is,
 * in a workspace leaf of its own that is not in the workspace's tree (the way
 * hover popovers host a view): the same sensor, overlay, right-click markdown
 * face, chat and captures to the store and the 3D view. The leaf's container
 * sits in a frame the reader drags to resize (height); its width is the
 * note's, so it resizes with the notebook's pane. A webview flows with the DOM
 * (why `<webview>` was chosen, `G-36`), so the page's viewport follows both.
 * The leaf is detached when Obsidian unloads the rendered block.
 */
import { MarkdownRenderChild, setIcon, type App } from "obsidian";
import { BROWSER_VIEW } from "./browser";
import { browserFences, inOutput } from "./outputs";
import { wasLine } from "./place";
import type { Act } from "./trace";

export const BROWSER_FENCE = "browser";

/** Every notebook browser cell rendered now, for the harness. */
export const notebookBrowsers = new Set<NotebookBrowserCell>();

/**
 * D-54 (PLUGIN_GOAL 167 e, 173 c "Both"): a notebook browser cell is a regular
 * browser to Obsidian's leaf lookup -- registered IN PLACE. Its leaf cannot
 * join the workspace's tree (it lives inside a note), so the lookup is taught
 * it: `getLeavesOfType(BROWSER_VIEW)` answers the tree's browser leaves AND
 * every mounted cell's, and `iterateAllLeaves` visits them too. Everything
 * that finds a browser that way -- the browser in use, a reveal, a kernel's
 * `WebBrowser.go`, the 2 s report of what is shown -- reaches the cell where
 * it sits. Undone by the returned function. Planted `__domvecPlantNbUnregistered`:
 * the lookup is the tree's only.
 */
export function registerNotebookLeaves(app: App): () => void {
  const ws: any = app.workspace;
  const byType = ws.getLeavesOfType.bind(ws), every = ws.iterateAllLeaves.bind(ws);
  const cells = () => (window as any).__domvecPlantNbUnregistered ? [] : [...notebookBrowsers].map((c) => c.leaf).filter(Boolean);
  ws.getLeavesOfType = (type: string) => {
    const tree = byType(type);
    return type === BROWSER_VIEW ? [...tree, ...cells().filter((l) => !tree.includes(l))] : tree;
  };
  ws.iterateAllLeaves = (cb: (leaf: any) => any) => { every(cb); for (const l of cells()) cb(l); };
  return () => { ws.getLeavesOfType = byType; ws.iterateAllLeaves = every; };
}

export class NotebookBrowserCell extends MarkdownRenderChild {
  leaf: any = null;
  /** `name`: the variable a notebook holds this browser in (`doaj = web.browser(...)`), "" for the note's own. */
  constructor(private app: App, containerEl: HTMLElement, readonly url: string, readonly sourcePath: string, readonly name = "") {
    super(containerEl);
  }

  get view(): any { return this.leaf?.view ?? null; }

  private sizes: ResizeObserver | null = null;
  /** Times the browser was mounted / put away as the frame showed or hid. */
  mounts = 0;
  unmounts = 0;
  /** D-54: tabs opened from this cell. */
  poppedOut = 0;

  /**
   * D-54 (173 c): the cell's page in a regular workspace tab -- a new browser
   * leaf in the tree, sent to the url the cell shows NOW (not the fence's
   * first one). The cell stays in the note.
   */
  async popOut(): Promise<any> {
    let url = this.url;
    try { const v = this.view; url = (typeof v?.shownUrl === "function" ? v.shownUrl() : v?.webview?.getURL()) || url; } catch { /* not loaded */ }
    const leaf = this.app.workspace.getLeaf("tab");
    // The page as the tab's OWN state (137(18), `BrowserView.setState`): a new
    // tab otherwise restores the reader's last shared page on its own clock,
    // and that restore landed after a `go` and replaced it (D-54, run 21).
    await leaf.setViewState({ type: BROWSER_VIEW, active: true, state: { url } });
    const v: any = leaf.view;
    for (let i = 0; i < 100; i++) {
      try { v.webview?.getURL(); break; } catch { await new Promise((r) => setTimeout(r, 100)); }
    }
    let now = ""; try { now = v.webview?.getURL() || ""; } catch { /* not ready */ }
    if (now.split("#")[0] !== url.split("#")[0]) { try { v.go(url); } catch { /* the tab went away */ } }
    this.app.workspace.setActiveLeaf(leaf, { focus: true });
    this.poppedOut++;
    // The page now lives in the tab: the cell stops drawing it (2026-12-11, a popped
    // cell left a duplicate render in its note) and stands in with one line until the
    // tab closes. Planted `__domvecPlantPopKeepsCell`: the cell keeps its own browser.
    if (!(window as any).__domvecPlantPopKeepsCell) { this.popped = leaf; if (this.leaf) this.unmount(); this.standIn(); }
    return leaf;
  }
  /** The tab this cell was popped into, while it is open. */
  popped: any = null;
  private poppedAlive(): boolean {
    if (this.popped && this.popped.view?.containerEl?.isConnected) return true;
    if (this.popped) { this.popped = null; this.containerEl.querySelector(":scope > .domvec-nb-popped")?.remove(); }
    return false;
  }
  private standIn(): void {
    this.containerEl.querySelector(":scope > .domvec-nb-popped")?.remove();
    const line = this.containerEl.createDiv({ cls: "domvec-nb-popped", text: "open in a tab ↗" });
    line.onclick = (e) => { e.preventDefault(); e.stopPropagation(); if (this.poppedAlive()) this.app.workspace.setActiveLeaf(this.popped, { focus: true }); };
    // Back in the cell when the tab closes.
    const t = window.setInterval(() => {
      if (!this.containerEl.isConnected) { window.clearInterval(t); return; }
      if (!this.poppedAlive()) { window.clearInterval(t); if (this.containerEl.offsetWidth > 0) void this.mount(); }
    }, 1000);
  }

  /**
   * Lazy, and only while SEEN. Obsidian keeps a note's live-preview editor
   * alive behind its reading view, so a fence is rendered twice; a browser
   * in each would be two webviews and two sensors on one page. The browser
   * is mounted while its frame is laid out and put away when it is hidden.
   */
  onload(): void {
    notebookBrowsers.add(this);
    this.sizes = new ResizeObserver(() => {
      const shown = this.containerEl.offsetWidth > 0 && this.containerEl.offsetHeight > 0;
      if (shown && !this.leaf && !this.poppedAlive()) void this.mount();
      else if (!shown && this.leaf) this.unmount();
    });
    this.sizes.observe(this.containerEl);
  }

  private async mount(): Promise<void> {
    const Leaf = (this.app.workspace as any).activeLeaf?.constructor
      ?? this.app.workspace.getLeavesOfType("markdown")[0]?.constructor;
    if (!Leaf) { this.containerEl.setText("(no workspace leaf to host the browser cell)"); return; }
    this.leaf = new Leaf(this.app);
    // Before its view opens: the view reads `hosted` as it restores (D-54).
    this.leaf.__domvecHosted = true;
    this.mounts++;
    this.containerEl.appendChild(this.leaf.containerEl);
    // The pop-out (D-54): one control on the frame's corner, a field to press
    // rather than a verb to type.
    if (!this.containerEl.querySelector(":scope > .domvec-nb-popout")) {
      const b = this.containerEl.createEl("button", { cls: "domvec-nb-popout clickable-icon", attr: { "aria-label": "Open this page in a tab" } });
      setIcon(b, "external-link");
      b.style.cssText = "position:absolute;top:2px;right:2px;z-index:5;padding:2px;height:22px;width:22px";
      b.onclick = (e) => { e.preventDefault(); e.stopPropagation(); void this.popOut(); };
    }
    await this.leaf.setViewState({ type: BROWSER_VIEW, active: false });
    const v = this.view;
    if (v && this.onAct) v.onOwnAct = (a: Act) => this.did(a);
    if (this.name) v?.titleEl?.setText?.(this.name);
    if (!v || !this.url || typeof v.go !== "function") return;
    // A webview takes no `loadURL` until it is attached and dom-ready; before
    // then the call throws, and `getURL` with it -- which is the gate.
    for (let i = 0; i < 100 && this.leaf; i++) {
      try { v.webview?.getURL(); break; } catch { await new Promise((r) => setTimeout(r, 100)); }
    }
    if (this.leaf && this.view === v) { try { v.go(this.url); } catch { /* the cell went away */ } }
  }

  /** Set by the note it stands in: what is done in it, and a line of its trace erased (`place.ts`). */
  onAct: ((a: Act) => void) | null = null;
  onErase: ((line: number) => void) | null = null;
  /** The record button: pages opened and words marked are kept too, not acts alone. */
  recording = false;
  private actedAt = 0;
  private did(a: Act): void {
    if (a.kind === "read" && !this.recording) return;
    if (a.kind !== "read") this.actedAt = Date.now();
    this.onAct?.(a);
  }

  /** Its trace, as code, over the foot of the page; a press on a line's cross erases it (the note's undo brings it back). */
  showTrace(lines: string[]): void {
    let el = this.containerEl.querySelector<HTMLElement>(":scope > .domvec-trace");
    if (!el) {
      el = this.containerEl.createDiv({ cls: "domvec-trace" });
      const dot = this.containerEl.createEl("button", { cls: "domvec-trace-record clickable-icon", attr: { "aria-label": "Record the pages opened and the words marked, too" } });
      setIcon(dot, "circle-dot");
      dot.onclick = (e) => {
        e.preventDefault(); e.stopPropagation();
        this.recording = !this.recording; dot.toggleClass("is-on", this.recording);
        const wv: any = this.view?.webview;
        if (wv && !wv.__domvecTraced) { wv.__domvecTraced = true; wv.addEventListener("did-navigate", (n: any) => { if (this.recording && n?.isMainFrame !== false && Date.now() - this.actedAt > 3000) this.onAct?.({ kind: "go", on: String(n.url || "") }); }); }
      };
    }
    const now = lines.join("\n");
    if (el.dataset.now === now) return;
    el.dataset.now = now;
    el.empty();
    lines.forEach((l, i) => {
      const row = el!.createDiv({ cls: "domvec-trace-line" });
      row.createSpan({ text: l, attr: { title: l } });
      row.createEl("a", { text: "\u00d7", attr: { "aria-label": "Erase this line" } }).onclick = (e) => { e.preventDefault(); e.stopPropagation(); this.onErase?.(i); };
    });
    el.scrollTop = el.scrollHeight;
  }

  private unmount(): void {
    try { this.leaf?.detach(); } catch { /* already gone */ }
    this.leaf?.containerEl?.remove();
    this.leaf = null;
    this.unmounts++;
  }

  onunload(): void {
    notebookBrowsers.delete(this);
    this.sizes?.disconnect();
    if (this.leaf) this.unmount();
  }
}

/** The fence processor: one browser cell per ```browser block. Planted
 *  `__domvecPlantNoNotebookBrowser`: the url stays a plain code block. */
export function browserFence(app: App, toolCell?: (src: string, el: HTMLElement, ctx: any) => any) {
  return (source: string, el: HTMLElement, ctx: { sourcePath: string; addChild: (c: MarkdownRenderChild) => void; getSectionInfo: (el: HTMLElement) => { text: string; lineStart: number } | null }) => {
    const first = (source.trim().split(/\r?\n/)[0] || "about:blank").trim();
    let url = first;
    if (first.startsWith("{")) { try { const j = JSON.parse(source); url = String((j.browser || j).url || "about:blank"); } catch { url = "about:blank"; } }
    if ((window as any).__domvecPlantNoNotebookBrowser) { el.createEl("pre", { text: source }); return; }
    // 239 (2): the cell is drawn exactly as a tool cell (the browser tool's
    // card: back/forward, chunks, search, prev/next chunk), its live page
    // below. Planted `__domvecPlantBrowserFenceBare`: the page alone, as before.
    if (toolCell && !(window as any).__domvecPlantBrowserFenceBare) void toolCell(source, el.createDiv({ cls: "domvec-nb-browser-tool" }), ctx);
    const name = browserFences(["```browser", ...source.split(/\r?\n/)])[0].name;
    // 324 f: in a cell's output it is the page that cell had, one line; the live one stands below the active cell (`place.ts`).
    const block = new MarkdownRenderChild(el);
    block.onload = () => {
      const draw = (tries: number) => {
        if (!el.isConnected && tries) { window.setTimeout(() => draw(tries - 1), 50); return; }
        const at = ctx.getSectionInfo(el), plant = (window as any).__domvecPlantBrowserEach;
        if (!plant && at && inOutput(at.text.split("\n"), at.lineStart)) { wasLine(el, url, name); return; }
        const frame = el.createDiv({ cls: "domvec-nb-browser" });
        frame.setAttr("data-url", url);
        block.addChild(new NotebookBrowserCell(app, frame, url, ctx.sourcePath, name));
      };
      draw(40);
    };
    ctx.addChild(block);
  };
}
