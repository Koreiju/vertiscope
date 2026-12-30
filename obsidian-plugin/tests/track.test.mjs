// 330: "time profiling that detects unexpected jitters in state persistence".
import { test } from "node:test";
import assert from "node:assert/strict";
const { jitters } = await import("../src/track.ts");

/** Frames of 16 ms (or `ms[i]`): the preview at x(i), a state element at s(i). */
const rows = (n, x, { ms = () => 16, s = () => "", down = () => false, grown = () => 0 } = {}) => {
  let at = 0;
  return Array.from({ length: n }, (_, i) => ({ at: (at += ms(i)), ms: ms(i), down: down(i), places: { "preview a": [x(i), 100, x(i) + 450, 300 + grown(i)] }, state: { preview: s(i), camera: String(i) } }));
};

test("a panel thrown in one frame is a snap, with its frame", () => {
  const got = jitters(rows(40, (i) => (i < 20 ? 300 : 380), { ms: (i) => (i === 20 ? 33 : 16) }));
  assert.deepEqual(got.map((j) => [j.key, j.kind, j.what, j.frame_ms]), [["preview a", "snap", "80 px in one frame", 33]]);
});

test("a glide, a flight over a slow frame, a drag and a panel that grows are not", () => {
  assert.deepEqual(jitters(rows(40, () => 300, { grown: (i) => (i < 20 ? 0 : 200) })), []);
  assert.deepEqual(jitters(rows(60, (i) => 300 + 200 * (1 - Math.exp(-Math.max(0, i - 20) / 6)))), []);
  let x = 0; const ms = (i) => (i === 30 ? 50 : 16), xs = Array.from({ length: 60 }, (_, i) => (x += 0.8 * ms(i)));
  assert.deepEqual(jitters(rows(60, (i) => xs[i], { ms })), []);
  assert.deepEqual(jitters(rows(40, (i) => (i < 20 ? 300 : 380), { down: (i) => i > 15 && i < 25 })), []);
});

test("a state that comes back at once, or goes through a third value, is a flip; one that stays is not", () => {
  const flip = jitters(rows(100, () => 0, { s: (i) => (i < 30 ? "a" : i < 45 ? "" : "a") }));
  assert.deepEqual(flip.map((j) => [j.key, j.kind]), [["preview", "flip"]]);
  assert.equal(jitters(rows(100, () => 0, { s: (i) => (i < 30 ? "" : i < 40 ? "a" : i < 50 ? "b" : "c") })).length, 2);
  assert.deepEqual(jitters(rows(200, () => 0, { s: (i) => (i < 30 ? "a" : i < 120 ? "b" : "a") })), []);
});
