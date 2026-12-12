import { test } from "node:test";
import assert from "node:assert/strict";
import esbuild from "esbuild";
import { fileURLToPath } from "node:url";

async function load(file) {
  const res = await esbuild.build({
    entryPoints: [fileURLToPath(new URL(`../src/${file}`, import.meta.url))],
    bundle: true, format: "esm", write: false, logLevel: "silent",
    // obsidian is the app's own module: a stub with the names chunkcell imports.
    plugins: [{ name: "obsidian-stub", setup(b) {
      b.onResolve({ filter: /^obsidian$/ }, () => ({ path: "obsidian", namespace: "stub" }));
      b.onLoad({ filter: /.*/, namespace: "stub" }, () => ({ contents: "export class Component {} export class TFile {} export const MarkdownRenderer = {}; export class MarkdownRenderChild {} export class Notice {} export class Menu {} export function setIcon() {}" }));
    } }],
  });
  return import("data:text/javascript;base64," + Buffer.from(res.outputFiles[0].text).toString("base64"));
}

test("a chunk id is its page url with the store id as tail, and parses back", async () => {
  const { parseChunkFence } = await load("chunkcell.ts");
  const p = parseChunkFence("cid: https://ex.com/a/b?q=1#abc123def\n---\nhello");
  assert.equal(p.cid, "abc123def");
  assert.equal(p.url, "https://ex.com/a/b?q=1");
  assert.equal(parseChunkFence("cid: abc123def\n---\nx").cid, "abc123def");
});
