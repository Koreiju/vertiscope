/**
 * One live browser per name in a notebook, directly below the active cell (PLUGIN_GOAL 324 f: "no sliding. put activated cells
 * below the cell being edited directly").
 *
 * A cell is active while it runs, else when the cursor is in it and it uses a browser. A page that is taken out of the document
 * and put back loads again, and loses what was typed in it; so the live page never moves in the document: it stands in the
 * editor's own scroller, over an empty place of the same height that the editor keeps below the active cell. Everywhere else a
 * browser block in a cell's output is one line, the page it had; pressing it puts the browser there, on that page.
 *
 * The other things a cell calls, a notebook or a model, stand there in the same way (`called.ts`).
 *
 * In trie terms: the place is an address, `vault://<note>#cell <n>`; the page shown there keeps its own. Nothing is written into
 * the note by it. Planted `__domvecPlantBrowserEach`: a live copy under every cell, as before.
 */
import { Decoration, EditorView, ViewPlugin, WidgetType, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import { StateEffect, StateField, type Extension } from "@codemirror/state";
import { CalledBox, calledIn, type CalledHost } from "./called";
import { findFences } from "./fences";
import { NotebookBrowserCell } from "./nbbrowser";
import { browsersOf } from "./outputs";
import { cellAt } from "./playcell";
import { addAct, traceOf, type Act } from "./trace";

interface Place { at: number; names: string[] }   // the start of the closing fence line of the active cell
const setPlace = StateEffect.define<Place>();
export const placeStats = { placed: 0, made: 0, last: null as any };
(window as any).__domvecPlaceStats = placeStats;

class Room extends WidgetType {
  constructor(readonly names: string[]) { super(); }
  eq(o: Room) { return o.names.join("\n") === this.names.join("\n"); }
  toDOM(view: EditorView) {
    const el = document.createElement("div"), own = view.plugin(plugin);
    el.className = "domvec-place";
    for (const name of this.names) {
      const d = el.appendChild(document.createElement("div"));
      d.dataset.name = name;
      d.style.height = ((own?.boxes.get(name) || own?.called.get(name))?.containerEl.offsetHeight || 440) + "px";
    }
    return el;
  }
  ignoreEvent() { return true; }
}

const place = StateField.define<Place | null>({
  create: () => null,
  update(have, tr) {
    let now = have;
    if (have && tr.docChanged) {
      const at = tr.changes.mapPos(have.at, 1), line = tr.state.doc.lineAt(at);
      now = line.from === at && /^\s*(`{3,}|~{3,})\s*$/.test(line.text) ? { ...have, at } : null;   // its cell is gone
    }
    for (const e of tr.effects) if (e.is(setPlace)) now = e.value;
    return now;
  },
  provide: (f) => EditorView.decorations.compute([f], (state): DecorationSet => {
    const p = state.field(f);
    return p?.names.length ? Decoration.set([Decoration.widget({ widget: new Room(p.names), side: 1, block: true }).range(state.doc.lineAt(p.at).to)]) : Decoration.none;
  }),
});

let host: CalledHost & { noteOf: (view: EditorView) => string };

const plugin = ViewPlugin.fromClass(class {
  boxes = new Map<string, NotebookBrowserCell>();
  /** The notebooks and models called, by kind and name. */
  called = new Map<string, CalledBox>();
  /** Runs in this note now: while there are any, the cursor places nothing. */
  running = 0;
  /** The run now on follows another cell's: the reader did not press it and looks elsewhere. */
  follows = false;
  private sizes = new ResizeObserver(() => { this.view.requestMeasure(); this.follow(); });
  constructor(readonly view: EditorView) { this.sizes.observe(view.contentDOM); }

  update(u: ViewUpdate) {
    if (u.selectionSet && !this.running && !u.docChanged) {
      const line = u.state.doc.lineAt(u.state.selection.main.head).number - 1, text = u.state.doc.toString(), cell = cellAt(text, line);
      const at = cell ? u.state.doc.line(cell.closeLine + 1).from : -1;
      if (cell && at !== u.state.field(place)?.at) {
        const lines = text.split("\n"), had = browsersOf(lines, cell);
        window.setTimeout(() => { for (const b of had) if (b.url || this.boxes.has(b.name)) this.put(cell.closeLine, b.name, b.url); this.call(cell.closeLine); }, 0);
      }
    }
    if (u.docChanged || u.transactions.some((t) => t.effects.some((e) => e.is(setPlace)))) for (const [name, box] of this.boxes) if (box.onAct) box.showTrace(this.cellLine < 0 ? [] : traceOf(u.state.doc.toString(), this.cellLine, name).lines);
    if (u.geometryChanged || u.viewportChanged || u.docChanged || u.transactions.length) this.follow();
  }

  /** What the cell closing at `closeLine` calls besides a browser, below it. */
  call(closeLine: number): void {
    if ((window as any).__domvecPlantNoCalled) return;
    const text = this.view.state.doc.toString(), cell = findFences(text).find((f) => f.closeLine === closeLine);
    for (const c of cell ? calledIn(text, cell) : []) {
      const key = c.kind + ":" + c.said.toLowerCase(), have = this.called.get(key);
      if (have) void have.look(c);
      else {
        const box = new CalledBox(host, this.view.scrollDOM, c);
        this.called.set(key, box);
        this.sizes.observe(box.containerEl);
      }
      this.stand(closeLine, key);
    }
  }

  /** The browser of that name below the cell closing at `closeLine`; made on `url` when there is none yet. */
  put(closeLine: number, name: string, url: string): NotebookBrowserCell {
    let box = this.boxes.get(name);
    if (!box) {
      const el = this.view.scrollDOM.appendChild(document.createElement("div"));
      el.className = "domvec-nb-browser is-placed";
      box = new NotebookBrowserCell(host.app, el, url, host.noteOf(this.view), name);
      this.boxes.set(name, box);
      if (!(window as any).__domvecPlantNoTrace) {
        box.onAct = (a) => this.did(name, a);
        box.onErase = (n) => this.erase(name, n);
      }
      box.load();
      this.sizes.observe(el);
      placeStats.made++;
    }
    this.stand(closeLine, name);
    return box;
  }

  /** The closing line of the cell the browsers stand below, or -1. */
  get cellLine(): number { const at = this.view.state.field(place)?.at; return at === undefined ? -1 : this.view.state.doc.lineAt(at).number - 1; }

  /** What the person did in that browser, one more line of code in its fence. */
  private did(name: string, a: Act): void {
    const doc = this.view.state.doc, c = addAct(doc.toString(), this.cellLine, name, a);
    if (!c) return;
    const from = doc.line(c.line + 1).from;
    this.view.dispatch({ changes: { from, to: c.remove ? doc.line(c.line + 1).to : from, insert: c.insert + (c.remove ? "" : "\n") } });
  }

  private erase(name: string, n: number): void {
    const doc = this.view.state.doc, had = traceOf(doc.toString(), this.cellLine, name);
    if (n >= had.lines.length) return;
    const line = doc.line(had.at + n + 1);
    this.view.dispatch({ changes: { from: line.from, to: Math.min(doc.length, line.to + 1) }, userEvent: "delete.line" });
  }

  private stand(closeLine: number, name: string): void {
    const was = this.view.state.field(place), at = this.view.state.doc.line(closeLine + 1).from;
    const names = was?.at === at ? [...new Set([...was.names, name])] : [name];
    if (was?.at !== at || names.length !== was.names.length) {
      // The cell the reader works in stays where it is on the screen when room is taken above it. One that runs by itself is not
      // held, nor one out of sight: that threw the page being read (333). Planted `__domvecPlantHoldUnseen`.
      const top = () => this.view.coordsAtPos(this.view.state.doc.line(closeLine + 1).from)?.top, page = this.view.scrollDOM.getBoundingClientRect(), at0 = top();
      const held = (window as any).__domvecPlantHoldUnseen || (!(this.running && this.follows) && at0 !== undefined && at0 > page.top && at0 < page.bottom), before = held ? at0 : undefined;
      this.view.dispatch({ effects: setPlace.of({ at, names }) });
      // After the editor's own correction for what went or came above the page, in the same frame: it counts from where the page stood
      // before ours, and took ours back (a browser above the cell went, and the cell stood 102 px higher, 334).
      this.view.requestMeasure({ read: () => 0, write: () => queueMicrotask(() => { const now = before === undefined ? undefined : top(); if (now !== undefined && Math.abs(now - before!) > 1) this.view.scrollDOM.scrollTop += now - before!; }) });
      placeStats.placed++; placeStats.last = { line: closeLine, names };
    }
    this.follow();
  }

  /** Each live page over its place; out of sight, but still drawn, while its place is not. */
  follow() {
    this.view.requestMeasure({
      key: this,
      read: (view) => {
        const s = view.scrollDOM.getBoundingClientRect(), k = view.scaleX || 1;
        const at = view.state.field(place), doc = view.state.doc;
        const to = at ? doc.lineAt(at.at).number : -1;
        let end = doc.lines + 1;
        for (let n = to + 1; at && n <= doc.lines; n++) if (/^`{3,}(py|python)\b/.test(doc.line(n).text)) { end = n; break; }
        return {
          boxes: [...this.boxes, ...this.called].map(([name, box]) => {
            const d = Array.from(view.contentDOM.querySelectorAll<HTMLElement>(".domvec-place > div")).find((x) => x.dataset.name === name), r = d?.getBoundingClientRect();
            return { box, d, tall: box.containerEl.offsetHeight, top: r ? (r.top - s.top) / k + view.scrollDOM.scrollTop : 0, left: r ? (r.left - s.left) / k + view.scrollDOM.scrollLeft : 0, width: r ? r.width / k : 0 };
          }),
          // the line of the cell the browser stands at says the same as the browser itself
          lines: Array.from(view.contentDOM.querySelectorAll<HTMLElement>(".domvec-browser-was")).map((el) => {
            const n = doc.lineAt(view.posAtDOM(el)).number;
            return { el, here: n > to && n < end && !!at?.names.includes(el.dataset.name || "") };
          }),
        };
      },
      write: ({ boxes, lines }, view) => {
        for (const { box, d, tall, top, left, width } of boxes) {
          const el = box.containerEl;
          el.toggleClass("is-away", !d);
          if (!d) { el.style.top = view.scrollDOM.scrollTop + "px"; continue; }
          el.style.top = top + "px"; el.style.left = left + "px"; el.style.width = width + "px";
          if (Math.abs(parseFloat(d.style.height) - tall) > 1) { d.style.height = tall + "px"; view.requestMeasure(); }
        }
        for (const { el, here } of lines) el.toggleClass("is-here", here);
      },
    });
  }

  destroy() {
    this.sizes.disconnect();
    for (const box of [...this.boxes.values(), ...this.called.values()]) { box.unload(); box.containerEl.remove(); }
  }
});

export function placeExtension(of: typeof host): Extension {
  host = of;
  return [place, plugin];
}

/** The live browsers of an editor, or null when it has none of this (an editor of another kind). */
export const placeIn = (view: EditorView | undefined) => (view ? view.plugin(plugin) : null);

/** A browser block of a cell's output, as one line: the page it had. */
export function wasLine(el: HTMLElement, url: string, name: string): void {
  const short = decodeURIComponent(url.replace(/^https?:\/\/(www\.|html\.)?/, "").replace(/\+/g, " ")).slice(0, 80);
  const a = el.createEl("a", { cls: "domvec-browser-was", text: `${name || "browser"} · ${short}`, attr: { href: url, title: url } });
  a.dataset.name = name;
  a.addEventListener("mousedown", (e) => e.preventDefault());
  a.addEventListener("click", (e) => {
    const cm = el.closest<HTMLElement>(".cm-editor"), view = cm ? EditorView.findFromDOM(cm) : null, boxes = placeIn(view || undefined);
    if (!view || !boxes) return;   // read, not edited: a link as any other
    e.preventDefault(); e.stopPropagation();
    const at = view.state.doc.lineAt(view.posAtDOM(a)).number - 1;
    const cell = findFences(view.state.doc.toString()).filter((f) => /^py/i.test(f.lang) && f.closeLine < at).pop();
    if (!cell) return;
    const had = boxes.boxes.has(name), box = boxes.put(cell.closeLine, name, url);
    if (had) box.view?.go?.(url);
  });
}
