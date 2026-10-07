// Measured round-trip latency from metronome clicks that reach the mic.
//
// The count-in clicks are scheduled at known times and the player isn't playing yet, so when the
// speakers are audible to the mic, each click shows up in the recording after exactly the
// round-trip delay (speaker output + mic input). We find each click by demodulating the recording
// at the click's pitch (a narrow-band envelope) and taking its peak. With headphones nothing leaks,
// and the app falls back to the estimated latency.

export interface ClickEvent {
  /** Scheduled time of the click's envelope peak (take timeline). */
  time: number;
  freq: number;
}

export interface ClickDelay {
  /** Median measured delay from scheduled click to recorded click (s). */
  delay: number;
  /** Clicks clearly found. */
  found: number;
  /** Spread of the per-click delays (median absolute deviation, ms). */
  madMs: number;
  /** Typical click peak relative to the band's background (ratio). */
  prominence: number;
}

const SEARCH_BEFORE = 0.03;
const SEARCH_AFTER = 0.45;
const SMOOTH_S = 0.004;
const MIN_PROMINENCE = 8;

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[s.length >> 1] : NaN;
}

/** Narrow-band envelope of `x` around `freq` (I/Q demodulation + 4 ms moving average). */
function envelope(x: Float32Array, from: number, to: number, freq: number, sr: number): Float32Array {
  const n = to - from;
  const w = Math.max(1, Math.round(SMOOTH_S * sr));
  const I = new Float64Array(n);
  const Q = new Float64Array(n);
  const k = (2 * Math.PI * freq) / sr;
  for (let i = 0; i < n; i++) {
    const v = x[from + i] ?? 0;
    I[i] = v * Math.cos(k * (from + i));
    Q[i] = v * Math.sin(k * (from + i));
  }
  const out = new Float32Array(n);
  let si = 0;
  let sq = 0;
  for (let i = 0; i < n; i++) {
    si += I[i];
    sq += Q[i];
    if (i >= w) {
      si -= I[i - w];
      sq -= Q[i - w];
    }
    out[i] = Math.hypot(si, sq);
  }
  return out;
}

/**
 * Measure the click round trip. Returns null unless at least 3 clicks are clearly audible and agree
 * within 3 ms (median absolute deviation), so an unreliable measurement is never used.
 */
export function measureClickDelay(samples: Float32Array, sampleRate: number, sampleStart: number, clicks: ClickEvent[]): ClickDelay | null {
  const delays: number[] = [];
  const proms: number[] = [];
  const half = Math.round((SMOOTH_S * sampleRate) / 2); // moving average lags by half its length
  for (const c of clicks) {
    const from = Math.max(0, Math.round((c.time - SEARCH_BEFORE - sampleStart) * sampleRate));
    const to = Math.min(samples.length, Math.round((c.time + SEARCH_AFTER - sampleStart) * sampleRate));
    if (to - from < 0.1 * sampleRate) continue;
    const env = envelope(samples, from, to, c.freq, sampleRate);
    let peak = 0;
    let at = 0;
    for (let i = 0; i < env.length; i++) if (env[i] > peak) (peak = env[i]), (at = i);
    const bg = median(Array.from(env));
    const prominence = peak / (bg + 1e-12);
    if (prominence < MIN_PROMINENCE) continue;
    const t = sampleStart + (from + at - half) / sampleRate;
    delays.push(t - c.time);
    proms.push(prominence);
  }
  if (delays.length < 3) return null;
  const d = median(delays);
  const madMs = median(delays.map((x) => Math.abs(x - d))) * 1000;
  if (madMs > 3) return null;
  return { delay: d, found: delays.length, madMs, prominence: median(proms) };
}
