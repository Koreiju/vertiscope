/**
 * Continuous, zero-UI-chrome observability of user interactions, input-to-paint
 * latency (INP), visible rAF frame hitches, V8 longtasks, and sidecar HTTP
 * in-flight / slow / timed-out calls (`G-495`, `PLUGIN_GOAL` 244 & 246).
 *
 * Exposes `window.__domvecLag` for CDP tools (`live_health`, `app_anomalies`,
 * `hang_watch`, `lag_watch`) and periodically flushes compact deltas to the
 * sidecar (`POST /lag_events`) so MCP sees real user interactions and timeouts
 * even when Obsidian was launched without `--remote-debugging-port` or right
 * before the renderer main thread stalls.
 */

import type { App } from "obsidian";

export interface InteractionRec {
  id: number;
  seq: number;
  at: number;
  type: string;
  target: string;
  trusted: boolean;
  key?: string;
  count: number;
  input_delay_ms: number;
  handler_ms: number;
  to_paint_ms: number | null;
  paint_throttled?: boolean;
  calls: { id: number; route: string; ms: number | null; status: number | string; timed_out: boolean }[];
  max_hitch_ms: number;
}

export interface InFlightCall {
  id: number;
  seq: number;
  at: number;
  method: string;
  route: string;
  interaction_id: number | null;
  interaction_target: string | null;
  startedPerf: number;
}

export interface CompletedCall {
  id: number;
  seq: number;
  at: number;
  method: string;
  route: string;
  ms: number;
  status: number | string;
  ok: boolean;
  timed_out: boolean;
  aborted: boolean;
  network_error: boolean;
  error?: string;
  interaction_id: number | null;
  interaction_target: string | null;
}

export interface HitchRec {
  seq: number;
  at: number;
  gap_ms: number;
  interaction_id: number | null;
  interaction_target: string | null;
  in_flight: string[];
}

export interface LongTaskRec {
  seq: number;
  at: number;
  duration_ms: number;
  name: string;
  interaction_id: number | null;
  interaction_target: string | null;
}

export interface LagEpisode {
  seq: number;
  at: number;
  kind: "inp" | "frame_hitch" | "sidecar_slow" | "sidecar_timeout" | "sidecar_error" | "preview";
  severity_ms: number;
  summary: string;
  interaction?: { id: number; type: string; target: string; trusted: boolean; to_paint_ms: number | null; input_delay_ms: number; handler_ms: number };
  call?: { id: number; method: string; route: string; ms: number; status: number | string; timed_out: boolean; error?: string };
  hitch_ms?: number;
  in_flight_n: number;
  context: { nodes: number; links: number; panels: number; cards: number; browsing: string; reader_idle_ms: number };
}

function pct(sorted: number[], p: number): number | null {
  if (!sorted.length) return null;
  return Math.round(sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] * 10) / 10;
}

/** 2026-12-05 (hang_watch, 300 s idle): `getCurrentWindow()` and
 *  `isMinimized()` are each a SYNCHRONOUS IPC to the main process, and this ran
 *  every frame -- 120 s of 300 s inside `sendSync`. The handle is taken once and
 *  the answer is held for a second. Planted `__domvecPlantSyncRemoteEveryFrame`. */
let remoteWin: any = undefined, minAt = 0, minWas = false;
function isWindowThrottled(): boolean {
  if (typeof document !== "undefined" && document.visibilityState === "hidden") return true;
  const plant = !!(window as any).__domvecPlantSyncRemoteEveryFrame;
  const now = performance.now();
  if (!plant && now - minAt < 1000) return minWas;
  try {
    if (plant || remoteWin === undefined) remoteWin = (window as any).require?.("electron")?.remote?.getCurrentWindow?.() || null;
    minWas = !!(remoteWin && typeof remoteWin.isMinimized === "function" && remoteWin.isMinimized());
  } catch { remoteWin = null; minWas = false; }
  minAt = now;
  return minWas;
}

function describeTarget(app: App, ev: Event): string {
  const path: any[] = typeof (ev as any).composedPath === "function" ? (ev as any).composedPath() : [ev.target];
  let subCell = "";
  for (const el of path) {
    if (!el || typeof el !== "object" || !el.classList) continue;
    const cl = el.classList;
    if (!subCell) {
      if (cl.contains("domvec-tool-cell")) subCell = "tool-cell";
      else if (cl.contains("domvec-chunk-cell") || cl.contains("domvec-surface")) subCell = "chunk-cell";
      else if (cl.contains("domvec-chat-cell") || cl.contains("domvec-chat-wrap")) subCell = "chat-cell";
      else if (cl.contains("domvec-nb-browser")) subCell = "browser-cell";
      else if (cl.contains("domvec-code-fence") || cl.contains("HyperMD-codeblock")) subCell = "code-fence";
      else if (cl.contains("domvec-ret") || cl.contains("domvec-retrieval")) subCell = "retrieval";
    }
    if (cl.contains("domvec-craft-box") || cl.contains("domvec-craft")) return "craft";
    if (cl.contains("domvec-search3d")) {
      const tag = String(el.tagName || "").toLowerCase();
      return tag === "input" ? "search3d:input" : "search3d";
    }
    if (cl.contains("domvec-bb")) {
      const addr = (el.querySelector?.(".domvec-bb-addr")?.textContent || "").trim().slice(0, 48);
      return addr ? `billboard:${addr}` : "billboard";
    }
    if (cl.contains("domvec-plane-card") || (el.dataset && el.dataset.notePath)) {
      const note = String(el.dataset?.notePath || el.dataset?.note || el.querySelector?.(".domvec-card-title")?.textContent || "card").trim().slice(0, 60);
      return subCell ? `plane-card:${note}#${subCell}` : `plane-card:${note}`;
    }
    if (cl.contains("domvec-pipebox")) return "pipebox";
    if (cl.contains("domvec-graph-btn") || (el.tagName === "BUTTON" && el.closest?.(".domvec-graph-bar,.domvec-browser-bar"))) {
      const txt = String(el.textContent || el.getAttribute?.("aria-label") || "btn").trim().slice(0, 28);
      return `bar-btn:${txt}`;
    }
    if (String(el.tagName || "").toUpperCase() === "WEBVIEW") return "browser-webview";
    if (cl.contains("domvec-browser-bar")) return "browser-bar";
    if (cl.contains("domvec-chunk-outline") || cl.contains("domvec-chunk-pin")) return "browser-overlay";
    if (String(el.tagName || "").toUpperCase() === "CANVAS") {
      const gv: any = (app.workspace.getLeavesOfType("domvec-graph-view")[0] as any)?.view;
      const hn: any = gv?.hoveredNode || gv?.lastHover;
      if (hn && hn.id) {
        const lv = String(hn.level || "node");
        const label = String(hn.url || hn.id).slice(0, 48);
        return `3d-canvas:${lv}:${label}`;
      }
      return gv && el.closest?.(".workspace-leaf-content[data-type='domvec-graph-view']") ? "3d-canvas" : "canvas";
    }
    if (cl.contains("workspace-tab-header")) {
      const t = String(el.textContent || "").trim().slice(0, 36);
      return t ? `tab:${t}` : "tab";
    }
  }
  const mdLeaf: any = app.workspace.activeLeaf;
  const fpath = mdLeaf?.view?.file?.path;
  if (fpath) return subCell ? `note:${fpath}#${subCell}` : `note:${fpath}`;
  const t0: any = ev.target;
  const tag = String(t0?.tagName || "window").toLowerCase();
  return subCell ? `${tag}#${subCell}` : tag;
}

export class LagProbe {
  private seq = 0;
  private nextInteractionId = 1;
  private nextCallId = 1;
  private interactions: InteractionRec[] = [];
  private inFlight = new Map<number, InFlightCall>();
  private calls: CompletedCall[] = [];
  private routeStats = new Map<string, { n: number; times: number[]; timeouts: number; errors: number; slow_500ms: number }>();
  private hitches: HitchRec[] = [];
  private longtasks: LongTaskRec[] = [];
  private frameSamples: { at: number; gap: number; throttled: boolean }[] = [];
  private episodes: LagEpisode[] = [];
  private lastActiveInteraction: InteractionRec | null = null;
  private disposers: (() => void)[] = [];
  private rafId = 0;
  private flushTimer = 0;
  private lastFlushedSeq = 0;
  private flushing = false;
  private rawFetch: typeof fetch;

  constructor(
    private app: App,
    private sidecarBase: () => string,
    rawFetch: typeof fetch,
  ) {
    this.rawFetch = rawFetch;
    this.installDomListeners();
    this.installPerfObservers();
    this.installFrameLoop();
    this.watchHover();
    this.flushTimer = window.setInterval(() => { void this.flushToSidecar(); }, 1500);
  }

  private plantedOff(): boolean {
    return !!(window as any).__domvecPlantNoLagProbe;
  }

  private bumpSeq(): number {
    this.seq += 1;
    return this.seq;
  }

  private uiContext() {
    let nodes = 0, links = 0, panels = 0, cards = 0, browsing = "";
    try {
      const gv: any = (this.app.workspace.getLeavesOfType("domvec-graph-view")[0] as any)?.view;
      const d = gv?.graph?.graphData?.();
      if (d) { nodes = d.nodes?.length || 0; links = d.links?.length || 0; }
      panels = gv?.billboards?.size || 0;
      cards = document.querySelectorAll(".domvec-plane-card").length;
      const bv: any = (this.app.workspace.getLeavesOfType("domvec-browser-view")[0] as any)?.view;
      browsing = String(bv?.shownUrl?.() || bv?.webview?.getURL?.() || "").slice(0, 120);
    } catch { /* ignore */ }
    return { nodes, links, panels, cards, browsing, reader_idle_ms: Date.now() - ((window as any).__domvecReaderAt || 0) };
  }

  private pushRing<T>(arr: T[], item: T, cap: number) {
    arr.push(item);
    if (arr.length > cap) arr.splice(0, arr.length - cap);
  }

  private recordEpisode(ep: Omit<LagEpisode, "seq" | "in_flight_n" | "context">) {
    if (this.plantedOff()) return;
    const full: LagEpisode = {
      seq: this.bumpSeq(),
      in_flight_n: this.inFlight.size,
      context: this.uiContext(),
      ...ep,
    };
    this.pushRing(this.episodes, full, 120);
  }

  private activeInteraction(withinMs = 2000): InteractionRec | null {
    const cur = this.lastActiveInteraction;
    if (!cur) return null;
    if (Date.now() - cur.at > withinMs) return null;
    return cur;
  }

  noteAct(gesture: string, arg?: unknown): InteractionRec | null {
    if (this.plantedOff()) return null;
    const now = Date.now();
    const t0 = performance.now();
    const argStr = arg === undefined || arg === null ? "" : `:${String(typeof arg === "string" ? arg : JSON.stringify(arg)).slice(0, 36)}`;
    const rec: InteractionRec = {
      id: this.nextInteractionId++,
      seq: this.bumpSeq(),
      at: now,
      type: "act",
      target: `act:${gesture}${argStr}`,
      trusted: false,
      count: 1,
      input_delay_ms: 0,
      handler_ms: 0,
      to_paint_ms: null,
      calls: [],
      max_hitch_ms: 0,
    };
    this.lastActiveInteraction = rec;
    this.pushRing(this.interactions, rec, 200);
    this.measureToPaint(rec, t0);
    return rec;
  }

  private measureToPaint(rec: InteractionRec, originPerf: number) {
    const throttledStart = isWindowThrottled();
    let settled = false;
    const fallback = window.setTimeout(() => {
      if (settled) return;
      settled = true;
      rec.paint_throttled = true;
      rec.to_paint_ms = Math.round((performance.now() - originPerf) * 10) / 10;
    }, 5000);
    window.requestAnimationFrame(() => {
      window.setTimeout(() => {
        if (settled) return;
        settled = true;
        window.clearTimeout(fallback);
        const ms = Math.max(0, Math.round((performance.now() - originPerf) * 10) / 10);
        rec.to_paint_ms = ms;
        rec.paint_throttled = throttledStart || isWindowThrottled();
        rec.seq = this.bumpSeq();
        if (!rec.paint_throttled && ms >= 120) {
          this.recordEpisode({
            at: Date.now(),
            kind: "inp",
            severity_ms: ms,
            summary: `${rec.type} on ${rec.target} took ${ms} ms to next paint (delay ${rec.input_delay_ms} ms, sync ${rec.handler_ms} ms)`,
            interaction: {
              id: rec.id, type: rec.type, target: rec.target, trusted: rec.trusted,
              to_paint_ms: ms, input_delay_ms: rec.input_delay_ms, handler_ms: rec.handler_ms,
            },
          });
        }
      }, 0);
    });
  }

  private installDomListeners() {
    const events = ["pointerdown", "click", "contextmenu", "dblclick", "keydown", "input", "wheel"] as const;
    for (const type of events) {
      const fn = (ev: Event) => {
        if (this.plantedOff()) return;
        const tStart = performance.now();
        const ts = typeof ev.timeStamp === "number" && ev.timeStamp > 0 && ev.timeStamp <= tStart + 50 ? ev.timeStamp : tStart;
        const inputDelay = Math.max(0, Math.round((tStart - ts) * 10) / 10);
        const target = describeTarget(this.app, ev);
        const now = Date.now();
        const prev = this.interactions[this.interactions.length - 1];

        // Coalesce high-rate wheel bursts on the same surface within 250 ms.
        if (type === "wheel" && prev && prev.type === "wheel" && prev.target === target && now - prev.at < 250) {
          prev.count += 1;
          prev.at = now;
          prev.input_delay_ms = Math.max(prev.input_delay_ms, inputDelay);
          prev.seq = this.bumpSeq();
          this.lastActiveInteraction = prev;
          return;
        }

        const keyName = type === "keydown" ? String((ev as KeyboardEvent).key || "").slice(0, 16) : undefined;
        const rec: InteractionRec = {
          id: this.nextInteractionId++,
          seq: this.bumpSeq(),
          at: now,
          type,
          target,
          trusted: !!ev.isTrusted,
          ...(keyName ? { key: keyName } : {}),
          count: 1,
          input_delay_ms: inputDelay,
          handler_ms: 0,
          to_paint_ms: null,
          calls: [],
          max_hitch_ms: 0,
        };
        this.lastActiveInteraction = rec;
        this.pushRing(this.interactions, rec, 200);

        queueMicrotask(() => {
          rec.handler_ms = Math.max(0, Math.round((performance.now() - tStart) * 10) / 10);
        });
        this.measureToPaint(rec, ts);
      };
      window.addEventListener(type, fn, { capture: true, passive: true });
      this.disposers.push(() => window.removeEventListener(type, fn, { capture: true } as any));
    }
  }

  private installPerfObservers() {
    if (typeof PerformanceObserver === "undefined") return;
    try {
      const obs = new PerformanceObserver((list) => {
        if (this.plantedOff()) return;
        for (const e of list.getEntries() as any[]) {
          const dur = Math.round((e.duration || 0) * 10) / 10;
          if (dur < 50) continue;
          const ix = this.activeInteraction(1500);
          this.pushRing(this.longtasks, {
            seq: this.bumpSeq(),
            at: Date.now(),
            duration_ms: dur,
            name: String(e.name || "longtask").slice(0, 60),
            interaction_id: ix ? ix.id : null,
            interaction_target: ix ? ix.target : null,
          }, 120);
        }
      });
      obs.observe({ entryTypes: ["longtask"] });
      this.disposers.push(() => obs.disconnect());
    } catch { /* longtask unsupported */ }
    // Long animation frames name the SCRIPT behind a freeze (source, invoker,
    // its own time vs. style/layout); longtask only says one happened. Kept
    // in a global ring the lag audit reads by epoch (glitch forensics).
    try {
      const W = window as any;
      W.__domvecLoaf = W.__domvecLoaf || [];
      const loaf = new PerformanceObserver((list) => {
        for (const e of list.getEntries() as any[]) {
          if ((e.duration || 0) < 150) continue;
          const ring = W.__domvecLoaf;
          ring.push({
            at: Math.round(performance.timeOrigin + e.startTime), ms: Math.round(e.duration),
            blocking: Math.round(e.blockingDuration || 0), render_ms: Math.round((e.startTime + e.duration) - (e.renderStart || e.startTime + e.duration)),
            scripts: (e.scripts || []).filter((s: any) => s.duration >= 20).slice(0, 4).map((s: any) => ({
              ms: Math.round(s.duration), inv: String(s.invoker || "").slice(0, 80), type: s.invokerType,
              src: String(s.sourceURL || "").split("/").pop() + ":" + (s.sourceFunctionName || "") + "@" + (s.sourceCharPosition ?? ""),
              layout_ms: Math.round(s.forcedStyleAndLayoutDuration || 0) })),
          });
          ring.splice(0, Math.max(0, ring.length - 40));
        }
      });
      loaf.observe({ type: "long-animation-frame", buffered: false } as any);
      this.disposers.push(() => loaf.disconnect());
    } catch { /* long-animation-frame unsupported */ }
  }

  /**
   * What a hover did wrong, noted as it happens (314: "observe the various behaviors I'm reporting
   * while using the plugin"). Four faults a person sees, measured from the screen and not from the
   * code that places the note: the note away from its node or out of the window; closed within half a
   * second of opening; not there 2.5 s after its node was hovered; the flight sent to 3 other nodes
   * in 3 s. Reads only, four times a second, and nothing at all while no node is hovered.
   */
  private watchHover() {
    let note: HTMLElement | null = null, cid = "", openAt = 0, away = 0, told = false;
    let askedId = "", askedAt = 0, bends = 0, bendsAt = 0;
    const tell = (summary: string, ms: number) => this.recordEpisode({ at: Date.now(), kind: "preview", severity_ms: Math.round(ms), summary });
    const look = () => {
      const v: any = this.app.workspace.getLeavesOfType("domvec-graph-view")[0]?.view;
      if (!v?.graph || this.plantedOff()) return;
      const now = performance.now(), h: HTMLElement | null = v.hoverPopover?.hoverEl?.isConnected ? v.hoverPopover.hoverEl : null;
      if (h !== note) {
        // Replaced by the next node's note is not a fault; gone while its own node is still the one asked for is.
        if (note && !h && now - openAt < 500 && v.hover3dId === cid) tell(`a preview closed ${Math.round(now - openAt)} ms after it opened`, now - openAt);
        note = h; cid = h ? String(v.previewCid || "") : ""; openAt = now; away = 0; told = false;
      } else if (h && !told && now - openAt > 600 && !h.dataset.held && !h.matches(":hover")) {
        const n = v.fastLookupNode(cid), r = (v.canvasEl || v.contentEl).getBoundingClientRect(), b = h.getBoundingClientRect();
        const q = n && v.discOnScreen(r)(n), shown = q && q.x > r.left && q.x < r.right && q.y > r.top && q.y < r.bottom;
        const gap = shown ? Math.hypot(Math.max(b.left - q.x, 0, q.x - b.right), Math.max(b.top - q.y, 0, q.y - b.bottom)) - Math.min(120, q.rad) : 0;
        const out = b.left < -1 || b.top < -1 || b.right > window.innerWidth + 1 || b.bottom > window.innerHeight + 1;
        away = gap > 60 || out ? away + 1 : 0;
        if (away === 3) { told = true; tell(out ? "a preview stood partly outside the window" : `a preview stood ${Math.round(gap)} px from its node`, gap); }
      }
      const id = v.panelsOn === "flyto" ? String(v.hover3dNode?.id && v.hover3dId && v.hover3dNode.level === "chunk" ? v.hover3dId : "") : "";
      if (id !== askedId) { askedId = id; askedAt = now; }
      else if (id && askedAt && now - askedAt > 2500) { askedAt = 0; if (!h) tell("a hovered node showed no preview for 2.5 s", 2500); }
      const b1 = v.agent?.stats?.bends || 0;
      if (now - bendsAt > 3000) { bends = b1; bendsAt = now; }
      else if (b1 - bends >= 3) { tell(`a flight was sent to ${b1 - bends} other nodes in ${Math.round((now - bendsAt) / 100) / 10} s`, now - bendsAt); bends = b1; bendsAt = now; }
    };
    const t = window.setInterval(() => { try { look(); } catch { /* the view is being rebuilt */ } }, 250);
    this.disposers.push(() => window.clearInterval(t));
  }

  private installFrameLoop() {
    let last = performance.now();
    let lastHidden = isWindowThrottled();
    const tick = (nowPerf: number) => {
      const hidden = isWindowThrottled();
      const gap = Math.round((nowPerf - last) * 10) / 10;
      last = nowPerf;
      const throttled = hidden || lastHidden || gap > 950 && document.visibilityState === "hidden";
      lastHidden = hidden;

      if (!this.plantedOff() && gap >= 0) {
        const nowWall = Date.now();
        this.frameSamples.push({ at: nowWall, gap, throttled });
        if (this.frameSamples.length > 4000) this.frameSamples.splice(0, this.frameSamples.length - 4000);

        if (!throttled && gap >= 100) {
          const ix = this.activeInteraction(1500);
          if (ix) ix.max_hitch_ms = Math.max(ix.max_hitch_ms, gap);
          const inflightRoutes = [...this.inFlight.values()].map((c) => c.route).slice(0, 6);
          this.pushRing(this.hitches, {
            seq: this.bumpSeq(),
            at: nowWall,
            gap_ms: gap,
            interaction_id: ix ? ix.id : null,
            interaction_target: ix ? ix.target : null,
            in_flight: inflightRoutes,
          }, 150);
          if (gap >= 180) {
            this.recordEpisode({
              at: nowWall,
              kind: "frame_hitch",
              severity_ms: gap,
              summary: `rAF frame hitch ${gap} ms${ix ? ` during ${ix.type} on ${ix.target}` : ""}${inflightRoutes.length ? `; waiting on ${inflightRoutes.join(", ")}` : ""}`,
              hitch_ms: gap,
              ...(ix ? {
                interaction: {
                  id: ix.id, type: ix.type, target: ix.target, trusted: ix.trusted,
                  to_paint_ms: ix.to_paint_ms, input_delay_ms: ix.input_delay_ms, handler_ms: ix.handler_ms,
                },
              } : {}),
            });
          }
        }
      }
      this.rafId = window.requestAnimationFrame(tick);
    };
    this.rafId = window.requestAnimationFrame(tick);
  }

  async trackFetch(method: string, route: string, init: RequestInit | undefined, exec: () => Promise<Response>): Promise<Response> {
    if (this.plantedOff() || route === "/lag_events") {
      return exec();
    }
    const id = this.nextCallId++;
    const ix = this.activeInteraction(2000);
    const startedPerf = performance.now();
    const startedAt = Date.now();
    const flight: InFlightCall = {
      id,
      seq: this.bumpSeq(),
      at: startedAt,
      method,
      route,
      interaction_id: ix ? ix.id : null,
      interaction_target: ix ? ix.target : null,
      startedPerf,
    };
    this.inFlight.set(id, flight);
    const ixLink = ix ? { id, route, ms: null as number | null, status: "in_flight" as number | string, timed_out: false } : null;
    if (ix && ixLink && ix.calls.length < 16) ix.calls.push(ixLink);

    const recordStat = (ms: number, timedOut: boolean, failed: boolean) => {
      let st = this.routeStats.get(route);
      if (!st) {
        st = { n: 0, times: [], timeouts: 0, errors: 0, slow_500ms: 0 };
        this.routeStats.set(route, st);
      }
      st.n += 1;
      this.pushRing(st.times, ms, 120);
      if (timedOut) st.timeouts += 1;
      if (failed) st.errors += 1;
      if (ms >= 500) st.slow_500ms += 1;
    };

    try {
      const res = await exec();
      const ms = Math.round((performance.now() - startedPerf) * 10) / 10;
      this.inFlight.delete(id);
      const timedOut = res.status === 408 || res.status === 504;
      const failed = !res.ok && res.status !== 404;
      if (ixLink) { ixLink.ms = ms; ixLink.status = res.status; ixLink.timed_out = timedOut; }
      recordStat(ms, timedOut, failed);
      const done: CompletedCall = {
        id, seq: this.bumpSeq(), at: startedAt, method, route, ms,
        status: res.status, ok: res.ok, timed_out: timedOut, aborted: false, network_error: false,
        interaction_id: flight.interaction_id, interaction_target: flight.interaction_target,
      };
      this.pushRing(this.calls, done, 200);
      if (timedOut || res.status >= 500 || ms >= 800) {
        this.recordEpisode({
          at: Date.now(),
          kind: timedOut ? "sidecar_timeout" : res.status >= 500 ? "sidecar_error" : "sidecar_slow",
          severity_ms: ms,
          summary: `${method} ${route} -> ${res.status} in ${ms} ms${flight.interaction_target ? ` (${flight.interaction_target})` : ""}`,
          call: { id, method, route, ms, status: res.status, timed_out: timedOut },
        });
      }
      return res;
    } catch (err: any) {
      const ms = Math.round((performance.now() - startedPerf) * 10) / 10;
      this.inFlight.delete(id);
      const sig: any = init?.signal;
      const reasonName = String(sig?.reason?.name || err?.name || "");
      const errMsg = String(err?.message || err || "fetch error").slice(0, 120);
      const timedOut = reasonName === "TimeoutError" || /timeout|timed out/i.test(errMsg);
      const aborted = !timedOut && ( Boolean(sig?.aborted) || reasonName === "AbortError" );
      const netErr = !timedOut && !aborted;
      const statusLabel = timedOut ? "timeout" : aborted ? "aborted" : "network_error";
      if (ixLink) { ixLink.ms = ms; ixLink.status = statusLabel; ixLink.timed_out = timedOut; }
      recordStat(ms, timedOut, timedOut || netErr);
      const done: CompletedCall = {
        id, seq: this.bumpSeq(), at: startedAt, method, route, ms,
        status: statusLabel, ok: false, timed_out: timedOut, aborted, network_error: netErr,
        error: errMsg,
        interaction_id: flight.interaction_id, interaction_target: flight.interaction_target,
      };
      this.pushRing(this.calls, done, 200);
      if (timedOut || netErr) {
        this.recordEpisode({
          at: Date.now(),
          kind: timedOut ? "sidecar_timeout" : "sidecar_error",
          severity_ms: ms,
          summary: `${method} ${route} ${statusLabel} after ${ms} ms: ${errMsg}${flight.interaction_target ? ` (${flight.interaction_target})` : ""}`,
          call: { id, method, route, ms, status: statusLabel, timed_out: timedOut, error: errMsg },
        });
      }
      throw err;
    }
  }

  private frameWindow(windowMs: number) {
    const cutoff = Date.now() - windowMs;
    const recent = this.frameSamples.filter((s) => s.at >= cutoff);
    const active = recent.filter((s) => !s.throttled).map((s) => s.gap).sort((a, b) => a - b);
    const throttledCount = recent.length - active.length;
    return {
      frames: active.length,
      throttled_frames: throttledCount,
      window_throttled: isWindowThrottled(),
      p50_ms: pct(active, 0.5),
      p95_ms: pct(active, 0.95),
      p99_ms: pct(active, 0.99),
      max_ms: active.length ? active[active.length - 1] : null,
      hitches_100ms: active.filter((g) => g >= 100).length,
      severe_250ms: active.filter((g) => g >= 250).length,
      freezes_1000ms: active.filter((g) => g >= 1000).length,
    };
  }

  private currentInFlight() {
    const nowPerf = performance.now();
    return [...this.inFlight.values()].map((f) => ({
      id: f.id,
      at: f.at,
      method: f.method,
      route: f.route,
      elapsed_ms: Math.round((nowPerf - f.startedPerf) * 10) / 10,
      interaction_id: f.interaction_id,
      interaction_target: f.interaction_target,
    }));
  }

  private summarizeRoutes() {
    const rows: any[] = [];
    for (const [route, st] of this.routeStats) {
      const sorted = [...st.times].sort((a, b) => a - b);
      rows.push({
        route,
        n: st.n,
        p50_ms: pct(sorted, 0.5),
        p95_ms: pct(sorted, 0.95),
        max_ms: sorted.length ? sorted[sorted.length - 1] : null,
        timeouts: st.timeouts,
        errors: st.errors,
        slow_500ms: st.slow_500ms,
      });
    }
    rows.sort((a, b) => (b.timeouts - a.timeouts) || ((b.max_ms || 0) - (a.max_ms || 0)));
    return rows.slice(0, 20);
  }

  snapshot(limit = 20) {
    if (this.plantedOff()) {
      return {
        seq: this.seq, planted_off: true, reader_idle_ms: null,
        frames_10s: { frames: 0, hitches_100ms: 0 }, frames_60s: { frames: 0, hitches_100ms: 0 },
        in_flight: [], interactions: [], episodes: [], hitches: [], longtasks: [],
        slow_or_failed_calls: [], by_route: [], totals: { interactions: 0, timeouts: 0, errors: 0, episodes: 0 },
      };
    }
    const timeouts = this.calls.filter((c) => c.timed_out).length;
    const errors = this.calls.filter((c) => !c.ok && c.status !== 404).length;
    const slowOrFailed = this.calls.filter((c) => c.timed_out || c.network_error || c.ms >= 400 || (typeof c.status === "number" && c.status >= 500));
    return {
      seq: this.seq,
      at: Date.now(),
      reader_idle_ms: (window as any).__domvecReaderAt ? Date.now() - (window as any).__domvecReaderAt : null,
      frames_10s: this.frameWindow(10000),
      frames_60s: this.frameWindow(60000),
      in_flight: this.currentInFlight(),
      interactions: this.interactions.slice(-limit),
      episodes: this.episodes.slice(-limit),
      hitches: this.hitches.slice(-limit),
      longtasks: this.longtasks.slice(-limit),
      slow_or_failed_calls: slowOrFailed.slice(-limit),
      by_route: this.summarizeRoutes(),
      totals: {
        interactions: this.interactions.length,
        calls_recent: this.calls.length,
        timeouts,
        errors,
        episodes: this.episodes.length,
      },
    };
  }

  windowSince(sinceSeq: number) {
    if (this.plantedOff()) return this.snapshot(10);
    return {
      since_seq: sinceSeq,
      seq: this.seq,
      frames_10s: this.frameWindow(10000),
      in_flight: this.currentInFlight(),
      interactions: this.interactions.filter((x) => x.seq > sinceSeq),
      episodes: this.episodes.filter((x) => x.seq > sinceSeq),
      hitches: this.hitches.filter((x) => x.seq > sinceSeq),
      longtasks: this.longtasks.filter((x) => x.seq > sinceSeq),
      calls: this.calls.filter((x) => x.seq > sinceSeq),
    };
  }

  reset() {
    this.interactions = [];
    this.calls = [];
    this.routeStats.clear();
    this.hitches = [];
    this.longtasks = [];
    this.frameSamples = [];
    this.episodes = [];
    this.lastActiveInteraction = null;
    this.bumpSeq();
    return { ok: true, seq: this.seq };
  }

  private async flushToSidecar() {
    if (this.plantedOff() || this.flushing) return;
    if (this.seq === this.lastFlushedSeq && this.inFlight.size === 0) return;
    const base = (this.sidecarBase() || "").trim().replace(/\/+$/, "");
    if (!base) return;
    this.flushing = true;
    const targetSeq = this.seq;
    try {
      const payload = {
        at: Date.now(),
        seq: targetSeq,
        reader_idle_ms: (window as any).__domvecReaderAt ? Date.now() - (window as any).__domvecReaderAt : null,
        frames_10s: this.frameWindow(10000),
        frames_60s: this.frameWindow(60000),
        in_flight: this.currentInFlight(),
        interactions: this.interactions.slice(-25),
        episodes: this.episodes.slice(-25),
        hitches: this.hitches.slice(-20),
        longtasks: this.longtasks.slice(-15),
        slow_or_failed_calls: this.calls
          .filter((c) => c.timed_out || c.network_error || c.ms >= 400 || (typeof c.status === "number" && c.status >= 500))
          .slice(-25),
        by_route: this.summarizeRoutes(),
      };
      await this.rawFetch(`${base}/lag_events`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Domvec-Client": "obsidian-plugin" },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(1500),
      });
      this.lastFlushedSeq = targetSeq;
    } catch {
      /* never disrupt UI when sidecar is down or busy */
    } finally {
      this.flushing = false;
    }
  }

  dispose() {
    for (const d of this.disposers) {
      try { d(); } catch { /* ignore */ }
    }
    this.disposers = [];
    if (this.rafId) window.cancelAnimationFrame(this.rafId);
    if (this.flushTimer) window.clearInterval(this.flushTimer);
  }
}

export function installLagProbe(app: App, sidecarBase: () => string, rawFetch: typeof fetch): LagProbe {
  const w = window as any;
  if (w.__domvecLagInstance && typeof w.__domvecLagInstance.dispose === "function") {
    try { w.__domvecLagInstance.dispose(); } catch { /* ignore */ }
  }
  const probe = new LagProbe(app, sidecarBase, rawFetch);
  w.__domvecLagInstance = probe;
  w.__domvecLag = {
    snapshot: (limit = 20) => probe.snapshot(limit),
    windowSince: (seq = 0) => probe.windowSince(seq),
    reset: () => probe.reset(),
    flush: () => (probe as any).flushToSidecar(),
  };
  return probe;
}
