import type { ChordShape } from '../core/chords';
import { renderStrumKit, type GuitarTone, type KitHit } from '../core/strumRender';
import type { AudioEngine } from './audio';

/**
 * The Listen guitar, played live along with the practice metronome: each stroke is scheduled at
 * the same AudioContext time as the metronome's slot. A new downstroke (or slap) damps whatever is
 * still ringing; an upstroke only catches the top strings, so the rest keeps ringing, quieter.
 */
export class PracticeGuitar {
  private kits = new Map<string, Promise<Record<KitHit, AudioBuffer>>>();
  private ringing: GainNode | null = null;
  private out: GainNode | null = null;

  constructor(private engine: AudioEngine) {}

  private kit(chord: ChordShape, tone: GuitarTone): Promise<Record<KitHit, AudioBuffer>> {
    const key = `${chord.id}|${tone.kind}|${tone.brightness}`;
    let k = this.kits.get(key);
    if (!k) {
      k = Promise.resolve().then(() => {
        const ctx = this.engine.ctx;
        if (!ctx) throw new Error('Audio has not started yet.');
        const raw = renderStrumKit({ sampleRate: ctx.sampleRate, chord, tone });
        const bufs = {} as Record<KitHit, AudioBuffer>;
        for (const [hit, data] of Object.entries(raw) as [KitHit, Float32Array<ArrayBuffer>][]) {
          const b = new AudioBuffer({ length: data.length, sampleRate: ctx.sampleRate, numberOfChannels: 1 });
          b.copyToChannel(data, 0);
          bufs[hit] = b;
        }
        return bufs;
      });
      // A failed render (e.g. before audio started) mustn't stick: try again next time.
      k.catch(() => this.kits.delete(key));
      this.kits.set(key, k);
    }
    return k;
  }

  /** Render the strums for these chords now, so the first bars don't wait for it. */
  prepare(chords: ChordShape[], tone: GuitarTone): Promise<unknown> {
    if (!this.engine.ready) return Promise.resolve();
    return Promise.all(chords.map((c) => this.kit(c, tone))).catch(() => undefined);
  }

  /** Schedule one stroke at AudioContext time `time` (skipped if its strums aren't rendered in time). */
  async strum(time: number, chord: ChordShape, hit: KitHit, tone: GuitarTone, volume: number): Promise<void> {
    const kit = await this.kit(chord, tone).catch(() => null);
    if (!kit) return;
    const ctx = this.engine.ctx;
    if (time < ctx.currentTime) return; // rendering took too long for this one; skip rather than play late
    this.out ??= (() => {
      const g = new GainNode(ctx, { gain: 1 });
      g.connect(ctx.destination);
      return g;
    })();
    this.out.gain.setValueAtTime(volume, time);
    const gain = new GainNode(ctx, { gain: 1 });
    gain.connect(this.out);
    const src = new AudioBufferSourceNode(ctx, { buffer: kit[hit] });
    src.connect(gain);
    src.start(time);
    src.onended = () => gain.disconnect();
    // Damp what's ringing: fully on a down or slap, partly on an up (it only hits the top strings).
    this.ringing?.gain.setTargetAtTime(hit === 'U' || hit === '>U' ? 0.35 : 0, time, 0.012);
    this.ringing = gain;
  }

  /** Let the last strum die away quickly (pause, stop, or "your turn"). */
  silence(): void {
    if (!this.engine.ready) return;
    this.ringing?.gain.setTargetAtTime(0, this.engine.ctx.currentTime, 0.05);
    this.ringing = null;
  }
}
