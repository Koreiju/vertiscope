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
