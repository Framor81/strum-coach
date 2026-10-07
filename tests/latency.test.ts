import { describe, expect, it } from 'vitest';
import { measureClickDelay } from '../src/core/latency';
import { CLICK_PITCHES } from '../src/core/onsets';
import { renderTake } from '../src/core/synth';

const SR = 48000;
const c = CLICK_PITCHES.low;
const clickTimes = [1.0, 1.75, 2.5, 3.25].map((t, i) => ({ time: t, freq: i === 0 ? c.bar : c.beat }));

describe('click round-trip latency', () => {
  for (const trueDelay of [0.012, 0.065, 0.21]) {
    it(`measures a ${Math.round(trueDelay * 1000)} ms round trip from count-in clicks heard by the mic`, () => {
      const x = renderTake({ sampleRate: SR, seconds: 4, strums: [], noiseLevel: 0.003, clicks: clickTimes.map((k) => ({ time: k.time + trueDelay - 0.5, freq: k.freq, level: 0.05 })) });
      const r = measureClickDelay(x, SR, 0.5, clickTimes);
      expect(r).not.toBeNull();
      expect(Math.abs(r!.delay - trueDelay) * 1000).toBeLessThan(1.5);
    });
  }
  it('returns nothing with headphones (no click in the mic)', () => {
    const x = renderTake({ sampleRate: SR, seconds: 4, strums: [], noiseLevel: 0.003 });
    expect(measureClickDelay(x, SR, 0.5, clickTimes)).toBeNull();
  });
  it('is not fooled by guitar strums when there is no click', () => {
    const x = renderTake({ sampleRate: SR, seconds: 4, strums: clickTimes.map((k) => ({ time: k.time + 0.03 - 0.5 })), noiseLevel: 0.003, style: 'real' });
    expect(measureClickDelay(x, SR, 0.5, clickTimes)).toBeNull();
  });
});
