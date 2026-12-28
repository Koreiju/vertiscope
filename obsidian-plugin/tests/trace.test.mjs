// 324 d: what is done in a browser cell stands in it as code, the note's own text.
import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
registerHooks({ resolve: (s, c, next) => next(/^\.\/\w+$/.test(s) ? s + ".ts" : s, c) });
const { actLine, addAct, keepTraces, traceOf } = await import("../src/trace.ts");

const F = "```", note = (...trace) => [F + "python", 'site = web.browser("https://a.org")', F, "<!-- nb-output hash=1 -->", F + "browser", "https://a.org/", "name: site", ...trace, F, "<!-- /nb-output -->"].join("\n");
const put = (text, act) => { const c = addAct(text, 2, "site", act), l = text.split("\n"); l.splice(c.line, c.remove, c.insert); return l.join("\n"); };

test("an act is a line of code, in the words a cell uses", () => {
  assert.equal(actLine("site", { kind: "click", on: 'Say "Go"' }), 'site.click("Say \\"Go\\"")');
  assert.equal(actLine("shop", { kind: "click", on: "Add to cart", value: 3 }), 'shop.click("Add to cart", 3)');   // the third that says so
  assert.equal(actLine("", { kind: "fill", on: "Search", value: "peru" }), 'browser.fill("Search", "peru")');
});

test("acts follow each other; a field typed in again is one line (planted: a line for every letter)", () => {
  let t = put(note(), { kind: "fill", on: "Search", value: "pe" });
  t = put(t, { kind: "fill", on: "Search", value: "peru" });
  t = put(put(t, { kind: "submit", on: "" }), { kind: "click", on: "Next" });
  t = put(t, { kind: "click", on: "Next" });
  assert.deepEqual(traceOf(t, 2, "site").lines, ['site.fill("Search", "peru")', "site.submit()", 'site.click("Next")', 'site.click("Next")']);
  assert.ok(t.endsWith(F + "\n<!-- /nb-output -->"));
  assert.equal(addAct(note(), 2, "other", { kind: "click", on: "Go" }), null);
});

test("a run keeps what was done by hand (planted: its new output dropped it)", () => {
  const old = note('site.click("Go")').split("\n").slice(3), fresh = ["<!-- nb-output hash=2 -->", F + "browser", "https://a.org/two", "name: site", F, F + "browser", "https://b.org/", F, "<!-- /nb-output -->"];
  const got = keepTraces(fresh, old);
  assert.deepEqual(got.slice(1, 6), [F + "browser", "https://a.org/two", "name: site", 'site.click("Go")', F]);
  assert.deepEqual(got.slice(6), fresh.slice(5));
});
