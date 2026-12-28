// 276: play / pause / stop in notebook and cell scopes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { RunControl, runLine, unfinished } from "../src/runcontrol.ts";

function host(script) {
  const ran = [], cells = [{ line: 1, code: "a" }, { line: 5, code: "browser.open(b)" }, { line: 9, code: "c" }];
  let interrupted = 0;
  return { ran, get interrupted() { return interrupted; },
    cells: async () => cells,
    run: async (_n, c) => { ran.push(c.code); return script(c.code, ran); },
    interrupt: async () => { interrupted++; return true; } };
}

const OPEN = "browser.open(b)";
test("unfinished: only a cell that ends in what is left cycles; [] and errors do not", () => {
  const some = { ok: true, value: "['x']" };
  assert.ok(unfinished(some, OPEN) && unfinished(some, "x = 1\ntodo[1:]") && unfinished(some, "todo[1:]  # the rest"));
  assert.ok(!unfinished({ ok: true, value: "[]" }, OPEN) && !unfinished({ ok: false, value: "['x']" }, OPEN) && !unfinished({ ok: true, value: "3" }, OPEN));
  assert.ok(!unfinished(some, "papers") && !unfinished(some, "papers[:3]") && !unfinished(some, "browser.open(b)\npapers"));
});

test("a cell that shows a list runs once; one that makes no headway stops (planted: 12 runs each)", async () => {
  const plain = host(() => ({ ok: true, value: "['p']" }));
  await new RunControl(plain, "n.md", 1).play();
  assert.deepEqual(plain.ran, ["a"]);
  const stuck = host(() => ({ ok: true, value: "['p']" }));
  await new RunControl(stuck, "n.md", 5).play();
  assert.equal(stuck.ran.length, 2);
});

test("notebook play runs top to bottom, cycling a step until []", async () => {
  let left = 2;
  const h = host((c) => ({ ok: true, value: c === OPEN ? (left-- > 0 ? "['p" + left + "']" : "[]") : "1" }));
  await new RunControl(h, "n.md").play();
  assert.deepEqual(h.ran, ["a", OPEN, OPEN, OPEN, "c"]);
});

test("cell play runs only its cell; pause resumes the notebook where it stopped; stop interrupts", async () => {
  const h1 = host(() => ({ ok: true, value: "1" }));
  await new RunControl(h1, "n.md", 5).play();
  assert.deepEqual(h1.ran, [OPEN]);

  let rc;
  const h2 = host((c) => { if (c === "a") rc.pause(); return { ok: true, value: "1" }; });
  rc = new RunControl(h2, "n.md");
  await rc.play();
  assert.equal(rc.state, "paused"); assert.deepEqual(h2.ran, ["a"]);
  await rc.play();
  assert.deepEqual(h2.ran, ["a", OPEN, "c"]); assert.equal(rc.state, "idle");

  const h3 = host((c) => { if (c === "a") void rc.stop(); return { ok: true, value: "1" }; });
  rc = new RunControl(h3, "n.md");
  await rc.play();
  assert.deepEqual(h3.ran, ["a"]); assert.equal(h3.interrupted, 1); assert.equal(rc.state, "idle");
});

test("a run's pop-up is one short line (planted: the whole result, as before)", () => {
  const long = Array(8).fill("Directory of Open Access Journals 'https://doaj.org/'").join(",\n ");
  assert.equal(runLine(true, long, ["re-ran 1 reading lists"]), "done (re-ran 1 reading lists)");
  assert.ok(long.length > 400);
  assert.equal(runLine(true, "42"), "42");
  assert.equal(runLine(false, "NameError: name 'x' is not defined"), "NameError: name 'x' is not defined");
  const worst = runLine(false, "E ".repeat(300), ["n ".repeat(300)]);
  assert.ok(worst.length <= 145 && !worst.includes("\n"));
});

test("a traceback stops the notebook at its cell, and the next play goes on from there (324 d; planted: the cells below ran on without its names)", async () => {
  let broken = true;
  const h = host((c) => ({ ok: !(c === OPEN && broken), value: c === OPEN ? "[]" : "1" })), rc = new RunControl(h, "n.md");
  await rc.play();
  assert.deepEqual(h.ran, ["a", OPEN]);
  assert.equal(rc.state, "idle");
  broken = false;
  await rc.play();
  assert.deepEqual(h.ran, ["a", OPEN, OPEN, "c"]);
  await rc.play();
  assert.equal(h.ran[4], "a");
});
