// 276: play / pause / stop in notebook and cell scopes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { RunControl, unfinished } from "../src/runcontrol.ts";

function host(script) {
  const ran = [], cells = [{ line: 1, code: "a" }, { line: 5, code: "b" }, { line: 9, code: "c" }];
  let interrupted = 0;
  return { ran, get interrupted() { return interrupted; },
    cells: async () => cells,
    run: async (_n, c) => { ran.push(c.code); return script(c.code, ran); },
    interrupt: async () => { interrupted++; return true; } };
}

test("unfinished: a non-empty list readout cycles, [] and errors do not", () => {
  assert.ok(unfinished({ ok: true, value: "['x']" }));
  assert.ok(!unfinished({ ok: true, value: "[]" }) && !unfinished({ ok: false, value: "['x']" }) && !unfinished({ ok: true, value: "3" }));
});

test("notebook play runs top to bottom, cycling a step until []", async () => {
  let left = 2;
  const h = host((c) => ({ ok: true, value: c === "b" ? (left-- > 0 ? "['p']" : "[]") : "1" }));
  await new RunControl(h, "n.md").play();
  assert.deepEqual(h.ran, ["a", "b", "b", "b", "c"]);
});

test("cell play runs only its cell; pause resumes the notebook where it stopped; stop interrupts", async () => {
  const h1 = host(() => ({ ok: true, value: "1" }));
  await new RunControl(h1, "n.md", 5).play();
  assert.deepEqual(h1.ran, ["b"]);

  let rc;
  const h2 = host((c) => { if (c === "a") rc.pause(); return { ok: true, value: "1" }; });
  rc = new RunControl(h2, "n.md");
  await rc.play();
  assert.equal(rc.state, "paused"); assert.deepEqual(h2.ran, ["a"]);
  await rc.play();
  assert.deepEqual(h2.ran, ["a", "b", "c"]); assert.equal(rc.state, "idle");

  const h3 = host((c) => { if (c === "a") void rc.stop(); return { ok: true, value: "1" }; });
  rc = new RunControl(h3, "n.md");
  await rc.play();
  assert.deepEqual(h3.ran, ["a"]); assert.equal(h3.interrupted, 1); assert.equal(rc.state, "idle");
});
