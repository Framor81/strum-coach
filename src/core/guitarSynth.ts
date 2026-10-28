// An acoustic-guitar voice for the Listen page (physical modelling, no samples).
//
// What makes it sound like a guitar rather than a plain Karplus–Strong "pluck":
//  - In tune: a fractional-delay allpass sets each string's exact length. Rounding to whole
//    samples (plain KS) leaves strings up to ~6 cents off, which makes chords sound sour.
//  - Two vibration planes per string, a cent apart with different decay: the slow beating and
//    two-stage decay of a real string.
//  - Ring time set per string (low strings ring longer), with treble fading faster.
//  - The attack is shaped like a pick: filtered noise (brighter when struck harder) with a comb
//    for the picking position, so harmonics the pick point cancels really are missing.
//  - A short scrape of pick noise on every string, heard as the "swish" of a strum.
//  - A guitar body: resonances at the air cavity and top-plate modes add warmth and "wood".
//  - A small stereo room, so it isn't dry and in-your-face.

export interface StringStrike {
  freq: number;
  sampleRate: number;
  /** Length of the output; the note is cut (by the caller) where the string is damped. */
  samples: number;
  /** 0–1: how hard the pick hits. Louder is also brighter. */
  velocity: number;
  /** Where the pick hits, as a fraction of the string from the bridge (≈ 0.1–0.2). */
  pickPosition: number;
  /** Seconds for the fundamental to fall by 60 dB. */
  t60: number;
  rand: () => number;
  /** Scales how bright the pick attack is (1 = default). */
  brightness?: number;
  /**
   * Electric guitars: where the magnetic pickup sits, as a fraction of the string from the bridge.
   * The pickup can't hear harmonics with a node there, which is most of an electric's character
   * (≈ 0.25 for a mellow neck pickup).
   */
  pickup?: number;
}

/** One plucked string: two slightly detuned polarisations of an in-tune digital waveguide. */
export function strikeString(s: StringStrike): Float32Array<ArrayBuffer> {
  const out = new Float32Array(s.samples);
  const period = s.sampleRate / s.freq;
  // Excitation: noise, low-passed by how hard it's hit, with the pick-position comb.
  const exc = new Float32Array(Math.max(4, Math.round(period)));
  const cutoff = (1200 + 5200 * s.velocity * s.velocity) * (s.brightness ?? 1);
  const a = Math.exp((-2 * Math.PI * cutoff) / s.sampleRate);
  let lp = 0;
  for (let i = 0; i < exc.length; i++) exc[i] = lp = (1 - a) * s.rand() + a * lp;
  const comb = Math.max(1, Math.round(s.pickPosition * exc.length));
  for (let i = exc.length - 1; i >= comb; i--) exc[i] -= exc[i - comb];
  let mean = 0;
  for (const v of exc) mean += v / exc.length;
  let peak = 1e-9;
  for (let i = 0; i < exc.length; i++) peak = Math.max(peak, Math.abs((exc[i] -= mean)));
  for (let i = 0; i < exc.length; i++) exc[i] *= s.velocity / peak;

  addPolarisation(out, exc, s, 0, 1, 0.68);
  addPolarisation(out, exc, s, 1.1, 0.78, 0.32);
  if (s.pickup) {
    const d = Math.max(1, Math.round(s.pickup * period));
    for (let i = out.length - 1; i >= d; i--) out[i] = 0.5 * (out[i] + out[i - d]);
  }
  return out;
}

/** A waveguide loop: delay + allpass (fractional length) + one-zero loss filter. */
function addPolarisation(out: Float32Array, exc: Float32Array, s: StringStrike, cents: number, t60Scale: number, gain: number) {
  const f = s.freq * Math.pow(2, cents / 1200);
  // Treble strings lose highs faster: a stronger loss filter (more of the previous sample).
  const smooth = 0.32 + 0.14 * Math.min(1, f / 330);
  const total = s.sampleRate / f - smooth; // the loss filter delays by `smooth` samples
  const n = Math.floor(total - 0.5);
  const frac = total - n; // in [0.5, 1.5): where the allpass is accurate and stable
  const c = (1 - frac) / (1 + frac);
  const g = Math.pow(10, -3 / (s.t60 * t60Scale * f));
  const line = new Float32Array(n);
  for (let i = 0; i < n; i++) line[i] = exc[Math.floor((i * exc.length) / n)];
  let idx = 0, prevIn = 0, apX = 0, apY = 0;
  for (let i = 0; i < out.length; i++) {
    const v = line[idx];
    out[i] += v * gain;
    const lossy = g * ((1 - smooth) * v + smooth * prevIn);
    prevIn = v;
    const y = c * lossy + apX - c * apY;
    apX = lossy;
    apY = y;
    line[idx] = y;
    idx = idx + 1 === n ? 0 : idx + 1;
  }
}

/** The scrape of a pick crossing a string: a few ms of bright noise. */
export function pickScrape(sampleRate: number, velocity: number, rand: () => number): Float32Array<ArrayBuffer> {
  const n = Math.round(0.004 * sampleRate);
  const out = new Float32Array(n);
  let prev = 0;
  for (let i = 0; i < n; i++) {
    const w = rand();
    out[i] = (w - prev) * 0.5 * velocity * Math.exp((-5 * i) / n); // first difference: high-passed
    prev = w;
  }
  return out;
}

// Body modes of a typical steel-string acoustic (Hz, decay in seconds, level).
const BODY_MODES: [number, number, number][] = [
  [102, 0.13, 0.55], // air cavity (Helmholtz)
  [196, 0.09, 0.45], // top plate
  [238, 0.07, 0.25],
  [392, 0.05, 0.22],
  [560, 0.04, 0.16],
  [920, 0.025, 0.1],
];

/**
 * Adds the guitar body's resonances. `loop` treats the buffer as a seamless loop (the tail of the
 * end continues into the start).
 */
export function applyBody(x: Float32Array, sampleRate: number, loop = true): void {
  const wet = new Float32Array(x.length);
  for (const [f, decay, level] of BODY_MODES) {
    const r = Math.exp(-1 / (decay * sampleRate));
    const a1 = 2 * r * Math.cos((2 * Math.PI * f) / sampleRate);
    const a2 = -r * r;
    const norm = (1 - r) * level;
    let y1 = 0, y2 = 0;
    for (let pass = loop ? 0 : 1; pass < 2; pass++)
      for (let i = 0; i < x.length; i++) {
        const y = norm * x[i] + a1 * y1 + a2 * y2;
        y2 = y1;
        y1 = y;
        if (pass === 1) wet[i] += y;
      }
  }
  for (let i = 0; i < x.length; i++) x[i] += wet[i];
}

/**
 * A small room (Freeverb-style: parallel damped combs, then allpasses), returned as wet-only
 * left/right. Seamless for loops: it runs twice around the buffer and keeps the second pass.
 */
export function roomReverb(x: Float32Array, sampleRate: number): [Float32Array<ArrayBuffer>, Float32Array<ArrayBuffer>] {
  const scale = sampleRate / 44100;
  const combs = [1116, 1188, 1277, 1356, 1422, 1491, 1557, 1617];
  const allpasses = [556, 441, 341, 225];
  const side = (spread: number) => {
    const out = new Float32Array(x.length);
    for (const len0 of combs) {
      const len = Math.round((len0 + spread) * scale);
      const buf = new Float32Array(len);
      let i = 0, store = 0;
      for (let pass = 0; pass < 2; pass++)
        for (let k = 0; k < x.length; k++) {
          const y = buf[i];
          store = y * 0.6 + store * 0.4; // damping: the room absorbs highs
          buf[i] = x[k] * 0.015 + store * 0.8;
          i = i + 1 === len ? 0 : i + 1;
          if (pass === 1) out[k] += y;
        }
    }
    for (const len0 of allpasses) {
      const len = Math.round((len0 + spread) * scale);
      const buf = new Float32Array(len);
      let i = 0;
      for (let k = 0; k < out.length; k++) {
        const b = buf[i];
        buf[i] = out[k] + b * 0.5;
        out[k] = b - out[k];
        i = i + 1 === len ? 0 : i + 1;
      }
    }
    return out;
  };
  return [side(0), side(23)];
}

/** One-pole low-pass in place, `passes` times (each pass is 6 dB/octave). Seamless for loops. */
export function lowpass(x: Float32Array, sampleRate: number, hz: number, passes = 1): void {
  const a = Math.exp((-2 * Math.PI * hz) / sampleRate);
  for (let p = 0; p < passes; p++) {
    let y = 0;
    for (let k = 0; k < x.length; k++) y = (1 - a) * x[k] + a * y; // settle on the loop's tail first
    for (let k = 0; k < x.length; k++) x[k] = y = (1 - a) * x[k] + a * y;
  }
}

/**
 * A clean electric amp: a little warm saturation (soft clipping), the low end tightened, and the
 * speaker cabinet's roll-off above `cabHz`.
 */
export function cleanAmp(x: Float32Array, sampleRate: number, cabHz: number): void {
  let peak = 1e-9;
  for (const v of x) peak = Math.max(peak, Math.abs(v));
  const drive = 1.6;
  const norm = Math.tanh(drive);
  for (let k = 0; k < x.length; k++) x[k] = Math.tanh((drive * x[k]) / peak) / norm;
  // High-pass around 90 Hz (dry minus its own low-pass), then the cabinet.
  const low = Float32Array.from(x);
  lowpass(low, sampleRate, 90);
  for (let k = 0; k < x.length; k++) x[k] -= low[k];
  lowpass(x, sampleRate, cabHz, 2);
}

/**
 * Chorus: the signal mixed with a copy whose delay drifts slowly (a gentle pitch "wave"), as left
 * and right voices a quarter-cycle apart. Seamless for loops.
 */
export function chorus(x: Float32Array, sampleRate: number, rateHz = 0.7, depthMs = 2.6): [Float32Array<ArrayBuffer>, Float32Array<ArrayBuffer>] {
  const n = x.length;
  // Whole cycles per loop, so the wobble lines up when the loop repeats.
  const cycles = Math.max(1, Math.round((rateHz * n) / sampleRate));
  const base = 0.009 * sampleRate, depth = (depthMs / 1000) * sampleRate;
  const voice = (phase: number) => {
    const out = new Float32Array(n);
    for (let k = 0; k < n; k++) {
      const d = base + depth * 0.5 * (1 + Math.sin((2 * Math.PI * cycles * k) / n + phase));
      const pos = k - d, i = Math.floor(pos), f = pos - i;
      const a = x[((i % n) + n) % n], b = x[(((i + 1) % n) + n) % n];
      out[k] = a + (b - a) * f;
    }
    return out;
  };
  return [voice(0), voice(Math.PI / 2)];
}
