// 324 f: what a cell calls stands below it, whatever it is.
import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
registerHooks({ resolve: (s, c, next) => s === "obsidian" ? { url: "data:text/javascript,export class Component{};export const MarkdownRenderer={};export class TFile{}", shortCircuit: true } : next(s, c) });
const { calledIn, quietNote } = await import("../src/called.ts");
const { findFences } = await import("../src/fences.ts");

const note = (...cells) => cells.map((c) => "```python\n" + c + "\n```").join("\n\n");
const of = (text, n) => calledIn(text, findFences(text)[n]);

test("a notebook and a model are found by the call, and by the name a cell above gave them", () => {
  const t = note('j = ego.open("Journals")\njev = model.load("jev")', "rows = j.index", "keep = [r for r in rows if jev.decide(r, kinds)]", "print(1)");
  assert.deepEqual(of(t, 0), [{ kind: "note", said: "Journals", wants: [] }, { kind: "model", said: "jev", wants: [] }]);
  assert.deepEqual(of(t, 1), [{ kind: "note", said: "Journals", wants: ["index"] }]);
  assert.deepEqual(of(t, 2), [{ kind: "model", said: "jev", wants: ["decide"] }]);
  assert.deepEqual(of(t, 3), []);
  assert.deepEqual(of(note('ego.note("research/venues", "Venues", rows=rows)'), 0), [{ kind: "note", said: "research/venues", wants: [] }]);
  assert.deepEqual(of(note('ego.open("Journals").index'), 0), [{ kind: "note", said: "Journals", wants: ["index"] }]);
});

test("a name that means something else since, a word in quotes, a comment or another thing's part is no call (planted: each did)", () => {
  assert.deepEqual(of(note('j = ego.open("Journals")', "j = 3", "j + 1"), 2), []);
  assert.deepEqual(of(note('j = ego.open("Journals")', 'print("j")  # j', "x.j"), 1), []);
  assert.deepEqual(of(note('j = ego.open("Journals")', 'print("j")  # j', "x.j"), 2), []);
});

test("a drawn notebook brings no second live browser or chat with it", () => {
  const F = "```";
  const got = quietNote(["# A", F + "python", "x = 1", F, "<!-- nb-output hash=1 -->", F + "browser", "https://a.com/", "name: s", F, "<!-- /nb-output -->", F + "chat", "why?", F, "end"].join("\n"));
  assert.ok(!/^```(browser|chat)/m.test(got) && !got.includes("nb-output"));
  assert.ok(got.includes("*browser · https://a.com/*") && got.includes("*chat · why?*") && got.includes("x = 1") && got.endsWith("end"));
});
