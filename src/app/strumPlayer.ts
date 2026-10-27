import type { RenderedStrumming, StrumEvent } from '../core/strumRender';
import type { AudioEngine } from './audio';

/**
 * Plays a rendered strumming loop (guitar + metronome as two looping buffers started together)
 * and reports which grid position is sounding, on the audible clock, for the visuals.
 */
export class StrumPlayer {
  playing = false;
  rendered: RenderedStrumming | null = null;
  private startAt = 0;
  private sources: AudioBufferSourceNode[] = [];
  private guitarGain: GainNode | null = null;
  private clickGain: GainNode | null = null;

  constructor(private engine: AudioEngine) {}

  /** Start `r` looping. `fromFraction` (0–1) resumes part-way through, e.g. after a tempo change. */
  async play(r: RenderedStrumming, vol: { guitar: number; click: number }, fromFraction = 0): Promise<void> {
    await this.engine.init();
    this.stopSources();
    const ctx = this.engine.ctx;
    const buf = (data: Float32Array<ArrayBuffer>) => {
      const b = new AudioBuffer({ length: data.length, sampleRate: r.sampleRate, numberOfChannels: 1 });
      b.copyToChannel(data, 0);
      return b;
    };
    this.guitarGain = new GainNode(ctx, { gain: vol.guitar });
    this.clickGain = new GainNode(ctx, { gain: vol.click });
    this.guitarGain.connect(ctx.destination);
    this.clickGain.connect(ctx.destination);
    const offset = (((fromFraction % 1) + 1) % 1) * r.loopSeconds;
    const when = ctx.currentTime + 0.12;
    for (const [data, gain] of [[r.guitar, this.guitarGain], [r.clicks, this.clickGain]] as const) {
      const src = new AudioBufferSourceNode(ctx, { buffer: buf(data), loop: true });
      src.connect(gain);
      src.start(when, offset);
      this.sources.push(src);
    }
    this.startAt = when - offset;
    this.rendered = r;
    this.playing = true;
  }

  setVolumes(vol: { guitar: number; click: number }): void {
    const t = this.engine.ready ? this.engine.ctx.currentTime : 0;
    this.guitarGain?.gain.setTargetAtTime(vol.guitar, t, 0.02);
    this.clickGain?.gain.setTargetAtTime(vol.click, t, 0.02);
  }

  stop(): void {
    this.stopSources();
    this.playing = false;
  }

  /** How far through the loop (0–1) the audible output is. */
  fraction(now = this.engine.audibleNow()): number {
    if (!this.playing || !this.rendered) return 0;
    const t = now - this.startAt;
    return t < 0 ? 0 : (t % this.rendered.loopSeconds) / this.rendered.loopSeconds;
  }

  /** The grid position sounding at audible time `now`, or null before the first one. */
  current(now = this.engine.audibleNow()): StrumEvent | null {
    const r = this.rendered;
    if (!this.playing || !r || now < this.startAt) return null;
    const t = (now - this.startAt) % r.loopSeconds;
    let lo = 0;
    let hi = r.events.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (r.events[mid].time <= t) lo = mid;
      else hi = mid - 1;
    }
    return r.events[lo];
  }

  private stopSources() {
    for (const s of this.sources) {
      try {
        s.stop();
      } catch {
        /* never started */
      }
      s.disconnect();
    }
    this.sources = [];
    this.guitarGain?.disconnect();
    this.clickGain?.disconnect();
  }
}
