/**
 * The live checks, run INSIDE the plugin (`G-75`) -- hardware in the loop.
 *
 * Every requirement check in `checks/live.mjs` drives the running app and
 * reads back what it did. From a terminal those checks talk to Obsidian over
 * CDP, which means a check can only be run by something outside the app, and
 * what it saw is visible only in that terminal. Here the same module runs in
 * the plugin's own window: `evaluate` is this window's eval, the results
 * stream into the browser cell's corner box as each check finishes, and the
 * MCP tools start a run and read it through `window.__domvec.verify`.
 *
 * One list of checks, two runners, no copies: `confirm.mjs` is now a client
 * of this same module. A check never reloads the plugin here -- that would
 * end the run that is executing it -- so a runner that must score freshly
 * built code reloads FIRST, from outside, and then asks the plugin to run.
 */

import type { App } from "obsidian";
// @ts-ignore -- plain ESM, bundled by esbuild; typed where it is used below.
import { makeChecks } from "../checks/live.mjs";
import { buildRoot } from "./buildroot";

export interface CheckResult {
  id: string;
  asks: string;
  pass: boolean;
  evidence: any;
  ms: number;
  /** The check's family (checks/live.mjs FAMILIES): the unit a run is grouped by. */
  family?: string;
  /** The compacted test (unit) the check ran in. */
  unit?: string;
  /**
   * Where the check's time went (PLUGIN_GOAL 250, docs/SUITE_COMPACTION.md):
   * the runner's reset before it, the fixed sleeps inside it (every check
   * sleep counts into window.__domvecSlept), and the audits after it.
   */
  phases?: { isolate_ms: number; slept_ms: number; audit_ms: number; prep_ms: number; evals: number };
}

export interface VerifyState {
  run: number;
  running: boolean;
  total: number;
  done: number;
  current: string;
  startedAt: number;
  finishedAt: number;
  results: CheckResult[];
  stoppedBecause: string;
  /** Why the run is waiting now ("" when it is not), how often it paused for
   *  the reader, and how many checks it re-ran because the reader acted in
   *  them (item 98). */
  paused?: string;
  pauses?: number;
  resumed?: number;
  /** What the run read -- "fresh run_…, 12/12 pages seeded" or "working". */
  label: string;
  /** Pages the run's checks stored under a cache-busting timestamp and the
   *  sweep purged afterwards (-1: the sweep could not ask the store). */
  swept?: number;
  /** A fresh-store run's seeding, one row per page it browsed. */
  seed?: { url: string; held: boolean; chunks: number | null; s: number; left?: string }[];
  /**
   * A fresh-store run's PHASE TRACE (`G-89`): the graph's representation as
   * the store fills, sampled while seeding -- one row whenever the mode, the
   * page being seeded or the projector's fitted state changes. What the
   * phase contracts are checked against, in order.
   */
  phases?: { t: number; mode: string; nodes: number; force_nodes: number;
             force_pages: number; multi_parent: number; drains: number;
             fitted: boolean | null; seeding: number }[];
  /** A fresh-store run's teardown: back on the working store, test sidecar gone. */
  teardown?: { sidecar: string; test_sidecar_stopped: boolean } | null;
}

/**
 * The pages a fresh store is filled with, by browsing them in the cell --
 * the product's own capture path. Local fixtures (served on a loopback port)
 * first, then the public pages the checks name: G-78/G-79/G-82 open Radix
 * tree, G-80 opens Trie, G-40/G-16 want books.toscrape; the rest give the
 * projector and the ranking more than one subject to separate.
 */
const SEED_FIXTURES = [
  "inline_prose.html", "mixed_inline.html", "link_family.html",
  "metadata_family.html", "svg_diagram.html", "shadow_catalogue.html",
  // Forty records of one shape: what the merge layer groups (G-27, G-63).
  "records_catalog.html",
];
const SEED_PAGES = [
  "https://en.wikipedia.org/wiki/Radix_tree",
  "https://en.wikipedia.org/wiki/Trie",
  "https://books.toscrape.com/",
  "https://en.wikipedia.org/wiki/B-tree",
  "https://en.wikipedia.org/wiki/Hash_table",
  "https://en.wikipedia.org/wiki/Suffix_tree",
];
/** The test sidecar's port: beside the working one, never instead of it. */
// 8794: the worker is port+100, and 8790+100 is the atlas server's 8890.
const TEST_PORT = 8794;

/**
 * The last run, kept on the WINDOW, which outlives the plugin. A runner that
 * scores freshly built code reloads the plugin; the fresh-store runner
 * reloads it again afterwards to put the plugin back. Held on the Verifier
 * alone, the verdicts vanished from the corner box with that second reload,
 * before anyone had looked at them.
 */
const KEEP = "__domvecLastRun";

/**
 * Which checks a run takes (PLUGIN_GOAL 250, docs/SUITE_COMPACTION.md). Named
 * ids run exactly as named; `tier:<name>` among them adds a whole tier. A full
 * run leaves out tier `legacy` (superseded contracts on retained plants) and,
 * on the working store, tier `fresh` (questions only a fresh store can answer
 * -- G-129 spent 132 s finding "growth out of reach on this store"). Nothing is
 * dropped from the record: a row keeps its latest verdict.
 */
/** A node that is a check's own, not the world's (run 3, 2026-12-06): its scratch notes
 *  (the app's `isOwnDoc`), local fixture pages, and probe pages a check browsed under its
 *  own tag (`?d35=`, `?g93=`, `?b253=`, `?life=`). Checks make and remove these on purpose,
 *  so their nodes coming and going is the check's gesture, not the world returning. */
export function probeNode(url: string, isOwnDoc?: (u: string) => boolean): boolean {
  if (!url) return false;
  if (isOwnDoc && isOwnDoc(url)) return true;
  if (/^https?:\/\/(127\.0\.0\.1|localhost)[:/]/.test(url)) return true;
  return /[?&]([a-z]\d+[a-z]?|life|ret)=/.test(url);
}

export function selectChecks(CHECKS: any[], ids: string[] | undefined, fresh: boolean): any[] {
  const all = ids || [];
  const want = all.filter((i) => !i.startsWith("tier:") && !i.startsWith("family:") && !i.startsWith("unit:"));
  const tiers = new Set(all.filter((i) => i.startsWith("tier:")).map((i) => i.slice(5)));
  // `family:<name>`: one family as a unit, without the tiers a full run leaves out.
  const fams = new Set(all.filter((i) => i.startsWith("family:")).map((i) => i.slice(7)));
  const units = new Set(all.filter((i) => i.startsWith("unit:")).map((i) => i.slice(5)));
  const inTier = (c: any) => !c.tier || tiers.has(c.tier) || (c.tier === "fresh" && fresh);
  if (want.length || tiers.size || fams.size || units.size) {
    // A unit member asked for by id runs inside its UNIT, with only the members asked for:
    // a rerun of failures stays a handful of units, not one check per member (2026-12-06:
    // 172 failed members reran as 172 checks -- "these are supposed to be 30 ish").
    const byCompound = new Map<string, string[]>();
    for (const c of CHECKS) if (want.includes(c.id) && c.tier === "unit-member" && c.compactedInto) {
      const l = byCompound.get(c.compactedInto) || []; l.push(c.id); byCompound.set(c.compactedInto, l);
    }
    const out: any[] = [];
    for (const c of CHECKS) {
      if (byCompound.has(c.id)) { const only = byCompound.get(c.id)!; out.push(Object.assign(Object.create(c), { only, members: only })); continue; }
      if (c.tier === "unit-member" && want.includes(c.id)) continue;
      if (want.includes(c.id) || (c.tier && tiers.has(c.tier)) || ((fams.has(c.family) || units.has(c.unit)) && inTier(c))) out.push(c);
    }
    return out;
  }
  return CHECKS.filter((c: any) => !c.tier || (c.tier === "fresh" && fresh));
}

export class Verifier {
  state: VerifyState = (window as any)[KEEP] || {
    run: 0, running: false, total: 0, done: 0, current: "",
    startedAt: 0, finishedAt: 0, results: [], stoppedBecause: "", label: "",
  };

  constructor(private app: App, private sidecarUrl: () => string) {
    // A run the reload interrupted is not still running; say what ended it.
    if (this.state.running) {
      this.state.running = false;
      this.state.current = "";
      this.state.stoppedBecause = "the plugin was reloaded mid-run";
    }
  }

  /** What a runner hands the check module, provided from inside the app. */
  private env() {
    const app = this.app;
    const SIDECAR = this.sidecarUrl().trim().replace(/\/+$/, "");
    return {
      SIDECAR,
      // Which check is running: a shared recording names its maker by it, and
      // every other check that reads the recording is charged the maker's
      // motion audit (runChecks).
      currentCheck: () => this.currentMember || this.state.current,
      auditMember: (id: string, fn: () => Promise<any>, lagExempt?: string, worldExempt?: string) => this.auditMember(id, fn, lagExempt, worldExempt),
      // The window's own eval, awaited, and handed back BY VALUE -- the
      // same shape CDP's `returnByValue` gives the terminal runner, so a
      // check cannot pass here on a live object it would not get there.
      // Its `timeout` HONOURED, as CDP's is for the terminal runner: an
      // in-app check once waited forever on a request that never answered,
      // and the whole run stood behind it (G-307, G-309; 2026-11-01).
      evaluate: async (code: string, opts?: { timeout?: number }) => {
        (window as any).__domvecEvals = ((window as any).__domvecEvals || 0) + 1;
        const ms = Math.max(1000, Number(opts && opts.timeout) || 600000);
        let timer = 0;
        const timedOut = new Promise((_, reject) => { timer = window.setTimeout(() => reject(new Error(`evaluate timed out after ${ms} ms`)), ms); });
        try {
          const value = await Promise.race([(0, eval)(code), timedOut]);
          return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
        } finally { window.clearTimeout(timer); }
      },
      // The fixture pages the checks browse to, served from the vault's own
      // `tests/fixtures` -- the vault is the repository -- on a loopback
      // port, exactly as the terminal runner serves them.
      serveFixtures: async () => {
        const http = (window as any).require("http");
        const fs = (window as any).require("fs/promises");
        const path = (window as any).require("path");
        const base = (app.vault.adapter as any).basePath || "";
        let dir = path.join(base, "tests", "fixtures");
        // A vault that is NOT the repository (2026-12-05: Downloads\test) has
        // no fixtures: every fixture check loaded "no such fixture" and timed
        // out at 90-130 s each. The repository is the sidecar's launch cwd.
        try { await fs.access(dir); } catch {
          try {
            const pl: any = (app as any).plugins?.getPlugin?.("domvec-bridge");
            // Through the plugin's own client: a bare renderer fetch to the
            // sidecar fails here ("Failed to fetch").
            const h: any = await pl.sidecar.health();
            const cwd = String(h?.launch?.cwd || "");
            if (cwd) { const alt = path.join(cwd, "tests", "fixtures"); await fs.access(alt); dir = alt; }
          } catch { /* the vault's own, missing: reported as 404 per fixture */ }
        }
        const server = http.createServer(async (req: any, res: any) => {
          const name = decodeURIComponent(String(req.url || "/").split("?")[0])
            .replace(/^\/+/, "").replace(/\.\./g, "");
          try {
            const body = await fs.readFile(path.join(dir, name));
            // By extension: a fixture's picture has to load as a picture
            // (D-36's check reads whether the panels' images loaded).
            const ext = String(path.extname(name)).toLowerCase();
            const type = ({ ".svg": "image/svg+xml", ".png": "image/png", ".json": "application/json" } as any)[ext]
              || "text/html; charset=utf-8";
            res.writeHead(200, { "content-type": type });
            res.end(body);
          } catch {
            res.writeHead(404).end("no such fixture");
          }
        });
        await new Promise((r) => server.listen(0, "127.0.0.1", r));
        const port = server.address().port;
        return {
          origin: "http://127.0.0.1:" + port,
          // server.close() waits for every open connection; a webview still
          // showing a fixture (media_kinds.html keeps keep-alive sockets)
          // never lets go, and the whole suite sat on G-99-media 12+ min
          // (2026-11-28, runs 1 and 3). Drop the sockets, and never wait
          // more than 3 s.
          close: () => new Promise((r) => {
            server.close(r);
            try { server.closeIdleConnections?.(); server.closeAllConnections?.(); } catch { /* old node */ }
            setTimeout(r, 3000);
          }),
        };
      },
    };
  }

  /** Every check: id and what it asks. */
  list(): { id: string; asks: string }[] {
    return makeChecks(this.env()).CHECKS.map((c: any) => ({ id: c.id, asks: c.asks }));
  }

  private async sidecarAlive(): Promise<boolean> {
    // Three tries, 15 s each: a long store write on the 32 GB store stalls
    // the sidecar's whole process for seconds (Kuzu holds the interpreter),
    // and one 10 s probe called a busy sidecar dead twice (2026-10-07).
    for (let i = 0; i < 3; i++) {
      try {
        const res = await fetch(this.sidecarUrl().replace(/\/+$/, "") + "/health",
                                { signal: AbortSignal.timeout(15000) });
        if (res.ok) return true;
      } catch { /* try again */ }
    }
    return false;
  }

  /** Start a run and return at once; `state` says how it is going. */
  start(ids?: string[], label = ""): VerifyState {
    if (!this.state.running) { this.armStop(); void this.run(ids, label); }
    return this.state;
  }

  async run(ids?: string[], label = ""): Promise<VerifyState> {
    if (this.state.running) return this.state;
    const { CHECKS, wakeProjector, recordingsReadBy } = makeChecks(this.env());
    this.readsBy = recordingsReadBy || null;
    const chosen = selectChecks(CHECKS, ids, false);
    this.state = {
      run: this.state.run + 1, running: true, total: chosen.length, done: 0,
      current: "", startedAt: Date.now(), finishedAt: 0, results: [],
      stoppedBecause: "", label,
    };
    (window as any)[KEEP] = this.state;
    try {
      await this.runChecks(chosen, wakeProjector);
    } finally {
      this.state.swept = await this.sweepCopies(this.state.startedAt);
      this.readersSwitches();
      this.state.running = false;
      this.state.current = "";
      this.state.finishedAt = Date.now();
    }
    return this.state;
  }

  /** The checks themselves, into `this.state`, which the caller set up. */
  /** Quiet the run waits for after the reader acts, and the most it waits. */
  resumeIdleMs = 30000;
  resumeMaxMs = 30 * 60000;
  /** Planted (item 98): the reader's input ENDS the run, as before. */
  plantStopOnReader = false;

  /** Wait for the reader to stop; false if they never do (or a stop is asked). */
  private async waitForQuiet(): Promise<boolean> {
    const t0 = performance.now();
    this.state.paused = "the reader is using the app";
    this.state.pauses = (this.state.pauses || 0) + 1;
    try {
      while (!this.stopWhy && performance.now() - t0 < this.resumeMaxMs) {
        const idle = Date.now() - ((window as any).__domvecReaderAt || 0);
        if (idle >= this.resumeIdleMs) return true;
        await new Promise((r) => setTimeout(r, 1000));
      }
      return false;
    } finally {
      this.state.paused = "";
    }
  }

  /**
   * Purge the pages this run's checks stored under a cache-busting timestamp
   * (2026-10-30). A check that wants a page captured afresh browses it as
   * `Trie?g245=1792318743`; the store keeps it as a page of its own, and
   * store-wide dedup (one content, one drawn chunk) then made such a copy the
   * LEAD of the real page's chunks -- hovering a chunk on Trie rang a check's
   * copy, not Trie. 451 such pages, 39,309 chunks, had accumulated. Only a
   * query value that is an epoch timestamp (seconds or ms) at or after the
   * run's start is swept: the reader's own pages carry no such thing.
   * Planted (`plantNoSweep`): left in the store, as before.
   */
  plantNoSweep = false;
  private async sweepCopies(since: number): Promise<number> {
    if (this.plantNoSweep) return 0;
    const base = this.sidecarUrl().trim().replace(/\/+$/, "");
    try {
      const res = await fetch(base + "/cypher", { method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ query: "MATCH (p:Page) WHERE p.url CONTAINS '?' RETURN p.url" }),
        // Bounded: a dead worker behind the front held run 39 open with no check in it.
        signal: AbortSignal.timeout(20000) });
      const rows: string[][] = (await res.json()).rows || [];
      const stamped = (u: string) => {
        let q: URLSearchParams;
        try { q = new URL(u).searchParams; } catch { return false; }
        for (const v of q.values()) {
          const m = /^[a-z]?(1[6-9]\d{8})(\d{3})?$/.exec(v);
          if (!m) continue;
          const ms = m[2] ? Number(m[1] + m[2]) : Number(m[1]) * 1000;
          if (ms >= since - 60000) return true;
        }
        return false;
      };
      let n = 0;
      for (const [u] of rows) {
        if (!u || !stamped(u)) continue;
        const r = await fetch(base + "/purge", { method: "POST", headers: { "content-type": "application/json" },
          body: JSON.stringify({ url: u }), signal: AbortSignal.timeout(20000) });
        if (r.ok) n++;
      }
      return n;
    } catch {
      return -1;
    }
  }

  /**
   * Asked to stop: the run ends NOW, not after the check in flight (2026-12-06:
   * "i dont think the stop works" -- it only set a flag read between checks,
   * so a 300 s check ran on, and a plugin reload left the old run going with no
   * handle on it). The check in flight is raced against the stop, the page-side
   * helpers throw on `__domvecRunStopped`, and unloading the plugin stops it.
   * Planted `__domvecPlantStopBetweenChecks`: the old flag-only stop.
   */
  private stopWhy = "";
  private stopNow: ((r: any) => void) | null = null;
  stop(why = "asked to stop"): void {
    this.stopWhy = why;
    if ((window as any).__domvecPlantStopBetweenChecks) return;
    (window as any).__domvecRunStopped = true;
    if (this.state.running) this.state.stoppedBecause = why;
    const s = this.stopNow; this.stopNow = null;
    s?.({ pass: false, evidence: { stopped: why } });
  }
  /** A fresh run starts un-stopped. */
  private armStop(): void { this.stopWhy = ""; (window as any).__domvecRunStopped = false; }
  /**
   * The longest one check may run before it is failed and the run goes on.
   * Run 69 (2026-11-15) sat on G-101 for 44+ minutes; a stop asked meanwhile
   * could never land, because a stop is read only BETWEEN checks. A check
   * past this is a fail with `hung_ms` in its evidence. Planted
   * `plantNoCheckCeiling`: a hung check holds the run for ever, as before.
   *
   * 5 minutes, not 20 (PLUGIN_GOAL 250, docs/SUITE_COMPACTION.md): the
   * slowest check of run 1 (2026-12-06) took 316 s and FAILED; the slowest
   * that passed took 194 s. A check that needs longer says so (`ceilingMs`).
   */
  checkCeilingMs = 5 * 60 * 1000;
  plantNoCheckCeiling = false;
  plantNoLeakAudit = false;
  leakStats = { checks: 0, last: null as any };

  /**
   * Erratic motion, audited through EVERY check (2026-12-01: "watch out for any
   * and all erratic motion throughout a test of all objects and interfaces, 3D,
   * 2D, panels, features, boundaries"). Each frame samples every visible plane
   * card's box, the craft's screen box and the world camera. A FLICKER is a
   * value that leaves and comes straight back -- frame t differs from t-1 by
   * more than the tolerance while t+1 is back within 1 of t-1 -- which no
   * gesture a check drives produces (moves, zooms and jumps are one-way). An
   * object with `minFlickers` or more fails the check with `erratic_motion`.
   * Planted `plantNoMotionAudit`: not watched. `plantMotionJitter`: the
   * first card shakes 1 frame in 2 (the audit's own planted arm, B-248).
   */
  plantNoMotionAudit = false;
  plantMotionJitter = false;
  plantMotionLag = false;
  private motionTmp: any = null;
  motionStats = { checks: 0, flagged: 0, last: null as any };
  /** Each check's motion verdict this run, for charging a recording's readers. */
  private motionById = new Map<string, any>();
  private lastUnit = "";
  /** The module's `recordingsReadBy` for the run in progress. */
  private readsBy: ((id: string) => { key: string; maker: string }[]) | null = null;
  motionTolPx = 3;
  minFlickers = 3;

  /** What the reader can see: plane cards, browse cards, their own notes (the leak audit's snapshot). */
  seenUI(): { cards: string[]; browse: number; notes: string[] } {
    const vis = (sel: string) => Array.from(document.querySelectorAll(sel)).filter((e) => (e as HTMLElement).offsetWidth > 0);
    return {
      cards: vis(".domvec-plane-card").map((c) => (c as HTMLElement).dataset.path || "?"),
      browse: vis(".domvec-browse-card").length,
      notes: (this.app as any).vault.getMarkdownFiles().map((f: any) => f.path)
        .filter((p: string) => !p.startsWith("domvec-checks/") && !p.startsWith("domvec/chunks/")),
    };
  }

  /** The member of a per-family unit now running (its recordings and audits are its own). */
  private currentMember = "";

  /**
   * Run one member of a per-family unit under its OWN motion and leak audit,
   * so a unit's evaluation says which requirement jittered or left UI behind
   * (the user, 2026-12-06: "each finitude of the coarseness contained in the
   * test evaluations"). Recordings it made are charged to its readers by id.
   */
  async auditMember(id: string, fn: () => Promise<any>, lagExempt?: string, worldExempt?: string): Promise<{ result: any; erratic: any[]; lag: any; leaked: any; recording_motion: any[] }> {
    this.currentMember = id;
    const ui0 = this.plantNoLeakAudit ? null : this.seenUI();
    const stop = this.plantNoMotionAudit ? null : this.watchMotion();
    try {
      const result = await fn();
      const m = stop ? stop() : null;
      let erratic = m ? m.erratic : [];
      if (lagExempt) erratic = erratic.filter((e: any) => e.what !== "frames (lag)");
      if (worldExempt) erratic = erratic.filter((e: any) => !/^world nodes returning/.test(e.what));
      if (m) this.motionById.set(id, m);
      let leaked: any = null;
      if (ui0) {
        const ui1 = this.seenUI();
        const l = { cards: ui1.cards.filter((c) => !ui0.cards.includes(c)), browse: Math.max(0, ui1.browse - ui0.browse), notes: ui1.notes.filter((n) => !ui0.notes.includes(n)) };
        if (l.cards.length || l.browse || l.notes.length) leaked = l;
      }
      const recording_motion = this.readsBy && !(window as any).__domvecPlantRecordingUncharged
        ? this.readsBy(id).map((r) => ({ ...r, erratic: (this.motionById.get(r.maker)?.erratic || []).slice(0, 5) })).filter((r) => r.erratic.length) : [];
      return { result, erratic, lag: m ? m.lag : null, leaked, recording_motion };
    } finally { this.currentMember = ""; }
  }

  watchMotion(): () => { frames: number; objects: number; erratic: { what: string; flickers: number; amp: number; at_ms: number[] }[]; lag: any } {
    // 2026-12-05 (hang_watch caught run 1 wedged HERE, in the stop analysis):
    // a series indexed by GLOBAL frame (`s[f] = v`) is a holey array as long as
    // the whole check, and the analysis walked `s.length` for every object ever
    // seen -- tens of thousands of node series x thousands of frames, on the UI
    // thread. Each series now holds only the frames it was drawn in; neighbours
    // count only when their frame numbers are consecutive, which is what the
    // holes test meant. Planted `__domvecPlantMotionHoley`: the holey arrays.
    // Run 7 wedged in the same place with compact series: a long check still
    // stored ~600 samples a frame for tens of thousands of frames. Flicker and
    // shake are now judged ONLINE, each sample against the two before it, in
    // O(1) and with nothing kept but those two -- the same tests, the same
    // adjacency rule. Planted `__domvecPlantMotionHoley`: every sample stored
    // and scanned at stop, as before.
    const holey = !!(window as any).__domvecPlantMotionHoley;
    const series = new Map<string, number[][]>();
    type Live = { a?: number[]; fa: number; b?: number[]; fb: number; flickers: number; amp: number; at: number[]; rev: number; ramp: number; rat: number[] };
    const live = new Map<string, Live>();
    const times: number[] = [];
    let frames = 0, raf = 0, alive = true, brk = false, sawOwnPlant = false;
    const breaks = new Set<number>();   // a frame after a pause the audit took itself: no gap measured
    const own = this.plantMotionJitter || this.plantMotionLag || !!(window as any).__domvecPlantCraftFlicker || !!(window as any).__domvecPlantRawFitFirst || !!(window as any).__domvecPlantGlideRawFit || !!(window as any).__domvecPlantHoleFromFit;
    const t0 = performance.now(); (this as any).motionT0 = t0;
    const put = (k: string, v: number[], f: number) => {
      if (holey) { let s = series.get(k); if (!s) { s = []; series.set(k, s); } s[f] = v; return; }
      let L = live.get(k);
      if (!L) { L = { fa: -9, fb: -9, flickers: 0, amp: 0, at: [], rev: 0, ramp: 0, rat: [] }; live.set(k, L); }
      const a = L.a, b = L.b, c = v;
      if (a && b && L.fb === f - 1 && L.fa === f - 2) {
        for (let d = 0; d < b.length; d++) {
          const out = Math.abs(b[d] - a[d]);
          if (out > this.motionTolPx && Math.abs(c[d] - a[d]) <= 1) { L.flickers++; L.amp = Math.max(L.amp, Math.round(out)); if (L.at.length < 5) L.at.push(times[L.fb]); break; }
        }
        for (let d = 0; d < Math.min(2, c.length); d++) {
          const d1 = b[d] - a[d], d2 = c[d] - b[d];
          if (d1 * d2 < 0 && Math.abs(d1) > 1.5 && Math.abs(d2) > 1.5) { L.rev++; L.ramp = Math.max(L.ramp, Math.round(Math.abs(d2))); if (L.rat.length < 5) L.rat.push(times[f]); break; }
        }
      }
      L.a = b; L.fa = L.fb; L.b = c; L.fb = f;
    };
    const tick = () => {
      if (!alive) return;
      // The audit's own planted shake is not the app's motion: only the sampler
      // started under the plant watches through it.
      if ((this.plantMotionJitter || this.plantMotionLag || (window as any).__domvecPlantCraftFlicker || (window as any).__domvecPlantRawFitFirst || (window as any).__domvecPlantGlideRawFit || (window as any).__domvecPlantHoleFromFit || (window as any).__domvecPlantHoleTwoAuthorities || (window as any).__domvecPlantGovernRigid || (window as any).__domvecPlantRelaxIgnoresHole || !!(this.app as any).workspace.getLeavesOfType?.("domvec-graph-view")?.[0]?.view?.plantScatter) && !own) { brk = true; sawOwnPlant = true; raf = requestAnimationFrame(tick); return; }
      // Planted (B-248's lag arm): every frame blocks the main thread 80 ms.
      if (own && this.plantMotionLag) { const b = performance.now(); while (performance.now() - b < 80) { /* block */ } }
      const f = frames++;
      times[f] = Math.round(performance.now() - t0);
      if (brk) { breaks.add(f); brk = false; }
      document.querySelectorAll(".domvec-plane-card").forEach((el, i) => {
        const c = el as HTMLElement;
        if (!c.offsetWidth) return;
        if (own && this.plantMotionJitter && i === 0) c.style.translate = f % 2 ? "9px 0" : "";
        const r = c.getBoundingClientRect();
        put("card " + (c.dataset.path || i), [r.left, r.top, r.width, r.height], f);
      });
      // 3D: sampled as DRAWN (in the scene's after-render, below) -- read here,
      // a camera a check moved since the last draw paired with the craft's
      // last-drawn place reads as a 5 px one-frame flicker nobody saw.
      if (drawn) {
        if (drawn.craft) put("craft box", drawn.craft, f); if (drawn.cam) put("world camera", drawn.cam, f);
        if (drawn.objs) for (const k in drawn.objs) put(k, drawn.objs[k], f);
      }
      raf = requestAnimationFrame(tick);
    };
    let drawn: { craft?: number[]; cam?: number[]; objs?: Record<string, number[]> } | null = null;
    const worldHist = new Map<string, { cur: number[]; prev: number[] | null; ret: number }>();
    const gv: any = (this.app as any).workspace.getLeavesOfType?.("domvec-graph-view")?.[0]?.view;
    // WHO (2026-12-05, verbatim 251): a returning node names the two writers that
    // took turns, and a camera thrown far names the call that threw it. Per
    // INSTANCE accessors on the graph's own node objects and the camera's
    // position vector (never a prototype), undone at stop.
    const who = { pairs: {} as Record<string, number>, camFar: {} as Record<string, number> };
    const undoWho: (() => void)[] = [];
    const siteOf = (skip: number) => (new Error().stack || "").split("\n").slice(skip, skip + 3)
      .map((l) => (l.trim().match(/at ([^ (]+)/) || [])[1] || "?").join("<");
    const traced = new WeakSet<object>();
    const traceNode = (n: any) => {
      if (!n || traced.has(n)) return; traced.add(n);
      let x = n.x; const hist: [number, string][] = [];
      try {
        Object.defineProperty(n, "x", { configurable: true, enumerable: true, get() { return x; }, set(val: number) {
          if (Number.isFinite(val) && Number.isFinite(x) && Math.abs(val - x) > 5) {
            const s = siteOf(3); hist.push([x, s]); if (hist.length > 3) hist.shift();
            if (hist.length >= 2 && Math.abs(val - hist[hist.length - 2][0]) < 2) { const k = hist[hist.length - 2][1] + " / " + s; who.pairs[k] = (who.pairs[k] || 0) + 1; }
          }
          x = val; } });
        undoWho.push(() => { const cur = x; delete n.x; n.x = cur; });
      } catch { /* frozen */ }
    };
    try {
      const pos = gv?.graph?.camera?.()?.position;
      // The FIELDS, not the methods: run 4's G-89 threw the camera to 9e9 and
      // no wrapped method saw it -- the write went to `.x` / `.z` directly.
      if (pos) for (const ax of ["x", "y", "z"]) {
        let v = pos[ax];
        Object.defineProperty(pos, ax, { configurable: true, enumerable: true, get() { return v; }, set(val: number) {
          if (Math.abs(val) > 1e6 && !(Math.abs(v) > 1e6)) { const k = ax + ": " + siteOf(3); who.camFar[k] = (who.camFar[k] || 0) + 1; }
          v = val; } });
        undoWho.push(() => { const cur = v; delete pos[ax]; pos[ax] = cur; });
      }
    } catch { /* no camera */ }
    let scene: any = null, prevAfter: any = null;
    try { scene = gv?.graph?.scene?.(); } catch { scene = null; }
    if (scene) {
      prevAfter = scene.onAfterRender;
      scene.onAfterRender = (...args: any[]) => {
        try { if (typeof prevAfter === "function") prevAfter.apply(scene, args); } catch { /* theirs */ }
        try {
          const cam = gv.graph.camera(), rr = gv.craft?.regionRect?.(0), p = cam?.position;
          // Every drawn object, as screen pixels at draw time: world nodes
          // (up to 600) and the craft's orbs, each its own series.
          const el = gv.graph.renderer().domElement, W = el.clientWidth, H = el.clientHeight;
          const objs: Record<string, number[]> = {};
          if (!this.motionTmp) this.motionTmp = cam.position.clone();
          const proj = (o: any, k: string) => {
            if (!o || !o.visible) return;
            o.getWorldPosition(this.motionTmp); this.motionTmp.project(cam);
            if (Math.abs(this.motionTmp.x) > 1.2 || Math.abs(this.motionTmp.y) > 1.2 || this.motionTmp.z > 1) return;
            objs[k] = [(this.motionTmp.x + 1) * W / 2, (1 - this.motionTmp.y) * H / 2];
          };
          let k = 0;
          // World nodes are drawn in an instanced batch (no per-node object):
          // their own coordinates are what the batch draws.
          for (const n of gv.graph.graphData().nodes as any[]) {
            // RETURNS, at any speed, in WORLD units (2026-12-01: every capture
            // threw ~1,000 nodes to their raw fit and slid them back, 0.5-1.5 s
            // apart -- too slow for the per-frame flicker and shake tests).
            traceNode(n);
            const probe = !(window as any).__domvecPlantCountProbes && probeNode(String(n.url || (String(n.id).startsWith("page:") ? String(n.id).slice(5) : "")), (u) => !!gv.isOwnDoc?.(u));
            if (Number.isFinite(n.x) && !probe) {
              const p = [n.x, n.y, n.z || 0]; const h = worldHist.get(n.id);
              if (!h) worldHist.set(n.id, { cur: p, prev: null, ret: 0 });
              else if (Math.hypot(p[0] - h.cur[0], p[1] - h.cur[1], p[2] - h.cur[2]) > 5) {
                if (h.prev && Math.hypot(p[0] - h.prev[0], p[1] - h.prev[1], p[2] - h.prev[2]) < 2) h.ret++;
                h.prev = h.cur; h.cur = p;
              }
            }
            if (k >= 600) break;
            if (!Number.isFinite(n.x)) continue;
            this.motionTmp.set(n.x, n.y, n.z || 0).project(cam);
            if (Math.abs(this.motionTmp.x) > 1.2 || Math.abs(this.motionTmp.y) > 1.2 || this.motionTmp.z > 1) continue;
            objs["node " + n.id] = [(this.motionTmp.x + 1) * W / 2, (1 - this.motionTmp.y) * H / 2]; k++;
          }
          const orbs = gv.craft?.body?.children || [];
          for (let i = 0; i < orbs.length; i++) if ((orbs[i] as any).__orbOf) proj(orbs[i], "craft orb " + ((orbs[i] as any).__orbOf.id || i));
          drawn = { craft: rr ? [rr.x0, rr.y0, rr.x1, rr.y1] : undefined, cam: p ? [p.x, p.y, p.z] : undefined, objs };
        } catch { /* graph going */ }
      };
    }
    raf = requestAnimationFrame(tick);
    return () => {
      alive = false; cancelAnimationFrame(raf);
      if (scene) scene.onAfterRender = prevAfter;
      for (const u of undoWho) { try { u(); } catch { /* gone */ } }
      const topOf = (o: Record<string, number>) => Object.entries(o).sort((a, b) => b[1] - a[1]).slice(0, 4);
      document.querySelectorAll(".domvec-plane-card").forEach((el) => { (el as HTMLElement).style.translate = ""; });
      const erratic: { what: string; flickers: number; amp: number; at_ms: number[] }[] = [];
      for (const [what, L] of live) {
        if (L.flickers >= this.minFlickers) erratic.push({ what, flickers: L.flickers, amp: L.amp, at_ms: L.at });
        else if (L.rev >= 8) erratic.push({ what: what + " (shake)", flickers: L.rev, amp: L.ramp, at_ms: L.rat });
      }
      for (const [what, s] of series) {
        const F = (i: number) => i;
        const adj = (_i: number) => true;
        let flickers = 0, amp = 0; const at: number[] = [];
        for (let i = 1; i + 1 < s.length; i++) {
          const a = s[i - 1], b = s[i], c = s[i + 1], f = F(i);
          if (!a || !b || !c || !adj(i) || !adj(i + 1)) continue;
          for (let d = 0; d < b.length; d++) {
            const out = Math.abs(b[d] - a[d]);
            if (out > this.motionTolPx && Math.abs(c[d] - a[d]) <= 1) {
              flickers++; amp = Math.max(amp, Math.round(out)); if (at.length < 5) at.push(times[f]);
              break;
            }
          }
        }
        if (flickers >= this.minFlickers) erratic.push({ what, flickers, amp, at_ms: at });
        else {
          // SHAKE: the motion reverses direction again and again (each step
          // over 1.5 px), the jitter a one-frame test misses. A drag or a turn
          // reverses a handful of times at most; 8 is the bar.
          let rev = 0, ramp = 0; const rat: number[] = [];
          for (let i = 2; i < s.length; i++) {
            const a = s[i - 2], b = s[i - 1], c = s[i], f = F(i);
            if (!a || !b || !c || !adj(i - 1) || !adj(i)) continue;
            for (let d = 0; d < Math.min(2, c.length); d++) {
              const d1 = b[d] - a[d], d2 = c[d] - b[d];
              if (d1 * d2 < 0 && Math.abs(d1) > 1.5 && Math.abs(d2) > 1.5) { rev++; ramp = Math.max(ramp, Math.round(Math.abs(d2))); if (rat.length < 5) rat.push(times[f]); break; }
            }
          }
          if (rev >= 8) erratic.push({ what: what + " (shake)", flickers: rev, amp: ramp, at_ms: rat });
        }
      }
      // A world node that went back to where it just was, twice or more: placed
      // by two authorities in turn. One entry for the lot, with the count.
      // The audit's own planted arm ran meanwhile: its displaced nodes settle
      // back afterwards, which is the plant's motion, not the app's.
      const returning = sawOwnPlant ? [] : [...worldHist].filter(([, h]) => h.ret >= 2);
      if (returning.length) erratic.push({ what: `world nodes returning (${returning.length})`, flickers: returning.reduce((a, [, h]) => a + h.ret, 0),
        amp: returning.length, at_ms: [], ...({ sample: returning.slice(0, 5).map(([id, h]) => [String(id).slice(0, 80), h.ret]), writers: topOf(who.pairs) } as any) });
      const camFar = topOf(who.camFar);
      if (camFar.length) for (const e of erratic) if (e.what === "world camera") (e as any).thrown_by = camFar;
      // LAG (2026-12-01: "along with erratic motion you're also detecting for
      // lag and latency while time profiling"): the gaps between drawn frames.
      // A check drives work on the main thread, so the bar is on what a reader
      // would feel: frames over 100 ms (a visible hitch) more than 5% of the
      // time, or any frame over 500 ms (a freeze).
      const gaps = times.slice(1).map((t, i) => breaks.has(i + 1) ? -1 : t - times[i]).filter((g) => g >= 0).sort((a, b) => a - b);
      const q = (p: number) => gaps.length ? gaps[Math.min(gaps.length - 1, Math.floor(p * gaps.length))] : 0;
      const hitches = gaps.filter((g) => g > 100).length;
      const lag = { p50: q(0.5), p95: q(0.95), max: gaps.length ? gaps[gaps.length - 1] : 0, hitches,
                    hitch_frac: gaps.length ? Math.round((hitches / gaps.length) * 1000) / 1000 : 0 };
      // A minimized or hidden window runs rAF at ~1 Hz: that is the OS
      // throttling, not the app. Named, and voided (memory: minimized timing).
      let throttled = false;
      try { throttled = document.visibilityState === "hidden" || !!(window as any).require("electron").remote.getCurrentWindow().isMinimized(); } catch { /* no remote */ }
      if (!throttled && lag.p50 > 900) throttled = true;
      (lag as any).void = throttled ? "window minimized or hidden: rAF throttled to ~1 Hz" : undefined;
      const lagging = !throttled && gaps.length > 10 && (lag.hitch_frac > 0.05 || lag.max > 500);
      // When each freeze ended, ms into the audit: a stall at 0 is the check's setup, not its gesture.
      const freezeAt = times.slice(1).map((t, i) => (!breaks.has(i + 1) && t - times[i] > 500 ? t : -1)).filter((t) => t >= 0).slice(0, 5);
      // at_epoch: wall-clock ms, to line a freeze up against the sidecar's GPU events (/vram gpu_events).
      if (lagging) {
        const at_epoch = freezeAt.map((t: number) => Math.round(performance.timeOrigin + ((this as any).motionT0 || 0) + t));
        // The long animation frames overlapping each freeze: which script held it (lagprobe's LoAF ring).
        const loaf = ((window as any).__domvecLoaf || []).filter((f: any) => at_epoch.some((e: number) => e >= f.at - 200 && e <= f.at + f.ms + 200));
        erratic.push({ what: "frames (lag)", flickers: hitches, amp: lag.max, at_ms: freezeAt, at_epoch, loaf } as any);
      }
      return { frames, objects: series.size + live.size, erratic, lag };
    };
  }

  private async runChecks(chosen: any[], wakeProjector: () => Promise<any>): Promise<void> {
    this.state.total = chosen.length;
    this.motionById.clear();
    // (Not reset here: a stop asked while the run was seeding or waking the
    // projector would be wiped. `armStop` resets it when a run starts.)
    // The READER's last input when the run began: a run never goes on over
    // the reader (2026-10-10: a run drove the browser cell while the reader
    // navigated to archive.org). Its own synthetic hovers do not stamp this.
    //
    // It PAUSES and RESUMES (2026-10-11, PLUGIN_GOAL 98: "tests should
    // auto-resume after I interact with the GUI/plugin"): the reader's input
    // stops the run where it is, it waits for `resumeIdleMs` of quiet, and it
    // carries on -- re-running the check the reader's input landed in, whose
    // verdict was measured over the reader and cannot be trusted. It gives up
    // only after `resumeMaxMs` of waiting. Planted: the old stop.
    const stamp = () => (window as any).__domvecReaderAt || 0;
    let reader0 = stamp();
    await wakeProjector().catch(() => null);
    {
      const queue = [...chosen];
      const retried = new Map<string, number>();
      while (queue.length) {
        const check = queue[0];
        if (!this.stopWhy && stamp() !== reader0) {
          if (this.plantStopOnReader || !(await this.waitForQuiet())) {
            this.state.stoppedBecause = this.stopWhy || "the reader used the app";
            break;
          }
          reader0 = stamp();
          await wakeProjector().catch(() => null);
        }
        if (this.stopWhy) {
          this.state.stoppedBecause = this.stopWhy;
          break;
        }
        queue.shift();
        this.state.current = check.id;
        // A minimized window throttles every frame to ~1 Hz and voids any
        // timing or motion measured in it: restored (without focus) first.
        try { const w = (window as any).require("electron").remote.getCurrentWindow(); if (w.isMinimized()) { w.showInactive(); await new Promise((r) => window.setTimeout(r, 500)); } } catch { /* no remote */ }
        // Each check starts from the same UI, whatever the last one left.
        const tIso = performance.now();
        // One reset per compacted unit (checks/live.mjs: a unit is one test,
        // one session). Planted `__domvecPlantResetEveryCheck`: per check.
        const sameUnit = !!check.unit && check.unit === this.lastUnit && !(window as any).__domvecPlantResetEveryCheck;
        this.lastUnit = check.unit || "";
        // The reset between units had no ceiling: one that never returned stalled the whole run with no
        // check running to time out (runs 12 and 26 sat on a web unit for over an hour). 60 s, then the
        // run goes on and the hang is logged for forensics. Planted `__domvecPlantResetHangs`.
        const resetHang = { why: "", at: 0 };
        const reset: any = sameUnit ? { pins: 0, billboards: 0, menus: 0 } : await Promise.race([
          ((window as any).__domvecPlantResetHangs ? new Promise(() => {}) : this.isolate()),
          new Promise((r) => window.setTimeout(() => { resetHang.why = "the reset before " + check.id + " did not return in 60 s"; resetHang.at = Date.now(); r({ hung: true }); }, 60000)),
        ]);
        if (resetHang.why) ((this.state as any).hangs ||= []).push({ check: check.id, ...resetHang });
        const isolateMs = Math.round(performance.now() - tIso);
        const slept0 = Number((window as any).__domvecSlept) || 0;
        const prep0 = Number((window as any).__domvecPrepMs) || 0, evals0 = Number((window as any).__domvecEvals) || 0;
        // What the reader can SEE before the check: a check that leaves any of
        // it changed has leaked into the app (2026-11-30: a planted arm left a
        // browse card open and polling; "your tests and observability skills
        // need a lot of improvement"). Planted `plantNoLeakAudit`.
        const seen = () => this.seenUI();
        const ui0 = this.plantNoLeakAudit ? null : seen();
        const motion = this.plantNoMotionAudit ? null : this.watchMotion();
        const t0 = performance.now();
        let got: any;
        try {
          const stopped = new Promise((r) => { this.stopNow = r; });
          const running = Promise.resolve().then(() => check.run());
          if (this.plantNoCheckCeiling) got = await Promise.race([running, stopped]);
          else {
            let timer = 0;
            const ceiling = Number(check.ceilingMs) || this.checkCeilingMs;
            const hung = new Promise((r) => { timer = window.setTimeout(() => r({ pass: false, evidence: { hung_ms: ceiling, why: "the check did not return within the run's per-check ceiling" } }), ceiling); });
            try { got = await Promise.race([running, hung, stopped]); } finally { window.clearTimeout(timer); this.stopNow = null; }
            // Cut at the ceiling, the check's body is STILL running, and would go
            // on driving the app under the next check. Every check sleep rejects
            // once the run flag is up, so it unwinds through its own finally
            // blocks (its plants put back, its notes removed): waited for, 10 s
            // at most, then the flag comes down for the next check. Planted
            // `__domvecPlantNoUnwind`: it runs on, as before.
            if (got?.evidence?.hung_ms && !this.stopWhy && !(window as any).__domvecPlantNoUnwind) {
              const w = window as any;
              w.__domvecRunStopped = true;
              const tu = performance.now();
              const settled = await Promise.race([running.then(() => true, () => true), new Promise((r) => window.setTimeout(() => r(false), 10000))]);
              if (!this.stopWhy) w.__domvecRunStopped = false;
              got = { ...got, evidence: { ...got.evidence, unwound_ms: settled ? Math.round(performance.now() - tu) : null } };
            }
          }
          // Stopped mid-check: its verdict was cut short, so it is not recorded.
          if (this.stopWhy && !(window as any).__domvecPlantStopBetweenChecks) { motion?.(); this.state.stoppedBecause = this.stopWhy; break; }
        } catch (err: any) {
          got = { pass: false, evidence: { threw: String(err?.message || err).slice(0, 300) } };
        }
        // The reader acted DURING this check: its verdict is the reader's as
        // much as the app's. Run it again once they are done (twice at most).
        if (stamp() !== reader0 && !this.plantStopOnReader && (retried.get(check.id) || 0) < 2) {
          retried.set(check.id, (retried.get(check.id) || 0) + 1);
          this.state.resumed = (this.state.resumed || 0) + 1;
          queue.unshift(check);
          continue;
        }
        const tAudit = performance.now();
        const result: CheckResult = {
          id: check.id, asks: check.asks, pass: !!got?.pass,
          evidence: got?.evidence ?? null, ms: Math.round(performance.now() - t0),
          family: check.family,
          unit: check.unit,
        };
        if (motion) {
          const m = motion();
          this.motionStats.checks++;
          // Every check's frame timing is in its evidence, pass or fail.
          result.evidence = { ...(result.evidence || {}), frame_ms: m.lag };
          // A check that blocks on purpose names why; its lag is reported, not failed.
          if (check.lagExempt) { m.erratic = m.erratic.filter((e: any) => e.what !== "frames (lag)"); result.evidence = { ...(result.evidence || {}), lag_exempt: check.lagExempt }; }
          // A check whose own gesture moves the world and puts it back names why.
          if (check.worldExempt) { m.erratic = m.erratic.filter((e: any) => !/^world nodes returning/.test(e.what)); result.evidence = { ...(result.evidence || {}), world_exempt: check.worldExempt }; }
          if (m.erratic.length) {
            this.motionStats.flagged++; this.motionStats.last = { id: check.id, ...m };
            result.pass = false;
            result.evidence = { ...(result.evidence || {}), erratic_motion: m };
          }
          this.motionById.set(check.id, m);
        }
        // A shared recording was watched while its MAKER ran; this check read
        // it later and saw none of that motion. The maker's erratic list is
        // charged here too, so the second id cannot pass on motion it never
        // watched. Planted `__domvecPlantRecordingUncharged`.
        if (this.readsBy && !(window as any).__domvecPlantRecordingUncharged) {
          const read = this.readsBy(check.id);
          const charged = read.map((r) => ({ ...r, erratic: (this.motionById.get(r.maker)?.erratic || []).slice(0, 5) }))
            .filter((r) => r.erratic.length);
          if (read.length) result.evidence = { ...(result.evidence || {}), recordings_read: read };
          if (charged.length) {
            result.pass = false;
            result.evidence = { ...(result.evidence || {}), recording_motion: charged };
          }
        }
        if (ui0) {
          // A poll that re-draws a removed card shows by now; waited once per unit, at its end.
          if (queue[0]?.unit !== check.unit || !check.unit) await new Promise((r) => window.setTimeout(r, 600));
          const ui1 = seen();
          const leaked = {
            cards: ui1.cards.filter((c) => !ui0.cards.includes(c)),
            browse: Math.max(0, ui1.browse - ui0.browse),
            notes: ui1.notes.filter((n: string) => !ui0.notes.includes(n)),
          };
          if (leaked.cards.length || leaked.browse || leaked.notes.length) {
            this.leakStats.checks++; this.leakStats.last = { id: check.id, ...leaked };
            result.pass = false;
            result.evidence = { ...(result.evidence || {}), leaked_ui: leaked };
            // Closed (not deleted): a leaked card stayed on the reader's plane run after run, and a
            // check that later deleted its note left an open editor failing to save (run 8).
            if (!(window as any).__domvecPlantKeepLeaks) { const desk: any = (window as any).__domvecPlane; for (const c of leaked.cards) { try { desk?.closePath?.(c); } catch { /* gone */ } } }
          }
        }
        // A check that parks the browser cell (live capture off, to purge its
        // fixture) must not leave it parked: S-12 did, and the NEXT fresh run
        // seeded twelve pages that were never captured -- 0 pages stored after
        // 20 minutes. Put back, and said.
        if (this.restoreLive()) {
          result.evidence = { ...(result.evidence || {}), left_live_capture_off: true };
        }
        // Batch 22: nor the reader's remote-media setting. It was found saved
        // OFF after a run (2026-11-29), which hid every image preview.
        try {
          const pl: any = (window as any).app?.plugins?.plugins?.["domvec-bridge"];
          if (pl?.settings) {
            if (this.mediaAtStart === undefined) this.mediaAtStart = pl.settings.loadRemoteMedia;
            else if (pl.settings.loadRemoteMedia !== this.mediaAtStart && !(window as any).__domvecPlantKeepCheckMedia) {
              pl.settings.loadRemoteMedia = this.mediaAtStart; void pl.saveSettings?.();
              result.evidence = { ...(result.evidence || {}), left_media_changed: true };
            }
          }
        } catch { /* settings unreadable */ }
        if (reset.pins || reset.billboards || reset.menus) {
          result.evidence = { ...(result.evidence || {}), reset_before: reset };
        }
        result.phases = {
          isolate_ms: isolateMs,
          slept_ms: Math.round((Number((window as any).__domvecSlept) || 0) - slept0),
          audit_ms: Math.round(performance.now() - tAudit),
          prep_ms: Math.round((Number((window as any).__domvecPrepMs) || 0) - prep0),
          evals: (Number((window as any).__domvecEvals) || 0) - evals0,
        };
        // Same rule as the terminal runner: a dead sidecar fails every check
        // after it for THAT reason, so the run stops and says so.
        if (!result.pass && !(await this.sidecarAlive())) {
          result.evidence = { ...(result.evidence || {}), sidecar: "died mid-check" };
          this.state.results.push(result);
          this.state.done++;
          this.state.stoppedBecause = `the sidecar died during ${check.id}`;
          break;
        }
        this.state.results.push(result);
        this.state.done++;
      }
    }
  }

  // -- the fresh store (`G-87`), run from inside the app -------------------

  /** Start a fresh-store run and return at once. */
  startFresh(ids?: string[]): VerifyState {
    if (!this.state.running) { this.armStop(); void this.runFresh(ids); }
    return this.state;
  }

  /**
   * Every check against a FRESH, EMPTY store that this app fills itself.
   *
   * 2026-09-26: *"tear down the current db so that all new tests run in a
   * fresh and empty db"*, then *"All tests run inside of the GUI"*. The first
   * version orchestrated from a terminal -- a Python process started the
   * sidecar, flipped this plugin's setting over CDP and drove the browser
   * from outside -- so only the check bodies ran here. Now the whole run is
   * the app's: it starts a sidecar on an empty workspace (a child process, on
   * its own port, so the working one keeps serving), points itself at it IN
   * MEMORY ONLY (a reload or a crash falls back to the saved setting, the
   * working store), fills it by browsing `SEED_*` in the browser cell, runs
   * the checks, and puts itself back. Each step shows in the corner box as
   * it happens; the working store is never opened.
   */
  async runFresh(ids?: string[]): Promise<VerifyState> {
    if (this.state.running) return this.state;
    const plugin: any = (this.app as any).plugins.getPlugin("domvec-bridge");
    const working = String(plugin?.settings?.sidecar || "");
    const total = ids && ids.length ? ids.length : this.list().length;
    this.state = {
      run: this.state.run + 1, running: true, total, done: 0,
      current: "starting a sidecar on an empty store", startedAt: Date.now(),
      finishedAt: 0, results: [], stoppedBecause: "", label: "fresh store",
      seed: [], teardown: null, phases: [],
    };
    (window as any)[KEEP] = this.state;
    const req = (window as any).require;
    const path = req("path");
    const fsp = req("fs/promises");
    const base = (this.app.vault.adapter as any).basePath || "";
    const testUrl = `http://127.0.0.1:${TEST_PORT}`;
    let child: any = null;
    let readerPage = "";
    let fixtures: any = null;
    try {
      // 1. An empty workspace; the previous test store goes.
      const runs = path.join(buildRoot(base), "test_runs");
      await fsp.mkdir(runs, { recursive: true });
      for (const old of await fsp.readdir(runs)) {
        if (old.startsWith("run_")) {
          await fsp.rm(path.join(runs, old), { recursive: true, force: true });
        }
      }
      const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14);
      const name = `run_${stamp}`;
      const ws = path.join(runs, name);
      await fsp.mkdir(ws);
      // 2. Its sidecar -- on a FREE port. A run interrupted (a reload
      // mid-run) leaves its test sidecar holding the port, and the next run
      // would find it "healthy" and use a store that is not fresh.
      await this.freeTestPort();
      child = this.spawnSidecar(ws, base, plugin?.settings?.python || "python");
      if (!(await this.waitHealthy(testUrl, 240000, child))) {
        throw new Error(`the test sidecar did not answer /health (see ${name}/sidecar.log)`);
      }
      // 3. This app, on it -- in memory only. Both panes open and LOADED
      // first: a pane in a background tab is a deferred stub with no view,
      // and the phase trace read "none" for a whole run because of it -- a
      // planted G-89 then "failed" for a reason that had nothing to do with
      // the force tree.
      await this.ensurePanes();
      // The page the reader had open, to go back to afterwards.
      readerPage = this.browserUrl();
      // In memory ONLY: a save during the run (a check, a pane) wrote the
      // test port to `data.json`, the teardown restored memory alone, and the
      // next plugin load read 8790 back -- the app talked to a stopped
      // sidecar for hours (2026-11-15, after fresh run 136). Every save while
      // switched writes the WORKING address.
      if (plugin && !Object.prototype.hasOwnProperty.call(plugin, "saveSettings")) {
        plugin.saveSettings = async function (this: any) {
          await this.saveData({ ...this.settings, sidecar: working });
        };
      }
      plugin.settings.sidecar = testUrl;
      this.resetGraphs("switched to a fresh store");
      await this.redrawGraphs();
      // 4. Fill it by browsing, sampling the graph's phase as it goes --
      // with live capture ON, whatever the last run left it as.
      this.restoreLive();
      fixtures = await this.env().serveFixtures();
      const urls = [...SEED_FIXTURES.map((f) => `${fixtures.origin}/${f}`), ...SEED_PAGES];
      let seeding = 0;
      let sampling = true;
      const sampler = (async () => {
        let fitted: boolean | null = null;
        let lastFitAsk = 0;
        while (sampling) {
          if (Date.now() - lastFitAsk > 1000) {
            lastFitAsk = Date.now();
            const p = await this.ask(testUrl, "/projector", 3000);
            fitted = p ? !!p.fitted : null;
          }
          this.samplePhase(seeding, fitted);
          await sleep(250);
        }
      })();
      for (let i = 0; i < urls.length; i++) {
        seeding = i + 1;
        const short = urls[i].replace(/^https?:\/\//, "").slice(0, 40);
        this.state.current = `seeding ${i + 1}/${urls.length} · ${short}`;
        const got: any = await this.seedOne(urls[i], testUrl);
        this.state.seed!.push(got);
        if (got.left) {
          this.state.stoppedBecause = `the browser left ${urls[i]} for ${got.left} while it was being seeded `
            + `-- a reader navigating the shared cell; the run stops rather than fight them`;
          break;
        }
      }
      if (this.state.stoppedBecause) throw new Error(this.state.stoppedBecause);
      this.state.current = "waiting for the projector to fit the seeded store";
      await this.waitFitted(testUrl, 300000);
      // The pane reaches the fit on its own (its load retries); give it the
      // time a reader would, then stop sampling.
      // ... and until the diff drawn force-directed has collapsed into the
      // page view: the transform placing the pending chunks is the phase the
      // trace must end on (`G-89` C7).
      for (let i = 0; i < 300; i++) {
        const v: any = this.app.workspace.getLeavesOfType("domvec-graph-view")[0]?.view;
        if (!v) break;
        const drawn = v.pendingState ? v.pendingState().drawn : 0;
        if (v.layoutMode === "projector" && drawn === 0) break;
        await sleep(500);
      }
      await sleep(1500);
      sampling = false;
      await sampler;
      const held = this.state.seed!.filter((r) => r.held).length;
      // The window's frame rate goes on every verdict of the run: a covered
      // window is throttled to one frame a second, which slows timers and the
      // layout's simulation too, and a run measured then scores the throttle
      // (2026-09-27: D-35 and G-94 failed on it). Launch flags that prevent
      // it: docs/OBSIDIAN_BRIDGE.md.
      const frames: number[] = [];
      for (let i = 0; i < 5; i++) {
        const f0 = performance.now();
        await Promise.race([new Promise((r) => requestAnimationFrame(() => r(null))), sleep(2000)]);
        frames.push(performance.now() - f0);
      }
      frames.sort((a, b) => a - b);
      const frameMs = Math.round(frames[2]);
      this.state.label = `fresh ${name}, ${held}/${urls.length} pages seeded, `
        + (frameMs < 50 ? `frames ${frameMs} ms` : `WINDOW THROTTLED (${frameMs} ms frames)`);
      // 5. The checks -- built NOW, after the switch. `makeChecks` reads the
      // sidecar's address once, when it is called; built before step 3, every
      // check asked the WORKING store while the app captured into the test
      // one (S-12 read 137 pages on a 12-page store, 2026-09-26).
      const { CHECKS, wakeProjector, recordingsReadBy } = makeChecks(this.env());
      this.readsBy = recordingsReadBy || null;
      const chosen = selectChecks(CHECKS, ids, true);
      await this.runChecks(chosen, wakeProjector);
    } catch (err: any) {
      this.state.stoppedBecause = String(err?.message || err).slice(0, 200);
    } finally {
      // 6. Back on the working store, whatever happened.
      if (plugin?.settings) plugin.settings.sidecar = working;
      if (plugin && Object.prototype.hasOwnProperty.call(plugin, "saveSettings")) delete plugin.saveSettings;
      this.resetGraphs("back on the working store");
      // And the browser cell back on the reader's page, freshly loaded: a page
      // left open across the switch kept a sensor whose dictionary the
      // WORKING sidecar never received, and scanning there was lost until a
      // reload (2026-09-27: "Total scan feature loss" on the planted arm's
      // DuckDuckGo page, which was also left on screen).
      // ... unless the READER took the cell somewhere during the run: then it
      // stays on their page, reloaded for a fresh sensor, not dragged back.
      let back = readerPage;
      if (/a reader navigating/.test(this.state.stoppedBecause)) {
        try { back = (this.app.workspace.getLeavesOfType("domvec-browser-view")[0]?.view as any)?.webview?.getURL() || readerPage; }
        catch { /* the cell is gone */ }
      }
      this.backToReader(back);
      try { await fixtures?.close(); } catch { /* already closed */ }
      await this.stopSidecar(child);
      let stopped = false;
      try { await fetch(testUrl + "/health", { signal: AbortSignal.timeout(2000) }); }
      catch { stopped = true; }
      this.state.teardown = { sidecar: working, test_sidecar_stopped: stopped };
      this.readersSwitches();
      await this.redrawGraphs();
      this.state.running = false;
      this.state.current = "";
      this.state.finishedAt = Date.now();
    }
    return this.state;
  }

  /** Stop whatever still listens on the test port (Windows: netstat + taskkill). */
  private async freeTestPort(): Promise<void> {
    const alive = await this.ask(`http://127.0.0.1:${TEST_PORT}`, "/health", 2000);
    if (!alive) return;
    const proc = (window as any).process;
    const cp = (window as any).require("child_process");
    if (proc.platform !== "win32") return;
    const out: string = await new Promise((r) => cp.execFile("netstat", ["-ano", "-p", "TCP"],
      { windowsHide: true }, (_e: any, so: string) => r(String(so || ""))));
    const pids = new Set<string>();
    for (const line of out.split(/\r?\n/)) {
      const f = line.trim().split(/\s+/);
      if (f.length >= 5 && f[1].endsWith(`:${TEST_PORT}`) && f[3] === "LISTENING") pids.add(f[4]);
    }
    for (const pid of pids) {
      await new Promise((r) => cp.execFile("taskkill", ["/PID", pid, "/T", "/F"],
        { windowsHide: true }, () => r(null)));
    }
    for (let i = 0; i < 20; i++) {
      if (!(await this.ask(`http://127.0.0.1:${TEST_PORT}`, "/health", 1000))) return;
      await sleep(500);
    }
  }

  /**
   * The shared UI back to a known state before a check (checks were
   * contaminating each other). Under a fresh run's load the browser's input
   * events arrive LATE -- G-39's right-clicks landed seconds after it ended,
   * pinning chunks of whatever page the next check had open -- so pins,
   * open menus and billboards from before are let go, live capture is on,
   * and the guest is given a moment with no load or drain in flight.
   */
  private async isolate(): Promise<{ pins: number; billboards: number; menus: number }> {
    const out = { pins: 0, billboards: 0, menus: 0 };
    await sleep(400);                            // let late input land first
    for (const m of Array.from(document.querySelectorAll(".menu"))) { m.remove(); out.menus++; }
    for (const l of this.app.workspace.getLeavesOfType("domvec-browser-view")) {
      const b: any = l.view;
      if (!b || typeof b.pinnedState !== "function") continue;
      for (const p of b.pinnedState()) { b.unpin(p.cid); out.pins++; }
      for (let i = 0; i < 25; i++) {
        let loading = false;
        try { loading = !!b.webview?.isLoading(); } catch { /* not ready */ }
        if (!loading && !b.draining && !b.capturing) break;
        await sleep(200);
      }
    }
    for (const l of this.app.workspace.getLeavesOfType("domvec-graph-view")) {
      const g: any = l.view;
      if (!g || !g.billboards) continue;
      for (const id of Array.from(g.billboards.keys())) { g.closeBillboard(id); out.billboards++; }
    }
    await this.graphUnit("");   // the checks are written from the pages view; the graph itself starts on chunks (2026-12-26)
    this.restoreLive();
    return out;
  }

  /** The graph's switches as the reader left them. */
  readersSwitches(): void {
    for (const l of this.app.workspace.getLeavesOfType("domvec-graph-view")) (l.view as any).readersSwitches?.();
  }

  /** The graph's pages/chunks button, pressed if the view is on the other one. */
  private async graphUnit(level: "" | "chunk"): Promise<void> {
    const g: any = this.app.workspace.getLeavesOfType("domvec-graph-view")[0]?.view;
    const unit = g && Array.from(g.containerEl.querySelectorAll(".domvec-graph-bar button") as NodeListOf<HTMLElement>).find((b) => /^(pages|chunks)$/.test((b.textContent || "").trim()));
    if (!unit || g.level === level) return;
    unit.click();
    for (let i = 0; i < 80 && !(g.graph?.graphData().nodes.length); i++) await sleep(250);
  }

  /** The url the browser cell shows, if any. */
  private browserUrl(): string {
    try {
      const b: any = this.app.workspace.getLeavesOfType("domvec-browser-view")[0]?.view;
      const u = b?.webview?.getURL?.() || "";
      return /^https?:/.test(u) && !/127\.0\.0\.1|localhost/.test(u) ? u : "";
    } catch { return ""; }
  }

  /** The browser cell restarts capture on the reader's page (or a blank one). */
  private backToReader(url: string): void {
    for (const l of this.app.workspace.getLeavesOfType("domvec-browser-view")) {
      const b: any = l.view;
      try {
        if (typeof b?.restartCapture === "function") b.restartCapture();
        if (b?.go) b.go(url || "about:blank");
      } catch { /* the cell is gone */ }
    }
  }

  /** Live capture back on in every browser cell; true if any was off. */
  /** Batch 22: the remote-media setting as the run found it (first check). */
  mediaAtStart: boolean | undefined = undefined;
  restoreLive(): boolean {
    let was = false;
    for (const l of this.app.workspace.getLeavesOfType("domvec-browser-view")) {
      const v: any = l.view;
      if (v && v.live === false && typeof v.setLive === "function") {
        v.setLive(true);
        was = true;
      }
    }
    return was;
  }

  /** `supervise serve` on `ws`, logging beside the store. */
  spawnSidecar(ws: string, base: string, python: string, port = TEST_PORT): any {
    const req = (window as any).require;
    const cp = req("child_process");
    const fs = req("fs");
    const path = req("path");
    const log = fs.createWriteStream(path.join(ws, "sidecar.log"));
    const child = cp.spawn(python, [
      "-m", "domvec.obsidian", "supervise", "--workspace", ws,
      "--port", String(port), "--semantic", "--capture",
      // Test sidecars only (the Verifier's, and the empty test workspace's):
      // a panel gesture is adjudicated by `/enact mode=plan`, which the flag
      // gates (G-111). The reader's own sidecar is started elsewhere and keeps
      // whatever flags the reader chose.
      "--enact",
    // The vault in use is not the repo: python imports domvec from the repo root
    // ("No module named domvec.obsidian" from Downloads\test, 2026-12-12).
    ], { cwd: (window as any).__domvecRepoRoot || base, windowsHide: true,
         // A latent window of seconds, so G-129's refit can be watched in a run.
         env: { ...(window as any).process.env, PYTHONIOENCODING: "utf-8", DOMVEC_LATENT_S: "20" } });
    child.stdout?.pipe(log);
    child.stderr?.pipe(log);
    return child;
  }

  /** `supervise` runs `serve` as a CHILD: stop the whole tree, or the child
   *  keeps the store and the port and the next run is not fresh. */
  async stopSidecar(child: any): Promise<void> {
    if (!child || child.exitCode !== null) return;
    const proc = (window as any).process;
    if (proc.platform === "win32") {
      const cp = (window as any).require("child_process");
      await new Promise((r) => cp.execFile(
        "taskkill", ["/PID", String(child.pid), "/T", "/F"],
        { windowsHide: true }, () => r(null)));
    } else {
      child.kill();
    }
    for (let i = 0; i < 40 && child.exitCode === null; i++) await sleep(250);
  }

  async ask(base: string, route: string, ms = 10000): Promise<any> {
    try {
      const res = await fetch(base + route, { signal: AbortSignal.timeout(ms) });
      return res.ok ? await res.json() : null;
    } catch {
      return null;
    }
  }

  async waitHealthy(url: string, ms: number, child: any): Promise<boolean> {
    const until = Date.now() + ms;
    while (Date.now() < until) {
      if (child && child.exitCode !== null) return false;
      const got = await this.ask(url, "/health", 5000);
      // the front answers for a worker still starting: every read and capture then was a 503 (2026-12-23)
      if (got && got.ok && got.backend !== "starting") return true;
      await sleep(2000);
    }
    return false;
  }

  /**
   * Browse one page and wait until the store HOLDS it and every chunk has a
   * vector -- the two things every check then reads. Landing is what
   * captures (the cell's `did-stop-loading`), so this presses nothing.
   */
  private async seedOne(url: string, sidecar: string) {
    const t0 = Date.now();
    if (!this.app.workspace.getLeavesOfType("domvec-browser-view").length) {
      await (this.app as any).commands.executeCommandById("domvec-bridge:domvec-open-browser");
      await sleep(1500);
    }
    const b: any = this.app.workspace.getLeavesOfType("domvec-browser-view")[0]?.view;
    if (!b || !b.go) return { url, held: false, chunks: null, s: 0 };
    b.go(url);
    let held = false;
    let chunks: number | null = null;
    const same = (u: string) => u.replace(/\/+$/, "") === url.replace(/\/+$/, "");
    // Where the cell actually IS (2026-09-28: a run sat 34 min on "seeding
    // 8/13 · Radix_tree" while the cell showed discourse's /top, the test
    // store busy storing a page nobody seeded). The cell is shared with the
    // reader: not there yet, it is sent once more; there and then gone to
    // another page, someone navigated it, and the run stops rather than
    // fight them -- or seed from a page that is not the seed.
    const doc = (u: string) => String(u || "").split("#")[0].replace(/\/+$/, "");
    let landed = false, resent = false;
    for (let i = 0; i < 60; i++) {
      await sleep(2000);
      let here = "";
      try { here = b.webview?.getURL() || ""; } catch { /* not attached */ }
      if (doc(here) === doc(url)) landed = true;
      else if (landed && /^https?:/.test(here)) {
        return { url, held: false, chunks, s: Math.round((Date.now() - t0) / 1000), left: here };
      } else if (!landed && !resent && i >= 5) { resent = true; b.go(url); }
      const pages = await this.ask(sidecar, "/pages");
      held = !!pages && (pages.urls || []).some(same);
      const health = await this.ask(sidecar, "/health");
      chunks = health ? health.chunks_total ?? null : null;
      if (held && health && !health.chunks_without_vector) break;
    }
    return { url, held, chunks, s: Math.round((Date.now() - t0) / 1000) };
  }

  private async waitFitted(sidecar: string, ms: number): Promise<void> {
    const until = Date.now() + ms;
    while (Date.now() < until) {
      const p = await this.ask(sidecar, "/projector?drawable=1", 30000);
      if (p && p.fitted && !p.fitting && !p.queue && !p.drawable_unprojected) return;
      await sleep(3000);
    }
  }

  /** The graph and the browser cell open, each with a real view behind it. */
  async ensurePanes(): Promise<void> {
    const cmds = (this.app as any).commands;
    for (const [type, cmd] of [["domvec-graph-view", "domvec-open-graph"],
                               ["domvec-browser-view", "domvec-open-browser"]]) {
      if (!this.app.workspace.getLeavesOfType(type).length) {
        cmds.executeCommandById(`domvec-bridge:${cmd}`);
        await sleep(1500);
      }
      for (const l of this.app.workspace.getLeavesOfType(type)) {
        if ((l as any).loadIfDeferred) await (l as any).loadIfDeferred();
      }
    }
    await sleep(500);
  }

  /** Every graph pane, emptied: the store it drew is not the one now in use. */
  resetGraphs(why: string): void {
    for (const l of this.app.workspace.getLeavesOfType("domvec-graph-view")) {
      const v: any = l.view;
      if (v && typeof v.resetForStore === "function") v.resetForStore(why);
    }
  }

  /** One row of the phase trace, only when something in it changed. */
  private samplePhase(seeding: number, fitted: boolean | null): void {
    const leaf: any = this.app.workspace.getLeavesOfType("domvec-graph-view")[0];
    if (leaf?.isDeferred && leaf.loadIfDeferred) void leaf.loadIfDeferred();
    const v: any = leaf?.view;
    const data: any = v?.graph ? v.graph.graphData() : { nodes: [], links: [] };
    const force = data.nodes.filter((n: any) => n.force);
    const parents = new Map<string, number>();
    for (const l of data.links) {
      if (!l.force) continue;
      const t = typeof l.target === "object" ? l.target.id : l.target;
      parents.set(t, (parents.get(t) || 0) + 1);
    }
    const row = {
      t: Date.now(), mode: String(v?.layoutMode ?? "none"), nodes: data.nodes.length,
      force_nodes: force.length,
      force_pages: force.filter((n: any) => n.level === "page").length,
      multi_parent: [...parents.values()].filter((n) => n > 1).length,
      drains: v?.forceStats?.drains ?? 0, fitted, seeding,
    };
    const trace = this.state.phases!;
    const last = trace[trace.length - 1];
    if (!last || last.mode !== row.mode || last.seeding !== row.seeding
        || last.fitted !== row.fitted || last.force_pages !== row.force_pages) {
      trace.push(row);
    } else {
      // Same phase: keep the latest counts on the row, not a new row.
      Object.assign(last, { nodes: row.nodes, force_nodes: row.force_nodes,
                            multi_parent: Math.max(last.multi_parent, row.multi_parent),
                            drains: row.drains });
    }
  }

  /** Every open graph pane, redrawn from the sidecar the plugin points at. */
  async redrawGraphs(): Promise<void> {
    for (const l of this.app.workspace.getLeavesOfType("domvec-graph-view")) {
      const v: any = l.view;
      if (v && typeof v.reload === "function") {
        try { await v.reload(); } catch { /* the pane says why itself */ }
      }
    }
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

