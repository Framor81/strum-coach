// Development test harness (enabled with ?harness in the URL).
//
// Replaces the microphone and camera with a scripted "virtual guitarist" so the whole pipeline
// can be verified end-to-end in a browser without a guitar. The pipeline is the real one: worklet
// capture, onset detection, grading, MediaRecorder, motion tracking and alignment.
// It is never active in normal use, and the UI shows a banner whenever it is.

import { renderTake, synthChord, synthStrum } from '../core/synth';
import type { Slot, TakeSchedule } from '../core/timing';
import type { AudioEngine } from '../app/audio';

export interface Scenario {
  id: string;
  label: string;
  /** Offset in ms for an audible slot, or null to skip it. */
  offsetMs?: (s: Slot) => number | null;
  /** Ghost slots that (wrongly) get strummed. */
  ghostHit?: (s: Slot) => boolean;
  /** Extra attack after a slot (ms), e.g. a double hit. */
  doubleAfterMs?: (s: Slot) => number | null;
  level?: number;
  noise?: number;
  /** Virtual hand stops moving during ghost strokes. */
  freezeOnGhost?: boolean;
  /** Feed the metronome output into the virtual mic (speaker bleed). */
  bleed?: number;
}

export const SCENARIOS: Scenario[] = [
  { id: 'clean', label: 'Clean take (everything on time)', offsetMs: (s) => ((s.index * 7) % 5) * 3 - 6 },
  {
    id: 'mixed',
    label: 'Mixed mistakes (late, early, missed, ghost hit, double)',
    offsetMs: (s) => (s.bar === 0 && s.pos === 3 ? 95 : s.bar === 1 && s.pos === 6 ? -85 : s.bar === 2 && s.pos === 5 ? null : 0),
    ghostHit: (s) => s.bar === 3 && s.stroke === 'ghost' && s.pos === 4,
    doubleAfterMs: (s) => (s.bar === 1 && s.pos === 0 ? 110 : null),
  },
  { id: 'late-ups', label: 'Every "&" late by ~90 ms', offsetMs: (s) => (s.pos % 2 ? 90 : 0) },
  { id: 'way-off', label: '"2&" played so late it lands on the next beat; "4" slightly early', offsetMs: (s) => (s.pos === 3 ? s.dur * 1000 * 0.6 : s.pos === 6 ? -60 : 0) },
  { id: 'ghost-stall', label: 'On time, but hand stops on ghost strokes', freezeOnGhost: true },
  { id: 'bleed', label: 'Loud metronome bleed into the mic', bleed: 0.5 },
  { id: 'silent', label: 'Silent (nothing played)', offsetMs: () => null },
  { id: 'noisy', label: 'Very noisy room, quiet strums', level: 0.04, noise: 0.05 },
];

export class VirtualRig {
  readonly input: GainNode;
  readonly micStream: MediaStream;
  readonly cameraStream: MediaStream;
  private canvas = document.createElement('canvas');
  private schedule: TakeSchedule | null = null;
  private strumTimes: number[] = [];
  private nodes: AudioScheduledSourceNode[] = [];
  private raf = 0;
  private bleedGain: GainNode;
  private noiseSrc: AudioBufferSourceNode | null = null;
  private down: AudioBuffer;
  private up: AudioBuffer;

  constructor(
    private engine: AudioEngine,
    public scenario: Scenario,
  ) {
    const ctx = engine.ctx;
    this.input = new GainNode(ctx, { gain: 1 });
    const dest = new MediaStreamAudioDestinationNode(ctx);
    this.input.connect(dest);
    this.micStream = dest.stream;
    this.bleedGain = new GainNode(ctx, { gain: scenario.bleed ?? 0 });
    engine.clickBus.connect(this.bleedGain).connect(this.input);
    const mk = (d: Float32Array<ArrayBuffer>) => {
      const b = new AudioBuffer({ length: d.length, sampleRate: ctx.sampleRate, numberOfChannels: 1 });
      b.copyToChannel(d, 0);
      return b;
    };
    this.down = mk(synthStrum(ctx.sampleRate, { direction: 'down', seed: 11 }));
    this.up = mk(synthStrum(ctx.sampleRate, { direction: 'up', seed: 23 }));
    this.canvas.width = 320;
    this.canvas.height = 240;
    this.cameraStream = this.canvas.captureStream(30);
    this.startNoise();
    this.draw();
  }

  private startNoise() {
    const level = this.scenario.noise ?? 0.002;
    const ctx = this.engine.ctx;
    const data = renderTake({ sampleRate: ctx.sampleRate, seconds: 2, strums: [], noiseLevel: level, seed: 3 });
    const b = new AudioBuffer({ length: data.length, sampleRate: ctx.sampleRate, numberOfChannels: 1 });
    b.copyToChannel(data, 0);
    this.noiseSrc = new AudioBufferSourceNode(ctx, { buffer: b, loop: true });
    this.noiseSrc.connect(this.input);
    this.noiseSrc.start();
  }

  /** Called when a take (or calibration) is scheduled: queue the virtual strums. */
  play(schedule: TakeSchedule, calibrationBeats?: number[]): void {
    this.schedule = schedule;
    this.strumTimes = [];
    const ctx = this.engine.ctx;
    const sc = this.scenario;
    const level = sc.level ?? 0.8;
    const hit = (t: number, dir: 'down' | 'up', l: number) => {
      const src = new AudioBufferSourceNode(ctx, { buffer: dir === 'up' ? this.up : this.down });
      const g = new GainNode(ctx, { gain: l });
      src.connect(g).connect(this.input);
      src.start(Math.max(ctx.currentTime, t));
      this.nodes.push(src);
      this.strumTimes.push(t);
    };
    if (calibrationBeats) {
      if (sc.offsetMs?.({ index: 0 } as Slot) === null) return;
      for (const t of calibrationBeats) hit(t, 'down', level);
      return;
    }
    for (const s of schedule.slots) {
      const l = level * (s.direction === 'up' ? 0.6 : 1);
      if (s.stroke === 'strum') {
        const off = sc.offsetMs ? sc.offsetMs(s) : 0;
        if (off !== null) hit(s.time + off / 1000, s.direction, l);
        const dbl = sc.doubleAfterMs?.(s);
        if (dbl != null) hit(s.time + dbl / 1000, s.direction, l * 0.8);
      } else if (sc.ghostHit?.(s)) {
        hit(s.time, s.direction, l);
      }
    }
  }

  /** Chord practice: strum a chord (MIDI notes) into the virtual mic right now. */
  strumNotes(midi: number[], seed = Math.floor(Math.random() * 1e6)): void {
    const ctx = this.engine.ctx;
    const data = synthChord(ctx.sampleRate, midi, { seed, jitterCents: 4, seconds: 1.6 });
    const b = new AudioBuffer({ length: data.length, sampleRate: ctx.sampleRate, numberOfChannels: 1 });
    b.copyToChannel(data, 0);
    const src = new AudioBufferSourceNode(ctx, { buffer: b });
    const g = new GainNode(ctx, { gain: this.scenario.level ?? 0.8 });
    src.connect(g).connect(this.input);
    src.start();
  }

  cancel(): void {
    this.nodes.forEach((n) => {
      try {
        n.stop();
      } catch {
        /* not started */
      }
    });
    this.nodes = [];
    this.schedule = null;
    this.strumTimes = [];
  }

  /** Virtual camera: a hand-coloured block swinging down on numbers, up on "&", flashing on strums. */
  private draw = () => {
    const c = this.canvas.getContext('2d')!;
    const t = this.engine.audibleNow();
    c.fillStyle = '#3a4150';
    c.fillRect(0, 0, 320, 240);
    c.fillStyle = '#6b4f2a';
    c.fillRect(40, 150, 240, 60); // guitar body
    let y = 120;
    const s = this.schedule;
    if (s) {
      const beat = 60 / s.bpm;
      const ph = (t - s.startTime) / beat;
      const slot = s.slots.find((x) => Math.abs(x.time - t) <= x.dur / 2);
      const frozen = this.scenario.freezeOnGhost && slot?.stroke === 'ghost';
      y = 120 + 70 * Math.sin(2 * Math.PI * (frozen && slot ? (slot.time - s.startTime) / beat - 0.25 : ph));
    }
    c.fillStyle = '#e8b48a';
    c.fillRect(130, y - 22, 60, 44);
    if (this.strumTimes.some((st) => t >= st && t - st < 0.05)) {
      c.fillStyle = '#ffffff';
      c.fillRect(0, 0, 320, 12);
    }
    c.fillStyle = '#cfd6e4';
    c.font = '12px monospace';
    c.fillText(`virtual camera  t=${t.toFixed(3)}`, 8, 232);
    this.raf = requestAnimationFrame(this.draw);
  };

  dispose(): void {
    cancelAnimationFrame(this.raf);
    this.cancel();
    this.noiseSrc?.stop();
    try {
      this.engine.clickBus.disconnect(this.bleedGain);
    } catch {
      /* ignore */
    }
    this.cameraStream.getTracks().forEach((t) => t.stop());
  }
}
