import { describe, expect, it } from 'vitest';
import { analyzeTake } from '../src/core/analyze';
import { CLICK_PITCHES } from '../src/core/onsets';
import { PRESETS, type Stroke } from '../src/core/patterns';
import { renderTake } from '../src/core/synth';
import { buildTakeSchedule, type Slot } from '../src/core/timing';

// Harder, more realistic synthetic strums ('real' style): almost no pick snap, a dark tone, a slow
// sweep across the strings, long sustain and quieter upstrokes. True round-trip latency is 65 ms;
// the app's *estimate* is deliberately wrong (20 ms) to mimic an unmeasured setup.
const SR = 48000;
const TRUE_LAT = 0.065;

function take(opts: { bpm: number; strokes?: Stroke[]; up?: number; bleed?: number; skip?: (s: Slot) => boolean; offsetMs?: (s: Slot) => number }) {
  const sched = buildTakeSchedule({ startTime: 1.3, bpm: opts.bpm, bars: 4, strokes: opts.strokes ?? [...PRESETS[0].strokes] });
  const played = sched.slots.filter((s) => s.stroke === 'strum' && !opts.skip?.(s));
  const strums = played.map((s) => ({ time: s.time + TRUE_LAT + (opts.offsetMs?.(s) ?? 0) / 1000 - 1.0, direction: s.direction, level: s.direction === 'up' ? (opts.up ?? 0.5) : 1 }));
  const c = CLICK_PITCHES.low;
  const clicks = opts.bleed
    ? [...sched.countIn.map((x, i) => ({ t: x.time, bar: i === 0 })), ...sched.slots.filter((s) => s.pos % 2 === 0).map((s) => ({ t: s.time, bar: s.pos === 0 }))].map((k) => ({
        time: k.t + TRUE_LAT - 1.0,
        freq: k.bar ? c.bar : c.beat,
        level: opts.bleed!,
      }))
    : [];
  const samples = renderTake({ sampleRate: SR, seconds: sched.endTime - 1.0 + 0.8, strums, clicks, noiseLevel: 0.003, style: 'real' });
  return analyzeTake({ samples, sampleRate: SR, sampleStart: 1.0, schedule: sched, latency: 0.02, calibration: null, metronomeAudible: true, clickPitch: 'low', gapFraction: 0, motion: null });
}

describe('realistic strums (speakers: click audible to the mic)', () => {
  for (const bpm of [70, 100, 130]) {
    it(`measures latency from the click and grades an on-time take at ${bpm} BPM`, () => {
      const r = take({ bpm, bleed: 0.3 });
      expect(r.latencySource).toBe('measured');
      expect(Math.abs(r.latencyUsed - TRUE_LAT) * 1000).toBeLessThan(3);
      expect(r.confidence.gradable).toBe(true);
      expect(r.grade.counts.missed).toBe(0);
      expect(r.grade.counts.late + r.grade.counts.early).toBeLessThanOrEqual(1);
      expect(r.grade.score).toBeGreaterThanOrEqual(95);
    });
  }

  it('never credits a skipped strum as played', () => {
    for (const bpm of [70, 100, 130]) {
      const skip = (s: Slot) => s.index % 7 === 3;
      const r = take({ bpm, bleed: 0.3, skip });
      const skipped = r.grade.slots.filter((x) => skip(x.slot));
      for (const x of skipped) expect(['missed', 'uncertain'], `${bpm} BPM slot ${x.slot.index}`).toContain(x.outcome);
    }
  });

  it('still catches real timing mistakes', () => {
    // "&" positions 70 ms late at 100 BPM (tolerance 60 ms).
    const r = take({ bpm: 100, bleed: 0.3, offsetMs: (s) => (s.pos % 2 ? 70 : 0) });
    const ups = r.grade.slots.filter((x) => x.slot.pos % 2);
    expect(ups.filter((x) => x.outcome === 'late').length).toBeGreaterThanOrEqual(14);
    expect(r.grade.slots.filter((x) => x.slot.pos % 2 === 0).every((x) => x.outcome === 'on-time')).toBe(true);
  });
});

describe('realistic strums (headphones: latency only estimated)', () => {
  it('hears every strum even though the latency estimate is 45 ms off', () => {
    const r = take({ bpm: 100 });
    expect(r.latencySource).toBe('estimated');
    expect(r.grade.counts.missed).toBe(0);
  });

  it('points out a consistent offset instead of silently mis-grading', () => {
    // At 130 BPM a 45 ms latency error is as large as the on-time window, so the app flags the offset.
    const r = take({ bpm: 130, strokes: [...PRESETS[3].strokes] });
    expect(r.offsetHintMs).not.toBeNull();
    expect(r.offsetHintMs!).toBeGreaterThan(30);
    expect(r.confidence.reasons.join(' ')).toMatch(/after the beat/);
  });

  it('treats very soft upstrokes as "too faint" rather than refusing or calling them missed en masse', () => {
    const r = take({ bpm: 100, up: 0.25 });
    expect(r.confidence.gradable).toBe(true);
    expect(r.grade.counts.missed).toBeLessThanOrEqual(2);
  });
});
