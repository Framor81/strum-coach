// Synthetic guitar audio for controlled tests (unit tests + the ?harness dev mode).
// Never used to produce feedback for real practice takes.

/** Deterministic PRNG so tests are reproducible. */
export function rng(seed: number): () => number {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return ((s >>> 0) / 4294967296) * 2 - 1;
  };
}

/** Karplus–Strong plucked string. */
export function pluck(freq: number, sampleRate: number, seconds: number, rand: () => number, decay = 0.996): Float32Array<ArrayBuffer> {
  const n = Math.round(seconds * sampleRate);
  const out = new Float32Array(n);
  const period = Math.max(2, Math.round(sampleRate / freq));
  const buf = new Float32Array(period);
  for (let i = 0; i < period; i++) buf[i] = rand();
  let idx = 0;
  for (let i = 0; i < n; i++) {
    const next = (idx + 1) % period;
    const v = buf[idx];
    out[i] = v;
    buf[idx] = decay * 0.5 * (v + buf[next]);
    idx = next;
  }
  return out;
}

const OPEN_E_MAJOR = [82.41, 123.47, 164.81, 207.65, 246.94, 329.63];

/**
 * A strum: six plucked strings offset by `spreadMs` each (low→high for down, high→low for up)
 * plus a short pick-noise burst. The attack (first string) is at sample 0.
 */
/** `decay` closer to 1 = longer sustain (0.996 short, 0.9993 rings for several seconds). */
export function synthStrum(
  sampleRate: number,
  opts: { direction?: 'down' | 'up'; spreadMs?: number; seconds?: number; seed?: number; decay?: number; burst?: number; lowpassHz?: number } = {},
): Float32Array<ArrayBuffer> {
  const seconds = opts.seconds ?? 1.2;
  const spread = (opts.spreadMs ?? 4) / 1000;
  const rand = rng(opts.seed ?? 7);
  const out = new Float32Array(Math.round(seconds * sampleRate));
  const strings = opts.direction === 'up' ? [...OPEN_E_MAJOR].reverse().slice(0, 4) : OPEN_E_MAJOR;
  strings.forEach((f, i) => {
    const s = pluck(f, sampleRate, seconds, rand, opts.decay);
    const off = Math.round(i * spread * sampleRate);
    for (let k = 0; k + off < out.length; k++) out[k + off] += s[k] * 0.22;
  });
  const burst = Math.round(0.004 * sampleRate);
  const burstLevel = opts.burst ?? 0.15;
  for (let k = 0; k < burst; k++) out[k] += rand() * burstLevel * (1 - k / burst);
  if (opts.lowpassHz) {
    // One-pole low-pass, twice: a darker, rounder tone (fingers or a soft pick, a dull mic).
    const a = Math.exp((-2 * Math.PI * opts.lowpassHz) / sampleRate);
    for (let pass = 0; pass < 2; pass++) {
      let y = 0;
      for (let k = 0; k < out.length; k++) out[k] = y = (1 - a) * out[k] + a * y;
    }
  }
  // Normalise peak to 0.5
  let peak = 0;
  for (let k = 0; k < out.length; k++) peak = Math.max(peak, Math.abs(out[k]));
  const g = 0.5 / (peak || 1);
  for (let k = 0; k < out.length; k++) out[k] *= g;
  return out;
}

/**
 * Metronome click: a sine with a Gaussian envelope (σ = 4 ms). A Gaussian envelope keeps the
 * click's spectrum within about ±100 Hz of its pitch, so the onset detector can ignore it.
 * The envelope peaks CLICK_PEAK_S after the buffer starts; the metronome starts each buffer
 * that much early so the peak lands on the beat. The same buffer is used in the app and in tests.
 */
export const CLICK_PEAK_S = 0.02; // 5σ: truncating the Gaussian any shorter would leak
export function synthClick(sampleRate: number, freq: number, level: number): Float32Array<ArrayBuffer> {
  const n = Math.round(2 * CLICK_PEAK_S * sampleRate);
  const out = new Float32Array(n);
  const sigma = 0.004;
  for (let i = 0; i < n; i++) {
    const t = i / sampleRate;
    const env = Math.exp(-0.5 * ((t - CLICK_PEAK_S) / sigma) ** 2);
    out[i] = Math.sin(2 * Math.PI * freq * t) * env * level;
  }
  return out;
}

export interface RenderEvent {
  time: number;
  level?: number; // linear gain, default 1
  direction?: 'down' | 'up';
}

export function renderTake(opts: {
  sampleRate: number;
  seconds: number;
  strums: RenderEvent[];
  noiseLevel?: number; // white-noise RMS (linear)
  clicks?: { time: number; freq: number; level: number }[];
  seed?: number;
  /** String sustain (see synthStrum). */
  decay?: number;
  /**
   * 'real': a harder, more realistic strum: almost no pick snap, darker tone, a slow 25 ms (down) /
   * 15 ms (up) sweep across the strings and long sustain. The default 'easy' strums are bright and tight.
   */
  style?: 'easy' | 'real';
}): Float32Array<ArrayBuffer> {
  const sr = opts.sampleRate;
  const out = new Float32Array(Math.round(opts.seconds * sr));
  const real = opts.style === 'real';
  const decay = opts.decay ?? (real ? 0.999 : undefined);
  const ring = decay ? 4 : 1.2;
  const shape = real ? { burst: 0.01, lowpassHz: 2500 } : {};
  const down = synthStrum(sr, { direction: 'down', seed: 11, decay, seconds: ring, ...shape, spreadMs: real ? 25 / 5 : undefined });
  const up = synthStrum(sr, { direction: 'up', seed: 23, decay, seconds: ring, ...shape, spreadMs: real ? 15 / 3 : undefined });
  const add = (src: Float32Array, at: number, g: number) => {
    const off = Math.round(at * sr);
    for (let k = 0; k < src.length; k++) {
      const i = off + k;
      if (i >= 0 && i < out.length) out[i] += src[k] * g;
    }
  };
  for (const e of opts.strums) add(e.direction === 'up' ? up : down, e.time, e.level ?? 1);
  for (const c of opts.clicks ?? []) add(synthClick(sr, c.freq, c.level), c.time - CLICK_PEAK_S, 1);
  if (opts.noiseLevel) {
    const rand = rng(opts.seed ?? 99);
    const g = opts.noiseLevel * Math.sqrt(3); // uniform[-1,1] has RMS 1/√3
    for (let i = 0; i < out.length; i++) out[i] += rand() * g;
  }
  return out;
}

/**
 * A strummed chord from MIDI notes (low → high), for testing chord recognition.
 * `detuneCents` shifts the whole guitar (out-of-tune instrument); `jitterCents` detunes strings
 * individually; `levels` sets each string's loudness (0 = string not heard).
 */
export function synthChord(
  sampleRate: number,
  midi: number[],
  opts: { seconds?: number; spreadMs?: number; seed?: number; detuneCents?: number; jitterCents?: number; levels?: number[]; direction?: 'down' | 'up'; decay?: number } = {},
): Float32Array<ArrayBuffer> {
  const seconds = opts.seconds ?? 1.5;
  const spread = (opts.spreadMs ?? 6) / 1000;
  const rand = rng(opts.seed ?? 5);
  const out = new Float32Array(Math.round(seconds * sampleRate));
  const order = opts.direction === 'up' ? [...midi.keys()].reverse() : [...midi.keys()];
  order.forEach((idx, k) => {
    const level = opts.levels?.[idx] ?? 0.8 + 0.2 * Math.abs(rand());
    if (level <= 0) return;
    const cents = (opts.detuneCents ?? 0) + (opts.jitterCents ?? 0) * rand();
    const f = 440 * Math.pow(2, (midi[idx] - 69 + cents / 100) / 12);
    // Karplus–Strong's averaging filter adds half a sample of delay; compensate so pitch is accurate.
    const s = pluck(f * (1 + 0.5 / (sampleRate / f)), sampleRate, seconds, rand, opts.decay);
    const off = Math.round(k * spread * sampleRate);
    for (let i = 0; i + off < out.length; i++) out[i + off] += s[i] * 0.2 * level;
  });
  let peak = 0;
  for (let i = 0; i < out.length; i++) peak = Math.max(peak, Math.abs(out[i]));
  const g = 0.5 / (peak || 1);
  for (let i = 0; i < out.length; i++) out[i] *= g;
  return out;
}
