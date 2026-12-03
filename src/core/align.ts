/**
 * Align two recordings of the same microphone signal (our raw PCM capture and the audio track
 * of the camera recording) by cross-correlating 1 kHz amplitude envelopes.
 * Returns the time in `ref` at which `other` starts, plus the normalized correlation (0–1).
 */
export function alignRecordings(
  ref: Float32Array,
  refRate: number,
  other: Float32Array,
  otherRate: number,
  opts: { approx: number; search: number },
): { offset: number; score: number } {
  const envRate = 1000;
  const a = envelope(ref, refRate, envRate);
  const b = envelope(other, otherRate, envRate);
  const center = Math.round(opts.approx * envRate);
  const span = Math.round(opts.search * envRate);
  let best = { lag: center, score: -Infinity };
  for (let lag = center - span; lag <= center + span; lag++) {
    // other[i] ↔ ref[i + lag]
    let sab = 0;
    let saa = 0;
    let sbb = 0;
    const i0 = Math.max(0, -lag);
    const i1 = Math.min(b.length, a.length - lag);
    if (i1 - i0 < envRate) continue; // need ≥1 s overlap
    for (let i = i0; i < i1; i++) {
      const x = a[i + lag];
      const y = b[i];
      sab += x * y;
      saa += x * x;
      sbb += y * y;
    }
    const s = saa > 0 && sbb > 0 ? sab / Math.sqrt(saa * sbb) : 0;
    if (s > best.score) best = { lag, score: s };
  }
  return { offset: best.lag / envRate, score: Math.max(0, best.score) };
}

/** Mean-removed, rectified, 1 ms-binned envelope of the signal's first difference (emphasises attacks). */
function envelope(x: Float32Array, rate: number, envRate: number): Float32Array {
  const step = rate / envRate;
  const n = Math.floor(x.length / step);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const s = Math.floor(i * step);
    const e = Math.min(x.length, Math.floor((i + 1) * step));
    let acc = 0;
    for (let k = Math.max(1, s); k < e; k++) acc += Math.abs(x[k] - x[k - 1]);
    out[i] = acc;
  }
  let mean = 0;
  for (let i = 0; i < n; i++) mean += out[i];
  mean /= n || 1;
  for (let i = 0; i < n; i++) out[i] -= mean;
  return out;
}
