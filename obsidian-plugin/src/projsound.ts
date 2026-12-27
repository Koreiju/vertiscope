/** PLUGIN_GOAL 268: sound as a UMAP projector dimension. A chunk node's tone is read off
 *  the same projector channels as its colour and material (`hsv`, six values in [0, 1]):
 *  hue picks the pitch, the other five are its harmonic amplitudes -- a spectrum per node. */
let ac: AudioContext | null = null;
let lastAt = -1e9, voices = 0;
export let skipped = 0;
/** Mute (user, 2026-12-17: "add a mute button for sound"). Remembered across reloads; suspends the
 *  context so a held pad stops too. Every voice in the plugin checks this one switch. */
export const isMuted = (): boolean => localStorage.getItem("domvec-muted") !== "";  // off until the reader turns it on (2026-12-26)
export function setMuted(on: boolean): void {
  localStorage.setItem("domvec-muted", on ? "1" : "");
  if (ac) void (on ? ac.suspend() : ac.resume());
}

/** hsv[0] (hue, degrees 0..360) -> a pentatonic pitch over two octaves from 220 Hz; hsv[1..5] -> harmonics 2..6. */
export interface Envelope { attack: number; decay: number; sustain: number; release: number; loopHz: number }
/** 269: transients from the material the node is drawn with (hsv[3..5] = roughness,
 *  metalness, iridescence), so sight and sound agree: rough scrapes in slowly, metal
 *  rings long, iridescence shimmers (a looping tremolo). Seconds and Hz. */
export function nodeEnvelope(hsv: number[]): Envelope {
  const [r, m, i] = hsv.slice(3, 6).map((v) => Math.min(1, Math.max(0, v || 0)));
  return { attack: 0.005 + 0.12 * r, decay: 0.08 + 0.9 * m, sustain: 0.15 + 0.5 * m, release: 0.1 + 0.6 * m, loopHz: i > 0.5 ? 4 + 10 * (i - 0.5) : 0 };
}

export function nodeSpectrum(hsv: number[] | null | undefined): { hz: number; amp: number[] } | null {
  if (!hsv || hsv.length < 6) return null;
  const steps = [0, 2, 4, 7, 9], k = Math.min(9, Math.max(0, Math.round((((hsv[0] % 360) + 360) % 360) / 360 * 9)));
  const hz = 220 * Math.pow(2, (12 * Math.floor(k / 5) + steps[k % 5]) / 12);
  // 269: the embedding's own 16-band Fourier spectrum (hsv[10..25]) when the projector sent
  // it; before that, the five colour/material channels stand in.
  const bands = hsv.length >= 26 ? hsv.slice(10, 26) : hsv.slice(1, 6);   // spectrum at 10..25 (6..9: glyph patterns)
  return { hz, amp: [1, ...bands.map((v) => Math.min(1, Math.max(0, v)))] };
}

/** 274: the chord a node asks of the pad -- root from its hue (one octave below the
 *  pluck), quality from its material: rough -> minor, metallic -> major seventh,
 *  otherwise major; four voices, semitones above the root. */
export function nodeChord(hsv: number[] | null | undefined): { root: number; semis: number[] } | null {
  const s = nodeSpectrum(hsv);
  if (!s) return null;
  const [r, m] = hsv!.slice(3, 5).map((v) => Math.min(1, Math.max(0, v || 0)));
  const semis = r > 0.6 ? [0, 3, 7, 12] : m > 0.6 ? [0, 4, 7, 11] : [0, 4, 7, 12];
  if ((globalThis as any).__domvecPlantPadFixedChord) return { root: 110, semis: [0, 4, 7, 12] };   // planted: every node, one chord
  return { root: s.hz / 2, semis };
}

/** 274: one continuous ambient pad -- four voices built once, never retriggered. A hover
 *  glides the chord (2 s) and fades the pad in; ~2 s after the last hover it fades out.
 *  The voices' timbre is the node's spectrum. Constant DSP cost, whatever the pointer does. */
let pad: { osc: OscillatorNode[]; gain: GainNode; filt: BiquadFilterNode } | null = null;
let padIdle = 0;
export const padStats = { chords: 0, built: 0, stopped: 0 };
/** Silence the pad now (the atlas has its own sound, 285). */
export function padStop(): void {
  window.clearTimeout(padIdle);
  if (pad && ac) { pad.gain.gain.cancelScheduledValues(ac.currentTime); pad.gain.gain.setTargetAtTime(0, ac.currentTime, 0.05); padStats.stopped++; }
}
export function padTo(hsv: number[] | null | undefined): { root: number; semis: number[] } | null {
  const c = nodeChord(hsv);
  if (!c || isMuted()) return null;
  try {
    const a = ac || (ac = new AudioContext());
    if (!pad) {
      const gain = a.createGain(), filt = a.createBiquadFilter();
      gain.gain.value = 0; filt.type = "lowpass"; filt.frequency.value = 900; filt.Q.value = 0.3;
      filt.connect(gain).connect(a.destination);
      const osc = c.semis.map((_, i) => { const o = a.createOscillator(); o.detune.value = (i - 1.5) * 6; o.connect(filt); o.start(); return o; });
      pad = { osc, gain, filt }; padStats.built++;
    }
    const t = a.currentTime, sp = nodeSpectrum(hsv)!;
    const wave = a.createPeriodicWave(new Float32Array(sp.amp.length + 1), Float32Array.from([0, ...sp.amp.map((x, i) => x / (i + 1))]));
    pad.osc.forEach((o, i) => { o.setPeriodicWave(wave); o.frequency.setTargetAtTime(c.root * Math.pow(2, c.semis[i] / 12), t, 0.6); });
    // Checks drive the pad to prove it stops; they must not be heard doing it ('arps are still present').
    pad.gain.gain.setTargetAtTime((window as any).__domvecMuteChecks ? 0 : 0.03, t, 0.8);
    padStats.chords++;
    window.clearTimeout(padIdle);
    padIdle = window.setTimeout(() => { if (pad && ac) pad.gain.gain.setTargetAtTime(0, ac.currentTime, 1.2); }, 2000);
  } catch { /* no audio device */ }
  return c;
}

/** Play a node's spectrum under its envelope; returns it (null when the node has no channels).
 *  Superseded on hover by `padTo` (274); kept for a one-shot cue. */
export function playNode(hsv: number[] | null | undefined): { hz: number; amp: number[] } | null {
  const s = nodeSpectrum(hsv);
  if (!s) return null;
  // DSP budget (user, 2026-12-12: "might be sound and dsp lag too"): a sweep across a dense
  // cloud started a voice per node. One tone per 120 ms, at most 4 sounding at once.
  const now = performance.now();
  if (isMuted() || now - lastAt < 120 || voices >= 4) { skipped++; return s; }
  lastAt = now; voices++;
  try {
    const a = ac || (ac = new AudioContext()), o = a.createOscillator(), g = a.createGain(), t = a.currentTime;
    o.setPeriodicWave(a.createPeriodicWave(new Float32Array(s.amp.length + 1), Float32Array.from([0, ...s.amp])));
    o.frequency.value = s.hz;
    const e = nodeEnvelope(hsv!), peak = 0.04, end = t + e.attack + e.decay + e.release;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(peak, t + e.attack);
    g.gain.exponentialRampToValueAtTime(peak * e.sustain, t + e.attack + e.decay);
    g.gain.exponentialRampToValueAtTime(0.0001, end);
    if (e.loopHz) {                       // the loop: a tremolo on the gain
      const lfo = a.createOscillator(), depth = a.createGain();
      lfo.frequency.value = e.loopHz; depth.gain.value = peak * 0.4;
      lfo.connect(depth).connect(g.gain); lfo.start(t); lfo.stop(end);
    }
    o.connect(g).connect(a.destination); o.start(t); o.stop(end + 0.02);
    o.onended = () => { voices--; o.disconnect(); g.disconnect(); };
  } catch { voices = Math.max(0, voices - 1); /* no audio device */ }
  return s;
}
