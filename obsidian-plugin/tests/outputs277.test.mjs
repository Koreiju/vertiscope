// 277: a cell that opened pages produces an interactive ```browser fence in its readout.
import { test } from "node:test";
import assert from "node:assert/strict";
import { renderOutput, outputAfter } from "../src/outputs.ts";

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
