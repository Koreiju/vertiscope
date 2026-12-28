// 325: the fit's colour as the fit means it, and the ego's orbs drawn by the world's own shaders.
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseHTML } from "linkedom";
import { fitColour, inksOf, pictureFit } from "../src/fitcolour.ts";

const light = (css) => Number(/(\d+)%\)$/.exec(css)[1]);

test("a bright node keeps its colour: a value is not a lightness", () => {
  const hsv = [159, 0.63, 0.92];
  assert.ok(light(fitColour(hsv)) <= 70);
  globalThis.__domvecPlantHsvAsHsl = true;
  try { assert.equal(light(fitColour(hsv)), 92); } finally { delete globalThis.__domvecPlantHsvAsHsl; }   // planted: near white
});

test("order is kept and no node is near black", () => {
  const l = [0.45, 0.7, 0.95].map((v) => light(fitColour([10, 0.85, v])));
  assert.ok(l[0] < l[1] && l[1] < l[2] && l[0] >= 40);
  assert.equal(fitColour([10, 0, 1]), "hsl(10.0, 0%, 100%)");
});

test("326: a strip of sprites is no picture of a node, and a picture leaves a clear edge in its cell", () => {
  assert.equal(pictureFit(3000, 40, 64), null);
  assert.equal(pictureFit(20, 900, 64), null);
  for (const [w, h] of [[640, 480], [300, 1200], [16, 16], [1200, 250]]) {
    const at = pictureFit(w, h, 64);
    assert.ok(at.x >= 1 && at.y >= 1 && at.x + at.w <= 63 && at.y + at.h <= 63, JSON.stringify([w, h, at]));
  }
  globalThis.__domvecPlantStrips = true;
  try { const at = pictureFit(3000, 40, 64); assert.ok(at.w === 64 && at.h === 1 && at.x === 0); } finally { delete globalThis.__domvecPlantStrips; }
});

test("a snapshot's inks are its words' colours, by letters", () => {
  const inks = (h) => Object.fromEntries(inksOf(parseHTML("<!doctype html><html><body>" + h + "</body></html>").document, "own"));
  const dark = "rgb(34, 34, 34)", light = "rgb(204, 204, 204)";
  assert.deepEqual(inks(`<article style="color:${dark}"> <p style="color:${light}">Radix tree</p>. </article>`), { [light]: 10, [dark]: 1 });
  assert.deepEqual(inks("<p>none named</p>"), { own: 10 });
});
