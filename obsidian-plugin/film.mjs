/**
 * Films the running plugin for the README's GIF: real pointer and key input over CDP, every frame the app draws, and a
 * log of where the pointer was (a captured frame has no pointer in it; `film.py` draws it and cuts the scenes together).
 * What jumped, flickered or came late meanwhile (src/track.ts) is printed and kept in <out>/track.json.
 *
 *   OBSIDIAN_CDP_PORT=9333 node film.mjs <scene.mjs> <out dir>
 *
 * A scene file exports `default async (f) => {...}` and drives the app with f.move, f.click, f.type, f.key, f.wheel,
 * f.run (JavaScript in the app), f.wait, f.until, f.few and f.say (the caption from here on). Film a clean vault, never one's own.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const PORT = process.env.OBSIDIAN_CDP_PORT || 9222;
const [, , sceneFile, out] = process.argv;
if (!sceneFile || !out) { console.error("node film.mjs <scene.mjs> <out dir>"); process.exit(2); }
const FILM = !process.env.FILM_OFF;   // FILM_OFF=1: the same gestures with no film; what ran meanwhile goes to <out>/cpu.cpuprofile
mkdirSync(out, { recursive: true });

const targets = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
const page = targets.find((t) => t.type === "page" && String(t.url).startsWith("app://obsidian.md"));
if (!page) throw new Error("no Obsidian window on port " + PORT);
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = () => no(new Error("CDP socket failed")); });

let id = 0;
const waiting = new Map(), frames = [], events = [], says = [];
let few = false;                      // f.few(true): four frames a second, through a wait that the cut shows fast
const cdp = (method, params = {}) => new Promise((ok, no) => { waiting.set(++id, { ok, no }); ws.send(JSON.stringify({ id, method, params })); });
ws.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id) { const w = waiting.get(m.id); waiting.delete(m.id); return m.error ? w?.no(new Error(JSON.stringify(m.error))) : w?.ok(m.result); }
  if (m.method !== "Page.screencastFrame") return;
  cdp("Page.screencastFrameAck", { sessionId: m.params.sessionId }).catch(() => {});
  if (few && frames.length && m.params.metadata.timestamp - frames[frames.length - 1].t < 0.25) return;
  const name = String(frames.length).padStart(5, "0") + ".jpg";
  writeFileSync(resolve(out, name), Buffer.from(m.params.data, "base64"));
  frames.push({ name, t: m.params.metadata.timestamp });
};

const now = () => Date.now() / 1000, wait = (ms) => new Promise((r) => setTimeout(r, ms));
let at = [640, 400];
const mouse = (type, x, y, more = {}) => { events.push({ t: now(), type, x, y }); return cdp("Input.dispatchMouseEvent", { type, x, y, ...more }); };
const f = {
  wait,
  say: (text) => says.push({ t: now(), text }),
  few: (on) => { few = on; },
  async run(js) {
    const r = await cdp("Runtime.evaluate", { expression: js, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  },
  async until(js, ms = 30000) {
    for (const end = Date.now() + ms; Date.now() < end; await wait(120)) { const got = await f.run(js); if (got) return got; }
    throw new Error("never came: " + js.slice(0, 120));
  },
  /** Along a straight line, easing in and out, as a hand does. */
  async move(x, y, ms = 700) {
    const [x0, y0] = at, t0 = Date.now();
    for (let k = 0; k < 1;) {
      k = Math.min(1, (Date.now() - t0) / ms);
      const e = k * k * (3 - 2 * k);
      at = [x0 + (x - x0) * e, y0 + (y - y0) * e];
      await mouse("mouseMoved", ...at);
      await wait(14);
    }
  },
  async click(x, y, { ms = 700, count = 1 } = {}) {
    await f.move(x, y, ms);
    for (let n = 1; n <= count; n++) {
      await mouse("mousePressed", x, y, { button: "left", clickCount: n });
      await wait(70);
      await mouse("mouseReleased", x, y, { button: "left", clickCount: n });
    }
  },
  async drag(x, y, ms = 700) {
    await mouse("mousePressed", ...at, { button: "left", clickCount: 1 });
    const [x0, y0] = at, t0 = Date.now();
    for (let k = 0; k < 1;) {
      k = Math.min(1, (Date.now() - t0) / ms);
      const e = k * k * (3 - 2 * k);
      at = [x0 + (x - x0) * e, y0 + (y - y0) * e];
      await mouse("mouseMoved", ...at, { button: "left", buttons: 1 });
      await wait(14);
    }
    await mouse("mouseReleased", x, y, { button: "left", clickCount: 1 });
  },
  async wheel(dy, steps = 12, every = 40) {
    for (let k = 0; k < steps; k++) { await mouse("mouseWheel", ...at, { deltaX: 0, deltaY: dy }); await wait(every); }
  },
  async type(text, every = 45) {
    for (const c of text) { await cdp("Input.insertText", { text: c }); await wait(every * (0.6 + Math.random() * 0.8)); }
  },
  async key(key, code = key, vk = 0, modifiers = 0) {
    const p = { key, code, windowsVirtualKeyCode: vk, modifiers, ...(key === "Enter" ? { text: "\r" } : {}) };
    await cdp("Input.dispatchKeyEvent", { type: "keyDown", ...p });
    await cdp("Input.dispatchKeyEvent", { type: "keyUp", ...p });
  },
};

await cdp("Emulation.setFocusEmulationEnabled", { enabled: true });
await cdp("Page.setWebLifecycleState", { state: "active" });
const scene = (await import(pathToFileURL(resolve(sceneFile)))).default;
await mouse("mouseMoved", ...at);
if (!FILM) { await cdp("Profiler.enable"); await cdp("Profiler.setSamplingInterval", { interval: 250 }); await cdp("Profiler.start"); }
else await cdp("Page.startScreencast", { format: "jpeg", quality: 92, maxWidth: 1920, maxHeight: 1200, everyNthFrame: 1 });
// every film is followed by the lag tests' tracker: what jumped, flickered or came late lies beside it (331)
const track = { at: now(), rows: [], marks: [] };
await f.run("window.__domvec?.track?.start(), 1");
let failed = null;
try { await scene(f); } catch (e) { failed = e; }
const seen = await f.run("window.__domvec?.track?.stop()").catch(() => null);
if (seen) { track.rows = seen.view; track.marks = seen.jitters.filter((j) => j.key !== "world").map((j) => [j.at, `${j.key}: ${j.what}`]); }
writeFileSync(resolve(out, "track.json"), JSON.stringify(track));
for (const [ms, said] of track.marks) console.log(`JITTER ${(ms / 1000).toFixed(1)} s ${said}`);
await cdp("Page.stopScreencast").catch(() => {});
if (!FILM) writeFileSync(resolve(out, "cpu.cpuprofile"), JSON.stringify((await cdp("Profiler.stop")).profile));
// where the world is in the picture: film.py looks there for what flashes, whatever made it (334)
const world = await f.run(`(() => { const r = app.workspace.getLeavesOfType("domvec-graph-view")[0]?.view?.graph?.renderer().domElement.getBoundingClientRect(); return r?.width ? [r.left / innerWidth, r.top / innerHeight, r.right / innerWidth, r.bottom / innerHeight] : null; })()`).catch(() => null);
writeFileSync(resolve(out, "film.json"), JSON.stringify({ frames, events, says, world }));
const secs = frames.length ? frames[frames.length - 1].t - frames[0].t : 0;
console.log(`${frames.length} frames in ${secs.toFixed(1)} s`);
if (failed) console.error(failed.stack || failed);
ws.close();
process.exit(failed ? 1 : 0);
