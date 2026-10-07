import type { ChordShape } from '../core/chords';
import { analyzeChord, judgeChord, type ChordJudgement } from '../core/chordModel';
import { detectOnsets, measureNoiseProfile, rmsDb } from '../core/onsets';
import type { AudioEngine } from './audio';

export type ListenState = 'off' | 'listening' | 'heard' | 'done';

/** Analysis window after the attack: skip the pick noise, keep the ringing chord. */
const SEG_START = 0.08;
const SEG_END = 0.75;
const RING_SECONDS = 4;
/**
 * A strum must be this far above the true background noise (measured in quiet moments, never from
 * the ringing guitar), and must stand out from what was already sounding: a level jump of at
 * least MIN_JUMP_DB, or a strong spectral attack (re-strums over ringing strings rise only a little).
 */
const ABOVE_NOISE_DB = 10;
const MIN_JUMP_DB = 2;
const STRONG_ATTACK = 2;
/** Quiet stretches longer than this refresh the noise estimate. */
const NOISE_WIN_S = 0.5;

/**
 * Listens to the mic continuously. After `arm(chord)`, waits for the next strum (an attack well
 * above the background), lets it ring for ~0.75 s, then asks the chord model whether it was `chord`.
 * Untimed: it waits as long as it takes.
 */
export class ChordListener {
  state: ListenState = 'off';
  private ring: Float32Array = new Float32Array(1);
  private sr = 48000;
  private total = 0; // frames received so far
  private lastCheck = 0;
  private armedAt: number | null = null;
  private pending: number | null = null;
  private expected: ChordShape | null = null;
  /** True background (dBFS) and its per-band spectrum, from the quietest stretches heard so far. */
  private noiseDb = 0;
  private noiseProfile: Float32Array | undefined;
  private noiseAt = -Infinity;

  constructor(
    private engine: AudioEngine,
    private onResult: (j: ChordJudgement) => void,
    private onState: (s: ListenState) => void,
  ) {}

  start(): void {
    this.sr = this.engine.ctx.sampleRate;
    this.ring = new Float32Array(Math.round(RING_SECONDS * this.sr));
    this.total = 0;
    this.lastCheck = 0;
    this.noiseDb = 0;
    this.noiseProfile = undefined;
    this.noiseAt = -Infinity;
    this.engine.startStream((d) => this.push(d));
  }

  stop(): void {
    this.engine.stopStream();
    this.armedAt = null;
    this.pending = null;
    this.setState('off');
  }

  /** Wait for the next strum and judge it against `chord`. Strums already ringing are ignored. */
  arm(chord: ChordShape): void {
    this.expected = chord;
    this.armedAt = this.total + Math.round(0.15 * this.sr);
    this.pending = null;
    this.setState('listening');
  }

  private setState(s: ListenState) {
    if (this.state !== s) {
      this.state = s;
      this.onState(s);
    }
  }

  private push(d: Float32Array) {
    const n = this.ring.length;
    for (let i = 0; i < d.length; i++) this.ring[(this.total + i) % n] = d[i];
    this.total += d.length;
    if (this.total - this.lastCheck >= 0.1 * this.sr) {
      this.lastCheck = this.total;
      this.check();
    }
  }

  /** Copy absolute frames [from, to) out of the ring buffer. */
  private slice(from: number, to: number): Float32Array {
    const n = this.ring.length;
    const out = new Float32Array(Math.max(0, to - from));
    for (let f = from; f < to; f++) out[f - from] = f >= 0 && f > this.total - n ? this.ring[f % n] : 0;
    return out;
  }

  /**
   * Track the room's background from quiet stretches only. A ringing guitar is never treated as
   * background. Otherwise a re-strum over still-ringing strings would have to be much louder than
   * the ringing to count.
   */
  private updateNoise() {
    const sr = this.sr;
    const n = Math.round(NOISE_WIN_S * sr);
    if (this.total < n) return;
    const win = this.slice(this.total - n, this.total);
    const db = rmsDb(win, 0, win.length);
    // Accept as background if it's the quietest so far, or close to it; let the estimate drift up
    // slowly (room got noisier) if no quiet stretch has been seen for a while.
    const stale = this.total - this.noiseAt > 20 * sr;
    if (!this.noiseProfile || db <= this.noiseDb + 3 || (stale && db <= this.noiseDb + 10)) {
      this.noiseDb = !this.noiseProfile || stale ? db : Math.min(db, this.noiseDb);
      this.noiseProfile = measureNoiseProfile(win, { sampleRate: sr });
      this.noiseAt = this.total;
    }
  }

  private check() {
    this.updateNoise();
    if (!this.expected || this.armedAt === null) return;
    const sr = this.sr;
    if (this.pending === null) {
      const from = Math.max(this.armedAt - Math.round(0.2 * sr), this.total - Math.round(1.2 * sr), 0);
      const win = this.slice(from, this.total);
      if (win.length < 0.3 * sr) return;
      const { onsets } = detectOnsets(win, { sampleRate: sr, minIoi: 0.1, noiseProfile: this.noiseProfile });
      const hit = onsets.find(
        (o) =>
          from + o.time * sr >= this.armedAt! &&
          o.levelDb > this.noiseDb + ABOVE_NOISE_DB &&
          (o.riseDb >= MIN_JUMP_DB || o.strength >= STRONG_ATTACK),
      );
      if (hit) {
        this.pending = from + Math.round(hit.time * sr);
        this.setState('heard');
      }
      return;
    }
    if (this.total < this.pending + SEG_END * sr) return;
    const seg = this.slice(this.pending + Math.round(SEG_START * sr), this.pending + Math.round(SEG_END * sr));
    const judgement = judgeChord(analyzeChord(seg, sr), this.expected);
    this.armedAt = null;
    this.pending = null;
    this.setState('done');
    this.onResult(judgement);
  }
}
