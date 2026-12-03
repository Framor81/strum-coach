import { FFT } from './fft';
import { CHORDS, chordMidi, type ChordShape } from './chords';

// Chord recognition model (analysis by synthesis). It runs locally, needs no training data and
// makes no network calls.
//
//  1. Spectrum: average magnitude spectrum (16k-point FFT, ≈3 Hz resolution) of the ringing strum,
//     ≈80–750 ms after the attack, 70 Hz–4.5 kHz, power-law compressed, noise floor removed.
//  2. Prediction: for a candidate chord, each sounding string of the fingering shown predicts a
//     comb of harmonic peaks at their exact frequencies (slightly stretched, as real strings are).
//  3. Fit: the per-string loudnesses are fitted (non-negative least squares) so the prediction
//     matches the recording as closely as possible. Score = fraction of the spectrum explained.
//     A wrong chord leaves real peaks unexplained (e.g. G7's F against Gmaj7's F#).
//  4. Penalty: each chord note that clearly didn't ring (and isn't hidden under another string's
//     overtones) costs 0.03, since a strummed shape should sound all its strings.
//  5. Tuning: repeated at offsets from −45 to +45 cents; each chord keeps its best fit.
// The best-scoring chord is the model's answer. "Heard notes" come from the same fit over all
// guitar notes at once.

const F_LO = 70;
const F_HI = 4500;
const MAX_H = 14;
const STRETCH = 8e-5; // string inharmonicity coefficient (typical steel string)
const TUNINGS = [-45, -30, -15, 0, 15, 30, 45];
const FIT_ITERS = 60;
/** Spectral compression exponent (1 = linear magnitude). Lower values let quiet strings count more. */
export const MODEL = { compress: 0.5 };

interface Spectrum {
  y: Float32Array; // compressed magnitude per bin in [k0, k0 + y.length)
  k0: number;
  binHz: number;
}

function spectrum(samples: Float32Array, sampleRate: number): Spectrum {
  const n = sampleRate > 30000 ? 16384 : 8192;
  const hop = n / 4;
  const fft = new FFT(n);
  const re = new Float64Array(n);
  const im = new Float64Array(n);
  const mag = new Float64Array(n / 2);
  for (let off = 0; ; off += hop) {
    for (let i = 0; i < n; i++) {
      const x = off + i < samples.length ? samples[off + i] : 0;
      re[i] = x * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n));
      im[i] = 0;
    }
    fft.transform(re, im);
    for (let k = 0; k < n / 2; k++) mag[k] += Math.hypot(re[k], im[k]);
    if (off + n >= samples.length) break;
  }
  const binHz = sampleRate / n;
  const k0 = Math.ceil(F_LO / binHz);
  const k1 = Math.floor(F_HI / binHz);
  const y = new Float32Array(k1 - k0);
  let mx = 0;
  for (let k = k0; k < k1; k++) mx = Math.max(mx, mag[k]);
  for (let k = k0; k < k1; k++) y[k - k0] = Math.pow(mag[k] / (mx || 1), MODEL.compress);
  // Remove the broadband floor (noise, pick attack) so only tonal peaks are scored.
  const sorted = Float32Array.from(y).sort();
  const floor = sorted[Math.floor(sorted.length * 0.5)];
  for (let i = 0; i < y.length; i++) y[i] = Math.max(0, y[i] - floor);
  return { y, k0, binHz };
}

/** Predicted compressed spectrum of one note: a comb of Gaussian peaks at its stretched harmonics. */
function noteTemplate(midi: number, cents: number, sp: Spectrum): Float32Array {
  const t = new Float32Array(sp.y.length);
  const f0 = 440 * Math.pow(2, (midi - 69 + cents / 100) / 12);
  for (let h = 1; h <= MAX_H; h++) {
    const fh = h * f0 * Math.sqrt(1 + STRETCH * h * h);
    if (fh > F_HI) break;
    const center = fh / sp.binHz - sp.k0;
    // Window main lobe (~0.9 bin) plus a little pitch tolerance that grows with frequency.
    const sigma = Math.hypot(0.9, (fh * 0.004) / sp.binHz);
    const amp = Math.pow(1 / h, MODEL.compress);
    const lo = Math.max(0, Math.floor(center - 3 * sigma));
    const hi = Math.min(t.length - 1, Math.ceil(center + 3 * sigma));
    for (let i = lo; i <= hi; i++) t[i] += amp * Math.exp(-0.5 * ((i - center) / sigma) ** 2);
  }
  return t;
}

const templateCache = new Map<string, Float32Array>();
function cachedTemplate(midi: number, cents: number, sp: Spectrum): Float32Array {
  const key = `${midi}|${cents}|${sp.k0}|${sp.binHz}|${sp.y.length}|${MODEL.compress}`;
  let t = templateCache.get(key);
  if (!t) {
    t = noteTemplate(midi, cents, sp);
    if (templateCache.size > 4000) templateCache.clear();
    templateCache.set(key, t);
  }
  return t;
}

/** Non-negative least squares by multiplicative updates. Returns amplitudes and explained fraction. */
function fit(y: Float32Array, cols: Float32Array[]): { amps: number[]; explained: number } {
  const K = cols.length;
  const amps = new Array(K).fill(0.5);
  const wty = cols.map((c) => {
    let s = 0;
    for (let i = 0; i < y.length; i++) s += c[i] * y[i];
    return s;
  });
  const wtw = cols.map((a) =>
    cols.map((b) => {
      let s = 0;
      for (let i = 0; i < y.length; i++) s += a[i] * b[i];
      return s;
    }),
  );
  for (let it = 0; it < FIT_ITERS; it++) {
    for (let k = 0; k < K; k++) {
      let den = 1e-12;
      for (let j = 0; j < K; j++) den += wtw[k][j] * amps[j];
      amps[k] *= wty[k] / den;
    }
  }
  let yy = 0;
  let res = 0;
  for (let i = 0; i < y.length; i++) {
    let r = y[i];
    for (let k = 0; k < K; k++) r -= amps[k] * cols[k][i];
    res += r * r;
    yy += y[i] * y[i];
  }
  return { amps, explained: yy > 0 ? 1 - res / yy : 0 };
}

/**
 * A note is "masked" when its fundamental coincides (within 30 cents) with a low overtone of another
 * string in the shape (e.g. the high e in an A chord is the 2nd harmonic of the D-string E). A masked
 * note can't be confirmed or ruled out from the spectrum.
 */
export function maskedNotes(midi: number[]): boolean[] {
  return midi.map((n, i) => midi.some((o, j) => j !== i && o < n && [2, 3, 4, 5, 6].some((h) => Math.abs(o + 12 * Math.log2(h) - n) < 0.3)));
}

/** Score penalty for each clearly silent, unmasked note of the shape (strummed strings should all ring). */
const SILENT_NOTE_PENALTY = 0.03;
const SILENT_LEVEL = 0.08;

export interface ChordScore {
  chord: ChordShape;
  /** Fraction of the spectrum the chord explains (0–1), minus penalties for silent notes. */
  score: number;
  /** Raw explained fraction. */
  explained: number;
  tuningCents: number;
  /** Fitted loudness per sounding string, relative to the loudest. */
  stringLevels: number[];
}

export interface ChordAnalysis {
  /** All candidates, best first. */
  ranking: ChordScore[];
  /** Estimated strength of each pitch class (0–1). */
  heard: number[];
  tuningCents: number;
}

/** Score every candidate chord against a segment of ringing guitar audio. */
export function analyzeChord(samples: Float32Array, sampleRate: number, candidates: ChordShape[] = CHORDS): ChordAnalysis {
  const sp = spectrum(samples, sampleRate);
  const ranking: ChordScore[] = candidates.map((chord) => {
    const notes = chordMidi(chord);
    const masked = maskedNotes(notes);
    let best: ChordScore = { chord, score: -1, explained: 0, tuningCents: 0, stringLevels: [] };
    for (const cents of TUNINGS) {
      const r = fit(sp.y, notes.map((m) => cachedTemplate(m, cents, sp)));
      const mx = Math.max(...r.amps, 1e-12);
      const levels = r.amps.map((a) => a / mx);
      const silent = levels.filter((lv, i) => lv < SILENT_LEVEL && !masked[i]).length;
      const score = r.explained - SILENT_NOTE_PENALTY * silent;
      if (score > best.score) best = { chord, score, explained: r.explained, tuningCents: cents, stringLevels: levels };
    }
    return best;
  });
  ranking.sort((a, b) => b.score - a.score);

  // "Heard notes": fit all guitar notes at the winning tuning, fold to pitch classes.
  const tuning = ranking[0]?.tuningCents ?? 0;
  const all = Array.from({ length: 37 }, (_, i) => 40 + i); // E2..E5
  const r = fit(sp.y, all.map((m) => cachedTemplate(m, tuning, sp)));
  const pc = new Array(12).fill(0);
  all.forEach((m, i) => (pc[m % 12] += r.amps[i]));
  const mx = Math.max(...pc, 1e-12);
  return { ranking, heard: pc.map((v) => v / mx), tuningCents: tuning };
}

export type ChordVerdict = 'correct' | 'wrong' | 'unsure';

export interface ChordJudgement {
  verdict: ChordVerdict;
  expected: ChordShape;
  /** The model's best guess. */
  best: ChordScore;
  expectedScore: ChordScore;
  /** Score gap between the best guess and the expected chord (0 when the expected chord won). */
  gap: number;
  heard: number[];
  /** Strings of the expected shape that seemed silent (index into the shape's strings, low E = 0). */
  quietStrings: number[];
  /** A different chord the model could barely tell apart from the expected one, if any. */
  closeCall: string | null;
  reason: string;
}

/**
 * Chords that sound nearly identical by construction: the same set of notes (a slash chord and its
 * base chord, D6 and Bm7, Csus2 and Gsus4), or a power chord (root + fifth) inside a fuller chord on
 * the same root. Between these, a close result counts as correct with a note, never as "wrong".
 */
export function relatedChords(a: ChordShape, b: ChordShape): boolean {
  const pa = new Set(a.tones);
  const pb = new Set(b.tones);
  const same = pa.size === pb.size && [...pa].every((t) => pb.has(t));
  if (same) return true;
  const isPower = (c: ChordShape) => c.group === 'Power';
  const sub = (x: Set<string>, y: Set<string>) => [...x].every((t) => y.has(t));
  return (isPower(a) && a.tones[0] === b.tones[0] && sub(pa, pb)) || (isPower(b) && b.tones[0] === a.tones[0] && sub(pb, pa));
}

export const JUDGE_RULES = {
  /** Tie allowance between related chords (see relatedChords). */
  relatedTie: 0.04,
  /** Minimum explained fraction for any chord to count as recognized. */
  minScore: 0.35,
  /** The expected chord counts as correct if it is within this of the best score. */
  tie: 0.005,
  /** If another chord beats the expected one by more than this, the attempt is wrong. */
  wrongGap: 0.02,
};

/**
 * Decide whether the strum was the expected chord.
 *  correct: the expected chord explains the sound best (or within 0.005 of best), and ≥ 35% of it
 *  wrong:   another chord explains it better by more than 0.02
 *  unsure:  anything in between, or no chord explains at least 35% of the sound
 */
export function judgeChord(a: ChordAnalysis, expected: ChordShape): ChordJudgement {
  const best = a.ranking[0];
  const exp = a.ranking.find((r) => r.chord.id === expected.id)!;
  const gap = best.score - exp.score;
  const sounding = expected.frets.map((f, s) => (f === 'x' ? -1 : s)).filter((s) => s >= 0);
  const rival = a.ranking.find((r) => r.chord.id !== expected.id);
  const related = best.chord.id !== expected.id && relatedChords(best.chord, expected);
  const closeCall =
    rival && (Math.abs(rival.score - exp.score) <= JUDGE_RULES.tie || (relatedChords(rival.chord, expected) && Math.abs(rival.score - exp.score) <= JUDGE_RULES.relatedTie))
      ? rival.chord.name
      : null;
  const masked = maskedNotes(chordMidi(expected));
  const quietStrings = exp.stringLevels.map((lv, i) => (lv < SILENT_LEVEL && !masked[i] ? sounding[i] : -1)).filter((s) => s >= 0);
  let verdict: ChordVerdict;
  let reason: string;
  if (best.score < JUDGE_RULES.minScore) {
    verdict = 'unsure';
    reason = "That didn't sound clearly like a chord. Strum all the strings in the shape firmly and let them ring.";
  } else if (gap <= JUDGE_RULES.tie || (related && gap <= JUDGE_RULES.relatedTie)) {
    verdict = 'correct';
    reason =
      gap === 0
        ? `Best match out of ${a.ranking.length} chords.`
        : related
          ? `${expected.name} and ${best.chord.name} use the same notes${best.chord.group === 'Power' || expected.group === 'Power' ? ' (a power chord is the root and fifth of the full chord)' : ''}, so they sound almost identical. Counted as correct.`
          : `Practically tied with ${best.chord.name}, so it counts as correct.`;
  } else if (gap > JUDGE_RULES.wrongGap) {
    verdict = 'wrong';
    reason = `Sounded more like ${best.chord.name}.`;
  } else {
    verdict = 'unsure';
    reason = `Too close to call between ${expected.name} and ${best.chord.name}. Strum again.`;
  }
  return { verdict, expected, best, expectedScore: exp, gap, heard: a.heard, quietStrings, closeCall, reason };
}
