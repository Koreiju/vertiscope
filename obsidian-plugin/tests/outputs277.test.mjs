// 277: a cell that opened pages produces an interactive ```browser fence in its readout.
import { test } from "node:test";
import assert from "node:assert/strict";
import { browserUnder, withBrowser, renderOutput, outputAfter, markdownOutputs, withOutput, withView } from "../src/outputs.ts";

test("the last opened page is a live browser fence, earlier ones links; the block still parses", () => {
  const out = renderOutput({ ok: true, value: "[]", count: 3 }, "h", ["https://a.com/x", "https://b.com/y", "https://b.com/y"]);
  const i = out.indexOf("```browser");
  assert.ok(i > 0 && out[i + 1] === "https://b.com/y" && out[i + 2] === "```");
  assert.ok(out.some((l) => l.includes("](https://a.com/x)")));
  const lines = ["```python", "x", "```", ...out, "after"];
  const b = outputAfter(lines, 2);
  assert.equal(lines[b.closeLine], "<!-- /nb-output -->");
});

test("no pages opened: no fence (planted arm of the same call)", () => {
  assert.ok(!renderOutput({ ok: true, value: "1", count: 1 }, "h").some((l) => l.startsWith("```browser")));
});

test("a value that is a piece of a page is written as markdown, not as code (312 c)", () => {
  const md = "1. [DOAJ](https://doaj.org/)\n   An index.";
  const out = renderOutput({ ok: true, value: "[<div 'DOAJ'>]", markdown: md, stdout: "hi\n", count: 1 }, "h", ["https://s.com/"]);
  assert.ok(out[0].includes("format=markdown") && out.includes("1. [DOAJ](https://doaj.org/)") && !out.join("\n").includes("<div"));
  assert.ok(out.indexOf("hi") < out.indexOf("1. [DOAJ](https://doaj.org/)") && out.indexOf("```browser") > out.indexOf("   An index."));
  const lines = ["```python", "x", "```", ...out, "after"];
  assert.equal(lines[outputAfter(lines, 2).closeLine], "<!-- /nb-output -->");
  // planted: the same value without markdown stays code, as every other value does
  assert.ok(renderOutput({ ok: true, value: "[<div 'DOAJ'>]", count: 1 }, "h")[0].includes("format=text"));
});

test("a markdown output's window covers its markdown only, and a re-run keeps its view (312 d)", () => {
  const r = { ok: true, value: "x", markdown: "1. [A](https://a.com/)\n2. [B](https://b.com/)", stdout: "hi", count: 1 };
  const cell = ["```python", "x", "```"], text = [...cell, ...renderOutput(r, "h", ["https://s.com/"]), "after"].join("\n");
  const lines = text.split("\n"), [o, ...more] = markdownOutputs(lines);
  assert.equal(more.length, 0);
  assert.equal(lines.slice(o.from, o.to + 1).join("\n").trim(), r.markdown);  // not the printed "hi", not the browser
  assert.equal(o.view, "window");
  lines[o.openLine] = withView(lines[o.openLine], "hidden");
  const again = withOutput(lines.join("\n"), 2, renderOutput({ ...r, count: 2 }, "h2", []));
  assert.equal(markdownOutputs(again.split("\n"))[0].view, "hidden");
  assert.ok(again.includes("hash=h2") && again.includes("count=2") && again.endsWith("after"));
  assert.equal(withView(withView(lines[o.openLine], "full"), "window"), text.split("\n")[o.openLine]);  // nothing left behind
  assert.equal(outputAfter(lines, 2).attrs.format, "markdown");
});

test("text outputs and an unclosed marker have no window (planted: each would have swallowed the note)", () => {
  assert.equal(markdownOutputs(["```python", "x", "```", ...renderOutput({ ok: true, value: "1", count: 1 }, "h")]).length, 0);
  assert.equal(markdownOutputs(["<!-- nb-output hash=h status=ok format=markdown -->", "1. a", "rest of the note"]).length, 0);
});

test("312 d: a running cell gets a browser under it, and only one", async () => {

  const F = "`".repeat(3), cell = [F + "python", "browser.go(u)", F];
  const fresh = withBrowser([...cell, "", "After."].join("\n"), 2, "https://a.test/");
  assert.equal(browserUnder(fresh.split("\n"), 2), 4);
  assert.ok(fresh.endsWith("<!-- /nb-output -->\n\nAfter."));
  assert.equal(withBrowser(fresh, 2, "https://b.test/"), fresh);                 // it has one: driven, not doubled
  const kept = withBrowser([...cell, "<!-- nb-output hash=a count=1 status=ok -->", "old", "<!-- /nb-output -->"].join("\n"), 2, "https://a.test/");
  assert.ok(kept.includes("old\n" + F + "browser\nhttps://a.test/\n" + F + "\n<!-- /nb-output -->"));   // the last result stays until the new one
  assert.equal(browserUnder([...cell, ...cell, F + "browser", "x", F], 2), -1);  // the next cell's is not this one's
});
