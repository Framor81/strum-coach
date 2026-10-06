import { describe, expect, it } from 'vitest';
import { alignRecordings } from '../src/core/align';
import { analyzeMotion, cameraNotes, type MotionSample } from '../src/core/motion';
import { PRESETS } from '../src/core/patterns';
import { renderTake, rng } from '../src/core/synth';
import { buildTakeSchedule } from '../src/core/timing';

const folk = PRESETS.find((p) => p.id === 'folk')!.strokes;

function handTrack(opts: { bpm: number; start: number; seconds: number; fps?: number; invert?: boolean; freezeOn?: (beatPhase: number) => boolean; noise?: boolean }): MotionSample[] {
  const fps = opts.fps ?? 30;
  const beat = 60 / opts.bpm;
  const rand = rng(4);
  const out: MotionSample[] = [];
  let prevY = 0.5;
  for (let t = 0; t < opts.seconds; t += 1 / fps) {
    const ph = (t - opts.start) / beat;
    // Down-going (y increasing) through each beat, up-going through each "&".
    let y = 0.5 + 0.3 * Math.sin(2 * Math.PI * ph) * (opts.invert ? -1 : 1);
    const frozen = opts.freezeOn?.(ph) ?? false;
    if (frozen) y = prevY;
    if (opts.noise) y = 0.5 + 0.3 * rand();
    const energy = frozen ? 0.001 : opts.noise ? 0.02 : 0.02 + 0.05 * Math.abs(y - prevY) * fps * 0.1;
    out.push({ t, energy, cy: energy >= 0.004 ? y : null, brightness: 120 });
    prevY = y;
  }
  return out;
}

describe('camera motion analysis', () => {
  const bpm = 90;
  const sched = buildTakeSchedule({ startTime: 0.5, bpm, bars: 4, strokes: folk });

  it('reports direction when motion is regular and matches the pattern', () => {
    const m = analyzeMotion(handTrack({ bpm, start: sched.startTime, seconds: 13 }), sched.slots, 0, bpm);
    expect(m.direction!.reliable).toBe(true);
    expect(m.direction!.agreement).toBeGreaterThan(0.9);
    const f = cameraNotes(m, sched.slots);
    expect(f.status).toBe('observed');
    expect(f.notes.map((n) => n.text).join(' ')).toMatch(/matched the expected down\/up pattern/);
  });

  it('flags inverted motion without inventing a technique explanation', () => {
    const m = analyzeMotion(handTrack({ bpm, start: sched.startTime, seconds: 13, invert: true }), sched.slots, 0, bpm);
    expect(m.direction!.agreement).toBeLessThan(0.1);
    expect(cameraNotes(m, sched.slots).notes.map((n) => n.text).join(' ')).toMatch(/opposite.*Check the video/);
  });

  it('labels random motion as uncertain', () => {
    const m = analyzeMotion(handTrack({ bpm, start: sched.startTime, seconds: 13, noise: true }), sched.slots, 0, bpm);
    expect(m.direction!.reliable).toBe(false);
    const f = cameraNotes(m, sched.slots);
    expect(f.notes.some((n) => /direction/.test(n.text))).toBe(false);
    expect(f.caveats.join(' ')).toMatch(/direction is uncertain/i);
  });

  it('detects the hand stalling on ghost strokes', () => {
    // Freeze around beat 3 (ghost in the folk pattern): phase 2.0 ± 0.25 within each bar.
    const freezeOn = (ph: number) => {
      const inBar = ((ph % 4) + 4) % 4;
      return inBar > 1.75 && inBar < 2.25;
    };
    const m = analyzeMotion(handTrack({ bpm, start: sched.startTime, seconds: 13, freezeOn }), sched.slots, 0, bpm);
    expect(m.continuity!.reliable).toBe(true);
    // Ghosts are at "&" (pos 1) and "3" (pos 4): only the pos-4 ghosts stall.
    expect(m.continuity!.stalls).toEqual([4, 12, 20, 28]);
    expect(m.continuity!.ghostMoving).toBe(4);
    const text = cameraNotes(m, sched.slots).notes.map((n) => n.text).join(' ');
    expect(text).toMatch(/dropped during 4 ghost strokes \("3" ×4\)/);
  });

  it('says nothing about the camera when none was used', () => {
    expect(cameraNotes(null, sched.slots)).toMatchObject({ status: 'none' });
  });
});

describe('audio/video alignment', () => {
  it('recovers the offset between the raw capture and the camera recording audio', () => {
    const strums = Array.from({ length: 10 }, (_, i) => ({ time: 0.5 + i * 0.37 + (i % 3) * 0.05 }));
    const ref = renderTake({ sampleRate: 48000, seconds: 5, strums, noiseLevel: 0.002 });
    // Camera recording began 0.437 s after the raw capture and was decoded at 44.1 kHz.
    const startsAt = 0.437;
    const other = renderTake({ sampleRate: 44100, seconds: 4, strums: strums.map((s) => ({ time: s.time - startsAt })), noiseLevel: 0.002, seed: 8 });
    const r = alignRecordings(ref, 48000, other, 44100, { approx: 0.3, search: 0.5 });
    expect(Math.abs(r.offset - startsAt)).toBeLessThan(0.003);
    expect(r.score).toBeGreaterThan(0.5);
  });
});
