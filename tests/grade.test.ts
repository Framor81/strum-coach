import { describe, expect, it } from 'vitest';
import { completedSlots, gradeTake, type Attack } from '../src/core/grade';
import { PRESETS } from '../src/core/patterns';
import { buildTakeSchedule } from '../src/core/timing';

const folk = PRESETS.find((p) => p.id === 'folk')!.strokes; // S G S S G S S S
const LAT = 0.03;

function at(slots: { time: number }[], i: number, offMs: number, strength = 5): Attack {
  return { time: slots[i].time + LAT + offMs / 1000, strength };
}

describe('gradeTake with controlled attacks', () => {
  // 100 BPM: eighth = 300 ms, tolerance = 60 ms, match window = ±150 ms.
  const sched = buildTakeSchedule({ startTime: 0, bpm: 100, bars: 2, strokes: folk });
  const s = sched.slots;

  it('classifies on-time, early, late, missed, ghost hits and doubles', () => {
    const attacks: Attack[] = [
      at(s, 0, +10), //  1   strum → on time
      //                 &   ghost, silent → ghost-ok
      at(s, 2, -80), //  2   strum → early
      at(s, 3, +90), //  2&  strum → late
      at(s, 4, +5), //   3   ghost → ghost-hit (extra)
      //                 3&  strum → missed
      at(s, 6, -55), //  4   strum → on time (inside 60 ms)
      at(s, 7, 0), //    4&  strum → on time
      at(s, 7, +100), // 4&  second attack → double (extra)
    ];
    const g = gradeTake(s.slice(0, 8), attacks, { latency: LAT });
    expect(g.slots.map((r) => r.outcome)).toEqual(['on-time', 'ghost-ok', 'early', 'late', 'ghost-hit', 'missed', 'on-time', 'on-time']);
    expect(g.counts).toMatchObject({ expected: 6, onTime: 3, early: 1, late: 1, missed: 1, ghostHits: 1, doubles: 1, extras: 2 });
    expect(g.slots[2].offsetMs).toBeCloseTo(-80, 6);
    expect(g.slots[3].offsetMs).toBeCloseTo(90, 6);
    // Score = (3×1 + 2×0.5 − 2×0.5) / 6 = 0.5
    expect(g.score).toBe(50);
    expect(g.timingAccuracy).toBe(50);
  });

  it('never counts ghost strokes as missed', () => {
    const attacks = s.filter((x) => x.stroke === 'strum').map((x) => at(s, x.index, 0));
    const g = gradeTake(s, attacks, { latency: LAT });
    expect(g.counts.missed).toBe(0);
    expect(g.counts.expected).toBe(12);
    expect(g.slots.filter((r) => r.slot.stroke === 'ghost').every((r) => r.outcome === 'ghost-ok')).toBe(true);
    expect(g.score).toBe(100);
  });

  it('matches each attack to at most one expected strum', () => {
    // One attack exactly between two strums (2 and 2&) can satisfy only one of them.
    const mid = (s[2].time + s[3].time) / 2 + LAT - 0.001;
    const g = gradeTake(s.slice(0, 8), [{ time: mid, strength: 5 }], { latency: LAT });
    const matched = g.slots.filter((r) => r.attack);
    expect(matched).toHaveLength(1);
    expect(g.counts.missed).toBe(5);
  });

  it('assigns a very late strum next to a ghost to the ghost (extra) and marks the strum missed', () => {
    // 2& is followed by the ghost on 3: an attack 160 ms after 2& is closer to 3 (300 ms grid).
    const g = gradeTake(s.slice(0, 8), [at(s, 3, +160)], { latency: LAT });
    expect(g.slots[3].outcome).toBe('missed');
    expect(g.slots[4].outcome).toBe('ghost-hit');
  });

  it('scales the on-time window with tempo', () => {
    const fast = buildTakeSchedule({ startTime: 0, bpm: 160, bars: 1, strokes: folk }).slots; // tol 37.5 ms
    const slow = buildTakeSchedule({ startTime: 0, bpm: 60, bars: 1, strokes: folk }).slots; // tol 70 ms
    const gf = gradeTake(fast, [at(fast, 0, 45)], { latency: LAT });
    const gs = gradeTake(slow, [at(slow, 0, 45)], { latency: LAT });
    expect(gf.slots[0].outcome).toBe('late');
    expect(gs.slots[0].outcome).toBe('on-time');
  });

  it('ignores attacks during the count-in and applies latency compensation', () => {
    const countInNoise = { time: sched.countIn[1].time + LAT, strength: 9 };
    const g = gradeTake(s.slice(0, 8), [countInNoise, at(s, 0, 0)], { latency: LAT });
    expect(g.ignored).toBe(1);
    expect(g.slots[0].outcome).toBe('on-time');
    // Grading the same attack with no latency compensation makes it 30 ms late (still on time at 60 ms tol).
    const g0 = gradeTake(s.slice(0, 8), [at(s, 0, 0)], { latency: 0 });
    expect(g0.slots[0].offsetMs).toBeCloseTo(30, 6);
  });

  it('floors the score at 0 when extras outweigh hits', () => {
    const many = s.slice(0, 8).flatMap((x) => [at(s, x.index, -100), at(s, x.index, 0), at(s, x.index, 100)]);
    const g = gradeTake(s.slice(0, 8), many, { latency: LAT });
    expect(g.score).toBe(0);
  });

  it('keeps only fully finished bars for interrupted takes', () => {
    const until = s[11].time + LAT; // stopped in the middle of bar 2
    expect(completedSlots(s, until, LAT).map((x) => x.bar)).toEqual(Array(8).fill(0));
    expect(completedSlots(s, s[15].time + LAT + 0.2, LAT)).toHaveLength(16);
  });
});

describe('missed strums', () => {
  const sched = buildTakeSchedule({ startTime: 0, bpm: 100, bars: 1, strokes: folk });
  const s = sched.slots;
  it('report where the closest attack landed when a strum was played far off its beat', () => {
    // "2&" played 160 ms late lands nearer the ghost on "3": a miss plus a ghost hit.
    const g = gradeTake(s, [{ time: s[3].time + LAT + 0.16, strength: 5 }], { latency: LAT });
    expect(g.slots[3].outcome).toBe('missed');
    expect(g.slots[3].nearest!.offsetMs).toBeCloseTo(160, 6);
    expect(g.slots[3].nearest!.countedAt).toBe(4);
  });
  it('report nothing when no attack is within an eighth note', () => {
    const g = gradeTake(s, [], { latency: LAT });
    expect(g.slots[0].nearest).toBeUndefined();
  });
});
