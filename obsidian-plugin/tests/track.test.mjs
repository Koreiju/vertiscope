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

test("a piece drawn as pointed at for a moment, with the pointer at rest, is a flip; one the pointer passes over is not", () => {
  const card = (hand) => rows(200, () => 0).map((r, i) => ({ ...r, hand, state: { ...r.state, pointed: i % 64 > 58 ? "page W" : "" } }));
  assert.deepEqual(jitters(card()).map((j) => [j.key, j.kind]), Array(3).fill(["pointed", "flip"]));      // planted: as the drive-in window showed it
  assert.deepEqual(jitters(card(true)), []);
});

test("picture cards that step to another size are told, all in one line", () => {
  const cards = (f) => rows(100, () => 0).map((r, i) => ({ ...r, ...f(i) }));
  assert.deepEqual(jitters(cards(() => ({}))), []);
  assert.deepEqual(jitters(cards((i) => (i % 40 === 5 ? { cards: 2, most: 18 + i } : {}))).map((j) => [j.key, j.kind, j.what]), [["picture cards", "blink", "6 times another size in one step, up to 103 px"]]);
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

test("pieces, orbs and links of the world that jump in one frame are told; those that go over, or follow the reader, are not", () => {
  const world = (more) => rows(200, () => 0).map((r, i) => ({ ...r, state: { ...r.state, level: "chunk" }, ...more(i) })), once = (x, els = 1) => (i) => (i === 100 ? x : els);
  const ease = (i) => Math.exp((i < 100 ? 0 : Math.exp(-(i - 100) / 12)) / 12);                // three times as large in half a second
  assert.deepEqual(jitters(world((i) => ({ grew: ease(i), lit: ease(i), shift: i < 100 ? 0 : 60 * Math.sin(Math.min(Math.PI, (i - 99) / 20)) }))), []);
  // planted: the ninth and tenth films: another size of every orb, the links dark, and a small world laid out anew under the reader's eyes
  assert.deepEqual(jitters(world((i) => ({ grew: once(3)(i), lit: once(0.2)(i), shift: once(140, 0.4)(i) }))).map((j) => [j.key, j.kind, j.what]),
    [["pieces of the world", "snap", "140 px in one frame"], ["size of the orbs", "snap", "200% in one frame"], ["links of world", "snap", "-80% in one frame"]]);
  assert.deepEqual(jitters(world((i) => ({ lit: once(5)(i), hand: i === 98 }))), []);
  assert.deepEqual(jitters(world((i) => ({ shift: once(140, 0)(i), own: i > 95 && i < 110 }))), []);         // the wheel
  assert.deepEqual(jitters(world((i) => ({ grew: once(3)(i), shift: once(140, 0)(i), state: { level: i < 100 ? "" : "chunk" } }))), []);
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
