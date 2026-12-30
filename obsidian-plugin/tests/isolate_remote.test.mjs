// The webContents behind a webview is looked up ONCE, not per executeJavaScript:
// `fromId` is a synchronous IPC to Electron's main process, and per call it froze
// the renderer while main loaded a page (2026-12-06: 0.6-9.7 s frames).
import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const out = join(mkdtempSync(join(tmpdir(), "isolate-")), "isolate.mjs");
await build({ entryPoints: ["src/isolate.ts"], bundle: true, format: "esm", platform: "node", outfile: out, logLevel: "silent" });

function rig(planted) {
  let lookups = 0;
  const wc = { executeJavaScriptInIsolatedWorld: async () => '"ran"' };   // the page answers in JSON
  globalThis.window = { require: () => ({ webContents: { fromId: () => { lookups++; return wc; } } }),
                        __domvecPlantRemoteEachCall: planted };
  const wv = { getWebContentsId: () => 7, executeJavaScript: async () => "main" };
  return { wv, lookups: () => lookups };
}

test("fifty calls make one synchronous lookup", async () => {
  const { isolate } = await import(pathToFileURL(out).href + "?a");
  const r = rig(false);
  isolate(r.wv);
  for (let i = 0; i < 50; i++) assert.equal(await r.wv.executeJavaScript("1"), "ran");
  assert.equal(r.lookups(), 1);
});

test("planted: a lookup per call, as before -- caught", async () => {
  const { isolate } = await import(pathToFileURL(out).href + "?b");
  const r = rig(true);
  isolate(r.wv);
  for (let i = 0; i < 50; i++) await r.wv.executeJavaScript("1");
  assert.equal(r.lookups(), 50);
});
