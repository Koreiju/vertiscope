/**
 * The chat INPUT CELL (2026-11-24, 2026-11-27 `G-444`, `G-452`, `G-453`):
 *
 * A ```chat block in any note draws a collapsible system-prompt bar (defaulting
 * to `domvec/ego.md`'s `## System prompt`, editable per cell) and a prompt
 * input. Enter streams the reply into the cell as the model writes it; when it
 * ends, the turn -- the prompt quoted, then the reply -- is written into the
 * note ABOVE the block, so the conversation is the note's own markdown and the
 * input stays at its foot. Emitted ```tool blocks in replies execute in-place
 * (`G-453`), and `Chat.send(prompt, note=...)` from Python kernels streams
 * live into the target note (`streamPromptIntoNote`, `G-452`).
 *
 * In trie terms: the cell reads its `vault://` page above the fence (plus
 * `domvec/ego.md`'s system prompt) and writes one section into it per turn;
 * nothing reaches the model except through the note. Planted
 * `__domvecPlantChatStrip`: no cell (the block stays raw) and the browser
 * cell's hover strip returns.
 */
import { closeOpenFence } from "./streamtext";
import type { App, MarkdownPostProcessorContext, TFile } from "obsidian";
import { EditorView } from "@codemirror/view";
import { DEFAULT_EGO_SYSTEM_PROMPT } from "./cockpit";
import { findFences } from "./fences";
import { hashCell, inOutput, outputAfter } from "./outputs";

const NL = String.fromCharCode(10);
/** Context sent with a turn, from the foot of the note above the cell. */
const CONTEXT_CHARS = 4000;

export interface ChatStreamMeta {
  session?: string;
  pins?: { cid: string; url: string; title?: string; markdown: string }[];
  history?: { user: string; assistant: string }[];
  system?: string;
  /** The reply ends with its first Python cell, or where it opens one, which the writer then writes. */
  oneCell?: boolean | "open";
  /** A step within a turn: not searched for, not a tool call. */
  toolRound?: boolean;
  /** 324 g: the person changed the cell that many steps back; its reply reads so now, and what came after is forgotten. */
  back?: { steps: number; reply?: string };
}

export interface ChatCellHost {
  pins?: (path: string) => { cid: string; url: string; title?: string; markdown: string }[];
  extra?: (path: string) => Promise<string[]>;
  systemPrompt?: () => string;
  markdownViews?: () => any[];
  /** 324: how a cell the chat writes is put right and run, as any cell of the note is. */
  snap?: (note: string, code: string) => Promise<string>;
  run?: (note: string, line: number, code: string) => Promise<any>;
  /** 324 b: the cell the chat opened at `line`, written in place as any cell is (lists, JEV, snaps); what it holds, or null. */
  write?: (note: string, line: number, talk: { session: string; said: string; back?: { steps: number } }, stop?: AbortSignal) => Promise<string | null>;
  /** 324 g: a cell that ran clean and was left as it was, kept for later ones to be written from. */
  keep?: (note: string, cell: string) => Promise<void>;
  /** The note is open in an editor, so that a cell can be written in it. */
  shown?: (note: string) => boolean;
}

export const chatCellStats = {
  turns: 0,
  cells: 0,
  stopped: 0,
  programmatic: 0,
  tool_replies: 0,
  asked: "",   // what a step of a turn was last asked, as the chat read it
  last: null as null | {
    prompt: string;
    context_chars: number;
    history_turns?: number;
    pins?: number;
    system_chars?: number;
    tokens: number;
    ms: number;
    written: boolean;
  },
};
(window as any).__domvecChatCell = chatCellStats;

/** The cell in a reply: to its closing fence, or to a second comment, which is the next step (`cell_writer.ended`). */
export function cellIn(reply: string): { at: number; code: string } | null {
  const m = /```(?:python|py)[ \t]*\n/.exec(reply);
  if (!m) return null;
  const code: string[] = [];
  for (const l of reply.slice(m.index + m[0].length).split(NL)) {
    if (l.trimStart().startsWith("```") || l.startsWith("#") && code.some((x) => x.trim() && !x.startsWith("#"))) break;
    code.push(l);
  }
  const text = code.join(NL).trimEnd();
  return text.trim() ? { at: m.index, code: text } : null;
}
const STEPS = 8;        // cells in one turn nobody sits at
const SHOWN = 1400;     // characters of a result that go back to the chat

/** A note's outputs, cut to their start: a page of results would push the question out of a small model's window. */
export const shortOutputs = (md: string, most = 400): string =>
  md.replace(/<!-- nb-output[^>]*-->\n([\s\S]*?)<!-- \/nb-output -->/g, (_all, out: string) => (out.trim().length > most ? out.trim().slice(0, most) + " …" : out.trim()));

/**
 * One turn (324: "see the chat agent be able to autonomously generate some of the code-as-tool examples"). The chat's words
 * stream into the note above its cell. A Python cell it writes ends that step: the cell is snapped, runs in the note like any
 * other, and what it showed goes back; the chat goes on until it answers without a cell. `waits`: after each cell the person
 * says how it goes on (`goOn`). Planted `__domvecPlantChatOneStep`: the first cell stands unrun, as before;
 * `__domvecPlantChatNoWait`: it goes on by itself.
 */
async function converse(app: App, f: TFile, hintLine: number | undefined, prompt: string, context: string[], meta: ChatStreamMeta,
                        stream: ChatStream, host: ChatCellHost | undefined, on: () => void, signal?: AbortSignal, waits = false): Promise<string> {
  const acts = !!host?.run && !(window as any).__domvecPlantChatOneStep;
  const open = acts && host!.write && host!.shown?.(f.path) && !(window as any).__domvecPlantChatFree;   // planted: it types its cells alone
  const oneCell = open ? "open" as const : acts;
  let said = "", ask = prompt, heard = prompt, last = false, back: ChatStreamMeta["back"];
  const ran = new Set<string>(), steps: Step[] = [];
  for (let step = 0; ; step++) {
    const live = noteStream(app, f, hintLine, heard || null, host);
    let reply = "", failed = false;
    chatCellStats.asked = ask;
    try {
      reply = await stream(ask, step ? [] : context, (t) => { on(); live.push(t); }, signal,
        step ? { session: meta.session, system: meta.system, oneCell, toolRound: true, ...(back ? { back } : {}) } : { ...meta, oneCell });
      if (signal?.aborted) { reply = reply.trimEnd() + " *(stopped)*"; chatCellStats.stopped++; }
    } catch (err) { failed = true; reply = "*the chat did not answer: " + String((err as Error).message || err) + "*"; }
    const begun = open && !failed && !signal?.aborted ? /```(?:python|py)[ \t]*\n\s*$/.exec(reply) : null;
    if (last) {   // the person asked for the answer: a cell it begins after all is left out
      await live.end(begun ? reply.slice(0, begun.index) : reply);
      return said + NL + NL + reply;
    }
    if (begun) {
      await live.end(reply.slice(0, begun.index) + "```python" + NL + NL + "```");
      const line = await lineOfCell(app, f, "", host);
      const code = line < 0 ? null : await host!.write!(f.path, line, { session: meta.session || "default", said: reply }, signal);
      said += (said ? NL + NL : "") + reply + (code || "") + NL + "```";
      if (!code?.trim()) return said;   // stopped, or the reader's own words stand there
      if (waits && !(window as any).__domvecPlantChatNoWait) {
        steps.push({ heard: step ? heard : "", said: reply, code });
        const go = await goOn(app, f, prompt, steps, host!, meta.session || "default", signal);
        if (!go) return said;
        ({ ask, heard, last, back } = go);
        continue;
      }
      heard = "";
      if (ran.has(code) || step + 1 >= STEPS) { await noteStream(app, f, hintLine, null, host).end("*(" + (ran.has(code) ? "the same cell again" : STEPS + " cells") + ": stopped here)*"); return said; }
      ran.add(code);
      const next = await shownBy(app, f, code, host!, signal);
      if (next === null) return said;
      if (ranClean) await host!.keep?.(f.path, kept({ heard, said: reply, code }));
      ask = next;
      continue;
    }
    heard = "";
    const cell = acts && !failed && !signal?.aborted ? cellIn(reply) : null;
    let code = cell?.code || "";
    if (cell) {   // nothing after the cell: what follows it would be guessed, not seen
      if (host!.snap) code = (await host!.snap(f.path, code).catch(() => code)).trimEnd();
      reply = reply.slice(0, cell.at) + "```python" + NL + code + NL + "```";
    }
    await live.end(reply);
    said += (said ? NL + NL : "") + reply;
    if (!cell || step + 1 >= STEPS || ran.has(code)) return said;   // the same cell again would show the same again
    ran.add(code);
    const next = await shownBy(app, f, code, host!, signal);
    if (next === null) return said;
    ask = next;
  }
}

/** The cell with what it was for in its first line. */
const kept = (s: Step) => (/^#/.test(s.code) ? "" : "# " + (s.said.split(NL).filter((l) => l.trim() && !l.includes("```")).pop() || "").trim() + NL) + s.code.trim();
let ranClean = false;   // the last cell run by a chat: no error, and nothing it asked for was missing

/** A cell the chat wrote: what the person had said for it, the chat's words up to its fence, and the cell. */
interface Step { heard: string; said: string; code: string }
const codeOf = (cell: string) => cell.split(NL).filter((l) => l.trim() && !/^\s*#/.test(l)).join(NL);

/**
 * 324 g: "it waits after each cell: Tab for the next one, Escape for the answer". Before it goes on it reads the turn as it stands
 * in the note. A cell that was changed counts as the chat's own, and what came after it is taken out and written again; where
 * only its comment was changed, the cell itself is written again from it. Words typed below the last cell are read first.
 * Null: stopped.
 *
 * In trie terms: the turn's cells are the note's own addresses, read again at each step; nothing else is kept of them.
 */
async function goOn(app: App, f: TFile, prompt: string, steps: Step[], host: ChatCellHost, session: string, signal?: AbortSignal): Promise<{ ask: string; heard: string; last: boolean; back?: ChatStreamMeta["back"] } | null> {
  let shown = await shownBy(app, f, steps[steps.length - 1].code, host, signal);
  while (shown !== null) {
    const clean = ranClean, got = await person(f.path, signal);
    const ed = (host.markdownViews?.() || []).find((v: any) => v?.file?.path === f.path && v.getMode?.() === "source" && v.editor)?.editor;
    if (!got || !ed) return null;
    const text: string = ed.getValue(), lines = text.split(NL), all = findFences(text);
    const foot = all.find((x) => x.lang === "chat")?.openLine ?? lines.length;
    const top = lines.slice(0, foot).lastIndexOf("> **You** " + prompt.split(NL)[0]);
    const cells = all.filter((x) => /^py/i.test(x.lang) && x.openLine > top && x.openLine < foot && !inOutput(lines, x.openLine));
    const under = (c: { closeLine: number }) => (outputAfter(lines, c.closeLine)?.closeLine ?? c.closeLine) + 1;
    const at = top < 0 || cells.length < steps.length ? -1 : steps.findIndex((s, k) => cells[k].body.trimEnd() !== s.code.trimEnd());
    if (at < 0) {
      const below = cells.length < steps.length ? "" : shortOutputs(lines.slice(under(cells[steps.length - 1]), foot).join(NL)).trim();
      if (clean && cells.length >= steps.length) await host.keep?.(f.path, kept(steps[steps.length - 1]));
      return { ask: [shown, below, got.said, got.last && ANSWER].filter(Boolean).join(NL + NL), heard: got.said, last: got.last };
    }
    const cell = cells[at], now = cell.body.trimEnd(), gone = steps.slice(at + 1), notes = now.split(NL).filter((l) => /^#/.test(l)).join(NL);
    if (gone.length) ed.replaceRange("", { line: under(cell), ch: 0 }, { line: under(cells[steps.length - 1]), ch: 0 });
    steps.length = at + 1;
    const heard = [...gone.map((s) => s.heard), got.said].filter(Boolean).join(NL);
    if (notes && codeOf(now) === codeOf(steps[at].code)) {   // only the comment: the cell is written again from it
      ed.replaceRange(notes + NL, { line: cell.openLine + 1, ch: 0 }, { line: cell.closeLine, ch: 0 });
      const code = await host.write!(f.path, cell.openLine, { session, said: steps[at].said, back: { steps: gone.length } }, signal);
      if (!code?.trim()) return null;
      steps[at].code = code;
      shown = await shownBy(app, f, code, host, signal);
      continue;
    }
    steps[at].code = now;
    const out = outputAfter(lines, cell.closeLine);   // played since: a click is not made twice
    shown = out && out.attrs.hash === await hashCell(now) ? told(out.attrs.status !== "error", lines.slice(out.openLine + 1, out.closeLine).join(NL)) : await shownBy(app, f, now, host, signal);
    if (shown === null) return null;
    return { ask: [shown, heard, got.last && ANSWER].filter(Boolean).join(NL + NL), heard, last: got.last, back: { steps: gone.length, reply: steps[at].said + now + NL + "```" } };
  }
  return null;
}
const ANSWER = "Answer in words now.";

/** The turns under way, by note: how each is stopped and, while it waits, how the person says it goes on. */
const under_way = new Map<string, { stop: AbortController; go?: (a: { said: string; last: boolean } | null) => void }>();
const ASK = "Ask about this note -- Enter sends, Shift+Enter for a new line";
const NEXT = "Tab: the next cell. Escape: the answer. Or say what it should know first, then Enter.";

/** A chat cell as its note's turn stands: free, busy, or waiting for the person. */
function dress(box: HTMLElement): void {
  const turn = under_way.get(box.dataset.path || ""), input = box.querySelector(".domvec-chat-cell-input") as HTMLTextAreaElement | null, stop = box.querySelector(".domvec-chat-stop") as HTMLElement | null;
  if (!input || !stop) return;
  input.disabled = !!turn && !turn.go;
  input.placeholder = turn?.go ? NEXT : ASK;
  if (turn && !(window as any).__domvecPlantNoStop) stop.show(); else stop.hide();
}
function dressAll(path: string, empty: boolean): void {
  for (const box of Array.from(document.querySelectorAll(`.domvec-chat-cell[data-path="${CSS.escape(path)}"]`)) as HTMLElement[]) {
    dress(box);
    const input = box.querySelector(".domvec-chat-cell-input") as HTMLTextAreaElement | null;
    if (!input || !empty) continue;
    input.value = "";
    if (document.activeElement === document.body && input.offsetParent) input.focus({ preventScroll: true });   // never taken from where the person types
  }
}

/** What the person says at the chat cell once a cell has run. Null: stopped. */
function person(path: string, signal?: AbortSignal): Promise<{ said: string; last: boolean } | null> {
  const turn = under_way.get(path);
  if (!turn || signal?.aborted) return Promise.resolve(null);
  return new Promise((r) => {
    turn.go = (a) => { turn.go = undefined; dressAll(path, true); r(a); };
    signal?.addEventListener("abort", () => turn.go?.(null), { once: true });
    dressAll(path, true);
  });
}

/** What a cell showed, as the chat reads it. */
const told = (ok: boolean, shown: string): string => {
  const s = shown.trim();
  return (ok ? "The cell showed:" : "The cell stopped:") + NL + NL + (s ? s.slice(0, SHOWN) + (s.length > SHOWN ? " …" : "") : "nothing");
};

/** Run the chat's cell where it stands; what it showed, as the chat reads it. Null when it is gone or was stopped. */
async function shownBy(app: App, f: TFile, code: string, host: ChatCellHost, signal?: AbortSignal): Promise<string | null> {
  const line = await lineOfCell(app, f, code, host);
  if (line < 0) return null;   // the reader took it away
  chatCellStats.cells++;
  const got = await host.run!(f.path, line, code);
  if (signal?.aborted || !got) return null;
  ranClean = !!got.ok && !got.stop;
  return told(!!got.ok, String(got.ok ? got.markdown || [got.stdout, got.value].filter((x: any) => x != null && String(x) !== "None").join(NL) : String(got.error || "").trim().split(NL).slice(-3).join(NL)));
}

/** The line of the last cell with this code above the chat fence. */
async function lineOfCell(app: App, f: TFile, code: string, host?: ChatCellHost): Promise<number> {
  const v = (host?.markdownViews ? host.markdownViews() : []).find((x: any) => x?.file?.path === f.path && x.getMode?.() === "source" && x.editor);
  const text: string = v ? v.editor.getValue() : await app.vault.read(f);
  return findFences(text).filter((x) => /^py/i.test(x.lang) && x.body.trimEnd() === code.trimEnd()).pop()?.openLine ?? -1;
}

/** Parse optional `system:` override inside a ```chat fence body (`G-452`). */
export function parseChatFenceSystem(src: string): string {
  const trimmed = String(src || "").trim();
  if (!trimmed) return "";
  const m = /^system:\s*([\s\S]*)$/i.exec(trimmed);
  return (m ? m[1] : trimmed).trim();
}

/** Split markdown above a ```chat fence into base cells/prose and prior `> **You**` turns (G-444). */
export function splitInlineTurns(above: string): { base: string; history: { user: string; assistant: string }[] } {
  const lines = above.split(/\r?\n/);
  const baseLines: string[] = [];
  const history: { user: string; assistant: string }[] = [];
  let i = 0;
  while (i < lines.length) {
    if (lines[i].startsWith("> **You** ")) {
      const uLines = [lines[i].slice("> **You** ".length)];
      i++;
      while (i < lines.length && lines[i].startsWith(">")) {
        uLines.push(lines[i].replace(/^>\s?/, ""));
        i++;
      }
      while (i < lines.length && !lines[i].trim()) i++;
      const aLines: string[] = [];
      let inFence = false;
      while (i < lines.length) {
        if (!inFence && lines[i].startsWith("> **You** ")) break;
        if (/^\s*(`{3,}|~{3,})/.test(lines[i])) inFence = !inFence;
        aLines.push(lines[i]);
        i++;
      }
      const u = uLines.join(NL).trim(), a = shortOutputs(aLines.join(NL)).trim();
      if (u && a) history.push({ user: u, assistant: a });
      continue;
    }
    baseLines.push(lines[i]);
    i++;
  }
  return { base: baseLines.join(NL).trim(), history };
}

async function persistChatSystemToNote(
  app: App,
  file: TFile | null,
  lineStart: number | undefined,
  customSys: string,
): Promise<void> {
  if (!file) return;
  const F = "`".repeat(3);
  await app.vault.process(file, (t) => {
    const lines = t.split(NL);
    let open = lineStart !== undefined && lines[lineStart]?.trim().startsWith(F + "chat") ? lineStart : -1;
    if (open < 0) open = lines.findIndex((l) => /^```chat\b/.test(l.trim()));
    if (open < 0) return t;
    let close = open + 1;
    while (close < lines.length && !lines[close].trim().startsWith(F)) close++;
    if (close >= lines.length) return t;
    const body = customSys.trim() ? [`system: ${customSys.trim()}`] : [];
    return [...lines.slice(0, open + 1), ...body, ...lines.slice(close)].join(NL);
  });
}

type ChatStream = (prompt: string, ctx: string[], on: (t: string) => void, signal?: AbortSignal, meta?: ChatStreamMeta) => Promise<string>;

export function chatCell(
  app: App,
  stream: ChatStream,
  hostCtx?: ChatCellHost,
) {
  return (src: string, el: HTMLElement, ctx: MarkdownPostProcessorContext) => {
    if ((window as any).__domvecPlantChatStrip) { el.createEl("pre", { text: src }); return; }
    const box = el.createDiv({ cls: "domvec-chat-cell" });
    box.dataset.path = ctx.sourcePath || "";

    const egoDefault = () => (hostCtx?.systemPrompt ? hostCtx.systemPrompt() : DEFAULT_EGO_SYSTEM_PROMPT) || DEFAULT_EGO_SYSTEM_PROMPT;
    let customSys = parseChatFenceSystem(src);
    let sysInput: HTMLTextAreaElement | null = null;
    let sysBadge: HTMLElement | null = null;

    const out = box.createDiv({ cls: "domvec-chat-cell-out" });
    const input = box.createEl("textarea", { cls: "domvec-chat-cell-input" });
    input.rows = 2;
    const stop = box.createEl("button", { cls: "domvec-chat-stop", text: "■ stop" });
    stop.onclick = () => { under_way.get(box.dataset.path!)?.stop.abort(); };
    dress(box);

    // Placed after `input` in DOM order (with CSS `order: -1` so it renders at the top)
    // so `.domvec-chat-cell textarea` queries (`G-422`, `G-436`, `G-442`) always hit `input` first!
    if (!(window as any).__domvecPlantNoChatSysUI) {
      const sysWrap = box.createDiv({ cls: "domvec-chat-sys" });
      const sysBar = sysWrap.createDiv({ cls: "domvec-chat-sys-bar" });
      sysBadge = sysBar.createSpan({
        cls: "domvec-chat-sys-toggle",
        text: customSys ? "⚙ system prompt · custom" : "⚙ system prompt · ego default",
      });
      const resetBtn = sysBar.createEl("button", { cls: "domvec-chat-sys-reset", text: "use ego default" });
      if (!customSys) resetBtn.hide();
      const sysBody = sysWrap.createDiv({ cls: "domvec-chat-sys-body" });
      sysBody.hide();
      sysInput = sysBody.createEl("textarea", { cls: "domvec-chat-sys-input" });
      sysInput.rows = 4;
      sysInput.value = customSys || egoDefault();
      let open = false;
      sysBadge.onclick = () => {
        open = !open;
        if (open && !customSys && sysInput) sysInput.value = egoDefault();
        if (open) sysBody.show(); else sysBody.hide();
      };
      sysInput.addEventListener("change", () => {
        const val = (sysInput?.value || "").trim();
        const def = egoDefault().trim();
        customSys = val && val !== def ? val : "";
        if (sysBadge) sysBadge.setText(customSys ? "⚙ system prompt · custom" : "⚙ system prompt · ego default");
        if (customSys) resetBtn.show(); else resetBtn.hide();
        const f = app.vault.getAbstractFileByPath(ctx.sourcePath) as TFile | null;
        const info = ctx.getSectionInfo(el);
        void persistChatSystemToNote(app, f, info?.lineStart, customSys);
      });
      resetBtn.onclick = (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        customSys = "";
        if (sysInput) sysInput.value = egoDefault();
        if (sysBadge) sysBadge.setText("⚙ system prompt · ego default");
        resetBtn.hide();
        const f = app.vault.getAbstractFileByPath(ctx.sourcePath) as TFile | null;
        const info = ctx.getSectionInfo(el);
        void persistChatSystemToNote(app, f, info?.lineStart, "");
      };
    }
    input.addEventListener("keydown", async (e: KeyboardEvent) => {
      const now = under_way.get(box.dataset.path!);
      if (now?.go && !e.shiftKey && (e.key === "Tab" || e.key === "Enter" || e.key === "Escape")) {
        e.preventDefault(); e.stopPropagation();
        now.go({ said: input.value.trim(), last: e.key === "Escape" });
        return;
      }
      if (e.key !== "Enter" || e.shiftKey) return;
      e.preventDefault(); e.stopPropagation();
      const prompt = input.value.trim();
      if (!prompt || now) return;
      out.setText("");
      const stopper = new AbortController();
      under_way.set(box.dataset.path!, { stop: stopper });
      dressAll(box.dataset.path!, false); dress(box);
      const f = app.vault.getAbstractFileByPath(ctx.sourcePath) as TFile | null;
      const info = ctx.getSectionInfo(el);
      const text = f ? await app.vault.read(f) : "";
      const above = info ? text.split(NL).slice(0, info.lineStart).join(NL) : text;
      const { base, history } = splitInlineTurns(above);
      const extra = hostCtx?.extra ? await hostCtx.extra(ctx.sourcePath).catch(() => []) : [];
      const context = [...(base ? [shortOutputs(base).slice(-CONTEXT_CHARS)] : []), ...extra];
      const pins = hostCtx?.pins ? hostCtx.pins(ctx.sourcePath) : [];
      const effectiveSystem = (sysInput && customSys ? sysInput.value.trim() : customSys) || egoDefault();
      const t0 = performance.now(); let tokens = 0, reply = "";
      const meta: ChatStreamMeta = { session: ctx.sourcePath || "default", pins, history, ...(effectiveSystem ? { system: effectiveSystem } : {}) };
      if (f) reply = await converse(app, f, info?.lineStart, prompt, context, meta, stream, hostCtx, () => { tokens++; }, stopper.signal, true).catch((err) => "*the chat did not answer: " + String((err as Error).message || err) + "*");
      else {
        try { reply = await stream(prompt, context, (t) => { tokens++; out.appendText(t); }, stopper.signal, meta); }
        catch (err) { reply = "*the chat did not answer: " + String((err as Error).message || err) + "*"; out.setText(reply); }
      }
      const written = !!f;
      chatCellStats.turns++;
      if (written) {
        window.dispatchEvent(new CustomEvent("domvec-tool-view", { detail: { tool: "chat", url: ctx.sourcePath } }));
      }
      chatCellStats.last = {
        prompt,
        context_chars: above.trim() ? above.slice(-CONTEXT_CHARS).length : context.join("").length,
        history_turns: history.length,
        pins: pins.length,
        system_chars: effectiveSystem.length,
        tokens,
        ms: Math.round(performance.now() - t0),
        written,
      };
      under_way.delete(box.dataset.path!);
      input.value = ""; dress(box); dressAll(box.dataset.path!, true);
    });
  };
}

/** The ONE place a reply lives is the note (2026-11-28: "stream everything into
 *  the markdown cell"): the turn is written above the ```chat fence on the first
 *  token and rewritten as tokens arrive (at most every STREAM_MS), so a ``` block
 *  in the reply renders as its own cell while it streams. The cell's box keeps
 *  no copy. Planted `__domvecPlantStreamAppend`: each rewrite is appended
 *  instead of replacing the stream's previous state -- the reply lands twice. */
const STREAM_MS = 150;
export const chatStreamStats = { writes: 0, turns: 0 };
(window as any).__domvecChatStream = chatStreamStats;
function noteStream(app: App, f: TFile, hintLine: number | undefined, prompt: string | null, hostCtx?: ChatCellHost) {
  const head = prompt === null ? NL : "> **You** " + prompt.split(NL).join(NL + "> ") + NL + NL;   // null: the turn goes on under its last cell
  const turnOf = (said: string) => head + said.trim() + NL + NL;
  let acc = "", prev = "", timer = 0, chain: Promise<unknown> = Promise.resolve();
  const anchor = { at: -1 };
  const box = () => Array.from(document.querySelectorAll(`.domvec-chat-cell[data-path="${CSS.escape(f.path)}"] .domvec-chat-cell-out`)) as HTMLElement[];
  const flush = (said: string) => {
    const turn = turnOf(said), was = (window as any).__domvecPlantStreamAppend ? "" : prev; prev = turn;
    chain = chain.then(() => writeTurnAboveChatFence(app, f, hintLine, turn, hostCtx?.markdownViews, was, anchor)).then(() => { chatStreamStats.writes++; });
    return chain;
  };
  for (const b of box()) b.setText("");
  return {
    push(tok: string) {
      acc += tok;
      if (!timer) timer = window.setTimeout(() => { timer = 0; void flush(closeOpenFence(acc) + " …"); }, prev ? STREAM_MS : 0);
    },
    async end(reply: string): Promise<boolean> {
      if (timer) { window.clearTimeout(timer); timer = 0; }
      await chain;
      const said = (window as any).__domvecPlantReplyFlat ? reply.split("`".repeat(3)).join("'".repeat(3)) : reply;
      await flush(said);
      chatStreamStats.turns++;
      return true;
    },
  };
}

export async function writeTurnAboveChatFence(
  app: App,
  f: TFile,
  hintLine: number | undefined,
  turn: string,
  markdownViews?: () => any[],
  prev = "",
  anchor?: { at: number },
): Promise<boolean> {
  const F = "`".repeat(3);
  const patch = (t: string): { next: string; ok: boolean } => {
    // PLUGIN_GOAL 250: a reply may itself hold ```chat / ```chunk fences. A
    // stream that re-searched "the first ```chat fence" on every rewrite found
    // the one INSIDE its own reply and re-inserted itself above it -- a cascade
    // of nested half-turns. The stream owns one span of the note; rewrite that
    // span where it was written. Planted `__domvecPlantStreamRefind` restores the re-search.
    if (anchor && prev && anchor.at >= 0 && !(window as any).__domvecPlantStreamRefind) {
      let at = t.slice(anchor.at, anchor.at + prev.length) === prev ? anchor.at : -1;
      if (at < 0) { const near = t.lastIndexOf(prev, anchor.at + prev.length); at = near >= 0 ? near : t.indexOf(prev); }
      if (at >= 0) { anchor.at = at; return { next: t.slice(0, at) + turn + t.slice(at + prev.length), ok: true }; }
    }
    const lines = t.split(NL);
    // The fence moves down as the turn grows: find it again rather than trust the hint.
    let at = hintLine !== undefined && lines[hintLine] !== undefined && lines[hintLine].trim().startsWith(F + "chat") && !prev
      ? hintLine
      : lines.findIndex((l) => /^```chat\b/.test(l.trim()));
    if (at < 0) return { next: t, ok: false };
    let head = lines.slice(0, at).join(NL) + (at > 0 ? NL : "");
    const tail = lines.slice(at).join(NL);
    // A streamed turn replaces its own previous state, so it is in the note once.
    if (prev && head.endsWith(prev)) head = head.slice(0, head.length - prev.length);
    if (anchor) anchor.at = head.length;
    return { next: head + turn + tail, ok: true };
  };
  const openView = (markdownViews ? markdownViews() : app.workspace.getLeavesOfType("markdown").map((l) => l.view as any))
    .find((v: any) => v?.file?.path === f.path && v.getMode?.() === "source" && v.editor);
  if (openView?.editor) {
    const ed = openView.editor;
    const before = ed.getValue();
    const { next, ok } = patch(before);
    if (ok && next !== before) {
      let a = 0;
      while (a < before.length && a < next.length && before[a] === next[a]) a++;
      let b = 0;
      while (b < before.length - a && b < next.length - a && before[before.length - 1 - b] === next[next.length - 1 - b]) b++;
      ed.replaceRange(next.slice(a, next.length - b), ed.offsetToPos(a), ed.offsetToPos(before.length - b));
      if (typeof openView.save === "function") await openView.save();
      return true;
    }
  }
  let wrote = false;
  await app.vault.process(f, (t) => {
    const { next, ok } = patch(t);
    wrote = ok;
    return next;
  });
  return wrote;
}

/** Programmatically stream a prompt into `path`'s ```chat cell (`Chat.send` in Python, `G-452`). */
export async function streamPromptIntoNote(
  app: App,
  path: string,
  prompt: string,
  stream: (prompt: string, ctx: string[], on: (t: string) => void, signal?: AbortSignal, meta?: ChatStreamMeta) => Promise<string>,
  hostCtx?: ChatCellHost,
  systemOverride?: string,
): Promise<string> {
  const cleanPrompt = String(prompt || "").trim();
  if (!path || !cleanPrompt) return "";
  let f = app.vault.getAbstractFileByPath(path) as TFile | null;
  if (!f) {
    const slash = path.lastIndexOf("/");
    if (slash > 0 && !app.vault.getAbstractFileByPath(path.slice(0, slash))) {
      await app.vault.createFolder(path.slice(0, slash)).catch(() => undefined);
    }
    const base = path.split("/").pop()!.replace(/\.md$/i, "");
    f = await app.vault.create(path, `# ${base}${NL}${NL}\`\`\`chat${NL}\`\`\`${NL}`);
  } else {
    await ensureChatFence(app, null, path);
  }
  const text = await app.vault.read(f);
  const lines = text.split(NL);
  const openIdx = lines.findIndex((l) => /^```chat\b/.test(l.trim()));
  let closeIdx = openIdx >= 0 ? openIdx + 1 : -1;
  while (closeIdx >= 0 && closeIdx < lines.length && !lines[closeIdx].trim().startsWith("```")) closeIdx++;
  const fenceSrc = openIdx >= 0 && closeIdx > openIdx ? lines.slice(openIdx + 1, closeIdx).join(NL) : "";
  const above = openIdx >= 0 ? lines.slice(0, openIdx).join(NL) : text;
  const { base, history } = splitInlineTurns(above);
  const extra = hostCtx?.extra ? await hostCtx.extra(path).catch(() => []) : [];
  const context = [...(base ? [shortOutputs(base).slice(-CONTEXT_CHARS)] : []), ...extra];
  const pins = hostCtx?.pins ? hostCtx.pins(path) : [];
  const egoSys = (hostCtx?.systemPrompt ? hostCtx.systemPrompt() : DEFAULT_EGO_SYSTEM_PROMPT) || DEFAULT_EGO_SYSTEM_PROMPT;
  const effectiveSystem = (systemOverride || "").trim() || parseChatFenceSystem(fenceSrc) || egoSys;

  const t0 = performance.now();
  let tokens = 0;
  const reply = await converse(app, f, openIdx >= 0 ? openIdx : undefined, cleanPrompt, context,
    { session: path, pins, history, ...(effectiveSystem ? { system: effectiveSystem } : {}) }, stream, hostCtx, () => { tokens++; });
  const written = true;
  chatCellStats.turns++;
  chatCellStats.programmatic++;
  if (written) {
    window.dispatchEvent(new CustomEvent("domvec-tool-view", { detail: { tool: "chat", url: path } }));
  }
  chatCellStats.last = {
    prompt: cleanPrompt,
    context_chars: above.trim() ? above.slice(-CONTEXT_CHARS).length : context.join("").length,
    history_turns: history.length,
    pins: pins.length,
    system_chars: effectiveSystem.length,
    tokens,
    ms: Math.round(performance.now() - t0),
    written,
  };
  return reply;
}

/** Ensure `path` ends with a single ```chat cell, scroll it into view, and focus its input (G-424, G-443). */
export async function ensureChatFence(app: App, root: HTMLElement | null, path: string): Promise<boolean> {
  const f = app.vault.getAbstractFileByPath(path) as TFile | null;
  if (!f) return false;
  const has = (t: string) => new RegExp("(^|\n)" + "`".repeat(3) + "chat([ \t]*\r?\n|$)").test(t);
  const add = (t: string) => t.replace(/\s*$/, "") + NL + NL + "```chat" + NL + "```" + NL;
  const cmEl = root?.querySelector(".cm-editor") as HTMLElement | null;
  const cm = cmEl ? EditorView.findFromDOM(cmEl) : null;
  if (cm) {
    const t = cm.state.doc.toString();
    const keep = t.replace(/\s*$/, "").length;
    const ins = has(t) ? "" : add(t).slice(keep);
    cm.dispatch({ ...(ins ? { changes: { from: keep, to: t.length, insert: ins } } : {}),
                  effects: EditorView.scrollIntoView(ins ? keep + ins.length : t.length, { y: "end" }) });
    if (ins) {
      const mdView = app.workspace.getLeavesOfType("markdown")
        .map((l) => l.view as any)
        .find((v) => v?.file?.path === f.path && (!root || v.containerEl === root || root.contains(v.containerEl)));
      if (typeof mdView?.save === "function") await mdView.save();
      else await app.vault.modify(f, cm.state.doc.toString());
    }
  } else {
    await app.vault.process(f, (t) => has(t) ? t : add(t));
  }
  if (!root) return true;
  for (let i = 0; i < 40; i++) {
    const ta = root.querySelector(".domvec-chat-cell-input") as HTMLTextAreaElement | null;
    if (ta) { ta.scrollIntoView({ block: "nearest" }); ta.focus(); return true; }
    await new Promise((r) => setTimeout(r, 100));
  }
  return false;
}

/** G-424 superseded in placement by G-443 (2026-11-27): `+ chat` now lives in
 *  the standardized bottom cell bar (`cellbar.ts`). Planted
 *  `__domvecPlantCornerPlusChat` restores the corner badge. */
export function plusChat(app: App, card: HTMLElement, path: string): void {
  if (!(window as any).__domvecPlantCornerPlusChat || (window as any).__domvecPlantNoPlusChat || card.querySelector(":scope > .domvec-plus-chat")) return;
  const b = card.createDiv({ cls: "domvec-plus-chat", text: "+chat" });
  b.setAttr("aria-label", "add a chat cell to this note");
  b.addEventListener("mousedown", (e) => e.stopPropagation(), true);
  b.onclick = () => { void ensureChatFence(app, card, path); };
}
