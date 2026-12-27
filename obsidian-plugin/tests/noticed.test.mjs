import test from "node:test";
import assert from "node:assert/strict";
import { fresh, digest } from "../../.claude/hooks/noticed.mjs";

const ep = (at, summary, severity_ms, idle = 100) => ({ at, summary, severity_ms, context: { reader_idle_ms: idle } });
const state = { plugin: { episodes: [
  ep(3000, "a preview stood 300 px from its node", 300), ep(1000, "a preview stood 90 px from its node", 90),
  ep(2000, "rAF frame hitch 400 ms", 400, 60000), ep(4000, "rAF frame hitch 250 ms", 250) ] } };

test("only the reader's own faults, only the new ones, in order", () => {
  assert.deepEqual(fresh(state, 0).map((e) => e.at), [1000, 3000, 4000]);   // 2000: nobody was there, a check's own
  assert.deepEqual(fresh(state, 3000).map((e) => e.at), [4000]);
  assert.deepEqual(fresh(null, 0), []);
});

test("a fault that repeats is one line, with its count and its worst", () => {
  const lines = digest(fresh(state, 0)).map((d) => d.line);
  assert.equal(lines.length, 2);
  assert.match(lines[0], /^2x, worst: a preview stood 300 px/);
});
