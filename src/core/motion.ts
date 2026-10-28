import { positionName } from './patterns';
import type { Slot } from './timing';
import type { Note } from './notes';

/** One analysed camera frame, on the take timeline (same clock as the audio). */
export interface MotionSample {
  t: number;
  /** Fraction of pixels in the strumming zone that changed since the previous frame (0–1). */
  energy: number;
  /** Vertical centroid of changed pixels within the zone (0 = top, 1 = bottom), null if too little change. */
  cy: number | null;
  /** Mean luma of the zone (0–255). */
  brightness: number;
}

export interface SlotMotion {
  index: number;
  energy: number | null;
  /** Estimated vertical velocity (zone heights per second, + = downward), null if not measurable. */
  velocity: number | null;
}

export interface MotionAnalysis {
  fps: number;
  coverage: number;
  brightness: number;
  periodicity: number;
  perSlot: SlotMotion[];
  continuity: { reliable: boolean; ghostTotal: number; ghostMoving: number; stalls: number[] } | null;
  direction: { reliable: boolean; evaluated: number; matched: number; agreement: number } | null;
  /** Reasons observations are uncertain (empty when everything was measurable). */
  uncertain: string[];
}

export const MOTION_RULES = {
  /** Fraction of zone pixels that must change for a frame to count as "hand moving". */
  minFrameEnergy: 0.004,
  /** Typical strum-position motion must exceed this for continuity to be judged. */
  minStrumEnergy: 0.01,
  /** A ghost position "kept moving" if its motion is ≥ 35% of the typical strum-position motion. */
  ghostMovingRatio: 0.35,
  minCoverage: 0.6,
  /** Share of vertical motion explained by a one-cycle-per-beat oscillation. */
  minPeriodicity: 0.3,
  minBrightness: 35,
  /** Direction is reported only if it agrees (or disagrees) this consistently. */
  directionReportAgreement: 0.75,
};

function median(xs: number[]): number {
  const a = [...xs].sort((x, y) => x - y);
  return a.length ? a[a.length >> 1] : 0;
}

function slope(pts: { t: number; y: number }[]): number {
  const n = pts.length;
  const mt = pts.reduce((a, p) => a + p.t, 0) / n;
  const my = pts.reduce((a, p) => a + p.y, 0) / n;
  let num = 0;
  let den = 0;
  for (const p of pts) {
    num += (p.t - mt) * (p.y - my);
    den += (p.t - mt) ** 2;
  }
  return den > 0 ? num / den : 0;
}

/**
 * Lightweight motion analysis from frame differencing inside the user-placed strumming zone.
 * This is not a hand tracker: it measures *where pixels changed*, which follows the strumming
 * hand when it's the main thing moving in the zone.
 */
export function analyzeMotion(samples: MotionSample[], slots: Slot[], latency: number, bpm: number): MotionAnalysis {
  const R = MOTION_RULES;
  const uncertain: string[] = [];
  if (!slots.length) {
    return { fps: 0, coverage: 0, brightness: 0, periodicity: 0, perSlot: [], continuity: null, direction: null, uncertain: ['No graded bars.'] };
  }
  const dur = slots[0].dur;
  const t0 = slots[0].time + latency - dur / 2;
  const t1 = slots[slots.length - 1].time + latency + dur / 2;
  const inWin = samples.filter((s) => s.t >= t0 && s.t <= t1).sort((a, b) => a.t - b.t);
  const fps = inWin.length / (t1 - t0);
  const valid = inWin.filter((s) => s.cy !== null && s.energy >= R.minFrameEnergy);
  const coverage = inWin.length ? valid.length / inWin.length : 0;
  const brightness = inWin.length ? inWin.reduce((a, s) => a + s.brightness, 0) / inWin.length : 0;

  // Periodicity at the beat frequency (one down-up cycle per beat).
  let periodicity = 0;
  if (valid.length >= 8) {
    const f = bpm / 60;
    const my = valid.reduce((a, s) => a + s.cy!, 0) / valid.length;
    let c = 0;
    let si = 0;
    let v = 0;
    for (const s of valid) {
      const x = s.cy! - my;
      c += x * Math.cos(2 * Math.PI * f * s.t);
      si += x * Math.sin(2 * Math.PI * f * s.t);
      v += x * x;
    }
    const n = valid.length;
    const a = (2 / n) * c;
    const b = (2 / n) * si;
    periodicity = v > 0 ? Math.min(1, (a * a + b * b) / 2 / (v / n)) : 0;
  }

  const perSlot: SlotMotion[] = slots.map((slot) => {
    const e = slot.time + latency;
    const near = inWin.filter((s) => Math.abs(s.t - e) <= dur / 2);
    const energy = near.length ? near.reduce((a, s) => a + s.energy, 0) / near.length : null;
    const pts = valid.filter((s) => Math.abs(s.t - e) <= 0.35 * dur).map((s) => ({ t: s.t, y: s.cy! }));
    const velocity = pts.length >= 3 ? slope(pts) : null;
    return { index: slot.index, energy, velocity };
  });

  if (!inWin.length) uncertain.push('No camera frames were analysed during the take.');
  if (inWin.length && fps * dur < 2) uncertain.push(`Camera frame rate (${fps.toFixed(0)} fps) is too low for this tempo.`);
  if (inWin.length && brightness < R.minBrightness) uncertain.push('The strumming zone is too dark.');
  if (inWin.length && coverage < R.minCoverage) uncertain.push(`Movement was visible in the strumming zone in only ${Math.round(coverage * 100)}% of frames. Move the zone over your strumming hand.`);

  // Continuity through ghost strokes.
  let continuity: MotionAnalysis['continuity'] = null;
  const strumE = perSlot.filter((m, i) => slots[i].stroke === 'strum' && m.energy !== null).map((m) => m.energy!);
  const ghostIdx = slots.map((s, i) => (s.stroke === 'ghost' ? i : -1)).filter((i) => i >= 0);
  if (ghostIdx.length && strumE.length) {
    const typical = median(strumE);
    const enoughMotion = typical >= R.minStrumEnergy;
    if (!enoughMotion) uncertain.push('Too little movement was detected at strum positions to judge ghost-stroke continuity.');
    const stalls: number[] = [];
    let moving = 0;
    for (const i of ghostIdx) {
      const e = perSlot[i].energy;
      if (e !== null && e >= R.ghostMovingRatio * typical) moving++;
      else stalls.push(slots[i].index);
    }
    continuity = {
      reliable: enoughMotion && coverage >= R.minCoverage * 0.75 && fps * dur >= 2 && brightness >= R.minBrightness,
      ghostTotal: ghostIdx.length,
      ghostMoving: moving,
      stalls,
    };
  }

  // Direction: + velocity (downward in the image) expected on numbers, − on "&".
  let direction: MotionAnalysis['direction'] = null;
  const evals = perSlot.filter((m) => m.velocity !== null && Math.abs(m.velocity) > 0.1);
  if (evals.length) {
    const matched = evals.filter((m) => {
      const s = slots.find((x) => x.index === m.index)!;
      return (m.velocity! > 0) === (s.direction === 'down');
    }).length;
    const reliable = periodicity >= R.minPeriodicity && coverage >= R.minCoverage && fps * dur >= 3 && evals.length >= 0.5 * slots.length && brightness >= R.minBrightness;
    if (!reliable && periodicity < R.minPeriodicity && valid.length >= 8) uncertain.push(`Vertical motion wasn't regular enough at the beat rate to estimate direction (periodicity ${periodicity.toFixed(2)}).`);
    if (!reliable && fps * dur < 3 && inWin.length) uncertain.push('Too few frames per stroke to estimate direction at this tempo.');
    direction = { reliable, evaluated: evals.length, matched, agreement: matched / evals.length };
  }

  return { fps, coverage, brightness, periodicity, perSlot, continuity, direction, uncertain: [...new Set(uncertain)] };
}

export interface CameraFindings {
  status: 'observed' | 'uncertain' | 'none';
  notes: Note[];
  caveats: string[];
}

export function cameraNotes(m: MotionAnalysis | null, slots: Slot[]): CameraFindings {
  if (!m) return { status: 'none', notes: [], caveats: ['No camera was used for this take. Feedback is audio-only.'] };
  const notes: Note[] = [];
  const R = MOTION_RULES;
  if (m.continuity?.reliable) {
    const c = m.continuity;
    notes.push({ text: `Movement continued through ${c.ghostMoving} of ${c.ghostTotal} ghost strokes.`, evidence: [] });
    if (c.stalls.length >= 2) {
      const byPos = new Map<number, number>();
      for (const i of c.stalls) {
        const p = slots.find((s) => s.index === i)!.patternPos;
        byPos.set(p, (byPos.get(p) ?? 0) + 1);
      }
      const list = [...byPos.entries()].map(([p, n]) => `"${positionName(p)}" ×${n}`).join(', ');
      notes.push({ text: `Motion in the strumming zone dropped during ${c.stalls.length} ghost strokes (${list}). Check the video to see whether your hand paused.`, evidence: c.stalls });
    }
  }
  if (m.direction?.reliable) {
    const d = m.direction;
    const pctv = Math.round(d.agreement * 100);
    if (d.agreement >= R.directionReportAgreement) {
      notes.push({ text: `Estimated hand direction matched the expected down/up pattern at ${pctv}% of the ${d.evaluated} positions where it could be measured.`, evidence: [] });
    } else if (d.agreement <= 1 - R.directionReportAgreement) {
      notes.push({ text: `Estimated motion ran opposite to the expected down/up pattern at ${100 - pctv}% of measured positions. The camera may be rotated, or something other than your hand dominated the zone. Check the video before drawing conclusions.`, evidence: [] });
    }
  }
  const caveats = [...m.uncertain];
  if (m.direction && (!m.direction.reliable || (m.direction.agreement < R.directionReportAgreement && m.direction.agreement > 1 - R.directionReportAgreement))) {
    caveats.push(`Hand direction is uncertain${m.direction.reliable ? ` (only ${Math.round(m.direction.agreement * 100)}% agreement, below the ${R.directionReportAgreement * 100}% reporting threshold)` : ''}.`);
  }
  if (m.continuity && !m.continuity.reliable) caveats.push('Ghost-stroke continuity is uncertain.');
  caveats.push('Camera estimates come from pixel changes in the strumming zone, not from a hand tracker. Use the synchronized video as the main evidence.');
  return { status: notes.length ? 'observed' : 'uncertain', notes, caveats };
}
