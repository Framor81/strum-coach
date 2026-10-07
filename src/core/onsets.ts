import { FFT } from './fft';

/**
 * Metronome click tones, selectable by pitch. Clicks are sines with Gaussian envelopes
 * (see synthClick), so their energy stays in narrow bands that the onset detector skips.
 * Clicks that leak from speakers into the mic are therefore not mistaken for strums.
 */
export type ClickPitch = 'low' | 'medium' | 'high';
export const CLICK_PITCHES: Record<ClickPitch, { bar: number; beat: number; label: string }> = {
  low: { bar: 880, beat: 659, label: 'Low' },
  medium: { bar: 1319, beat: 988, label: 'Medium' },
  high: { bar: 2093, beat: 1568, label: 'High' },
};

/** Frequencies the detector ignores for a click pitch: both tones and their 2nd harmonics (speaker distortion). */
export function clickExcludeHz(pitch: ClickPitch): number[] {
  const c = CLICK_PITCHES[pitch];
  return [c.bar, c.beat, 2 * c.bar, 2 * c.beat];
}

export interface OnsetOptions {
  sampleRate: number;
  /** Frequencies (Hz) whose neighbourhood is ignored (metronome click tones). */
  excludeHz?: number[];
  excludeWidthHz?: number;
  /** Per-band noise floor in dB (from calibration). Estimated from the take if absent. */
  noiseProfile?: Float32Array;
  /** Minimum time between two separate attacks (s). Closer peaks are merged as one strum. */
  minIoi?: number;
  /** Required spectral-flux height above the local median, in mean dB rise per band. */
  threshold?: number;
  /**
   * Time-gated click suppression: around each of `gateTimes` (seconds from buffer start, ±gateHalfS),
   * bands within `gateWidthHz` of any `gateHz` are held at their previous value so a click can't
   * register as an attack, while the rest of the spectrum (and the same bands between clicks) stays
   * fully available to hear the guitar.
   */
  gateHz?: number[];
  gateTimes?: number[];
  gateWidthHz?: number;
  gateHalfS?: number;
  /** Band changes this far below the loudest band are ignored (dB). */
  dynamicRangeDb?: number;
}

export interface Onset {
  /** Seconds from the start of the analysed buffer. */
  time: number;
  /** Peak spectral flux (mean dB rise per band). */
  strength: number;
  /** RMS level of the 40 ms after the attack (dBFS). */
  levelDb: number;
  /** Level jump compared with the 40 ms before the attack (dB). */
  riseDb: number;
}

export interface OnsetAnalysis {
  onsets: Onset[];
  flux: Float32Array;
  /** Per frame: share of bands rising ≥ 1.5 dB (how broadband the rise is). */
  breadth: Float32Array;
  hopSeconds: number;
  /** Time (s) of flux frame 0. */
  fluxOffset: number;
  noiseProfile: Float32Array;
}

const FLOOR_MARGIN_DB = 6;
const EXCLUDE_WIDTH_HZ = 350;
const DYNAMIC_RANGE_DB = 35;
/** Tuned on synthetic strums: sustain/beating peaks stay below ~0.5; soft upstrokes reach ≥0.6. */
const DEFAULT_THRESHOLD = 0.6;
const LAG = 2;
const F_LO = 80;
const F_HI = 8000;

function frameParams(sampleRate: number) {
  const frameSize = sampleRate > 50000 ? 1024 : 512;
  const hop = frameSize / 4;
  return { frameSize, hop };
}

/** Bins used for flux, and the excluded click bins (still used as the loudness reference). */
function selectBins(sampleRate: number, frameSize: number, excludeHz: number[], width: number): { bins: number[]; masked: number[] } {
  const binHz = sampleRate / frameSize;
  const bins: number[] = [];
  const masked: number[] = [];
  for (let k = 1; k < frameSize / 2; k++) {
    const f = k * binHz;
    if (f < F_LO || f > F_HI) continue;
    if (excludeHz.some((x) => Math.abs(f - x) <= width)) masked.push(k);
    else bins.push(k);
  }
  return { bins, masked };
}

/**
 * Group included bins into bands of ~BAND_HZ. Band levels average over beating notches in
 * individual bins (a decaying string's notch recovering is not an attack).
 */
const BAND_HZ = 300;
function groupBands(bins: number[], binHz: number): number[][] {
  const bands: number[][] = [];
  let cur: number[] = [];
  for (const k of bins) {
    if (cur.length && (k !== cur[cur.length - 1] + 1 || (k - cur[0] + 1) * binHz > BAND_HZ)) {
      bands.push(cur);
      cur = [];
    }
    cur.push(k);
  }
  if (cur.length) bands.push(cur);
  return bands;
}

/** Log-power band spectrogram (dB). Returns [frames × bands]. */
function logSpectrogram(samples: Float32Array, sampleRate: number, { bins, masked }: { bins: number[]; masked: number[] }) {
  const { frameSize, hop } = frameParams(sampleRate);
  const frames = samples.length >= frameSize ? Math.floor((samples.length - frameSize) / hop) + 1 : 0;
  const fft = new FFT(frameSize);
  const win = new Float64Array(frameSize);
  let winSum = 0;
  for (let i = 0; i < frameSize; i++) {
    win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / frameSize);
    winSum += win[i];
  }
  const scale = 2 / winSum; // sine of amplitude A → |X| ≈ A
  const bands = groupBands(bins, sampleRate / frameSize);
  const binHz = sampleRate / frameSize;
  const bandHz = bands.map((b) => [b[0] * binHz, b[b.length - 1] * binHz] as [number, number]);
  const K = bands.length;
  const spec = new Float32Array(frames * K);
  const maskBands = groupBands(masked, sampleRate / frameSize);
  const maskMax = new Float32Array(frames).fill(-140);
  const re = new Float64Array(frameSize);
  const im = new Float64Array(frameSize);
  for (let n = 0; n < frames; n++) {
    const off = n * hop;
    for (let i = 0; i < frameSize; i++) {
      re[i] = samples[off + i] * win[i];
      im[i] = 0;
    }
    fft.transform(re, im);
    for (let j = 0; j < K; j++) {
      let p = 0;
      for (const k of bands[j]) p += (re[k] * re[k] + im[k] * im[k]) * scale * scale;
      spec[n * K + j] = 10 * Math.log10(p + 1e-14);
    }
    for (const band of maskBands) {
      let p = 0;
      for (const k of band) p += (re[k] * re[k] + im[k] * im[k]) * scale * scale;
      maskMax[n] = Math.max(maskMax[n], 10 * Math.log10(p + 1e-14));
    }
  }
  return { spec, frames, K, frameSize, hop, maskMax, bandHz };
}

function percentile(values: ArrayLike<number>, p: number): number {
  const arr = Array.from(values).sort((a, b) => a - b);
  if (!arr.length) return 0;
  const idx = Math.min(arr.length - 1, Math.max(0, Math.round(p * (arr.length - 1))));
  return arr[idx];
}

/**
 * Per-band noise floor from the quietest 10% of frames (by overall level), not a per-band
 * percentile: during continuous strumming most frames contain ringing strings, and treating that
 * ringing as "noise" would raise the floor until softer re-strums no longer register.
 */
function estimateNoiseProfile(spec: Float32Array, frames: number, K: number): Float32Array {
  const out = new Float32Array(K);
  if (!frames) return out;
  const energy: { n: number; e: number }[] = [];
  for (let n = 0; n < frames; n++) {
    let e = 0;
    for (let j = 0; j < K; j++) e += spec[n * K + j];
    energy.push({ n, e });
  }
  energy.sort((a, b) => a.e - b.e);
  const quiet = energy.slice(0, Math.max(1, Math.floor(frames * 0.1)));
  const col: number[] = [];
  for (let j = 0; j < K; j++) {
    col.length = 0;
    for (const q of quiet) col.push(spec[q.n * K + j]);
    out[j] = percentile(col, 0.5);
  }
  return out;
}

/** Noise profile from a recording of silence (calibration). Uses the median per band. */
export function measureNoiseProfile(samples: Float32Array, opts: OnsetOptions): Float32Array {
  const sel = selectBins(opts.sampleRate, frameParams(opts.sampleRate).frameSize, opts.excludeHz ?? [], opts.excludeWidthHz ?? EXCLUDE_WIDTH_HZ);
  const { spec, frames, K } = logSpectrogram(samples, opts.sampleRate, sel);
  const out = new Float32Array(K);
  const col: number[] = [];
  for (let j = 0; j < K; j++) {
    col.length = 0;
    for (let n = 0; n < frames; n++) col.push(spec[n * K + j]);
    out[j] = percentile(col, 0.5);
  }
  return out;
}

export function rmsDb(samples: Float32Array, from: number, to: number): number {
  const a = Math.max(0, Math.floor(from));
  const b = Math.min(samples.length, Math.floor(to));
  if (b <= a) return -120;
  let s = 0;
  for (let i = a; i < b; i++) s += samples[i] * samples[i];
  return 10 * Math.log10(s / (b - a) + 1e-12);
}

/**
 * Detect strum attacks with log-spectral flux:
 *  1. STFT (≈10.7 ms Hann frames, 2.7 ms hop) over 80 Hz–8 kHz, skipping metronome click bands.
 *  2. Each band's level is floored at its noise level + 6 dB, so steady background noise can't create flux.
 *  3. Bins are grouped into ~300 Hz bands; flux = mean dB by which each band exceeds its own
 *     maximum over the preceding ~30 ms (so beating between strings isn't read as an attack).
 *  4. Peaks above (local median + threshold) are attacks; peaks closer than `minIoi` merge into one strum.
 */
export function detectOnsets(samples: Float32Array, opts: OnsetOptions): OnsetAnalysis {
  const sr = opts.sampleRate;
  const threshold = opts.threshold ?? DEFAULT_THRESHOLD;
  const minIoi = opts.minIoi ?? 0.08;
  const sel = selectBins(sr, frameParams(sr).frameSize, opts.excludeHz ?? [], opts.excludeWidthHz ?? EXCLUDE_WIDTH_HZ);
  const { spec, frames, K, frameSize, hop, maskMax, bandHz } = logSpectrogram(samples, sr, sel);
  const noise = opts.noiseProfile && opts.noiseProfile.length === K ? opts.noiseProfile : estimateNoiseProfile(spec, frames, K);

  // Floor each band at noise + margin.
  for (let n = 0; n < frames; n++) {
    for (let j = 0; j < K; j++) {
      const fl = noise[j] + FLOOR_MARGIN_DB;
      const i = n * K + j;
      if (spec[i] < fl) spec[i] = fl;
    }
  }

  // Time-gated click suppression (see OnsetOptions.gateHz).
  if (opts.gateHz?.length && opts.gateTimes?.length) {
    const width = opts.gateWidthHz ?? 400;
    const half = opts.gateHalfS ?? 0.035;
    const gated = bandHz.map(([lo, hi], j) => (opts.gateHz!.some((f) => f + width >= lo && f - width <= hi) ? j : -1)).filter((j) => j >= 0);
    const times = [...opts.gateTimes].sort((a, b) => a - b);
    let ti = 0;
    for (let n = 1; n < frames; n++) {
      const t = (n * hop + frameSize / 2) / sr;
      while (ti < times.length && times[ti] < t - half) ti++;
      if (ti < times.length && Math.abs(times[ti] - t) <= half) for (const j of gated) spec[n * K + j] = spec[(n - 1) * K + j];
    }
  }

  // Relative floor: ignore band changes more than `dynamicRangeDb` below the loudest band of
  // either frame. Slow beating in weak, decaying bands is not an attack; a new strum lifts
  // many bands well inside this range. Click bands count as "loudest" too, so their spectral
  // leakage into neighbouring bands is ignored.
  const dr = opts.dynamicRangeDb ?? DYNAMIC_RANGE_DB;
  const frameMax = new Float32Array(frames);
  for (let n = 0; n < frames; n++) {
    let m = maskMax[n];
    for (let j = 0; j < K; j++) m = Math.max(m, spec[n * K + j]);
    frameMax[n] = m;
  }
  // Flux against each band's recent maximum (frames n-LAG-REF..n-LAG, ≈30 ms) rather than a
  // single earlier frame. Partials of different strings beat inside a band at tens of Hz;
  // that ripple returns to (but not above) its recent peak, whereas a new attack exceeds it.
  const hopS = hop / sr;
  const REF = Math.max(2, Math.round(0.03 / hopS));
  const flux = new Float32Array(frames);
  // Breadth: share of bands rising ≥ 1.5 dB above their recent max. A pick/finger attack lifts many
  // bands at once; ringing strings that bloom or beat lift only a few.
  const breadth = new Float32Array(frames);
  for (let n = LAG; n < frames; n++) {
    const lo = Math.max(0, n - LAG - REF);
    let refFrameMax = -Infinity;
    for (let m = lo; m <= n - LAG; m++) refFrameMax = Math.max(refFrameMax, frameMax[m]);
    const rel = Math.max(frameMax[n], refFrameMax) - dr;
    let s = 0;
    for (let j = 0; j < K; j++) {
      let ref = -Infinity;
      for (let m = lo; m <= n - LAG; m++) ref = Math.max(ref, spec[m * K + j]);
      const d = Math.max(spec[n * K + j], rel) - Math.max(ref, rel);
      if (d > 0) s += d;
      if (d >= 1.5) breadth[n]++;
    }
    flux[n] = s / K;
    breadth[n] /= K;
  }

  const hopSeconds = hopS;
  // Frame n spans [n*hop, n*hop+frameSize); flux rises as the attack reaches the frame
  // centre. Empirical bias (synthetic strums, tests/onsets.test.ts) is folded in here.
  const fluxOffset = frameSize / 2 / sr - 0.002;

  // Local median threshold (±60 ms window).
  const w = Math.max(3, Math.round(0.06 / hopSeconds));
  const peaks: { n: number; v: number }[] = [];
  const buf: number[] = [];
  for (let n = LAG + 1; n < frames - 1; n++) {
    const v = flux[n];
    if (v < threshold) continue;
    let isMax = true;
    for (let m = Math.max(0, n - 3); m <= Math.min(frames - 1, n + 3); m++) {
      if (m !== n && (flux[m] > v || (flux[m] === v && m < n))) {
        isMax = false;
        break;
      }
    }
    if (!isMax) continue;
    buf.length = 0;
    for (let m = Math.max(0, n - w); m <= Math.min(frames - 1, n + w); m++) buf.push(flux[m]);
    buf.sort((a, b) => a - b);
    const med = buf[buf.length >> 1];
    if (v >= med + threshold) peaks.push({ n, v });
  }

  // Merge peaks belonging to one strum (string-by-string attacks within minIoi).
  const onsets: Onset[] = [];
  const iois = Math.max(1, Math.round(minIoi / hopSeconds));
  let i = 0;
  while (i < peaks.length) {
    let j = i;
    let max = peaks[i].v;
    while (j + 1 < peaks.length && peaks[j + 1].n - peaks[i].n < iois) {
      j++;
      max = Math.max(max, peaks[j].v);
    }
    let chosen = peaks[i];
    for (let k = i; k <= j; k++) {
      if (peaks[k].v >= 0.5 * max) {
        chosen = peaks[k];
        break;
      }
    }
    const time = chosen.n * hopSeconds + fluxOffset;
    const s0 = time * sr;
    const levelDb = rmsDb(samples, s0, s0 + 0.04 * sr);
    const preDb = rmsDb(samples, s0 - 0.05 * sr, s0 - 0.01 * sr);
    onsets.push({ time, strength: max, levelDb, riseDb: levelDb - preDb });
    i = j + 1;
  }

  return { onsets, flux, breadth, hopSeconds, fluxOffset, noiseProfile: noise };
}

export interface SignalStats {
  peakDb: number;
  clipFraction: number;
  /** 10th-percentile 50 ms RMS: the quietest moments of the recording. */
  quietDb: number;
}

export function signalStats(samples: Float32Array, sampleRate: number): SignalStats {
  let peak = 0;
  let clipped = 0;
  for (let i = 0; i < samples.length; i++) {
    const a = Math.abs(samples[i]);
    if (a > peak) peak = a;
    if (a >= 0.99) clipped++;
  }
  const win = Math.round(0.05 * sampleRate);
  const levels: number[] = [];
  for (let s = 0; s + win <= samples.length; s += win) levels.push(rmsDb(samples, s, s + win));
  return {
    peakDb: 20 * Math.log10(peak + 1e-9),
    clipFraction: samples.length ? clipped / samples.length : 0,
    quietDb: levels.length ? percentile(levels, 0.1) : -120,
  };
}
