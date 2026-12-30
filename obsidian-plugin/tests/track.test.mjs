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

test("links that are stronger for one frame blink; links that grow, or are gone for good, do not", () => {
  const links = (f, off) => rows(120, () => 0).map((r, i) => ({ ...r, links: { "links of world": f(i) }, off: { rays: off ? off(i) : 0 } }));
  assert.deepEqual(jitters(links((i) => 10 + 0.01 * i)), []);
  assert.deepEqual(jitters(links((i) => (i < 60 ? 10 : 20))), []);                 // more links came, and stayed
  assert.deepEqual(jitters(links((i) => (i % 16 ? 10 : 15))).map((j) => [j.key, j.kind, j.what]), [["links of world", "blink", "7 times for a moment, up to +50% strong"]]);   // planted: as a sync drew them
  assert.deepEqual(jitters(links((i) => (i % 16 ? 0 : 15))).map((j) => j.what), ["7 times for a moment, out of nothing"]);      // far off, where they are not drawn
  assert.deepEqual(jitters(links((i) => (i > 30 && i < 40 ? 0 : 10))).map((j) => j.what), ["1 time for a moment, up to -100% strong"]);
  assert.deepEqual(jitters(links(() => 10, (i) => (i < 5 ? 12 : 1))).map((j) => [j.kind, j.what]), [["loose", "an end up to 12 px off, in 5 frames"]]);
});

test("a page that loses its links and gets them again is told; one that is closed, or another level, is not", () => {
  const world = (f, level = () => "chunk") => rows(400, () => 0).map((r, i) => ({ ...r, joined: f(i), state: { ...r.state, level: level(i) } }));
  // planted: the first scan of the eighth film, 1193 links, none, then 148 and 316
  assert.deepEqual(jitters(world((i) => (i < 100 ? 1193 : i < 250 ? 0 : i < 300 ? 148 : 316))).map((j) => [j.kind, j.what]), [["gone", "1193 of 1193 went in one frame, 148 were there 2400 ms later"]]);
  assert.deepEqual(jitters(world((i) => (i < 100 ? 1193 : 0))), []);
  assert.deepEqual(jitters(world((i) => (i < 100 ? 1193 : 900))), []);
  assert.deepEqual(jitters(world((i) => (i < 100 ? 1193 : i < 200 ? 0 : 500), (i) => (i < 100 ? "chunk" : ""))), []);
});

test("orbs and links that jump in one frame are told; those that go over, or follow the pointer or a new page, are not", () => {
  const world = (orb, links, more = () => ({})) => rows(200, () => 0).map((r, i) => ({ ...r, orb: orb(i), joined: 300, links: { "links of world": links(i) }, state: { ...r.state, level: "chunk" }, ...more(i) }));
  const over = (a, b) => (i) => b + (a - b) * Math.exp(-Math.max(0, i - 100) / 12), at = (a, b) => (i) => (i < 100 ? a : b);
  assert.deepEqual(jitters(world(over(1, 3), over(8, 40))), []);
  assert.deepEqual(jitters(world(at(1, 3), at(8, 40))).map((j) => [j.key, j.kind, j.what]), [["size of the orbs", "snap", "200% in one frame"], ["links of world", "snap", "400% in one frame"]]);   // planted: the ninth film at 40.3 s
  assert.deepEqual(jitters(world(() => 1, at(8, 40), (i) => ({ hand: i === 98 }))), []);
  assert.deepEqual(jitters(world(() => 1, at(8, 40), (i) => ({ joined: i < 100 ? 300 : 600 }))), []);
  assert.deepEqual(jitters(world(at(1, 3), () => 8, (i) => ({ state: { level: i < 100 ? "" : "chunk" } }))), []);
});

test("a glow that waits for a zoom to end is late; one that goes with it, or a view that stands, is not", () => {
  const zoom = (glow, eye = (i) => 1000 - 10 * Math.min(i, 60)) => rows(90, () => 0).map((r, i) => ({ ...r, eye: [0, 0, eye(i)], glow: glow(i) }));
  const goes = (i) => 0.2 + 0.01 * Math.min(i, 60);
  assert.deepEqual(jitters(zoom(goes)), []);
  const late = jitters(zoom((i) => goes(Math.floor(i / 30) * 30)));        // planted: twice a second, as it was
  assert.deepEqual(late.map((j) => [j.key, j.kind]), [["glow", "late"], ["glow", "late"]]);
  assert.match(late[0].what, /^stood 480 ms while the view moved, then went 150% in one frame$/);
  // new pieces came and the view did not move: not late, but a sky that is suddenly another is seen (333); one that goes over is not
  assert.deepEqual(jitters(zoom((i) => (i < 30 ? 0.2 : 0.4), () => 1000)).map((j) => [j.key, j.kind, j.what]), [["glow", "snap", "100% in one frame"]]);
  assert.deepEqual(jitters(zoom((i) => 0.4 - 0.2 * Math.exp(-Math.max(0, i - 30) / 5.6), () => 1000)), []);
  assert.deepEqual(jitters(zoom((i) => (i < 60 ? 1 : 0.16), (i) => 1000 + Math.min(i, 10))).map((j) => j.kind), ["snap"]);   // the view had stood still for long
  assert.deepEqual(jitters(zoom((i) => (i < 30 ? 1 : 0.6), (i) => 1000 - i + (i < 30 ? 0 : 400))), []);   // recentre: the view is cut, the glow with it
});
