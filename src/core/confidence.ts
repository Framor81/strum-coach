import type { GradeResult } from './grade';

export type ConfidenceLevel = 'high' | 'medium' | 'low';

export interface ConfidenceInput {
  peakDb: number;
  clipFraction: number;
  /** Background noise (dBFS), from calibration or the pre-roll. */
  noiseDb: number;
  /** RMS level while you were playing (dBFS). */
  playedDb: number;
  /** Median level of detected strums (dBFS). */
  medianAttackDb: number | null;
  grade: GradeResult;
  strumSlots: number;
  bars: number;
  /** Onset-curve statistics from grid-informed detection. */
  contrast: { bgMed: number; bgSpread: number; ref: number; thStrum: number };
  /** Extra attacks far from any grid position. */
  offGridExtras: number;
  offsetHintMs: number | null;
  toleranceMs: number;
  latencyMs: number;
  latencySource: 'measured' | 'estimated';
  metronomeAudible: boolean;
  /** Fraction of the take with missing audio (dropped buffers). */
  gapFraction: number;
}

export interface Confidence {
  level: ConfidenceLevel;
  gradable: boolean;
  /** Why confidence was reduced, or why the take couldn't be graded. */
  reasons: string[];
  /** Strum level above background (dB), for display. */
  snrDb: number | null;
}

/**
 * Detection confidence describes how far we can trust the *measurement*, not how well you played.
 * The take is refused only when measuring is impossible:
 *  - nearly silent recording (peak < −50 dBFS) or > 5% of the audio missing
 *  - nothing louder than the background while you should have been playing (< 6 dB above it)
 *  - strums don't stand out from the background on the onset curve
 *  - more than half the strums too faint to judge ("uncertain")
 *  - more than 3 strong off-beat attacks per bar (noise, talking, tapping)
 * Otherwise it grades, and lowers confidence (with the reason) for: >15% uncertain strums, >1
 * off-beat attack per bar, clipping, or strums consistently offset beyond the on-time window.
 */
export function assessConfidence(c: ConfidenceInput): Confidence {
  const low: string[] = [];
  const med: string[] = [];
  const info: string[] = [];
  const g = c.grade;
  const snr = c.medianAttackDb !== null ? c.medianAttackDb - c.noiseDb : null;
  const uncertainShare = c.strumSlots ? g.counts.uncertain / c.strumSlots : 0;
  const offPerBar = c.offGridExtras / c.bars;

  if (c.peakDb < -50) low.push(`The recording is nearly silent (peak ${c.peakDb.toFixed(0)} dBFS). Check that the right microphone is selected and move it closer to the guitar.`);
  if (c.gapFraction > 0.05) low.push(`${Math.round(c.gapFraction * 100)}% of the audio is missing (the browser dropped audio buffers).`);
  else if (c.gapFraction > 0) med.push('Some audio buffers were dropped, so a few short gaps may hide strums.');
  if (!low.length && c.playedDb < c.noiseDb + 6) {
    low.push(`Nothing much louder than the background (${c.noiseDb.toFixed(0)} dBFS) was heard while you should have been playing. Is the guitar close enough to the mic?`);
  } else if (!low.length && c.contrast.ref < Math.max(0.3, c.contrast.bgMed + 4 * c.contrast.bgSpread)) {
    low.push("Strums didn't stand out from the background sound clearly enough to time them. Reduce noise or move the mic closer.");
  }
  if (!low.length && uncertainShare > 0.5) {
    low.push(`${g.counts.uncertain} of ${c.strumSlots} strums were too faint to judge. Strum a bit firmer, or move the mic closer.`);
  } else if (uncertainShare > 0.15) {
    med.push(`${g.counts.uncertain} strums were too faint to judge and were left out of the score (marked ?).`);
  }
  if (!low.length && offPerBar > 3) low.push('There were a lot of strong sounds off the beat (noise, talking or tapping?), so the take can\'t be judged fairly.');
  else if (offPerBar > 1) med.push('Several strong sounds landed well off the beat. If those weren\'t strums, background noise may be affecting the grade.');
  if (c.clipFraction > 0.01) med.push(`${(c.clipFraction * 100).toFixed(1)}% of samples are clipped (too loud). Move the mic back or lower the input gain.`);
  if (c.offsetHintMs !== null) {
    const ms = Math.abs(c.offsetHintMs);
    med.push(
      `Most strums landed about ${ms} ms ${c.offsetHintMs > 0 ? 'after' : 'before'} the beat. If you felt on the beat, the timing setup is probably off by about that much${
        c.latencySource === 'estimated' ? ' (the click wasn\'t audible to the mic, so latency was estimated). Try the sync check in Settings' : '. Adjust latency in Settings'
      }. If you really were ${c.offsetHintMs > 0 ? 'dragging' : 'rushing'}, the grade is right.`,
    );
  }
  info.push(
    c.latencySource === 'measured'
      ? `Latency measured from the count-in clicks: ${Math.round(c.latencyMs)} ms.`
      : `Latency estimated: ${Math.round(c.latencyMs)} ms.${c.metronomeAudible ? ' The click wasn\'t audible to the mic (headphones?), so it couldn\'t be measured.' : ''}`,
  );

  const level: ConfidenceLevel = low.length ? 'low' : med.length ? 'medium' : 'high';
  return {
    level,
    gradable: low.length === 0 && g.counts.expected - g.counts.uncertain > 0,
    reasons: low.length ? low : [...med, ...info],
    snrDb: snr,
  };
}
