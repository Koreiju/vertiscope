// 277: a cell that opened pages produces an interactive ```browser fence in its readout.
import { test } from "node:test";
import assert from "node:assert/strict";
import { withBranch, browserFences, browsersOf, inOutput, browserUnder, withBrowser, withBrowserPage, renderOutput, outputAfter, markdownOutputs, withOutput, withView } from "../src/outputs.ts";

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
  const out = renderOutput({ ok: true, value: "[<div 'DOAJ'>]", markdown: "````text\nhi\n````\n\n" + md, stdout: "hi\n", count: 1 }, "h", ["https://s.com/"]);
  assert.equal(out.filter((l) => l === "hi").length, 1);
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

test("312 e: each named browser keeps a fence of its own", () => {
  const F = "`".repeat(3);
  const out = renderOutput({ ok: true, markdown: "1. A", count: 1 }, "h",
    [{ url: "https://a.test/", name: "doaj" }, { url: "https://p.test/", name: "papers" }, { url: "https://a.test/2", name: "doaj" }]);
  assert.deepEqual(browserFences(out).map((f) => [f.name, f.url]), [["doaj", "https://a.test/2"], ["papers", "https://p.test/"]]);
  const lines = [F + "python", "x", F, ...out];
  const [o] = markdownOutputs(lines);
  assert.ok(lines.slice(o.from, o.to + 1).includes("1. A") && !lines.slice(o.from, o.to + 1).some((l) => l.includes("browser")));   // outside the window
  assert.equal(browserUnder(lines, 2, "papers"), lines.indexOf("https://p.test/") - 1);
  assert.equal(browserUnder(lines, 2), -1);                                       // the note's own is not one of them
  const text = withBrowser(lines.join("\n"), 2, "https://c.test/", "third");
  assert.equal(browserFences(text.split("\n")).length, 3);
  assert.equal(browserFences(withBrowserPage(text, "papers", "https://p.test/9").split("\n"))[1].url, "https://p.test/9");
});

test("324 f: which browsers a cell uses, and the page each had there", () => {
  const F = "`".repeat(3), py = (...l) => [F + "python", ...l, F], shown = (url, name = "") => ["<!-- nb-output hash=h -->", F + "browser", url, ...(name ? ["name: " + name] : []), F, "<!-- /nb-output -->"];
  const lines = [...py('found = world.web("tides")'), ...shown("https://a.test/"), ...py('doaj = web.browser("d.test")', "doaj.click(x)"), ...shown("https://d.test/", "doaj"),
    ...py("browser.open(found[0])"), ...py("print(found)"), F + "browser", "https://own.test/", F];
  const cells = lines.flatMap((l, i) => (l === F + "python" ? [{ openLine: i, closeLine: lines.indexOf(F, i + 1) }] : [])).map((c) => ({ ...c, body: lines.slice(c.openLine + 1, c.closeLine).join("\n") }));
  assert.deepEqual(cells.map((c) => browsersOf(lines, c)), [[{ name: "", url: "https://a.test/" }], [{ name: "doaj", url: "https://d.test/" }], [{ name: "", url: "https://a.test/" }], []]);
  assert.equal(inOutput(lines, lines.indexOf("https://a.test/")), true);
  assert.equal(inOutput(lines, lines.indexOf("https://own.test/")), false);   // planted near-miss: a browser block of the reader's own stays a browser
});

test("326: a chunk fence with its first word changed to browser keeps its cid, and its page is not written over it", () => {
  const full = ["```browser", "cid: https://a.com/x?q=1#abc123", "---", "words", "```"], bare = ["```browser", "cid: abc123", "```"];
  assert.deepEqual(browserFences(full), [{ line: 0, url: "https://a.com/x?q=1", name: "", cid: "abc123" }]);
  assert.deepEqual(browserFences(bare), [{ line: 0, url: "", name: "", cid: "abc123" }]);
  assert.equal(browserFences(["```browser", "https://a.com/#cid", "```"])[0].cid, "");
  assert.equal(withBrowserPage(full.join("\n"), "", "https://b.com/"), full.join("\n"));
});

test("326: a branch is one line in a cell of its own, after the cell and its output, under a name still free", () => {
  const note = ["```python", 'site = web.browser("https://a.com/")', "```", ...renderOutput({ ok: true, value: "1", count: 1 }, "h"), "after"].join("\n");
  const b = withBranch(note, 2, "site", 'https://a.com/?q="x"'), lines = note.split("\n");
  assert.equal(lines[b.at], "after");
  assert.equal(b.name, "site_2");
  assert.ok(b.insert.includes('site_2 = web.browser("https://a.com/?q=\\"x\\"")'));
  assert.equal(withBranch(note + "\nsite_2 = 1", 2, "site_2", "https://a.com/").name, "site_3");
  assert.equal(withBranch("```browser\nhttps://a.com/\n```", 2, "", "https://a.com/").name, "browser_2");
});
