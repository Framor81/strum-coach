import { describe, expect, it } from 'vitest';
import { analyzeTake, type TakeInput } from '../src/core/analyze';
import { CLICK_PITCHES, clickExcludeHz, measureNoiseProfile, rmsDb, type ClickPitch } from '../src/core/onsets';
import { PRESETS, type Stroke } from '../src/core/patterns';
import { renderTake } from '../src/core/synth';
import { buildTakeSchedule, type Slot } from '../src/core/timing';

const SR = 48000;
const folk = PRESETS.find((p) => p.id === 'folk')!.strokes;

/**
 * Simulate a full take: audio recording starts at ctx time 1.0, the schedule starts at 1.3,
 * and the "player" strums each audible slot at slot.time + latency + offset[i].
 */
function simulate(opts: {
  bpm: number;
  bars: number;
  strokes?: Stroke[];
  latency?: number;
  offsetsMs?: (slot: Slot) => number | null; // null = don't play
  ghostHits?: number[]; // slot indices where an unwanted strum sounds
  noiseLevel?: number;
  level?: number;
  truncateAt?: number; // seconds of audio to keep
  clickBleed?: number;
  pitch?: ClickPitch;
}): TakeInput {
  const pitch = opts.pitch ?? 'low';
  const latency = opts.latency ?? 0.04;
  const sched = buildTakeSchedule({ startTime: 1.3, bpm: opts.bpm, bars: opts.bars, strokes: opts.strokes ?? folk });
  const recStart = 1.0;
  const strums = [];
  for (const s of sched.slots) {
    const play = s.stroke === 'strum' ? (opts.offsetsMs ? opts.offsetsMs(s) : 0) : opts.ghostHits?.includes(s.index) ? 0 : null;
    if (play === null) continue;
    strums.push({ time: s.time + latency + play / 1000 - recStart, direction: s.direction, level: (opts.level ?? 1) * (s.direction === 'up' ? 0.6 : 1) });
  }
  const clicks = opts.clickBleed
    ? [...sched.countIn.map((c) => c.time), ...sched.slots.filter((s) => s.pos % 2 === 0).map((s) => s.time)].map((t, i) => ({
        time: t + latency - recStart,
        freq: i % 4 ? CLICK_PITCHES[pitch].beat : CLICK_PITCHES[pitch].bar,
        level: opts.clickBleed!,
      }))
    : [];
  let samples = renderTake({ sampleRate: SR, seconds: sched.endTime - recStart + 0.6, strums, clicks, noiseLevel: opts.noiseLevel ?? 0.002 });
  if (opts.truncateAt) samples = samples.slice(0, Math.round(opts.truncateAt * SR));
  return { samples, sampleRate: SR, sampleStart: recStart, schedule: sched, latency, calibration: null, metronomeAudible: true, clickPitch: pitch, gapFraction: 0, motion: null };
}

describe('end-to-end audio grading on synthetic takes', () => {
  it('grades a clean on-time take as 100 with high confidence', () => {
    const r = analyzeTake(simulate({ bpm: 90, bars: 4, offsetsMs: (s) => ((s.index * 7) % 11) * 2 - 10 }));
    expect(r.confidence.gradable).toBe(true);
    expect(r.grade.counts.expected).toBe(24);
    expect(r.grade.counts.onTime).toBe(24);
    expect(r.grade.counts.extras).toBe(0);
    expect(r.grade.score).toBe(100);
  });

  it('detects early, late and missed strums and audible ghost strokes', () => {
    // bar 0: "2&" late +90 ms; bar 1: "4" early −80 ms; bar 2: "3&" missed; bar 3: ghost on "3" hit.
    const input = simulate({
      bpm: 100,
      bars: 4,
      offsetsMs: (s) => (s.bar === 0 && s.pos === 3 ? 90 : s.bar === 1 && s.pos === 6 ? -80 : s.bar === 2 && s.pos === 5 ? null : 0),
      ghostHits: [3 * 8 + 4],
    });
    const r = analyzeTake(input);
    expect(r.confidence.gradable).toBe(true);
    const outcome = (bar: number, pos: number) => r.grade.slots.find((x) => x.slot.bar === bar && x.slot.pos === pos)!;
    expect(outcome(0, 3).outcome).toBe('late');
    expect(outcome(0, 3).offsetMs!).toBeGreaterThan(80);
    expect(outcome(0, 3).offsetMs!).toBeLessThan(100);
    expect(outcome(1, 6).outcome).toBe('early');
    expect(outcome(2, 5).outcome).toBe('missed');
    expect(outcome(3, 4).outcome).toBe('ghost-hit');
    expect(r.grade.counts).toMatchObject({ expected: 24, onTime: 21, early: 1, late: 1, missed: 1, ghostHits: 1, extras: 1 });
    // Ghost strokes that stayed silent are never "missed".
    expect(r.grade.slots.filter((x) => x.slot.stroke === 'ghost' && x.outcome !== 'ghost-hit').every((x) => x.outcome === 'ghost-ok')).toBe(true);
    // (21 + 2×0.5 − 1×0.5) / 24 = 89.6
    expect(r.grade.score).toBe(90);
  });

  it('keeps grading correct across tempos and repeated bars', () => {
    for (const bpm of [60, 140, 200]) {
      const r = analyzeTake(simulate({ bpm, bars: 6, offsetsMs: (s) => (s.pos === 5 ? 0.6 * (s.dur * 1000) * 0.5 : 0) }));
      // "3&" is played 30% of a slot late, which is beyond tolerance at every tempo.
      const late = r.grade.slots.filter((x) => x.outcome === 'late');
      expect(late.map((x) => x.slot.pos)).toEqual(Array(6).fill(5));
      expect(r.grade.counts.onTime).toBe(30);
    }
  });

  it('compensates for latency rather than calling everything late', () => {
    const input = simulate({ bpm: 120, bars: 2, latency: 0.12 });
    expect(analyzeTake(input).grade.counts.onTime).toBe(12);
    expect(analyzeTake({ ...input, latency: 0 }).grade.counts.onTime).toBe(0);
  });

  for (const pitch of Object.keys(CLICK_PITCHES) as ClickPitch[]) {
    it(`is not fooled by ${pitch}-pitch metronome bleed`, () => {
      const r = analyzeTake(simulate({ bpm: 100, bars: 2, pitch, clickBleed: 0.6, offsetsMs: (s) => (s.pos === 0 ? null : 0) }));
      // Beat 1 is never played, though its click leaks loudly into the mic.
      expect(r.grade.slots.filter((x) => x.slot.pos === 0).map((x) => x.outcome)).toEqual(['missed', 'missed']);
      expect(r.grade.counts.extras).toBe(0);
      expect(r.grade.counts.onTime).toBe(10);
    });
  }

  it('refuses to grade a silent take', () => {
    const r = analyzeTake(simulate({ bpm: 100, bars: 2, offsetsMs: () => null, noiseLevel: 0.0005 }));
    expect(r.confidence.gradable).toBe(false);
    expect(r.confidence.level).toBe('low');
    expect(r.confidence.reasons.join(' ')).toMatch(/strum-like attacks|nearly silent/);
  });

  it('refuses to grade when strums barely rise above noise', () => {
    const r = analyzeTake(simulate({ bpm: 100, bars: 2, level: 0.05, noiseLevel: 0.05 }));
    expect(r.confidence.gradable).toBe(false);
  });

  it('grades only completed bars of an interrupted take', () => {
    const full = simulate({ bpm: 120, bars: 4 });
    // 2.5 bars in: recording started 0.3 s before count-in (2 s) and each bar is 2 s.
    const r = analyzeTake({ ...full, samples: full.samples.slice(0, Math.round((0.3 + 2 + 5) * SR)) });
    expect(r.totalBars).toBe(4);
    expect(r.completedBars).toBe(2);
    expect(r.grade.counts.expected).toBe(12);
    expect(r.grade.counts.missed).toBe(0);
  });

  it('uses calibration noise when available', () => {
    const input = simulate({ bpm: 100, bars: 2 });
    const quiet = renderTake({ sampleRate: SR, seconds: 1.5, strums: [], noiseLevel: 0.002, seed: 3 });
    const cal = { noiseDb: rmsDb(quiet, 0, quiet.length), noiseProfile: measureNoiseProfile(quiet, { sampleRate: SR, excludeHz: clickExcludeHz('low') }), sampleRate: SR, clickPitch: 'low' as const, clickBleed: false };
    const r = analyzeTake({ ...input, calibration: cal });
    expect(r.noiseDb).toBeCloseTo(cal.noiseDb, 6);
    expect(r.confidence.level).toBe('high');
    expect(r.grade.score).toBe(100);
  });

  it('hears every strum while strings keep ringing (soft upstrokes over sustain)', () => {
    const sched = buildTakeSchedule({ startTime: 1.3, bpm: 100, bars: 4, strokes: PRESETS[0].strokes });
    const strums = sched.slots.map((s) => ({ time: s.time + 0.04 - 1.0, direction: s.direction, level: s.direction === 'up' ? 0.3 : 1 }));
    const samples = renderTake({ sampleRate: SR, seconds: sched.endTime - 1.0 + 0.6, strums, noiseLevel: 0.002, decay: 0.9995 });
    const r = analyzeTake({ samples, sampleRate: SR, sampleStart: 1.0, schedule: sched, latency: 0.04, calibration: null, metronomeAudible: true, clickPitch: 'low', gapFraction: 0, motion: null });
    expect(r.grade.counts.missed).toBe(0);
    expect(r.grade.counts.onTime).toBe(32);
    // Background comes from the pre-roll, not the ringing: strums sit far above it.
    expect(r.noiseDb).toBeLessThan(-45);
    expect(r.confidence.gradable).toBe(true);
  });

  it('writes grounded notes about repeated late upbeats', () => {
    const r = analyzeTake(simulate({ bpm: 90, bars: 4, offsetsMs: (s) => (s.pos === 5 ? 110 : 0) }));
    const text = r.notes.map((n) => n.text).join('\n');
    expect(text).toMatch(/Repeatedly late: "3&" \(4 of 4 bars, average \+1[01][0-9] ms\)/);
    const note = r.notes.find((n) => n.text.startsWith('Repeatedly late'))!;
    expect(note.evidence).toEqual([5, 13, 21, 29]);
  });
});

describe('two-bar patterns', () => {
  const twoBar = PRESETS.find((p) => p.id === 'folk-two-bar')!.strokes;

  it('alternate bars: odd take bars use the first bar, even ones the second', () => {
    const sched = buildTakeSchedule({ startTime: 0, bpm: 100, bars: 4, strokes: twoBar });
    expect(sched.slots.filter((s) => s.pos === 0).map((s) => s.stroke)).toEqual(['strum', 'ghost', 'strum', 'ghost']);
    expect(sched.slots.filter((s) => s.pos === 0).map((s) => s.patternPos)).toEqual([0, 8, 0, 8]);
  });

  it('grades a well-played 2-bar pattern as on time', () => {
    const r = analyzeTake(simulate({ bpm: 100, bars: 4, strokes: twoBar }));
    expect(r.grade.counts.missed).toBe(0);
    expect(r.grade.score).toBeGreaterThanOrEqual(90);
  });

  it('catches playing bar 1 again where bar 2 should be, and names bar 2 in the notes', () => {
    // The player repeats the 1-bar folk pattern: in bar 2 they hit beat 1 (a ghost there) and skip "1&".
    const r = analyzeTake(simulate({ bpm: 100, bars: 4, strokes: twoBar, offsetsMs: (s) => (s.patternPos === 9 ? null : 0), ghostHits: [8, 24] }));
    const bar2 = r.grade.slots.filter((x) => x.slot.patternPos === 8 || x.slot.patternPos === 9);
    expect(bar2.filter((x) => x.slot.pos === 1).every((x) => x.outcome === 'missed')).toBe(true);
    expect(bar2.filter((x) => x.slot.pos === 0).every((x) => x.outcome === 'ghost-hit')).toBe(true);
    expect(r.notes.map((n) => n.text).join(' ')).toMatch(/1& of bar 2/);
  });
});
