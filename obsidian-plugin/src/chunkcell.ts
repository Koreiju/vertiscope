/**
 * Cell-wise cursor-gated web-chunk & editor unification (`G-456`; PLUGIN_GOAL 207 a).
 *
 * In patricia-trie terms:
 * - A ` ```chunk ` fence in a `vault://<note>` markdown document addresses one
 *   stored web chunk (`cid` / `url:xpath:taxonomy:content`).
 * - **Cursor OUTSIDE `[openLine, closeLine]`**: Obsidian Live Preview invokes
 *   `chunkBlockProcessor`, rendering the chunk's actual distilled page/HTML
 *   snapshot (`ChunkSurface` interactive shadow-DOM form from `htmlform.py`)
 *   with live `[data-domvec-address]` controls and zero redundant toggle bloat.
 * - **Cursor INSIDE `[openLine, closeLine]`**: Live Preview unfolds the raw
 *   distilled markdown + inline `{"chunk": ...}` affordance tool-cell dicts;
 *   `chunkCellExtension` decorates each affordance line with an interactive
 *   tool-cell control, and `executeChunkFenceOnExit` dispatches any queued
 *   action (`click` / `fill`) when the cursor leaves the fence.
 *
 * Planted `window.__domvecPlantNoChunkCell`: disables page rendering and
 * affordance tool-cell hydration so `G-456`'s non-vacuity check catches it.
 */

import { RangeSetBuilder } from "@codemirror/state";
import {
  Decoration,
  type DecorationSet,
  EditorView,
  ViewPlugin,
  type ViewUpdate,
  WidgetType,
} from "@codemirror/view";
import { type App, type MarkdownPostProcessorContext, TFile } from "obsidian";
import { findFences, type Fence } from "./fences";
import { ChunkSurface, type SurfaceHost } from "./surface";
import type { ChunkLine, ChunkPayload } from "./types";

export interface ParsedChunkFence {
  cid: string;
  url: string;
  hasSeparator: boolean;
  markdownLines: string[];
  toolSpecs: ChunkAffordanceTool[];
  mediaSpecs: { alt: string; src: string; lineOffset: number }[];
}

export interface ChunkAffordanceTool {
  cid: string;
  click?: string;
  fill?: string;
  address: string;
  value?: string;
  act?: boolean;
  lineOffset: number; // 0-based offset inside fence body
}

export const chunkCellStats = {
  rendered_page: 0,
  head_drawn: 0,
  head_clicks: 0,
  hydrated: 0,
  inline_tools_drawn: 0,
  enacted: 0,
  last_cid: "",
  last_address: "",
};
if (typeof window !== "undefined") {
  (window as any).__domvecChunkCellStats = chunkCellStats;
}

/** Parse a ` ```chunk ` fence body into `{cid, url, markdownLines, toolSpecs}`. */
export function parseChunkFence(source: string): ParsedChunkFence {
  const lines = String(source || "").replace(/\r\n/g, "\n").split("\n");
  let cid = "";
  let url = "";
  let sepIdx = -1;
  let lastHeaderIdx = -1;

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (trimmed === "---") {
      sepIdx = i;
      break;
    }
    const mCid = /^cid:\s*(\S+)\s*$/i.exec(trimmed);
    if (mCid) {
      cid = mCid[1];
      lastHeaderIdx = i;
      continue;
    }
    const mUrl = /^url:\s*(\S+)\s*$/i.exec(trimmed);
    if (mUrl) {
      url = mUrl[1];
      lastHeaderIdx = i;
      continue;
    }
    // JSON header on line 0 (`{"cid": "...", "url": "..."}`), symmetric with ` ```tool ` JSON.
    if (i === 0 && trimmed.startsWith("{") && trimmed.endsWith("}")) {
      try {
        const obj = JSON.parse(trimmed);
        const meta = (obj && typeof obj === "object" && obj.chunk && typeof obj.chunk === "object" && !obj.chunk.click && !obj.chunk.fill)
          ? obj.chunk
          : obj;
        if (meta && typeof meta === "object" && (meta.cid || meta.chunk_id || meta.url)) {
          if (meta.cid || meta.chunk_id) cid = String(meta.cid || meta.chunk_id);
          if (meta.url) url = String(meta.url);
          lastHeaderIdx = i;
          continue;
        }
      } catch {
        // Not a JSON header.
      }
    }
    // Single bare token on line 0: either a URL or a cid.
    if (i === 0 && trimmed && !trimmed.startsWith("{") && !trimmed.startsWith("#")) {
      if (/^https?:\/\//i.test(trimmed)) { url = trimmed; lastHeaderIdx = i; continue; }
      if (/^[A-Za-z0-9_-]{6,64}$/.test(trimmed)) { cid = trimmed; lastHeaderIdx = i; continue; }
    }
    // Once non-header body content begins without `---`, stop scanning for header keys.
    if (trimmed) break;
  }

  const bodyStart = sepIdx >= 0 ? sepIdx + 1 : (lastHeaderIdx >= 0 ? lastHeaderIdx + 1 : 0);
  const markdownLines: string[] = [];
  const toolSpecs: ChunkAffordanceTool[] = [];
  const mediaSpecs: { alt: string; src: string; lineOffset: number }[] = [];

  if (bodyStart >= 0 && bodyStart < lines.length) {
    for (let i = bodyStart; i < lines.length; i++) {
      const raw = lines[i];
      const tr = raw.trim();
      if (tr.startsWith("{") && tr.endsWith("}")) {
        try {
          const obj = JSON.parse(tr);
          if (obj && typeof obj === "object" && obj.chunk && typeof obj.chunk === "object") {
            const c = obj.chunk;
            toolSpecs.push({
              cid: String(c.cid || cid || ""),
              click: typeof c.click === "string" ? c.click : undefined,
              fill: typeof c.fill === "string" ? c.fill : undefined,
              address: String(c.address || ""),
              value: typeof c.value === "string" ? c.value : "",
              act: Boolean(c.act),
              lineOffset: i,
            });
            continue;
          }
        } catch {
          // Treat malformed JSON as ordinary markdown line.
        }
      }
      const mImg = /!\[([^\]]*)\]\(([^)\s]+)\)/.exec(tr);
      if (mImg && mImg[2]) {
        mediaSpecs.push({ alt: mImg[1] || "media", src: mImg[2], lineOffset: i });
      }
      markdownLines.push(raw);
    }
  }

  return {
    cid,
    url,
    hasSeparator: sepIdx >= 0,
    markdownLines,
    toolSpecs,
    mediaSpecs,
  };
}

function cleanControlLabel(text: string, fallback: string): string {
  let out = String(text || "").trim();
  out = out.replace(/^#{1,6}\s+/, "").trim();
  const link = /^\[([^\]]+)\]\([^)]*\)/.exec(out);
  if (link) return link[1].trim().slice(0, 60);
  const btn = /^\(\s*(.*?)\s*\)$/.exec(out);
  if (btn) return btn[1].trim().slice(0, 60);
  const fld = /^\[[ xX]?\]\s*(.*)$/.exec(out);
  if (fld) return (fld[1].trim() || fallback).slice(0, 60);
  const frm = /^===\s*(.*?)\s*===$/.exec(out);
  if (frm) return (frm[1].trim() || fallback).slice(0, 60);
  return (out || fallback).slice(0, 60);
}

/** Extract interactive affordances of a `ChunkPayload` as slim `{"chunk": ...}` tool dicts. */
export function affordanceToolsOfChunk(payload: ChunkPayload): Record<string, any>[] {
  const out: Record<string, any>[] = [];
  const seen = new Set<string>();
  for (const ln of payload.lines || []) {
    if (!ln.control) continue;
    const addr = String((ln as ChunkLine).control_key || ln.key || "").trim();
    if (!addr || seen.has(addr)) continue;
    seen.add(addr);
    const label = cleanControlLabel(ln.text, ln.cls || "control");
    const isInput = /input|field|textbox|search|select/i.test(String(ln.cls || ""));
    out.push({
      chunk: isInput
        ? { cid: payload.cid, fill: label, address: addr, value: "", chunks: false }
        : { cid: payload.cid, click: label, address: addr, chunks: false },
    });
    if (out.length >= 16) break;
  }
  return out;
}

/** Build the canonical ` ```chunk ` fence body holding markdown + interactive tool cells (`G-456`). */
export function formatChunkFenceBody(payload: ChunkPayload): string {
  const header = [`cid: ${payload.cid}`, `url: ${payload.url}`, "---"];
  const md = (payload.lines || []).map((l) => l.text).join("\n").trim();
  const tools = affordanceToolsOfChunk(payload).map((t) => JSON.stringify(t));
  const parts = [...header];
  if (md) parts.push(md);
  if (tools.length) {
    parts.push("");
    parts.push(...tools);
  }
  return parts.join("\n");
}

/** Format a complete ` ```chunk ... ``` ` block for insertion into any markdown note. */
export function formatChunkFence(payload: ChunkPayload): string {
  const bt = "`".repeat(3);
  return `${bt}chunk\n${formatChunkFenceBody(payload)}\n${bt}`;
}

export interface ChunkCellHost extends SurfaceHost {
  resolveUrlChunk?: (url: string) => Promise<string | null>;
  focusChunkIn3D?: (cid: string, url: string) => void;
}

const hydratingNotes = new Set<string>();

/** Hydrate a shorthand ` ```chunk ` fence in `sourcePath` with distilled markdown + tool lines once. */
async function hydrateFenceInVault(
  app: App,
  sourcePath: string,
  rawSource: string,
  payload: ChunkPayload,
): Promise<boolean> {
  if (!sourcePath || hydratingNotes.has(sourcePath)) return false;
  const file = app.vault.getAbstractFileByPath(sourcePath);
  if (!(file instanceof TFile)) return false;
  hydratingNotes.add(sourcePath);
  try {
    let wrote = false;
    const trimmedRaw = rawSource.replace(/\r\n/g, "\n").trim();
    await app.vault.process(file, (text) => {
      const fences = findFences(text).filter((f) => /^chunk$/i.test(f.lang));
      const target = fences.find((f) => f.body.replace(/\r\n/g, "\n").trim() === trimmedRaw);
      if (!target) return text;
      const lines = text.split("\n");
      const nextBody = formatChunkFenceBody(payload).split("\n");
      const next = [
        ...lines.slice(0, target.openLine + 1),
        ...nextBody,
        ...lines.slice(target.closeLine),
      ].join("\n");
      if (next !== text) wrote = true;
      return next;
    });
    if (wrote) chunkCellStats.hydrated++;
    return wrote;
  } finally {
    window.setTimeout(() => hydratingNotes.delete(sourcePath), 150);
  }
}

/**
 * Code-block processor for ` ```chunk ` (`G-456`):
 * Active whenever the cursor is OUTSIDE the fence in Live Preview (or in Reading View).
 * Renders the distilled page/HTML view (`ChunkSurface` interactive mode) + compact affordance strip.
 */
export function chunkBlockProcessor(app: App, host: ChunkCellHost) {
  return async (source: string, el: HTMLElement, ctx: MarkdownPostProcessorContext) => {
    if ((window as any).__domvecPlantNoChunkCell) {
      el.createEl("pre", { cls: "domvec-chunk-planted", text: source });
      return;
    }
    const parsed = parseChunkFence(source);
    let cid = parsed.cid;
    if (!cid && parsed.url && host.resolveUrlChunk) {
      cid = (await host.resolveUrlChunk(parsed.url)) || "";
    }
    if (!cid) {
      el.createDiv({ cls: "domvec-error", text: "chunk cell: specify `cid: <id>` or `url: <https://...>`" });
      return;
    }

    el.empty();
    el.addClass("domvec-chunk-cell");
    el.dataset.cid = cid;

    const payload = await host.fetchChunk(cid);
    if (payload && !parsed.hasSeparator && ctx.sourcePath) {
      void hydrateFenceInVault(app, ctx.sourcePath, source, payload);
    }

    // Render the actual distilled page form (`ChunkSurface` with `interactive: true`).
    const surfaceWrap = el.createDiv({ cls: "domvec-chunk-cell-page" });
    const surface = new ChunkSurface(surfaceWrap, cid, host, {
      interactive: true,
      sourcePath: ctx.sourcePath,
    });
    ctx.addChild(surface);

    chunkCellStats.rendered_page++;
    chunkCellStats.last_cid = cid;

    // Slim footer hint + 3D focus link (no redundant markdown/shadow-DOM toggle bloat:
    // clicking inside the block enters CM6 markdown + inline tool cells automatically!).
    const foot = el.createDiv({ cls: "domvec-chunk-cell-foot" });
    const toolsCount = payload ? affordanceToolsOfChunk(payload).length : parsed.toolSpecs.length;
    foot.createSpan({
      cls: "domvec-chunk-cell-hint",
      text: `page view · click inside fence for markdown${toolsCount ? ` + ${toolsCount} tool cell${toolsCount === 1 ? "" : "s"}` : ""}`,
    });
    // 228 / batch 5: the chunk panel's header controls (chat, + ego, triples)
    // live in the fence card's own slot, calling the 3D view's same functions.
    // Planted `__domvecPlantFenceNoHead`: the fence has none.
    if (!(window as any).__domvecPlantFenceNoHead) {
      const gv = (): any => app.workspace.getLeavesOfType("domvec-graph-view")[0]?.view;
      const mk = (cls: string, text: string, title: string, go: (b: HTMLElement) => any) => {
        const b = foot.createEl("button", { cls: "domvec-chunk-cell-act " + cls, text });
        b.title = title;
        b.onclick = (ev) => { ev.preventDefault(); ev.stopPropagation(); chunkCellStats.head_clicks++; void go(b); };
        return b;
      };
      mk("is-chat", "chat", "pull this chunk into the notebook's chat", () => gv()?.onPullToChat?.(cid));
      const ego = mk("is-ego", "+ ego", "tag this chunk into the ego", async (b) => {
        const v = gv(); if (!v) return;
        const on = !(v.egoTags?.has(cid));
        await v.tagEgo(cid, on); b.setText(v.egoTags?.has(cid) ? "ego ✓" : "+ ego");
      });
      if (gv()?.egoTags?.has(cid)) ego.setText("ego ✓");
      mk("is-kg", "triples", "extract this chunk's knowledge-graph triples", (b) =>
        gv()?.chunkTriples?.({ id: cid, url: payload?.url || parsed.url, level: "chunk" }, b));
      chunkCellStats.head_drawn++;
    }
    if (host.focusChunkIn3D && (payload?.url || parsed.url)) {
      const btn3d = foot.createEl("button", { cls: "domvec-chunk-cell-3d", text: "⌖ 3D" });
      btn3d.title = "Focus this chunk in the 3D patricia-trie graph";
      btn3d.onclick = (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        host.focusChunkIn3D!(cid, payload?.url || parsed.url);
      };
    }
  };
}

class InlineChunkToolWidget extends WidgetType {
  constructor(
    private spec: ChunkAffordanceTool,
    private lineFrom: number,
    private lineTo: number,
    private onEnact: (address: string, action: string, value?: string) => Promise<any>,
  ) {
    super();
  }

  eq(other: InlineChunkToolWidget): boolean {
    return (
      this.spec.address === other.spec.address &&
      this.spec.click === other.spec.click &&
      this.spec.fill === other.spec.fill &&
      this.spec.value === other.spec.value &&
      this.lineFrom === other.lineFrom
    );
  }

  toDOM(view: EditorView): HTMLElement {
    const wrap = document.createElement("span");
    wrap.className = "domvec-chunk-inline-tool";
    wrap.dataset.address = this.spec.address;

    const badge = document.createElement("span");
    badge.className = "domvec-chunk-inline-badge";
    badge.textContent = "tool";
    wrap.appendChild(badge);

    if (this.spec.fill !== undefined) {
      const lbl = document.createElement("span");
      lbl.className = "domvec-chunk-inline-label";
      lbl.textContent = this.spec.fill || "field";
      wrap.appendChild(lbl);

      const inp = document.createElement("input");
      inp.type = "text";
      inp.className = "domvec-chunk-inline-input";
      inp.placeholder = "value…";
      inp.value = this.spec.value || "";
      inp.addEventListener("mousedown", (e) => e.stopPropagation());
      inp.addEventListener("change", () => {
        const nextObj = {
          chunk: {
            cid: this.spec.cid,
            fill: this.spec.fill,
            address: this.spec.address,
            value: inp.value,
            act: true,
            chunks: false,
          },
        };
        const curLine = view.state.doc.lineAt(this.lineFrom);
        view.dispatch({
          changes: { from: curLine.from, to: curLine.to, insert: JSON.stringify(nextObj) },
        });
      });
      wrap.appendChild(inp);

      const go = document.createElement("button");
      go.type = "button";
      go.className = "domvec-chunk-inline-btn";
      go.textContent = "↵ apply";
      go.addEventListener("mousedown", (e) => {
        e.preventDefault();
        e.stopPropagation();
        chunkCellStats.enacted++;
        chunkCellStats.last_address = this.spec.address;
        void this.onEnact(this.spec.address, "type", inp.value);
      });
      wrap.appendChild(go);
    } else {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "domvec-chunk-inline-btn";
      btn.textContent = `▶ ${this.spec.click || "press"}`;
      btn.title = this.spec.address;
      btn.addEventListener("mousedown", (e) => {
        e.preventDefault();
        e.stopPropagation();
        chunkCellStats.enacted++;
        chunkCellStats.last_address = this.spec.address;
        void this.onEnact(this.spec.address, "press");
      });
      wrap.appendChild(btn);
    }

    chunkCellStats.inline_tools_drawn++;
    return wrap;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

class InlineChunkMediaWidget extends WidgetType {
  constructor(private alt: string, private src: string) {
    super();
  }

  eq(other: InlineChunkMediaWidget): boolean {
    return this.alt === other.alt && this.src === other.src;
  }

  toDOM(): HTMLElement {
    const wrap = document.createElement("span");
    wrap.className = "domvec-chunk-inline-media";
    const isLocal = /^(?:data:image\/|blob:|app:|https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?\/media\/)/i.test(this.src);
    if (isLocal) {
      const img = document.createElement("img");
      img.className = "domvec-chunk-media-thumb";
      img.src = this.src;
      img.alt = this.alt;
      img.referrerPolicy = "no-referrer";
      wrap.appendChild(img);
    } else {
      const tag = document.createElement("span");
      tag.className = "domvec-chunk-inline-badge";
      tag.textContent = `▣ ${this.alt || "media"}`;
      tag.title = this.src;
      wrap.appendChild(tag);
    }
    return wrap;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

/**
 * CM6 extension active when the cursor is INSIDE a ` ```chunk ` fence (`G-456`, `G-480` / `P-W7`):
 * renders interactive tool-cell controls beside each `{"chunk": ...}` affordance line and
 * inline media previews beside `![alt](src)` lines while keeping raw markdown directly editable!
 */
export function chunkCellExtension(
  onEnact: (address: string, action: string, value?: string) => Promise<any>,
) {
  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      constructor(view: EditorView) {
        this.decorations = this.build(view);
      }
      update(u: ViewUpdate) {
        if (u.docChanged || u.selectionSet || u.viewportChanged) {
          this.decorations = this.build(u.view);
        }
      }
      build(view: EditorView): DecorationSet {
        if ((window as any).__domvecPlantNoChunkCell) return Decoration.none;
        const doc = view.state.doc;
        const text = doc.toString();
        if (!text.includes("```chunk")) return Decoration.none;
        const curLine0 = doc.lineAt(view.state.selection.main.head).number - 1;
        const fences = findFences(text).filter((f) => /^chunk$/i.test(f.lang));
        const items: { pos: number; deco: Decoration }[] = [];
        const allowMedia = !(window as any).__domvecPlantNoChunkMedia;

        for (const f of fences) {
          // Only decorate inline tool & media widgets while cursor is INSIDE this chunk fence
          // (when cursor is outside, Live Preview renders `chunkBlockProcessor` page view).
          if (curLine0 < f.openLine || curLine0 > f.closeLine) continue;
          const parsed = parseChunkFence(f.body);
          if (allowMedia) {
            for (const m of parsed.mediaSpecs) {
              const docLineNo = f.openLine + 2 + m.lineOffset;
              if (docLineNo < 1 || docLineNo > doc.lines) continue;
              const ln = doc.line(docLineNo);
              items.push({
                pos: ln.to,
                deco: Decoration.widget({
                  side: 1,
                  widget: new InlineChunkMediaWidget(m.alt, m.src),
                }),
              });
            }
          }
          for (const spec of parsed.toolSpecs) {
            const docLineNo = f.openLine + 2 + spec.lineOffset; // 1-based CM6 line number
            if (docLineNo < 1 || docLineNo > doc.lines) continue;
            const ln = doc.line(docLineNo);
            items.push({
              pos: ln.to,
              deco: Decoration.widget({
                side: 1,
                widget: new InlineChunkToolWidget(spec, ln.from, ln.to, onEnact),
              }),
            });
          }
        }
        items.sort((a, b) => a.pos - b.pos);
        const builder = new RangeSetBuilder<Decoration>();
        for (const it of items) builder.add(it.pos, it.pos, it.deco);
        return builder.finish();
      }
    },
    { decorations: (v) => v.decorations },
  );
}

/**
 * Cursor-exit handler for ` ```chunk ` fences (`G-456` + `G-449` rule):
 * executes any `{"chunk": {..., "act": true}}` affordance queued while editing inside
 * the chunk fence and clears the transient `"act": true` flag.
 */
export async function executeChunkFenceOnExit(
  app: App,
  onEnact: (address: string, action: string, value?: string) => Promise<any>,
  file: TFile,
  fence: Fence,
): Promise<number> {
  if ((window as any).__domvecPlantNoChunkCell) return 0;
  const parsed = parseChunkFence(fence.body);
  const pending = parsed.toolSpecs.filter((s) => s.act && s.address);
  if (!pending.length) return 0;

  let ran = 0;
  for (const spec of pending) {
    const action = spec.fill !== undefined ? "type" : "press";
    await onEnact(spec.address, action, spec.value);
    chunkCellStats.enacted++;
    chunkCellStats.last_address = spec.address;
    ran++;
  }

  // Clear `"act": true` after firing on cursor-exit so re-entering doesn't double-fire.
  await app.vault.process(file, (text) => {
    const curFence = findFences(text).find((x) => x.openLine === fence.openLine && /^chunk$/i.test(x.lang));
    if (!curFence) return text;
    const bodyLines = curFence.body.split("\n").map((ln) => {
      const tr = ln.trim();
      if (!tr.startsWith("{") || !tr.endsWith("}")) return ln;
      try {
        const o = JSON.parse(tr);
        if (o?.chunk?.act) {
          delete o.chunk.act;
          return JSON.stringify(o);
        }
      } catch {
        /* keep */
      }
      return ln;
    });
    const all = text.split("\n");
    return [
      ...all.slice(0, curFence.openLine + 1),
      ...bodyLines,
      ...all.slice(curFence.closeLine),
    ].join("\n");
  });

  return ran;
}
