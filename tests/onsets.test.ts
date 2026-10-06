import { describe, expect, it } from 'vitest';
import { CLICK_PITCHES, clickExcludeHz, detectOnsets, measureNoiseProfile, type ClickPitch } from '../src/core/onsets';
import { renderTake } from '../src/core/synth';

const PITCHES = Object.keys(CLICK_PITCHES) as ClickPitch[];

function eighths(bpm: number, n: number, start = 0.5) {
  const dur = 60 / bpm / 2;
  return Array.from({ length: n }, (_, i) => ({ time: start + i * dur, direction: (i % 2 ? 'up' : 'down') as 'up' | 'down', level: i % 2 ? 0.5 : 1 }));
}

describe('onset detector', () => {
  for (const pitch of PITCHES) for (const sampleRate of [44100, 48000]) {
    for (const bpm of [60, 120, 180]) {
      it(`finds every strum within 10 ms at ${bpm} BPM / ${sampleRate} Hz with ${pitch} click bleed and room noise`, () => {
        const dur = 60 / bpm / 2;
        const strums = eighths(bpm, 16);
        const c = CLICK_PITCHES[pitch];
        const clicks = strums.filter((_, i) => i % 2 === 0).map((s, i) => ({ time: s.time, freq: i % 4 ? c.beat : c.bar, level: 0.5 }));
        const x = renderTake({ sampleRate, seconds: 0.5 + 16 * dur + 1, strums, clicks, noiseLevel: 0.003 });
        const { onsets } = detectOnsets(x, { sampleRate, excludeHz: clickExcludeHz(pitch), minIoi: Math.min(0.08, 0.45 * dur) });
        expect(onsets).toHaveLength(16);
        onsets.forEach((o, i) => expect(Math.abs(o.time - strums[i].time)).toBeLessThan(0.01));
      });
    }
  }

  it('reports nothing for room noise alone', () => {
    const x = renderTake({ sampleRate: 48000, seconds: 4, strums: [], noiseLevel: 0.01 });
    expect(detectOnsets(x, { sampleRate: 48000 }).onsets).toHaveLength(0);
  });

  for (const pitch of PITCHES) {
    it(`ignores loud ${pitch} metronome clicks leaking into the mic`, () => {
      const c = CLICK_PITCHES[pitch];
      const clicks = Array.from({ length: 8 }, (_, i) => ({ time: 0.3 + i * 0.5, freq: i % 4 ? c.beat : c.bar, level: 0.9 }));
      for (const noiseLevel of [0.0003, 0.01]) {
        const x = renderTake({ sampleRate: 48000, seconds: 4.5, strums: [], clicks, noiseLevel });
        expect(detectOnsets(x, { sampleRate: 48000, excludeHz: clickExcludeHz(pitch) }).onsets).toHaveLength(0);
      }
    });
  }

  it('treats one ringing chord as one attack (no re-triggers from string beating)', () => {
    const x = renderTake({ sampleRate: 44100, seconds: 3, strums: [{ time: 0.4 }], noiseLevel: 0.0003 });
    const { onsets } = detectOnsets(x, { sampleRate: 44100 });
    expect(onsets).toHaveLength(1);
    expect(Math.abs(onsets[0].time - 0.4)).toBeLessThan(0.01);
  });

  it('uses a calibration noise profile', () => {
    const noise = renderTake({ sampleRate: 48000, seconds: 2, strums: [], noiseLevel: 0.01, seed: 5 });
    const profile = measureNoiseProfile(noise, { sampleRate: 48000 });
    const x = renderTake({ sampleRate: 48000, seconds: 3, strums: eighths(100, 8), noiseLevel: 0.01, seed: 6 });
    expect(detectOnsets(x, { sampleRate: 48000, noiseProfile: profile }).onsets).toHaveLength(8);
  });
});
