/**
 * The sensor runs in an ISOLATED WORLD of the browser cell's page, not in the
 * page's main world (2026-10-06).
 *
 * Two of the user's demands meet here. "Latency should be single digit
 * millisecond" (2026-10-06): the drain is PUSHED on `console.debug` from the
 * task that folded it, but only when that function is the browser's own --
 * a page that wraps it (error reporters do, and send what they log) gets no
 * signal, and its overlay waited for the 1.2 s poll. Wikipedia and DuckDuckGo
 * both wrap it: measured 0 pushed drains in a session spent on them, and
 * `mutation_to_host` 1,088-1,259 ms on the ddg results page. And "zero
 * contact with the page itself" (2026-10-04): the main world is the page's
 * own realm, where `window.__domvecSensor` is listed by
 * `Object.getOwnPropertyNames(window)` and every builtin the sensor calls is
 * one the page may have patched (`.design/research/2026-10-04-sensor-contact.md`).
 *
 * An isolated world shares the page's DOM -- MutationObservers, shadow roots,
 * computed style, events dispatched to its nodes -- and nothing else: its own
 * `window` globals, its own `JSON`, `MutationObserver`, and `console`. Probed
 * live on he.wikipedia.org with the page's `console.debug` wrapped: in world
 * 999 `window.__domvecSensor` read `undefined`, `console.debug` was native,
 * its message reached the cell's `console-message`, round trip 21 ms.
 *
 * <webview> offers `executeJavaScript` in the main world only; its
 * webContents (reached through `@electron/remote`, which Obsidian ships)
 * offers `executeJavaScriptInIsolatedWorld`. This routes the cell's
 * `executeJavaScript` there, once, so every reader of the sensor -- the drain,
 * the scan, panels, overlays, the checks -- reads the same handle in the same
 * world. `executeJavaScriptMain` keeps the page's own realm for the rare read
 * that wants the PAGE's state (a fixture's counter), and the plant
 * `main-world` restores the old routing for a check's planted arm.
 *
 * In trie terms: nothing about the map changes. The fold reads the same DOM
 * and writes the same addresses; what moves is WHERE the folding code lives,
 * which is out of the page's sight.
 */

/** One world for every reader of the sensor (any id other than 0, the main world). */
export const WORLD = 1029;

export interface IsolationStats {
  isolated: number;
  fallbacks: number;
  lastFallback: string;
  /** Sync `fromId` lookups made, and calls that reused one. */
  lookups?: number;
  cached?: number;
  /** Renderer time blocked inside the synchronous remote call: total, worst, and calls over 100 ms. */
  blockedMs?: number;
  blockedMax?: number;
  blocked100?: number;
  /** In-page scripts that took over 500 ms end to end: {ms, at (epoch), code}. */
  slow?: { ms: number; at: number; code: string }[];
}

export const isolation: IsolationStats = { isolated: 0, fallbacks: 0, lastFallback: "" };

let remote: any = undefined;
function remoteModule(): any {
  if (remote !== undefined) return remote;
  try { remote = (window as any).require("@electron/remote"); }
  catch { remote = null; }
  return remote;
}

/** Route `wv.executeJavaScript` into the isolated world; idempotent. */
export function isolate(wv: any, planted: () => boolean = () => false): void {
  if (!wv || wv.__domvecIsolated) return;
  const main = wv.executeJavaScript.bind(wv);
  wv.executeJavaScriptMain = main;
  wv.executeJavaScript = (code: string, gesture?: boolean) => {
    if (planted()) return main(code, gesture);
    const r = remoteModule();
    if (!r) {
      // No remote at all: the old routing, counted, never silent.
      isolation.fallbacks++;
      isolation.lastFallback = "no @electron/remote";
      return main(code, gesture);
    }
    let wc: any = null;
    try {
      // Looked up once per webContents, not per call: `fromId` is a SYNCHRONOUS IPC to the
      // main process, and while main loads a page each one blocked the renderer -- 2.3 s of
      // `invoke` in a 62 s profile, frames frozen 0.6-9.7 s (2026-12-06). Planted
      // `__domvecPlantRemoteEachCall`: looked up on every call, as before.
      const id = wv.getWebContentsId();
      if (wv.__domvecWcId === id && wv.__domvecWc && !(window as any).__domvecPlantRemoteEachCall) { wc = wv.__domvecWc; isolation.cached = (isolation.cached || 0) + 1; }
      else { wc = r.webContents.fromId(id); wv.__domvecWc = wc; wv.__domvecWcId = id; isolation.lookups = (isolation.lookups || 0) + 1; }
    } catch (e) {
      // Not attached yet. NOT the main world: a sensor booted there and
      // another in the isolated world would be two folds of one page.
      isolation.lastFallback = String(e).slice(0, 120);
      return Promise.reject(new Error("webview not attached: " + isolation.lastFallback));
    }
    if (!wc || typeof wc.executeJavaScriptInIsolatedWorld !== "function") {
      isolation.fallbacks++;
      isolation.lastFallback = "no executeJavaScriptInIsolatedWorld";
      return main(code, gesture);
    }
    isolation.isolated++;
    // How long the renderer is BLOCKED by this call: the remote call is a synchronous IPC to
    // main, and returns only once main has taken it (a page loading in main makes it wait).
    const t0 = performance.now();
    // The result crosses back as an @electron/remote proxy whose every property read is another
    // synchronous IPC (650 ms of sendSync per 90 s idle inside absorbDrain, 2026-12-18). So the page
    // returns JSON and it is parsed here, once. Indirect eval keeps the code's global scope.
    // Planted `__domvecPlantRemoteProxyResults`: the proxy back.
    const asJson = !(window as any).__domvecPlantRemoteProxyResults;
    const wrapped = asJson ? "Promise.resolve((0,eval)(" + JSON.stringify(code) + ")).then(function(v){return v===undefined?'\\u0000u':JSON.stringify(v)})" : code;
    const raw = wc.executeJavaScriptInIsolatedWorld(WORLD, [{ code: wrapped }], !!gesture);
    const p = asJson ? Promise.resolve(raw).then((s: any) => (s === "\u0000u" ? undefined : typeof s === "string" ? JSON.parse(s) : s)) : raw;
    const blocked = performance.now() - t0;
    isolation.blockedMs = (isolation.blockedMs || 0) + blocked;
    if (blocked > (isolation.blockedMax || 0)) isolation.blockedMax = Math.round(blocked);
    if (blocked > 100) isolation.blocked100 = (isolation.blocked100 || 0) + 1;
    // Freeze forensics: an in-page script that runs long, with what it was and when (epoch ms),
    // lined up against the lag audit's at_epoch. Last 20 kept.
    Promise.resolve(p).then(() => {
      const ms = performance.now() - t0;
      if (ms > 500) { const slow = (isolation.slow ||= []); slow.push({ ms: Math.round(ms), at: Math.round(performance.timeOrigin + t0), code: String(code).slice(0, 60) }); slow.splice(0, Math.max(0, slow.length - 20)); }
    }, () => undefined);
    return p;
  };
  wv.__domvecIsolated = true;
}
