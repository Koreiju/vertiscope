/** PLUGIN_GOAL 268: sound as a UMAP projector dimension. A chunk node's tone is read off
 *  the same projector channels as its colour and material (`hsv`, six values in [0, 1]):
 *  hue picks the pitch, the other five are its harmonic amplitudes -- a spectrum per node. */
let ac: AudioContext | null = null;

/** hsv[0] (hue, degrees 0..360) -> a pentatonic pitch over two octaves from 220 Hz; hsv[1..5] -> harmonics 2..6. */
export function nodeSpectrum(hsv: number[] | null | undefined): { hz: number; amp: number[] } | null {
  if (!hsv || hsv.length < 6) return null;
  const steps = [0, 2, 4, 7, 9], k = Math.min(9, Math.max(0, Math.round((((hsv[0] % 360) + 360) % 360) / 360 * 9)));
  const hz = 220 * Math.pow(2, (12 * Math.floor(k / 5) + steps[k % 5]) / 12);
  return { hz, amp: [1, ...hsv.slice(1, 6).map((v) => Math.min(1, Math.max(0, v)))] };
}

/** Play a node's spectrum for 0.2 s; returns it (null when the node has no channels). */
export function playNode(hsv: number[] | null | undefined): { hz: number; amp: number[] } | null {
  const s = nodeSpectrum(hsv);
  if (!s) return null;
  try {
    const a = ac || (ac = new AudioContext()), o = a.createOscillator(), g = a.createGain(), t = a.currentTime;
    o.setPeriodicWave(a.createPeriodicWave(new Float32Array(s.amp.length + 1), Float32Array.from([0, ...s.amp])));
    o.frequency.value = s.hz;
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.04, t + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.2);
    o.connect(g).connect(a.destination); o.start(t); o.stop(t + 0.22);
  } catch { /* no audio device */ }
  return s;
}
