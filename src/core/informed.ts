import type { Attack } from './grade';
import type { OnsetAnalysis } from './onsets';
import type { Slot } from './timing';

// Grid-informed strum detection.
//
// A blind detector must use one threshold everywhere. Here we know roughly where each strum should
// be, so every expected position gets its own search window and thresholds learned from this take:
//   - background: the onset curve during the pre-roll/count-in and away from every grid position
//     (noise, ringing strings, breathing, everything that isn't a strum)
//   - reference: how strong this player's strums are (median of the stronger half of strum peaks)
// A strum position accepts a modest peak; a ghost position or the gap between positions needs a
// clearly strum-like peak before it counts as an extra. A peak that is suggestive but too weak is
// reported as "uncertain" (left out of the score) instead of "missed".

export interface InformedOptions {
  slots: Slot[];
  latency: number;
  /** Take-timeline time of samples[0]. */
  sampleStart: number;
  /** Take-timeline time before which the player isn't playing (count-in end minus half a slot). */
  playStart: number;
  /** Optional reference strum strength from calibration. */
  refStrength?: number;
  /**
   * Shift (s) applied to the search windows only, when the whole take is clearly offset from the
   * expected grid (e.g. latency mis-set). Grading still measures against the unshifted beat.
   */
  windowShift?: number;
}

export interface InformedResult {
  attacks: Attack[];
  /** Strum slots with a suggestive but sub-threshold peak. */
  uncertain: Set<number>;
  /** Per slot: peak onset strength found in its window, relative to the strum threshold. */
  margin: Map<number, number>;
  stats: { bgMed: number; bgSpread: number; bgPeakHi: number; ref: number; thStrum: number; thGhost: number; thExtra: number; bgFrames: number };
}

export const INFORMED_RULES = {
  /** Search window around each expected position: ± min(35% of an eighth, 120 ms). Strums further
   *  off still count (as early/late or far-off), but need the stricter "extra" threshold. */
  windowFraction: 0.35,
  windowMax: 0.12,
  /**
   * Strum threshold: the largest of background median + 5 × spread, 1.25 × the 95th-percentile
   * *peak* of the background (ringing strings bloom and beat between strums; a strum must beat
   * that), 6% of the reference strum, and 0.15.
   */
  bgPeakFactor: 1.25,
  bgSpreadFactor: 5,
  refFractionStrum: 0.06,
  minStrum: 0.15,
  /**
   * Ghost positions, second hits and off-grid sounds must beat the strum threshold by 20% and be
   * clearly broadband (≥ 20% of bands): a sharp attack, not ringing.
   */
  extraOverStrum: 1.2,
  refFractionGhost: 0.06,
  refFractionExtra: 0.06,
  extraBreadth: 0.2,
  /** Within a window, take the earliest peak that is at least this fraction of the window's best. */
  earliestFraction: 0.5,
  /** Attack time = where the onset curve first reaches this fraction of the peak (first string). */
  leadingEdge: 0.4,
  /** Peaks at ≥ this fraction of the strum threshold (but below it) are "uncertain". */
  uncertainFraction: 0.6,
  /**
   * Breadth: share of frequency bands rising at the peak. A real attack must lift at least 12% of
   * bands; ringing strings blooming between strums lift ≤ ~10%. A peak that is strong enough but
   * too narrow (or broad enough but too weak) is "uncertain", not a strum.
   */
  minBreadth: 0.12,
  uncertainBreadth: 0.05,
};

function median(xs: number[]): number {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[s.length >> 1];
}

export function informedAttacks(odf: OnsetAnalysis, opts: InformedOptions): InformedResult {
  const R = INFORMED_RULES;
  const { flux, breadth, hopSeconds: hop, fluxOffset } = odf;
  const breadthAt = (f: number) => Math.max(breadth[f - 1] ?? 0, breadth[f] ?? 0, breadth[f + 1] ?? 0);
  const toFrame = (t: number) => Math.round((t - opts.sampleStart - fluxOffset) / hop);
  const toTime = (f: number) => opts.sampleStart + f * hop + fluxOffset;
  const expected = opts.slots.map((s) => s.time + opts.latency + (opts.windowShift ?? 0));
  const win = (s: Slot) => Math.min(R.windowFraction * s.dur, R.windowMax);

  // Background frames: before playing, plus frames outside every search window (so a strum that
  // is somewhat early/late, or a slightly wrong latency, never leaks into the background).
  const isNearGrid = new Uint8Array(flux.length);
  opts.slots.forEach((s, i) => {
    const w = win(s) + 0.01;
    const a = Math.max(0, toFrame(expected[i] - w));
    const b = Math.min(flux.length - 1, toFrame(expected[i] + w));
    for (let f = a; f <= b; f++) isNearGrid[f] = 1;
  });
  const first = expected.length ? toFrame(expected[0] - 0.14) : flux.length;
  const last = expected.length ? toFrame(expected[expected.length - 1] + 0.2) : 0;
  const playFrame = toFrame(opts.playStart);
  const bg: number[] = [];
  for (let f = 3; f < flux.length; f++) {
    if (f < Math.min(playFrame, first)) bg.push(flux[f]);
    else if (f >= first && f <= last && !isNearGrid[f]) bg.push(flux[f]);
  }
  const bgMed = median(bg);
  const bgSpread = 1.4826 * median(bg.map((v) => Math.abs(v - bgMed)));
  // Peaks in the background (ringing blooms, beating, noise bursts): what a false strum looks like.
  const bgPeaks: number[] = [];
  for (let f = 3; f < flux.length - 2; f++) {
    const isBg = f < Math.min(playFrame, first) || (f >= first && f <= last && !isNearGrid[f]);
    if (isBg && flux[f] > 0 && flux[f] >= flux[f - 1] && flux[f] >= flux[f + 1] && flux[f] >= flux[f - 2] && flux[f] >= flux[f + 2]) bgPeaks.push(flux[f]);
  }
  bgPeaks.sort((a, b) => a - b);
  const bgPeakHi = bgPeaks.length >= 8 ? bgPeaks[Math.floor(0.95 * (bgPeaks.length - 1))] : 0;

  // Peak search helpers.
  const localMaxima = (a: number, b: number) => {
    const out: { f: number; v: number; b: number }[] = [];
    for (let f = Math.max(1, a); f <= Math.min(flux.length - 2, b); f++) {
      const v = flux[f];
      if (v > 0 && v >= flux[f - 1] && v >= flux[f + 1] && v >= (flux[f - 2] ?? 0) && v >= (flux[f + 2] ?? 0)) out.push({ f, v, b: breadthAt(f) });
    }
    return out;
  };
  const windowPeaks = opts.slots.map((s, i) => {
    const w = win(s);
    return localMaxima(toFrame(expected[i] - w), toFrame(expected[i] + w));
  });

  // Reference strum strength: median of the stronger half of strum-window maxima (or calibration).
  const strumMax = opts.slots.map((s, i) => (s.stroke === 'strum' ? Math.max(0, ...windowPeaks[i].map((p) => p.v)) : 0)).filter((v) => v > 0);
  strumMax.sort((a, b) => b - a);
  const ref = opts.refStrength ?? (strumMax.length ? median(strumMax.slice(0, Math.max(1, Math.ceil(strumMax.length / 2)))) : 1);
  const thStrum = Math.max(bgMed + R.bgSpreadFactor * bgSpread, R.bgPeakFactor * bgPeakHi, R.refFractionStrum * ref, R.minStrum);
  const thGhost = Math.max(R.extraOverStrum * thStrum, R.refFractionGhost * ref);
  const thExtra = Math.max(R.extraOverStrum * thStrum, R.refFractionExtra * ref);

  const attacks: Attack[] = [];
  const uncertain = new Set<number>();
  const margin = new Map<number, number>();
  const leadingEdge = (f: number) => {
    const target = flux[f] * R.leadingEdge;
    let g = f;
    while (g > 1 && flux[g - 1] >= target && f - g < Math.round(0.04 / hop)) g--;
    return g;
  };
  const used: number[] = [];
  opts.slots.forEach((s, i) => {
    const peaks = windowPeaks[i];
    const th = s.stroke === 'strum' ? thStrum : thGhost;
    const minB = s.stroke === 'strum' ? R.minBreadth : R.extraBreadth;
    const qualified = peaks.filter((p) => p.v >= th && p.b >= minB);
    const best = Math.max(0, ...peaks.map((p) => p.v));
    margin.set(s.index, best / th);
    if (qualified.length) {
      const top = Math.max(...qualified.map((p) => p.v));
      const pick = qualified.find((p) => p.v >= R.earliestFraction * top)!;
      attacks.push({ time: toTime(leadingEdge(pick.f)), strength: pick.v });
      used.push(pick.f);
      // A second clearly separate strong peak in the same window (double hit / flam).
      for (const p of qualified) {
        if (p !== pick && p.v >= thExtra && p.b >= R.extraBreadth && Math.abs(p.f - pick.f) * hop > 0.08) {
          attacks.push({ time: toTime(leadingEdge(p.f)), strength: p.v });
          used.push(p.f);
        }
      }
    } else if (s.stroke === 'strum' && peaks.some((p) => p.v >= R.uncertainFraction * th && p.b >= R.uncertainBreadth)) {
      uncertain.add(s.index);
    }
  });

  // Strong attacks outside every window (way off the beat) count as extras / far-off strums.
  const inWindow = new Uint8Array(flux.length);
  opts.slots.forEach((s, i) => {
    const w = win(s);
    for (let f = Math.max(0, toFrame(expected[i] - w)); f <= Math.min(flux.length - 1, toFrame(expected[i] + w)); f++) inWindow[f] = 1;
  });
  for (const p of localMaxima(first, last)) {
    if (inWindow[p.f] || p.v < thExtra || p.b < R.extraBreadth) continue;
    if (used.some((u) => Math.abs(u - p.f) * hop < 0.08)) continue;
    attacks.push({ time: toTime(leadingEdge(p.f)), strength: p.v });
    used.push(p.f);
  }

  attacks.sort((a, b) => a.time - b.time);
  return { attacks, uncertain, margin, stats: { bgMed, bgSpread, bgPeakHi, ref, thStrum, thGhost, thExtra, bgFrames: bg.length } };
}
