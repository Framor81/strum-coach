import { describe, expect, it } from 'vitest';
import { applyBody, roomReverb, strikeString } from '../src/core/guitarSynth';
import { pluck, rng } from '../src/core/synth';

const SR = 48000;

/** Fundamental by autocorrelation with parabolic interpolation, over a steady stretch. */
function pitchOf(x: Float32Array, approx: number): number {
  const seg = x.subarray(Math.round(0.3 * SR), Math.round(1.1 * SR));
  const lo = Math.floor(SR / (approx * 1.06)), hi = Math.ceil(SR / (approx / 1.06));
  const ac = (lag: number) => { let s = 0; for (let i = 0; i + lag < seg.length; i++) s += seg[i] * seg[i + lag]; return s; };
  let best = lo, bestV = -Infinity;
  for (let lag = lo; lag <= hi; lag++) { const v = ac(lag); if (v > bestV) { bestV = v; best = lag; } }
  const [a, b, c] = [ac(best - 1), bestV, ac(best + 1)];
  return SR / (best + (0.5 * (a - c)) / (a - 2 * b + c));
}
const cents = (f: number, ref: number) => 1200 * Math.log2(f / ref);
const NOTES = [82.41, 110, 146.83, 196, 246.94, 329.63, 369.99, 440, 554.37];

describe('guitar voice', () => {
  it('every string is in tune (old plain Karplus–Strong was up to several cents off)', () => {
    let worstNew = 0, worstOld = 0;
    for (const f of NOTES) {
      // Each polarisation alone: the in-tune one must be dead on.
      const s = strikeString({ freq: f, sampleRate: SR, samples: Math.round(1.2 * SR), velocity: 0.8, pickPosition: 0.13, t60: 4, rand: rng(3) });
      worstNew = Math.max(worstNew, Math.abs(cents(pitchOf(s, f), f)));
      const old = pluck(f * (1 + 0.5 / (SR / f)), SR, 1.2, rng(3), 0.999);
      worstOld = Math.max(worstOld, Math.abs(cents(pitchOf(old, f), f)));
    }
    expect(worstNew).toBeLessThan(1.5);
    expect(worstOld).toBeGreaterThan(worstNew * 2);
  });

  it('rings longer on low strings, and harder hits are louder and brighter', () => {
    const ring = (f: number, t60: number) => {
      const s = strikeString({ freq: f, sampleRate: SR, samples: 2 * SR, velocity: 0.8, pickPosition: 0.13, t60, rand: rng(5) });
      const rms = (a: number, b: number) => Math.sqrt(s.subarray(a * SR, b * SR).reduce((t, v) => t + v * v, 0) / ((b - a) * SR));
      return rms(1.5, 2) / rms(0, 0.5);
    };
    expect(ring(82.41, 6)).toBeGreaterThan(ring(329.63, 3));
    const hit = (v: number) => strikeString({ freq: 196, sampleRate: SR, samples: SR / 2, velocity: v, pickPosition: 0.13, t60: 4, rand: rng(7) });
    const soft = hit(0.3), hard = hit(1);
    const energy = (x: Float32Array) => x.reduce((t, v) => t + v * v, 0);
    const diffEnergy = (x: Float32Array) => x.reduce((t, v, i) => t + (i ? (v - x[i - 1]) ** 2 : 0), 0);
    expect(energy(hard)).toBeGreaterThan(energy(soft) * 4);
    expect(diffEnergy(hard) / energy(hard)).toBeGreaterThan(diffEnergy(soft) / energy(soft)); // brighter
  });

  it('body and room effects stay bounded and loop seamlessly', () => {
    const x = new Float32Array(SR);
    x[100] = 1;
    applyBody(x, SR);
    const [l, r] = roomReverb(x, SR);
    for (const a of [x, l, r]) expect(a.every(Number.isFinite)).toBe(true);
    expect(Math.max(...l.map(Math.abs))).toBeLessThan(1);
    // An impulse near the end of a loop rings on at the start (wraps around).
    const y = new Float32Array(SR);
    y[SR - 50] = 1;
    applyBody(y, SR);
    expect(Math.abs(y[200])).toBeGreaterThan(1e-4);
  });
});
