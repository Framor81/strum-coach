import { describe, expect, it } from 'vitest';
import { PRESETS } from '../src/core/patterns';
import { PatternClock, buildTakeSchedule, lastAtOrBefore, onTimeTolerance, slotDuration } from '../src/core/timing';

const folk = PRESETS.find((p) => p.id === 'folk')!.strokes;

describe('take schedule', () => {
  it('places a 4-beat count-in then eighth-note slots, repeating the pattern every bar', () => {
    const s = buildTakeSchedule({ startTime: 10, bpm: 120, bars: 3, strokes: folk });
    expect(s.countIn.map((c) => c.time)).toEqual([10, 10.5, 11, 11.5]);
    expect(s.slots).toHaveLength(24);
    expect(s.startTime).toBe(12);
    expect(s.slots[0].time).toBe(12);
    expect(s.slots[1].time).toBeCloseTo(12.25, 12);
    // Every bar repeats labels, directions and strokes.
    for (const slot of s.slots) {
      expect(slot.label).toBe(['1', '&', '2', '&', '3', '&', '4', '&'][slot.pos]);
      expect(slot.direction).toBe(slot.pos % 2 ? 'up' : 'down');
      expect(slot.stroke).toBe(folk[slot.pos]);
      expect(slot.bar).toBe(Math.floor(slot.index / 8));
    }
    expect(s.endTime).toBeCloseTo(12 + 24 * 0.25, 12);
  });

  it('does not drift over long takes at awkward tempos', () => {
    const bpm = 97;
    const s = buildTakeSchedule({ startTime: 0.123, bpm, bars: 16, strokes: folk });
    const last = s.slots[s.slots.length - 1];
    const exact = 0.123 + 4 * (60 / bpm) + 127 * (60 / bpm / 2);
    expect(Math.abs(last.time - exact)).toBeLessThan(1e-9);
    // Bar boundaries line up with whole beats.
    for (const slot of s.slots.filter((x) => x.pos === 0)) {
      const beats = (slot.time - 0.123) / (60 / bpm);
      expect(Math.abs(beats - Math.round(beats))).toBeLessThan(1e-9);
    }
  });

  it('scales tolerance with tempo within 30–70 ms', () => {
    expect(onTimeTolerance(slotDuration(60))).toBeCloseTo(0.07);
    expect(onTimeTolerance(slotDuration(120))).toBeCloseTo(0.05);
    expect(onTimeTolerance(slotDuration(160))).toBeCloseTo(0.0375);
    expect(onTimeTolerance(slotDuration(200))).toBeCloseTo(0.03);
    expect(onTimeTolerance(slotDuration(40))).toBeCloseTo(0.07);
  });
});

describe('preview clock', () => {
  it('counts in with quarter notes, then cycles positions 0..7 across bars', () => {
    const c = new PatternClock(1);
    const evs = Array.from({ length: 4 + 20 }, () => c.next(120));
    expect(evs.slice(0, 4).map((e) => e.kind)).toEqual(['countin', 'countin', 'countin', 'countin']);
    expect(evs.slice(0, 5).map((e) => e.time)).toEqual([1, 1.5, 2, 2.5, 3]);
    const slots = evs.slice(4) as { pos: number; bar: number; time: number }[];
    expect(slots.map((e) => e.pos)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 0, 1, 2, 3, 4, 5, 6, 7, 0, 1, 2, 3]);
    expect(slots[8].bar).toBe(1);
    expect(slots[16].bar).toBe(2);
  });

  it('keeps the pulse continuous when tempo changes mid-bar', () => {
    const c = new PatternClock(0, 0, 0);
    const times: number[] = [];
    const positions: number[] = [];
    for (let i = 0; i < 12; i++) {
      const e = c.next(i < 5 ? 120 : 60) as { time: number; pos: number };
      times.push(e.time);
      positions.push(e.pos);
    }
    const gaps = times.slice(1).map((t, i) => +(t - times[i]).toFixed(9));
    // Slot 4 was scheduled at 120 BPM (0.25 s), every later gap is 0.5 s; no jump, no reset.
    expect(gaps).toEqual([0.25, 0.25, 0.25, 0.25, 0.25, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5]);
    expect(positions).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 0, 1, 2, 3]);
  });

  it('resumes from a given position after pause', () => {
    const c = new PatternClock(5, 3, 4);
    for (let i = 0; i < 4; i++) c.next(100);
    expect((c.next(100) as { pos: number }).pos).toBe(3);
  });
});

describe('highlight lookup', () => {
  it('finds the stroke currently sounding', () => {
    const s = buildTakeSchedule({ startTime: 0, bpm: 120, bars: 2, strokes: folk });
    expect(lastAtOrBefore(s.slots, 1.99)).toBe(-1);
    expect(lastAtOrBefore(s.slots, 2.0)).toBe(0);
    expect(lastAtOrBefore(s.slots, 2.26)).toBe(1);
    expect(lastAtOrBefore(s.slots, 99)).toBe(15);
  });
});
