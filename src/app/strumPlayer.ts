import type { RenderedStrumming, StrumEvent } from '../core/strumRender';
import type { AudioEngine } from './audio';

interface Segment {
  r: RenderedStrumming;
  /** AudioContext time the loop's start lines up with (earlier than it began when resumed part-way). */
  startAt: number;
  /** When this segment actually starts sounding. */
  from: number;
  sources: AudioBufferSourceNode[];
  guitar: GainNode;
  room: GainNode;
  click: GainNode;
}

/**
 * Plays a rendered strumming loop (dry guitar, its stereo room, and the metronome: looping buffers
 * started together) and reports which grid position is sounding, on the audible clock, for the
 * visuals. A new rendering can be queued to take over exactly at a loop boundary (no gap), and the
 * guitar can be muted from a given time ("your turn").
 */
export class StrumPlayer {
  playing = false;
  private segments: Segment[] = [];
  private vol = { guitar: 1, click: 1 };

  constructor(private engine: AudioEngine) {}

  /** The rendering heard now (switches over when a queued one starts). */
  get rendered(): RenderedStrumming | null {
    return this.segmentAt()?.r ?? null;
  }

  /** Start `r` looping. `fromFraction` (0–1) resumes part-way through, e.g. after a tempo change. */
  async play(r: RenderedStrumming, vol: { guitar: number; click: number }, fromFraction = 0): Promise<void> {
    await this.engine.init();
    this.stopAll();
    this.vol = { ...vol };
    const when = this.engine.ctx.currentTime + 0.12;
    const offset = (((fromFraction % 1) + 1) % 1) * r.loopSeconds;
    this.segments = [this.startSegment(r, when, offset)];
    this.playing = true;
  }

  /** Switch to `r` at AudioContext time `at` (use nextBoundary() for a seamless change). */
  queue(r: RenderedStrumming, at: number): void {
    const cur = this.segments[this.segments.length - 1];
    if (!cur) return;
    for (const s of cur.sources) s.stop(at);
    this.segments.push(this.startSegment(r, at, 0));
    // Keep only what can still be heard.
    const now = this.engine.ctx.currentTime;
    while (this.segments.length > 2 && this.segments[1].from <= now) this.segments.shift()!.guitar.disconnect();
  }

  /** The next time the current loop wraps around (AudioContext time). */
  nextBoundary(after = this.engine.ctx.currentTime): number {
    const s = this.segments[this.segments.length - 1];
    if (!s) return after;
    const loops = Math.ceil((after - s.startAt) / s.r.loopSeconds + 1e-6);
    return s.startAt + Math.max(1, loops) * s.r.loopSeconds;
  }

  /** Which pass through the loop is sounding (0 = the first since this rendering started). */
  pass(now = this.engine.audibleNow()): number {
    const s = this.segmentAt(now);
    return s ? Math.max(0, Math.floor((now - s.startAt) / s.r.loopSeconds)) : 0;
  }

  /** Mute (or unmute) the guitar from AudioContext time `at`; the click keeps going. */
  guitarAt(on: boolean, at: number): void {
    for (const s of this.segments) {
      s.guitar.gain.setValueAtTime(on ? this.vol.guitar : 0, at);
      s.room.gain.setValueAtTime(on ? this.vol.guitar * s.r.roomLevel : 0, at);
    }
  }

  setVolumes(vol: { guitar: number; click: number }): void {
    this.vol = { ...vol };
    const t = this.engine.ready ? this.engine.ctx.currentTime : 0;
    for (const s of this.segments) {
      s.guitar.gain.setTargetAtTime(vol.guitar, t, 0.02);
      s.room.gain.setTargetAtTime(vol.guitar * s.r.roomLevel, t, 0.02);
      s.click.gain.setTargetAtTime(vol.click, t, 0.02);
    }
  }

  stop(): void {
    this.stopAll();
    this.playing = false;
  }

  /** How far through the loop (0–1) the audible output is. */
  fraction(now = this.engine.audibleNow()): number {
    const s = this.segmentAt(now);
    if (!this.playing || !s) return 0;
    const t = now - s.startAt;
    return t < 0 ? 0 : (t % s.r.loopSeconds) / s.r.loopSeconds;
  }

  /** The grid position sounding at audible time `now`, or null before the first one. */
  current(now = this.engine.audibleNow()): StrumEvent | null {
    const s = this.segmentAt(now);
    if (!this.playing || !s || now < s.from) return null;
    const r = s.r;
    const t = (now - s.startAt) % r.loopSeconds;
    let lo = 0;
    let hi = r.events.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (r.events[mid].time <= t) lo = mid;
      else hi = mid - 1;
    }
    return r.events[lo];
  }

  private segmentAt(now = this.engine.ready ? this.engine.audibleNow() : 0): Segment | null {
    let found: Segment | null = this.segments[0] ?? null;
    for (const s of this.segments) if (s.from <= now) found = s;
    return found;
  }

  private startSegment(r: RenderedStrumming, when: number, offset: number): Segment {
    const ctx = this.engine.ctx;
    const buf = (...channels: Float32Array<ArrayBuffer>[]) => {
      const b = new AudioBuffer({ length: channels[0].length, sampleRate: r.sampleRate, numberOfChannels: channels.length });
      channels.forEach((c, i) => b.copyToChannel(c, i));
      return b;
    };
    const guitar = new GainNode(ctx, { gain: this.vol.guitar });
    const room = new GainNode(ctx, { gain: this.vol.guitar * r.roomLevel });
    const click = new GainNode(ctx, { gain: this.vol.click });
    for (const g of [guitar, room, click]) g.connect(ctx.destination);
    const sources: AudioBufferSourceNode[] = [];
    for (const [buffer, gain] of [[buf(r.guitar), guitar], [buf(...r.room), room], [buf(r.clicks), click]] as const) {
      const src = new AudioBufferSourceNode(ctx, { buffer, loop: true });
      src.connect(gain);
      src.start(when, offset);
      sources.push(src);
    }
    return { r, startAt: when - offset, from: when, sources, guitar, room, click };
  }

  private stopAll() {
    for (const seg of this.segments) {
      for (const s of seg.sources) {
        try {
          s.stop();
        } catch {
          /* never started */
        }
        s.disconnect();
      }
      for (const g of [seg.guitar, seg.room, seg.click]) g.disconnect();
    }
    this.segments = [];
  }
}
