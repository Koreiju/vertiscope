// PLUGIN_GOAL 268: a chunk node's sound is read off its projector channels.
import { test } from "node:test";
import assert from "node:assert/strict";
import { nodeSpectrum } from "../src/projsound.ts";

test("hue in degrees spreads over the scale; channels become harmonics", () => {
  const low = nodeSpectrum([0, 0.5, 0.5, 0, 0, 0]), high = nodeSpectrum([350, 0.5, 0.5, 1, 1, 1]);
  assert.equal(low.hz, 220);
  assert.ok(high.hz > 400);                       // degrees were clamped to the top before the fix
  assert.deepEqual(high.amp, [1, 0.5, 0.5, 1, 1, 1]);
  assert.equal(nodeSpectrum([1, 2]), null);
});

test("269: material sets the transients -- metal rings longer, rough attacks slower, iridescent loops", async () => {
  const { nodeEnvelope } = await import("../src/projsound.ts");
  const plastic = nodeEnvelope([0, 0.5, 0.5, 0, 0, 0]), metal = nodeEnvelope([0, 0.5, 0.5, 0, 1, 0]);
  const rough = nodeEnvelope([0, 0.5, 0.5, 1, 0, 0]), irid = nodeEnvelope([0, 0.5, 0.5, 0, 0, 1]);
  assert.ok(metal.decay > plastic.decay * 5 && metal.release > plastic.release);
  assert.ok(rough.attack > plastic.attack * 10);
  assert.equal(plastic.loopHz, 0); assert.ok(irid.loopHz > 0);
});

test("269: with the embedding spectrum present, it is the harmonics (16 of them)", async () => {
  const spec = Array.from({ length: 16 }, (_, i) => i / 15);
  const s = nodeSpectrum([0, 0.5, 0.5, 0, 0, 0, null, null, null, null, ...spec]);
  assert.equal(s.amp.length, 17);
  assert.deepEqual(s.amp.slice(1), spec);
});

test("274: material picks the pad's chord quality; root an octave under the pluck", async () => {
  const { nodeChord, nodeSpectrum } = await import("../src/projsound.ts");
  const base = [0, 0.5, 0.5];
  assert.deepEqual(nodeChord([...base, 0.9, 0, 0]).semis, [0, 3, 7, 12]);   // rough: minor
  assert.deepEqual(nodeChord([...base, 0, 0.9, 0]).semis, [0, 4, 7, 11]);   // metal: maj7
  assert.deepEqual(nodeChord([...base, 0, 0, 0]).semis, [0, 4, 7, 12]);
  assert.equal(nodeChord([...base, 0, 0, 0]).root, nodeSpectrum([...base, 0, 0, 0]).hz / 2);
  assert.equal(nodeChord([1, 2]), null);
});
