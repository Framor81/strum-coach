import { assessConfidence, type Confidence } from './confidence';
import { completedSlots, gradeTake, type Attack, type GradeResult } from './grade';
import { analyzeMotion, cameraNotes, type CameraFindings, type MotionAnalysis, type MotionSample } from './motion';
import { audioNotes, type Note } from './notes';
import { clickExcludeHz, detectOnsets, measureNoiseProfile, rmsDb, signalStats, type ClickPitch, type SignalStats } from './onsets';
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
  /** Seconds added to scheduled times to get where attacks appear in the recording. */
  latency: number;
  calibration: CalibrationProfile | null;
  metronomeAudible: boolean;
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
}

export function analyzeTake(input: TakeInput): TakeAnalysis {
  const { samples, sampleRate: sr, sampleStart, schedule, latency } = input;
  const dur = schedule.slots[0]?.dur ?? 0.25;
  const recordingEnd = sampleStart + samples.length / sr;
  const gradedSlots = completedSlots(schedule.slots, recordingEnd, latency);
  const totalBars = schedule.slots.length ? schedule.slots[schedule.slots.length - 1].bar + 1 : 0;
  const completedBars = new Set(gradedSlots.map((s) => s.bar)).size;

  const useCal = input.calibration && input.calibration.sampleRate === sr && input.calibration.clickPitch === input.clickPitch ? input.calibration : null;
  // Background noise must come from moments when you aren't playing: the calibration, or else the
  // pre-roll and count-in. Never from the take itself, where it would be the ringing guitar.
  const excludeHz = clickExcludeHz(input.clickPitch);
  const preRollEnd = Math.floor((schedule.startTime + latency - dur / 2 - sampleStart) * sr);
  const preRollProfile = !useCal && preRollEnd > 0.4 * sr ? measureNoiseProfile(samples.subarray(0, preRollEnd), { sampleRate: sr, excludeHz }) : undefined;
  const det = detectOnsets(samples, {
    sampleRate: sr,
    excludeHz,
    noiseProfile: useCal?.noiseProfile ?? preRollProfile,
    minIoi: Math.min(0.08, 0.45 * dur),
  });
  const attacks: Attack[] = det.onsets.map((o) => ({ time: sampleStart + o.time, strength: o.strength, levelDb: o.levelDb }));
  const grade = gradeTake(gradedSlots, attacks, { latency });

  const signal = signalStats(samples, sr);
  let noiseDb = useCal?.noiseDb ?? NaN;
  if (!useCal) {
    // Quietest part of the pre-roll + count-in, where you aren't playing yet.
    const end = Math.max(0, Math.floor((schedule.startTime + latency - dur / 2 - sampleStart) * sr));
    const win = Math.round(0.05 * sr);
    const lv: number[] = [];
    for (let s = 0; s + win <= end; s += win) lv.push(rmsDb(samples, s, s + win));
    lv.sort((a, b) => a - b);
    noiseDb = lv.length >= 4 ? lv[Math.floor(lv.length * 0.2)] : signal.quietDb;
  }

  let attacksInWindow = 0;
  const levels: number[] = [];
  if (gradedSlots.length) {
    const t0 = gradedSlots[0].time + latency - dur / 2;
    const t1 = gradedSlots[gradedSlots.length - 1].time + latency + dur / 2;
    for (const a of attacks) {
      if (a.time >= t0 && a.time <= t1) {
        attacksInWindow++;
        levels.push(a.levelDb ?? -120);
      }
    }
  }
  levels.sort((a, b) => a - b);

  const confidence = assessConfidence({
    peakDb: signal.peakDb,
    clipFraction: signal.clipFraction,
    noiseDb,
    noiseSource: useCal ? 'calibration' : 'take',
    medianAttackDb: levels.length ? levels[levels.length >> 1] : null,
    attacksInWindow,
    grade,
    slotCount: gradedSlots.length,
    clickBleed: useCal?.clickBleed ?? false,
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
  };
}
