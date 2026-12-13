// A chat reply's tool call is found (and run) rather than shown as text.
import { test } from "node:test";
import assert from "node:assert/strict";
import { toolCallIn } from "../src/chattool.ts";

test("finds the browser call in the reply the user saw; ignores prose and non-tool JSON", () => {
  const reply = 'Tool: {"browser": {"search": "what makes us uniquely human", "back": false, "forward": false, "chunks": true}}\n\n(The browser cell will display...)';
  assert.deepEqual(toolCallIn(reply), { browser: { search: "what makes us uniquely human", back: false, forward: false, chunks: true } });
  assert.equal(toolCallIn("no call here {not json}"), null);
  assert.equal(toolCallIn('{"a": 1, "b": 2}'), null);
});
