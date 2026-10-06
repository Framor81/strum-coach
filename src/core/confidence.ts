import type { GradeResult } from './grade';

export type ConfidenceLevel = 'high' | 'medium' | 'low';

export interface ConfidenceInput {
  peakDb: number;
  clipFraction: number;
  /** Background noise level (dBFS): calibration silence if available, else the take's quietest moments. */
  noiseDb: number;
  noiseSource: 'calibration' | 'take';
  /** Median RMS level of detected attacks (dBFS). */
  medianAttackDb: number | null;
  /** Attacks detected inside the graded window. */
  attacksInWindow: number;
  grade: GradeResult;
  slotCount: number;
  /** Calibration found the metronome click leaking into the mic as detectable attacks. */
  clickBleed: boolean;
  metronomeAudible: boolean;
  /** Fraction of the take with missing audio (dropped buffers). */
  gapFraction: number;
}

export interface Confidence {
  level: ConfidenceLevel;
  gradable: boolean;
  /** Why confidence was reduced, or why the take couldn't be graded. */
  reasons: string[];
  snrDb: number | null;
}

/**
 * Detection confidence describes how far we can trust the *measurement*, not how well you played.
 *
 * Low (ungradable) when any of these hold:
 *  - recording peak below −50 dBFS (nearly silent)
 *  - attacks are less than 8 dB above the background noise
 *  - fewer than 30% as many attacks as expected strums (likely no playing reached the mic)
 *  - more than 1.5 attacks per eighth-note position (noise or talking being picked up)
 *  - more than 5% of the audio is missing
 * Medium when attacks are 8–15 dB above noise, more than 1% of samples clip, the metronome is
 * leaking into the mic, or audio has small gaps.
 */
export function assessConfidence(c: ConfidenceInput): Confidence {
  const low: string[] = [];
  const med: string[] = [];
  const snr = c.medianAttackDb !== null ? c.medianAttackDb - c.noiseDb : null;
  const expected = c.grade.counts.expected;

  if (c.peakDb < -50) low.push(`The recording is nearly silent (peak ${c.peakDb.toFixed(0)} dBFS). Check that the right microphone is selected and move it closer to the guitar.`);
  if (c.gapFraction > 0.05) low.push(`${Math.round(c.gapFraction * 100)}% of the audio is missing (the browser dropped audio buffers).`);
  else if (c.gapFraction > 0) med.push('Some audio buffers were dropped, so a few short gaps may hide attacks.');

  if (expected > 0 && c.attacksInWindow < 0.3 * expected) {
    low.push(`Only ${c.attacksInWindow} strum-like attacks were detected for ${expected} expected strums. Either the guitar wasn't reaching the mic or the playing stopped.`);
  }
  if (c.attacksInWindow > 1.5 * c.slotCount) {
    low.push(`${c.attacksInWindow} attack-like sounds were detected for ${c.slotCount} eighth-note positions. Background noise, talking or tapping is probably being picked up.`);
  }
  if (snr !== null) {
    if (snr < 8) low.push(`Strums are only ${snr.toFixed(0)} dB louder than the background (${c.noiseDb.toFixed(0)} dBFS). At least 8 dB is needed to separate attacks from noise reliably.`);
    else if (snr < 15) med.push(`Strums are ${snr.toFixed(0)} dB above the background noise. Soft upstrokes may be missed, so play a little louder or reduce the noise.`);
  }
  if (c.clipFraction > 0.01) med.push(`${(c.clipFraction * 100).toFixed(1)}% of samples are clipped (too loud). Move the mic back or lower the input gain.`);
  if (c.clickBleed && c.metronomeAudible) med.push('Calibration found metronome clicks leaking into the mic. Use headphones or the silent metronome option for cleaner results.');
  const info: string[] = [];
  if (c.noiseSource === 'take') info.push('No calibration matching these settings (calibrate again after changing the click pitch), so background noise was estimated from the quietest parts of the take.');

  const level: ConfidenceLevel = low.length ? 'low' : med.length ? 'medium' : 'high';
  return {
    level,
    gradable: low.length === 0 && expected > 0,
    reasons: low.length ? low : [...med, ...info],
    snrDb: snr,
  };
}
