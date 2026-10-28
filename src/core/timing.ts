import { BEATS_PER_BAR, COUNT_LABELS, SLOTS_PER_BAR, directionOf, patternBars, type Direction, type Stroke } from './patterns';

/** One eighth-note position in a take. Times are AudioContext seconds (when the click is scheduled). */
export interface Slot {
  index: number; // 0-based across the whole take
  bar: number; // 0-based
  pos: number; // 0..7 within the bar
  /** Position within the pattern: equals `pos` for 1-bar patterns, 0..15 for 2-bar ones. */
  patternPos: number;
  time: number; // scheduled (click) time
  dur: number; // eighth-note duration in seconds at this slot's tempo
  stroke: Stroke;
  direction: Direction;
  label: string; // "1", "&", ...
}

export interface CountInBeat {
  beat: number; // 0-based
  time: number;
}

export interface TakeSchedule {
  bpm: number;
  countIn: CountInBeat[];
  slots: Slot[];
  /** Time the first bar starts (first slot). */
  startTime: number;
  /** End of the last slot. */
  endTime: number;
}

export const MIN_BPM = 40;
export const MAX_BPM = 200;

export function slotDuration(bpm: number): number {
  return 60 / bpm / 2;
}

export function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

/**
 * "On time" tolerance in seconds: 20% of an eighth note, clamped to 30–70 ms.
 *  60 BPM → 70 ms, 90 BPM → 67 ms, 120 BPM → 50 ms, 160 BPM → 38 ms, 200 BPM → 30 ms.
 * Scales with tempo so fast tempos are judged proportionally, but never demands
 * sub-30 ms precision (strum spread across six strings alone takes 10–30 ms) and never
 * accepts more than 70 ms (clearly audible flam against the beat).
 */
export function onTimeTolerance(slotDur: number): number {
  return clamp(0.2 * slotDur, 0.03, 0.07);
}

/**
 * Build the full schedule for a recorded take: a one-bar count-in (quarter notes)
 * followed by `bars` bars of eighth-note slots.
 */
export function buildTakeSchedule(opts: {
  startTime: number;
  bpm: number;
  bars: number;
  strokes: Stroke[];
  countInBeats?: number;
}): TakeSchedule {
  const { startTime, bpm, bars, strokes } = opts;
  const countInBeats = opts.countInBeats ?? BEATS_PER_BAR;
  const beat = 60 / bpm;
  const dur = slotDuration(bpm);
  const countIn: CountInBeat[] = [];
  for (let i = 0; i < countInBeats; i++) countIn.push({ beat: i, time: startTime + i * beat });
  const first = startTime + countInBeats * beat;
  const slots: Slot[] = [];
  const pb = patternBars(strokes);
  for (let b = 0; b < bars; b++) {
    for (let p = 0; p < SLOTS_PER_BAR; p++) {
      const index = b * SLOTS_PER_BAR + p;
      // A 2-bar pattern alternates: take bars 1, 3, 5… use its first bar, 2, 4, 6… its second.
      const patternPos = (b % pb) * SLOTS_PER_BAR + p;
      slots.push({
        index,
        bar: b,
        pos: p,
        patternPos,
        // Multiply rather than accumulate so long takes don't drift from float error.
        time: first + index * dur,
        dur,
        stroke: strokes[patternPos],
        direction: directionOf(p),
        label: COUNT_LABELS[p],
      });
    }
  }
  return { bpm, countIn, slots, startTime: first, endTime: first + bars * SLOTS_PER_BAR * dur };
}

/**
 * Free-running pattern clock for the setup preview. Tempo may change at any time;
 * the change applies from the next unscheduled slot, so already-scheduled clicks
 * keep their times and the pulse stays continuous (no jump or restart).
 */
export class PatternClock {
  private nextTime: number;
  private counter: number; // slot counter since start (count-in uses negative quarter-beat steps)
  private countInLeft: number;

  constructor(startTime: number, startPos = 0, countInBeats = BEATS_PER_BAR) {
    this.nextTime = startTime;
    this.counter = startPos;
    this.countInLeft = countInBeats;
  }

  /** Returns the next event and advances. Count-in events are quarter notes; pattern events are eighths. */
  next(bpm: number): { kind: 'countin'; beat: number; time: number } | { kind: 'slot'; pos: number; bar: number; time: number; dur: number } {
    const time = this.nextTime;
    if (this.countInLeft > 0) {
      const beat = BEATS_PER_BAR - this.countInLeft;
      this.countInLeft--;
      this.nextTime += 60 / bpm;
      return { kind: 'countin', beat, time };
    }
    const dur = slotDuration(bpm);
    const pos = this.counter % SLOTS_PER_BAR;
    const bar = Math.floor(this.counter / SLOTS_PER_BAR);
    this.counter++;
    this.nextTime += dur;
    return { kind: 'slot', pos, bar, time, dur };
  }

  peekTime(): number {
    return this.nextTime;
  }
}

/** Index of the last element with time <= t (or -1). Items must be sorted by time. */
export function lastAtOrBefore<T extends { time: number }>(items: T[], t: number): number {
  let lo = 0;
  let hi = items.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (items[mid].time <= t) {
      ans = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return ans;
}
