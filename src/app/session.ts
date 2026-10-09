import { alignRecordings } from '../core/align';
import { analyzeTake, type CalibrationProfile, type TakeAnalysis } from '../core/analyze';
import type { MotionSample } from '../core/motion';
import { clickExcludeHz, detectOnsets, measureNoiseProfile, rmsDb, type ClickPitch } from '../core/onsets';
import { buildTakeSchedule, type TakeSchedule } from '../core/timing';
import type { Scenario } from '../dev/harness';
import { VirtualRig } from '../dev/harness';
import { AudioEngine, type Recording } from './audio';
import { CameraRecorder, MotionTracker, micInputLatency, requestMedia, stopStream } from './media';
import type { Settings } from './settings';

export interface LatencyParts {
  output: number;
  input: number;
  inputReported: boolean;
  manual: number;
  total: number;
}

export interface CalibrationResult extends CalibrationProfile {
  clickInMic: boolean;
  strumsExpected: number;
  strumsDetected: number;
  strumDb: number | null;
  snrDb: number | null;
  medianOffsetMs: number | null;
  motionSeen: boolean | null;
  ok: boolean;
  messages: string[];
}

export interface TakeRecord {
  id: number;
  createdAt: Date;
  bpm: number;
  bars: number;
  strokes: Settings['strokes'];
  clickSound: boolean;
  clickPitch: ClickPitch;
  schedule: TakeSchedule;
  latency: LatencyParts;
  recording: Recording;
  video: { blob: Blob; url: string; offset: number; method: 'audio-match' | 'estimate'; score: number } | null;
  motion: MotionSample[] | null;
  analysis: TakeAnalysis;
  interrupted: string | null;
  cameraNote: string | null;
  harness: string | null;
  /** Calibration in effect for this take (for diagnostics). */
  calibrationSummary: { noiseDb: number; snrDb: number | null; strumsDetected: number; medianOffsetMs: number | null; clickBleed: boolean; ok: boolean } | null;
}

export type TakePhase = { kind: 'idle' } | { kind: 'take'; schedule: TakeSchedule; latency: number } | { kind: 'calibrating'; step: 'quiet' | 'strums'; beats: number[]; strumFrom: number };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class PracticeSession {
  readonly engine = new AudioEngine();
  mic: MediaStream | null = null;
  camera: MediaStream | null = null;
  micError: string | null = null;
  cameraError: string | null = null;
  /** Name of the audio input in use, and whether it's a guitar's direct output. */
  input = { label: '', direct: false, why: 'default' as 'chosen' | 'guitar' | 'default' | 'chosen-missing' };
  calibration: CalibrationResult | null = null;
  phase: TakePhase = { kind: 'idle' };
  readonly video = document.createElement('video');
  tracker: MotionTracker | null = null;
  rig: VirtualRig | null = null;
  private micSource: MediaStreamAudioSourceNode | null = null;
  private stopRequest: string | null = null;
  private takeCounter = 0;
  private cameraEndedAt: number | null = null;
  private connectGen = 0;

  constructor(
    private settings: () => Settings,
    private scenario: () => Scenario | null,
    private onChange: () => void,
  ) {
    this.video.muted = true;
    this.video.playsInline = true;
    this.video.autoplay = true;
    document.addEventListener('visibilitychange', () => {
      if (document.hidden && this.phase.kind !== 'idle') this.requestStop('The tab was hidden or minimised, so the browser may have throttled timing. The take was stopped.');
    });
  }

  get connected(): boolean {
    return !!this.mic || !!this.rig;
  }

  /** Ask for mic (required for grading) and camera (optional). */
  /** Connect the mic, plus the camera when `withCamera` (defaults to the camera setting). */
  async connect(withCamera = this.settings().camera): Promise<void> {
    await this.engine.init();
    this.disconnect();
    const sc = this.scenario();
    const s = this.settings();
    if (sc) {
      this.rig = new VirtualRig(this.engine, sc);
      this.engine.setInput(this.rig.input);
      this.camera = withCamera ? this.rig.cameraStream : null;
    } else {
      const gen = ++this.connectGen;
      const r = await requestMedia(withCamera, s.inputDevice, s.inputLabel);
      if (gen !== this.connectGen) {
        // A newer connect() superseded this one while the permission prompt was open.
        stopStream(r.mic);
        stopStream(r.camera);
        return;
      }
      this.micError = r.micError;
      this.camera = r.camera;
      this.cameraError = r.cameraError;
      this.attachMic(r.mic, { label: r.inputLabel, direct: r.direct, why: r.inputWhy });
    }
    if (this.camera) {
      this.video.srcObject = this.camera;
      await this.video.play().catch(() => undefined);
      this.tracker = new MotionTracker(this.video, s.zone, (perf) => this.perfToTake(perf));
      this.tracker.start();
      this.camera.getVideoTracks()[0].addEventListener('ended', () => {
        this.cameraEndedAt = this.engine.ctx.currentTime;
        this.cameraError = 'The camera stopped. Practice continues audio-only.';
        this.onChange();
      });
    }
    this.engine.ctx.onstatechange = () => {
      if (this.engine.ctx.state !== 'running' && this.phase.kind !== 'idle') this.requestStop('Audio was interrupted by the system.');
    };
    this.onChange();
  }

  private attachMic(stream: MediaStream | null, input: PracticeSession['input']) {
    this.mic = stream;
    this.input = input;
    if (!stream) return;
    this.micSource = new MediaStreamAudioSourceNode(this.engine.ctx, { mediaStream: stream });
    this.engine.setInput(this.micSource);
    stream.getAudioTracks()[0].addEventListener('ended', () => {
      if (this.mic !== stream) return; // replaced on purpose
      this.micError = `${input.direct ? 'The guitar' : 'The microphone'} was disconnected.`;
      if (this.phase.kind !== 'idle') this.requestStop(`${input.direct ? 'The guitar' : 'The microphone'} was disconnected during the take.`);
      this.onDeviceLost?.();
      this.onChange();
    });
  }

  /** Called when the input device disappears (e.g. the guitar's USB cable was pulled). */
  onDeviceLost: (() => void) | null = null;

  /**
   * Re-open just the audio input (camera untouched) following the input setting, e.g. after a guitar
   * was plugged in. Streams to listeners keep running; calibration is reset because noise and levels
   * differ between a mic and a direct input. Returns false if a take is running.
   */
  async reopenInput(): Promise<boolean> {
    if (this.rig || this.phase.kind !== 'idle') return false;
    const s = this.settings();
    const r = await requestMedia(false, s.inputDevice, s.inputLabel);
    if (!r.mic) {
      this.micError = r.micError;
      this.onChange();
      return false;
    }
    this.micSource?.disconnect();
    this.micSource = null;
    const old = this.mic;
    this.mic = null;
    stopStream(old);
    this.micError = null;
    this.calibration = null;
    this.attachMic(r.mic, { label: r.inputLabel, direct: r.direct, why: r.inputWhy });
    this.onChange();
    return true;
  }

  disconnect(): void {
    this.tracker?.stop();
    this.tracker = null;
    this.micSource?.disconnect();
    this.micSource = null;
    this.engine.setInput(null);
    if (!this.rig) stopStream(this.camera);
    stopStream(this.mic);
    this.rig?.dispose();
    this.rig = null;
    this.mic = this.camera = null;
    this.micError = this.cameraError = null;
    this.input = { label: '', direct: false, why: 'default' };
    this.video.srcObject = null;
  }

  latency(): LatencyParts {
    const manual = this.settings().offsetMs / 1000;
    if (this.rig) return { output: 0, input: 0, inputReported: true, manual, total: manual };
    const output = this.engine.ready ? this.engine.outputLag() : 0;
    const rep = micInputLatency(this.mic);
    const input = rep ?? 0.01;
    return { output, input, inputReported: rep !== null, manual, total: output + input + manual };
  }

  /** Camera frame timestamp (performance.now ms) → take timeline. */
  private perfToTake(perf: number): number {
    const l = this.latency();
    return this.engine.perfToAudible(perf) + l.output + l.input;
  }

  requestStop(reason: string): void {
    this.stopRequest = reason;
  }

  private async waitUntil(audibleTime: number): Promise<void> {
    while (this.engine.audibleNow() < audibleTime && this.stopRequest === null) await sleep(30);
  }

  async calibrate(): Promise<CalibrationResult> {
    const s = this.settings();
    const { ctx } = this.engine;
    const sr = ctx.sampleRate;
    const lat = this.latency();
    this.stopRequest = null;
    const messages: string[] = [];

    // Step 1: 1.5 s of silence, then 4 clicks with no playing (does the click leak into the mic?).
    const t0 = ctx.currentTime + 0.1;
    const clickTimes = [1.8, 2.2, 2.6, 3.0].map((x) => t0 + x);
    this.phase = { kind: 'calibrating', step: 'quiet', beats: clickTimes, strumFrom: Infinity };
    this.onChange();
    const g1 = this.engine.newClickGroup(s.clickSound ? s.clickVolume : 0);
    clickTimes.forEach((t) => this.engine.click(g1, t, 'beat', s.clickPitch));
    this.engine.startRecording();
    await this.waitUntil(t0 + 3.3);
    const r1 = await this.engine.stopRecording();
    g1.disconnect();
    if (this.stopRequest) throw new Error(this.stopRequest);
    const at = (t: number) => Math.max(0, Math.round((t - r1.startTime) * sr));
    const quiet = r1.samples.subarray(at(t0 + 0.2), at(t0 + 1.6));
    const excludeHz = clickExcludeHz(s.clickPitch);
    const noiseProfile = measureNoiseProfile(quiet, { sampleRate: sr, excludeHz });
    const noiseDb = rmsDb(quiet, 0, quiet.length);
    const d1 = detectOnsets(r1.samples, { sampleRate: sr, noiseProfile, excludeHz });
    const onsetTimes = d1.onsets.map((o) => r1.startTime + o.time);
    const bleedHits = clickTimes.filter((c) => onsetTimes.some((o) => Math.abs(o - (c + lat.total)) < 0.06)).length;
    const clickBleed = s.clickSound && bleedHits >= 2;
    const clickInMic =
      s.clickSound && clickTimes.some((c) => rmsDb(r1.samples, at(c + lat.total - 0.02), at(c + lat.total + 0.02)) > noiseDb + 10);

    // Step 2: count-in, then strum once on each of 4 beats.
    const bpm = Math.min(s.bpm, 100);
    const beat = 60 / bpm;
    const start = ctx.currentTime + 0.4;
    const beats = Array.from({ length: 8 }, (_, i) => start + i * beat);
    const strumBeats = beats.slice(4);
    this.phase = { kind: 'calibrating', step: 'strums', beats, strumFrom: strumBeats[0] };
    this.onChange();
    const g2 = this.engine.newClickGroup(s.clickSound ? s.clickVolume : 0);
    beats.forEach((t, i) => this.engine.click(g2, t, i % 4 === 0 ? 'bar' : 'beat', s.clickPitch));
    this.rig?.play(buildTakeSchedule({ startTime: start, bpm, bars: 1, strokes: Array(8).fill('strum') }), strumBeats);
    this.tracker?.beginRecording();
    this.engine.startRecording();
    await this.waitUntil(strumBeats[3] + lat.total + 0.6);
    const r2 = await this.engine.stopRecording();
    const motion = this.tracker?.endRecording() ?? null;
    g2.disconnect();
    this.rig?.cancel();
    this.phase = { kind: 'idle' };
    if (this.stopRequest) throw new Error(this.stopRequest);

    const d2 = detectOnsets(r2.samples, { sampleRate: sr, noiseProfile, excludeHz, minIoi: 0.1 });
    const found = strumBeats.map((b) => {
      const exp = b + lat.total;
      let best: (typeof d2.onsets)[number] | null = null;
      for (const o of d2.onsets) {
        const t = r2.startTime + o.time;
        if (Math.abs(t - exp) < beat / 2 && (!best || Math.abs(t - exp) < Math.abs(r2.startTime + best.time - exp))) best = o;
      }
      return best ? { off: (r2.startTime + best.time - exp) * 1000, db: best.levelDb } : null;
    });
    const hits = found.filter((f): f is { off: number; db: number } => !!f);
    const med = (xs: number[]) => [...xs].sort((a, b) => a - b)[xs.length >> 1];
    const strumDb = hits.length ? med(hits.map((h) => h.db)) : null;
    const snrDb = strumDb !== null ? strumDb - noiseDb : null;
    const medianOffsetMs = hits.length >= 3 ? med(hits.map((h) => h.off)) : null;
    let motionSeen: boolean | null = null;
    if (motion && motion.length) {
      const during = motion.filter((m) => m.t >= strumBeats[0] - 0.2 && m.t <= strumBeats[3] + 0.4);
      motionSeen = during.length > 0 && during.reduce((a, m) => a + m.energy, 0) / during.length >= 0.01;
    }

    if (hits.length < 3) messages.push(`Only ${hits.length} of 4 test strums were detected. Strum firmly near the mic and check the input level meter.`);
    if (snrDb !== null && snrDb < 8) messages.push(`Strums are only ${snrDb.toFixed(0)} dB above the background noise. Reduce noise or move the mic closer.`);
    else if (snrDb !== null && snrDb < 15) messages.push(`Strums are ${snrDb.toFixed(0)} dB above background. That's workable, but soft upstrokes may be missed.`);
    if (clickBleed) messages.push('The metronome click is leaking into the mic loudly enough to trigger detection. Use headphones or turn on the silent metronome.');
    else if (clickInMic) messages.push('The mic can hear the metronome click. It is filtered out, but headphones still give cleaner results.');
    if (noiseDb > -40) messages.push(`The room is fairly noisy (${noiseDb.toFixed(0)} dBFS).`);
    if (motionSeen === false) messages.push('Little movement was seen in the strumming zone. Click the camera preview to move the zone over your strumming hand.');

    const result: CalibrationResult = {
      noiseDb,
      noiseProfile,
      sampleRate: sr,
      clickPitch: s.clickPitch,
      clickBleed,
      clickInMic,
      strumsExpected: 4,
      strumsDetected: hits.length,
      strumDb,
      snrDb,
      medianOffsetMs,
      motionSeen,
      ok: hits.length >= 3 && (snrDb ?? 0) >= 8,
      messages,
    };
    this.calibration = result;
    this.onChange();
    return result;
  }

  async runTake(): Promise<TakeRecord> {
    const s = this.settings();
    const { ctx } = this.engine;
    await this.engine.init();
    this.stopRequest = null;
    this.cameraEndedAt = null;
    const latency = this.latency();
    const schedule = buildTakeSchedule({ startTime: ctx.currentTime + 0.5, bpm: s.bpm, bars: s.bars, strokes: [...s.strokes] });
    const group = this.engine.newClickGroup(s.clickSound ? s.clickVolume : 0);
    schedule.countIn.forEach((c) => this.engine.click(group, c.time, c.beat === 0 ? 'bar' : 'beat', s.clickPitch));
    for (const sl of schedule.slots) {
      if (sl.pos % 2 === 0) this.engine.click(group, sl.time, sl.pos === 0 ? 'bar' : 'beat', s.clickPitch);
      else if (s.clickOnAnd) this.engine.click(group, sl.time, 'and', s.clickPitch);
    }

    const camTrack = this.camera?.getVideoTracks()[0];
    const recorder = new CameraRecorder();
    const audioTrack = this.rig ? this.rig.micStream.getAudioTracks()[0] : (this.mic?.getAudioTracks()[0] ?? null);
    const videoOn = camTrack && camTrack.readyState === 'live' ? recorder.start(camTrack, audioTrack, () => ctx.currentTime) : false;
    if (videoOn) this.tracker?.beginRecording();
    this.engine.startRecording();
    this.rig?.play(schedule);
    this.phase = { kind: 'take', schedule, latency: latency.total };
    this.onChange();

    await this.waitUntil(schedule.endTime + latency.total + 0.35);
    const interrupted = this.stopRequest;
    group.disconnect();
    this.rig?.cancel();
    const recording = await this.engine.stopRecording();
    const motion = videoOn ? (this.tracker?.endRecording() ?? null) : null;
    const blob = videoOn ? await recorder.stop() : null;
    this.phase = { kind: 'idle' };
    this.onChange();

    let video: TakeRecord['video'] = null;
    if (blob) {
      const al = await this.alignVideo(blob, recording, recorder.startedAt);
      video = { blob, url: URL.createObjectURL(blob), ...al };
    }
    const analysis = analyzeTake({
      samples: recording.samples,
      sampleRate: recording.sampleRate,
      sampleStart: recording.startTime,
      schedule,
      latency: latency.total,
      manualOffset: latency.manual,
      clickOnAnd: s.clickOnAnd,
      calibration: this.calibration,
      metronomeAudible: s.clickSound,
      clickPitch: s.clickPitch,
      gapFraction: recording.gapFraction,
      motion,
    });
    return {
      id: ++this.takeCounter,
      createdAt: new Date(),
      bpm: s.bpm,
      bars: s.bars,
      strokes: [...s.strokes],
      clickSound: s.clickSound,
      clickPitch: s.clickPitch,
      schedule,
      latency,
      recording,
      video,
      motion,
      analysis,
      interrupted,
      cameraNote: this.cameraEndedAt !== null ? 'The camera stopped during the take, so video and camera observations cover only part of it.' : null,
      calibrationSummary: this.calibration
        ? {
            noiseDb: this.calibration.noiseDb,
            snrDb: this.calibration.snrDb,
            strumsDetected: this.calibration.strumsDetected,
            medianOffsetMs: this.calibration.medianOffsetMs,
            clickBleed: this.calibration.clickBleed,
            ok: this.calibration.ok,
          }
        : null,
      harness: this.rig ? this.rig.scenario.label : null,
    };
  }

  /** Find where the camera recording starts on the take timeline by matching its audio track to the raw capture. */
  private async alignVideo(blob: Blob, rec: Recording, estimate: number): Promise<{ offset: number; method: 'audio-match' | 'estimate'; score: number }> {
    try {
      const decoded = await this.engine.ctx.decodeAudioData(await blob.arrayBuffer());
      const r = alignRecordings(rec.samples, rec.sampleRate, decoded.getChannelData(0), decoded.sampleRate, { approx: estimate - rec.startTime, search: 0.75 });
      if (r.score >= 0.3) return { offset: rec.startTime + r.offset, method: 'audio-match', score: r.score };
    } catch {
      /* no decodable audio track: fall back to the recorder start time */
    }
    return { offset: estimate, method: 'estimate', score: 0 };
  }
}
