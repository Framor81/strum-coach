import { onTimeTolerance, type Slot } from './timing';

/** A detected attack on the take timeline (AudioContext seconds). */
export interface Attack {
  time: number;
  strength: number;
  levelDb?: number;
}

/** 'uncertain': something faint was there, too weak to judge. Shown, but left out of the score. */
export type StrumOutcome = 'on-time' | 'early' | 'late' | 'missed' | 'uncertain';
export type GhostOutcome = 'ghost-ok' | 'ghost-hit';

export interface SlotResult {
  slot: Slot;
  /** Where the attack should appear in the recording: slot.time + latency. */
  expected: number;
  tolerance: number;
  outcome: StrumOutcome | GhostOutcome;
  /** Matched attack (audible slots) or first unexpected attack (ghost slots). */
  attack?: Attack;
  offsetMs?: number;
  /**
   * Missed strums only: the closest attack within one eighth note, if any. It was counted
   * elsewhere (as an early/late strum at a neighbouring position, or as an extra), but it tells
   * you whether you played this stroke too early or too late rather than not at all.
   */
  nearest?: { offsetMs: number; countedAt: number | null };
}

export type ExtraKind = 'ghost-hit' | 'double';
export interface ExtraAttack {
  attack: Attack;
  kind: ExtraKind;
  /** The grid position this attack is closest to. */
  slot: Slot;
  offsetMs: number;
}

export interface GradeCounts {
  expected: number;
  onTime: number;
  early: number;
  late: number;
  missed: number;
  /** Strums too faint to judge either way (excluded from the score). */
  uncertain: number;
  ghostHits: number;
  doubles: number;
  extras: number;
}

export interface GradeResult {
  slots: SlotResult[];
  extras: ExtraAttack[];
  counts: GradeCounts;
  /** 0–100, see SCORE_RULES. Null when there is nothing audible to grade. */
  score: number | null;
  points: number;
  penalty: number;
  /** % of expected strums that were on time. */
  timingAccuracy: number | null;
  /** Mean signed offset of matched strums (ms; + = behind the beat). */
  meanOffsetMs: number | null;
  meanAbsOffsetMs: number | null;
  /** Attacks ignored because they fell outside the graded window (count-in / after the end). */
  ignored: number;
}

export const SCORE_RULES = {
  onTime: 1,
  earlyLate: 0.5,
  missed: 0,
  extraPenalty: 0.5,
} as const;

/**
 * Grade a take.
 *
 * Matching. Every detected attack is assigned to its nearest grid position (any position, strum
 * or ghost) if it lies within half an eighth note of it. An attack therefore belongs to at most
 * one position. At each audible position, the closest assigned attack is the match. Any other
 * attacks there count as "double" extras. Every attack at a ghost position is a "ghost-hit" extra.
 * Attacks more than half a slot outside the graded window are ignored. A ghost position never
 * produces a "missed" result.
 *
 * Classification. |offset| ≤ tolerance → on time; otherwise early (negative) or late (positive).
 * Tolerance = clamp(20% of an eighth note, 30 ms, 70 ms). See onTimeTolerance().
 *
 * Score = 100 × max(0, (onTime×1 + (early+late)×0.5 − extras×0.5) / judgedStrums), where judged strums
 * exclude "uncertain" ones (a faint peak too weak to call either way).
 */
export function gradeTake(slots: Slot[], attacks: Attack[], opts: { latency: number; uncertain?: Set<number> }): GradeResult {
  const sorted = [...attacks].sort((a, b) => a.time - b.time);
  const expectedTimes = slots.map((s) => s.time + opts.latency);
  const buckets: Attack[][] = slots.map(() => []);
  let ignored = 0;

  for (const a of sorted) {
    let best = -1;
    let bestD = Infinity;
    // Binary search for the nearest expected time.
    let lo = 0;
    let hi = expectedTimes.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (expectedTimes[mid] < a.time) lo = mid + 1;
      else hi = mid - 1;
    }
    for (const i of [lo - 1, lo]) {
      if (i < 0 || i >= slots.length) continue;
      const d = Math.abs(a.time - expectedTimes[i]);
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    }
    if (best < 0 || bestD > slots[best].dur / 2) {
      ignored++;
      continue;
    }
    buckets[best].push(a);
  }

  const results: SlotResult[] = [];
  const extras: ExtraAttack[] = [];
  const counts: GradeCounts = { expected: 0, onTime: 0, early: 0, late: 0, missed: 0, uncertain: 0, ghostHits: 0, doubles: 0, extras: 0 };
  const offsets: number[] = [];

  slots.forEach((slot, i) => {
    const expected = expectedTimes[i];
    const tolerance = onTimeTolerance(slot.dur);
    const bucket = buckets[i];
    if (slot.stroke === 'strum') {
      counts.expected++;
      if (!bucket.length) {
        const outcome = opts.uncertain?.has(slot.index) ? 'uncertain' : 'missed';
        counts[outcome === 'uncertain' ? 'uncertain' : 'missed']++;
        results.push({ slot, expected, tolerance, outcome });
        return;
      }
      let match = bucket[0];
      for (const a of bucket) if (Math.abs(a.time - expected) < Math.abs(match.time - expected)) match = a;
      const off = match.time - expected;
      const outcome: StrumOutcome = Math.abs(off) <= tolerance ? 'on-time' : off < 0 ? 'early' : 'late';
      if (outcome === 'on-time') counts.onTime++;
      else if (outcome === 'early') counts.early++;
      else counts.late++;
      offsets.push(off * 1000);
      results.push({ slot, expected, tolerance, outcome, attack: match, offsetMs: off * 1000 });
      for (const a of bucket) {
        if (a === match) continue;
        extras.push({ attack: a, kind: 'double', slot, offsetMs: (a.time - expected) * 1000 });
        counts.doubles++;
      }
    } else {
      if (!bucket.length) {
        results.push({ slot, expected, tolerance, outcome: 'ghost-ok' });
        return;
      }
      results.push({ slot, expected, tolerance, outcome: 'ghost-hit', attack: bucket[0], offsetMs: (bucket[0].time - expected) * 1000 });
      for (const a of bucket) {
        extras.push({ attack: a, kind: 'ghost-hit', slot, offsetMs: (a.time - expected) * 1000 });
        counts.ghostHits++;
      }
    }
  });
  counts.extras = extras.length;

  // For each miss, look for the closest attack within a full eighth note (it went to a neighbour).
  const owner = new Map<Attack, number>();
  results.forEach((r) => r.attack && owner.set(r.attack, r.slot.index));
  for (const e of extras) owner.set(e.attack, e.slot.index);
  for (const r of results) {
    if (r.outcome !== 'missed') continue;
    let best: Attack | null = null;
    for (const a of sorted) {
      const d = Math.abs(a.time - r.expected);
      if (d <= r.slot.dur && (!best || d < Math.abs(best.time - r.expected))) best = a;
    }
    if (best) r.nearest = { offsetMs: (best.time - r.expected) * 1000, countedAt: owner.get(best) ?? null };
  }

  const points = counts.onTime * SCORE_RULES.onTime + (counts.early + counts.late) * SCORE_RULES.earlyLate;
  const penalty = counts.extras * SCORE_RULES.extraPenalty;
  // Uncertain strums are left out entirely: neither credit nor blame.
  const judged = counts.expected - counts.uncertain;
  const score = judged > 0 ? Math.round(100 * Math.max(0, (points - penalty) / judged)) : null;
  const mean = offsets.length ? offsets.reduce((a, b) => a + b, 0) / offsets.length : null;
  const meanAbs = offsets.length ? offsets.reduce((a, b) => a + Math.abs(b), 0) / offsets.length : null;

  return {
    slots: results,
    extras: extras.sort((a, b) => a.attack.time - b.attack.time),
    counts,
    score,
    points,
    penalty,
    timingAccuracy: judged > 0 ? Math.round((100 * counts.onTime) / judged) : null,
    meanOffsetMs: mean,
    meanAbsOffsetMs: meanAbs,
    ignored,
  };
}

/** Restrict a schedule to the bars that finished before `until` (take timeline), for interrupted takes. */
export function completedSlots(slots: Slot[], until: number, latency: number): Slot[] {
  const barsDone = new Set<number>();
  const byBar = new Map<number, Slot[]>();
  for (const s of slots) {
    if (!byBar.has(s.bar)) byBar.set(s.bar, []);
    byBar.get(s.bar)!.push(s);
  }
  for (const [bar, ss] of byBar) {
    const last = ss[ss.length - 1];
    if (last.time + latency + last.dur / 2 <= until) barsDone.add(bar);
  }
  return slots.filter((s) => barsDone.has(s.bar));
}
