import { assessConfidence, type Confidence } from './confidence';
import { completedSlots, gradeTake, type Attack, type GradeResult } from './grade';
import { informedAttacks, type InformedResult } from './informed';
import { measureClickDelay, type ClickDelay } from './latency';
import { analyzeMotion, cameraNotes, type CameraFindings, type MotionAnalysis, type MotionSample } from './motion';
import { audioNotes, type Note } from './notes';
import { CLICK_PITCHES, clickExcludeHz, detectOnsets, measureNoiseProfile, rmsDb, signalStats, type ClickPitch, type SignalStats } from './onsets';
import type { Slot, TakeSchedule } from './timing';

export interface CalibrationProfile {
  noiseDb: number;
  noiseProfile: Float32Array;
  sampleRate: number;
  /** Click pitch during calibration; the noise profile's bands depend on it. */
  clickPitch: ClickPitch;
  clickBleed: boolean;
}

export interface TakeInput {
  samples: Float32Array;
  sampleRate: number;
  /** Take-timeline (AudioContext) time of samples[0]. */
  sampleStart: number;
  schedule: TakeSchedule;
  /** Estimated seconds from a scheduled click to where an on-beat strum appears in the recording. */
  latency: number;
  /** Your manual adjustment (s), already included in `latency`; re-applied on top of a measured latency. */
  manualOffset?: number;
  calibration: CalibrationProfile | null;
  metronomeAudible: boolean;
  /** Soft clicks on every "&" were also played. */
  clickOnAnd?: boolean;
  clickPitch: ClickPitch;
  gapFraction: number;
  motion: MotionSample[] | null;
}

export interface TakeAnalysis {
  gradedSlots: Slot[];
  totalBars: number;
  completedBars: number;
  /** All detected attacks on the take timeline. */
  attacks: Attack[];
  grade: GradeResult;
  confidence: Confidence;
  notes: Note[];
  camera: CameraFindings;
  motion: MotionAnalysis | null;
  signal: SignalStats;
  noiseDb: number;
  /** Latency actually used for grading, and where it came from. */
  latencyUsed: number;
  latencySource: 'measured' | 'estimated';
  clickDelay: ClickDelay | null;
  /** If strums were consistently off the grid by more than the on-time window: by how much (ms). */
  offsetHintMs: number | null;
  detection: InformedResult['stats'] & { clickBandsExcluded: boolean };
}

export function analyzeTake(input: TakeInput): TakeAnalysis {
  const { samples, sampleRate: sr, sampleStart, schedule } = input;
  const dur = schedule.slots[0]?.dur ?? 0.25;

  // 1. Latency: measure the round trip from the count-in clicks if the mic can hear them.
  const pitch = CLICK_PITCHES[input.clickPitch];
  const clickDelay = input.metronomeAudible
    ? measureClickDelay(samples, sr, sampleStart, schedule.countIn.map((c) => ({ time: c.time, freq: c.beat === 0 ? pitch.bar : pitch.beat })))
    : null;
  const latency = clickDelay ? clickDelay.delay + (input.manualOffset ?? 0) : input.latency;

  const recordingEnd = sampleStart + samples.length / sr;
  const gradedSlots = completedSlots(schedule.slots, recordingEnd, latency);
  const totalBars = schedule.slots.length ? schedule.slots[schedule.slots.length - 1].bar + 1 : 0;
  const completedBars = new Set(gradedSlots.map((s) => s.bar)).size;

  // 2. Onset curve. Click tones are filtered out only if they actually reach the mic, and only narrowly,
  //    so the guitar's main frequency range stays in. Background comes from before you start playing.
  //    Click tones are suppressed only at the moments a click is heard (time-gated), so between
  //    clicks the detector hears the guitar's whole spectrum.
  const gateHz = clickDelay ? clickExcludeHz(input.clickPitch) : [];
  const gateTimes = clickDelay
    ? [...schedule.countIn.map((c) => c.time), ...schedule.slots.filter((s) => s.pos % 2 === 0 || input.clickOnAnd).map((s) => s.time)].map((t) => t + clickDelay.delay - sampleStart)
    : [];
  const playStart = schedule.startTime + latency - dur / 2;
  const preRollEnd = Math.floor((playStart - sampleStart) * sr);
  const noiseProfile = preRollEnd > 0.4 * sr ? measureNoiseProfile(samples.subarray(0, preRollEnd), { sampleRate: sr }) : undefined;
  const odf = detectOnsets(samples, { sampleRate: sr, noiseProfile, gateHz, gateTimes, minIoi: Math.min(0.08, 0.45 * dur) });

  // 3. Grid-informed detection and grading.
  // If the whole take sits clearly off the grid (more than a quarter of an eighth note), search
  // around where the strums actually are, but keep grading against the real beat.
  const shiftMs = gradedSlots.length ? globalOffsetHint(odf, gradedSlots, latency, sampleStart) : null;
  const windowShift = shiftMs !== null && Math.abs(shiftMs) > 250 * dur ? shiftMs / 1000 : 0;
  const informed = informedAttacks(odf, { slots: gradedSlots, latency, sampleStart, playStart, windowShift });
  const attacks = informed.attacks.map((a) => {
    const s0 = (a.time - sampleStart) * sr;
    return { ...a, levelDb: rmsDb(samples, s0, s0 + 0.04 * sr) };
  });
  const grade = gradeTake(gradedSlots, attacks, { latency, uncertain: informed.uncertain });

  // 4. Measurement quality.
  const signal = signalStats(samples, sr);
  const win = Math.round(0.05 * sr);
  const lv: number[] = [];
  for (let s = 0; s + win <= Math.max(0, preRollEnd); s += win) lv.push(rmsDb(samples, s, s + win));
  lv.sort((a, b) => a - b);
  const noiseDb = input.calibration?.noiseDb ?? (lv.length >= 4 ? lv[Math.floor(lv.length * 0.2)] : signal.quietDb);
  let playedDb = -120;
  const levels: number[] = [];
  if (gradedSlots.length) {
    const t0 = gradedSlots[0].time + latency - dur / 2;
    const t1 = gradedSlots[gradedSlots.length - 1].time + latency + dur / 2;
    playedDb = rmsDb(samples, (t0 - sampleStart) * sr, (t1 - sampleStart) * sr);
    for (const a of attacks) if (a.time >= t0 && a.time <= t1) levels.push(a.levelDb);
  }
  levels.sort((a, b) => a - b);
  const offsetHintMs = shiftMs;
  const strumSlots = gradedSlots.filter((s) => s.stroke === 'strum').length;
  const offGrid = grade.extras.filter((e) => Math.abs(e.offsetMs) > 0.35 * e.slot.dur * 1000).length;

  const confidence = assessConfidence({
    peakDb: signal.peakDb,
    clipFraction: signal.clipFraction,
    noiseDb,
    playedDb,
    medianAttackDb: levels.length ? levels[levels.length >> 1] : null,
    grade,
    strumSlots,
    bars: Math.max(1, completedBars),
    contrast: informed.stats,
    offGridExtras: offGrid,
    offsetHintMs,
    toleranceMs: grade.slots[0] ? grade.slots[0].tolerance * 1000 : 50,
    latencyMs: latency * 1000,
    latencySource: clickDelay ? 'measured' : 'estimated',
    metronomeAudible: input.metronomeAudible,
    gapFraction: input.gapFraction,
  });
  if (!gradedSlots.length) {
    confidence.gradable = false;
    confidence.level = 'low';
    confidence.reasons = ['The take stopped before the first bar was finished, so there is nothing to grade.'];
  }

  const motion = input.motion && gradedSlots.length ? analyzeMotion(input.motion, gradedSlots, latency, schedule.bpm) : null;
  return {
    gradedSlots,
    totalBars,
    completedBars,
    attacks,
    grade,
    confidence,
    notes: confidence.gradable ? audioNotes(grade) : [],
    camera: cameraNotes(motion, gradedSlots),
    motion,
    signal,
    noiseDb,
    latencyUsed: latency,
    latencySource: clickDelay ? 'measured' : 'estimated',
    clickDelay,
    offsetHintMs,
    detection: { ...informed.stats, clickBandsExcluded: gateHz.length > 0 },
  };
}

/**
 * Where do the strums line up best? Slide the expected strum grid by δ (±45% of an eighth note)
 * and find the shift that collects the most onset energy. A big, clear shift means either the
 * latency setting is off or you were consistently early/late by that much. Returns ms, or null if
 * the best shift is within the on-time window or not clearly better than no shift.
 */
function globalOffsetHint(odf: ReturnType<typeof detectOnsets>, slots: Slot[], latency: number, sampleStart: number): number | null {
  const { flux, hopSeconds: hop, fluxOffset } = odf;
  const strums = slots.filter((s) => s.stroke === 'strum');
  if (strums.length < 6) return null;
  const dur = strums[0].dur;
  const tol = Math.min(Math.max(0.2 * dur, 0.03), 0.07);
  const energy = (delta: number) => {
    let sum = 0;
    for (const s of strums) {
      const c = Math.round((s.time + latency + delta - sampleStart - fluxOffset) / hop);
      let m = 0;
      for (let f = c - Math.round(0.012 / hop); f <= c + Math.round(0.012 / hop); f++) m = Math.max(m, flux[f] ?? 0);
      sum += m;
    }
    return sum;
  };
  const at0 = energy(0);
  let best = 0;
  let bestE = at0;
  for (let d = -0.45 * dur; d <= 0.45 * dur; d += 0.005) {
    const e = energy(d);
    if (e > bestE) (bestE = e), (best = d);
  }
  return Math.abs(best) > tol && bestE > 1.3 * at0 ? Math.round(best * 1000) : null;
}
