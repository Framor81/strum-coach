import { CLICK_PITCHES, type ClickPitch } from '../core/onsets';
import { CLICK_PEAK_S, synthClick } from '../core/synth';

export type ClickKind = 'bar' | 'beat' | 'and';

// Raw PCM capture on the audio thread. `currentFrame` is the AudioContext frame of the render
// quantum, so recorded samples are stamped on the same clock the metronome is scheduled on.
const WORKLET = `
class StrumRecorder extends AudioWorkletProcessor {
  constructor() {
    super();
    this.on = false; this.buf = new Float32Array(16384); this.n = 0; this.start = 0;
    this.peak = 0; this.q = 0;
    this.port.onmessage = (e) => {
      if (e.data === 'start') { this.on = true; this.n = 0; }
      else if (e.data === 'stop') { this.flush(); this.on = false; this.port.postMessage({ type: 'stopped' }); }
    };
  }
  flush() {
    if (this.n > 0) { this.port.postMessage({ type: 'chunk', frame: this.start, data: this.buf.slice(0, this.n) }); this.n = 0; }
  }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    const len = ch ? ch.length : 128;
    if (ch) for (let i = 0; i < len; i++) { const a = Math.abs(ch[i]); if (a > this.peak) this.peak = a; }
    if (++this.q >= 8) { this.port.postMessage({ type: 'level', peak: this.peak }); this.peak = 0; this.q = 0; }
    if (this.on) {
      if (this.n === 0) this.start = currentFrame;
      if (ch) this.buf.set(ch, this.n); else this.buf.fill(0, this.n, this.n + len);
      this.n += len;
      if (this.n >= 4096) this.flush();
    }
    return true;
  }
}
registerProcessor('strum-recorder', StrumRecorder);
`;

export interface Recording {
  samples: Float32Array<ArrayBuffer>;
  sampleRate: number;
  /** AudioContext time of samples[0]. */
  startTime: number;
  /** Fraction of the span that had to be filled with silence (dropped buffers). */
  gapFraction: number;
}

export class AudioEngine {
  ctx!: AudioContext;
  /** All metronome clicks route here (→ speakers). */
  clickBus!: GainNode;
  private buffers = new Map<string, AudioBuffer>();
  private recorderNode: AudioWorkletNode | null = null;
  private inputNode: AudioNode | null = null;
  private chunks: { frame: number; data: Float32Array<ArrayBuffer> }[] = [];
  private stopResolve: (() => void) | null = null;
  level = 0;

  get ready(): boolean {
    return !!this.ctx;
  }

  /** Must be called from a user gesture the first time (autoplay policy). */
  async init(): Promise<void> {
    if (!this.ctx) {
      this.ctx = new AudioContext({ latencyHint: 'interactive' });
      (this.ctx as AudioContext & { onerror: ((e: Event) => void) | null }).onerror = () => {
        this.deviceError = 'The browser reported an error from the audio device. Reconnect your audio output/input or close other apps using it, then reload the page.';
      };
      this.clickBus = new GainNode(this.ctx, { gain: 1 });
      this.clickBus.connect(this.ctx.destination);
      const url = URL.createObjectURL(new Blob([WORKLET], { type: 'application/javascript' }));
      await this.ctx.audioWorklet.addModule(url);
      URL.revokeObjectURL(url);
      this.recorderNode = new AudioWorkletNode(this.ctx, 'strum-recorder', { numberOfInputs: 1, numberOfOutputs: 1, channelCount: 1, channelCountMode: 'explicit' });
      // The node must be pulled by the graph to run; route it to a muted gain.
      const mute = new GainNode(this.ctx, { gain: 0 });
      this.recorderNode.connect(mute).connect(this.ctx.destination);
      this.recorderNode.port.onmessage = (e) => {
        const m = e.data;
        if (m.type === 'level') this.level = m.peak;
        else if (m.type === 'chunk') {
          if (this.streamCb) this.streamCb(m.data);
          else this.chunks.push({ frame: m.frame, data: m.data });
        }
        else if (m.type === 'stopped') this.stopResolve?.();
      };
    }
    if (this.ctx.state !== 'running') {
      // resume() can hang forever if the audio device fails; don't leave the UI waiting.
      const ok = await Promise.race([this.ctx.resume().then(() => true), new Promise<boolean>((r) => setTimeout(() => r(false), 4000))]);
      if (!ok || (this.ctx.state as string) !== 'running') {
        const msg = this.deviceError ?? 'The audio output could not start. Check your speakers/headphones (or close apps using the audio device) and retry.';
        // Drop the broken context so Retry starts from scratch.
        this.ctx.close().catch(() => undefined);
        this.ctx = undefined as unknown as AudioContext;
        this.recorderNode = null;
        this.inputNode = null;
        this.buffers.clear();
        this.deviceError = null;
        throw new Error(msg);
      }
    }
  }

  /** Set when the browser reports an audio device/renderer failure. */
  deviceError: string | null = null;

  setInput(node: AudioNode | null): void {
    if (this.inputNode && this.recorderNode) {
      try {
        this.inputNode.disconnect(this.recorderNode);
      } catch {
        /* already disconnected */
      }
    }
    this.inputNode = node;
    if (node && this.recorderNode) node.connect(this.recorderNode);
  }

  /** A gain node for one run of clicks; disconnect it to cancel everything scheduled on it. */
  newClickGroup(volume: number): GainNode {
    const g = new GainNode(this.ctx, { gain: volume });
    g.connect(this.clickBus);
    return g;
  }

  private clickBuffer(kind: ClickKind, pitch: ClickPitch): AudioBuffer {
    const key = `${pitch}:${kind}`;
    let b = this.buffers.get(key);
    if (!b) {
      const hz = CLICK_PITCHES[pitch];
      // Lower tones sound quieter at equal amplitude, so they get a little more level.
      const boost = pitch === 'low' ? 1.25 : pitch === 'medium' ? 1.1 : 1;
      const level = { bar: 0.75, beat: 0.6, and: 0.25 }[kind] * boost;
      const data = synthClick(this.ctx.sampleRate, kind === 'bar' ? hz.bar : hz.beat, level);
      b = new AudioBuffer({ length: data.length, sampleRate: this.ctx.sampleRate, numberOfChannels: 1 });
      b.copyToChannel(data, 0);
      this.buffers.set(key, b);
    }
    return b;
  }

  /** Schedule a click whose envelope peak lands exactly at `time`. */
  click(group: AudioNode, time: number, kind: ClickKind, pitch: ClickPitch): void {
    const src = new AudioBufferSourceNode(this.ctx, { buffer: this.clickBuffer(kind, pitch) });
    src.connect(group);
    src.start(Math.max(this.ctx.currentTime, time - CLICK_PEAK_S));
  }

  /**
   * Output delay the browser doesn't know about (e.g. Bluetooth headphones), set by the user's
   * sync check. Applied everywhere the "audible" clock is used: visuals, grading, camera mapping.
   */
  extraOutputDelay = 0;

  /** The AudioContext time currently coming out of the speakers. */
  audibleNow(): number {
    return this.perfToAudible(performance.now());
  }

  /**
   * Map a performance.now() timestamp to the audible AudioContext time. Uses the more conservative
   * (later-sounding) of getOutputTimestamp() and the reported output latency, since browsers
   * under-report one or the other on some devices.
   */
  perfToAudible(perfMs: number): number {
    const fromReported = this.ctx.currentTime - this.reportedOutputLatency() - (performance.now() - perfMs) / 1000;
    const ts = this.ctx.getOutputTimestamp?.();
    const fromStamp = ts && ts.contextTime && ts.performanceTime ? ts.contextTime + (perfMs - ts.performanceTime) / 1000 : fromReported;
    return Math.min(fromStamp, fromReported) - this.extraOutputDelay;
  }

  reportedOutputLatency(): number {
    return (this.ctx.outputLatency || 0) + (this.ctx.baseLatency || 0);
  }

  /** Measured scheduling-to-speaker delay (median of a few samples), falling back to reported values. */
  outputLag(): number {
    const xs: number[] = [];
    for (let i = 0; i < 5; i++) xs.push(this.ctx.currentTime - this.audibleNow());
    xs.sort((a, b) => a - b);
    return Math.min(0.6, Math.max(0, xs[xs.length >> 1]));
  }

  private streamCb: ((data: Float32Array) => void) | null = null;

  /** Continuous capture: every chunk goes to `cb` and nothing is kept (used by chord practice). */
  startStream(cb: (data: Float32Array) => void): void {
    this.streamCb = cb;
    this.recorderNode!.port.postMessage('start');
  }

  stopStream(): void {
    if (!this.streamCb) return;
    this.recorderNode?.port.postMessage('stop');
    this.streamCb = null;
  }

  startRecording(): void {
    this.chunks = [];
    this.recorderNode!.port.postMessage('start');
  }

  async stopRecording(): Promise<Recording> {
    const done = new Promise<void>((r) => (this.stopResolve = r));
    this.recorderNode!.port.postMessage('stop');
    await Promise.race([done, new Promise((r) => setTimeout(r, 1000))]);
    this.stopResolve = null;
    return assemble(this.chunks, this.ctx.sampleRate);
  }
}

/** Concatenate worklet chunks by frame number, filling any gaps with silence. */
export function assemble(chunks: { frame: number; data: Float32Array<ArrayBuffer> }[], sampleRate: number): Recording {
  if (!chunks.length) return { samples: new Float32Array(0), sampleRate, startTime: 0, gapFraction: 0 };
  chunks.sort((a, b) => a.frame - b.frame);
  const first = chunks[0].frame;
  const last = chunks[chunks.length - 1];
  const total = last.frame + last.data.length - first;
  const out = new Float32Array(total);
  let covered = 0;
  for (const c of chunks) {
    out.set(c.data.subarray(0, Math.max(0, Math.min(c.data.length, total - (c.frame - first)))), c.frame - first);
    covered += c.data.length;
  }
  return { samples: out, sampleRate, startTime: first / sampleRate, gapFraction: total ? Math.max(0, 1 - covered / total) : 0 };
}

export function encodeWav(samples: Float32Array, sampleRate: number): Blob {
  const buf = new ArrayBuffer(44 + samples.length * 2);
  const v = new DataView(buf);
  const w = (o: number, s: string) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  w(0, 'RIFF');
  v.setUint32(4, 36 + samples.length * 2, true);
  w(8, 'WAVE');
  w(12, 'fmt ');
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, sampleRate, true);
  v.setUint32(28, sampleRate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  w(36, 'data');
  v.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) v.setInt16(44 + i * 2, Math.max(-1, Math.min(1, samples[i])) * 0x7fff, true);
  return new Blob([buf], { type: 'audio/wav' });
}
