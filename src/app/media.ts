import type { MotionSample } from '../core/motion';
import { cleanLabel, isGuitarInput, pickInput, type InputPick } from '../core/inputDevice';

export interface MediaResult {
  mic: MediaStream | null;
  micError: string | null;
  camera: MediaStream | null;
  cameraError: string | null;
  /** Readable name of the audio input in use. */
  inputLabel: string;
  /** True when the input is a guitar's direct (USB) output rather than a microphone. */
  direct: boolean;
  inputWhy: InputPick['why'];
}

// Browser voice processing would suppress strum attacks and pump levels.
const RAW_AUDIO = { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 };

export async function listAudioInputs(): Promise<MediaDeviceInfo[]> {
  try {
    return (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audioinput');
  } catch {
    return [];
  }
}

/**
 * Open the audio input: the device chosen in settings, or in "auto" a USB guitar when one is plugged
 * in, else the system default. Device names are only visible after permission, so auto opens the
 * default first, then switches if a guitar is listed.
 */
async function openInput(pref: string, prefLabel: string): Promise<{ stream: MediaStream; why: InputPick['why'] }> {
  const open = (deviceId?: string) => navigator.mediaDevices.getUserMedia({ audio: deviceId ? { ...RAW_AUDIO, deviceId: { exact: deviceId } } : RAW_AUDIO });
  let stream = await open();
  const pick = pickInput(await listAudioInputs(), pref, prefLabel);
  const current = stream.getAudioTracks()[0]?.getSettings().deviceId;
  if (pick.device && pick.device.deviceId !== current) {
    try {
      const other = await open(pick.device.deviceId);
      stopStream(stream);
      stream = other;
    } catch {
      return { stream, why: pref === 'auto' ? 'default' : 'chosen-missing' };
    }
  }
  return { stream, why: pick.why };
}

export function describeInput(stream: MediaStream | null): { label: string; direct: boolean } {
  const label = cleanLabel(stream?.getAudioTracks()[0]?.label ?? '');
  return { label, direct: isGuitarInput(label) };
}

function explain(err: unknown, device: 'microphone' | 'camera'): string {
  const name = (err as DOMException)?.name ?? '';
  switch (name) {
    case 'NotAllowedError':
    case 'PermissionDeniedError':
      return `${device === 'microphone' ? 'Microphone' : 'Camera'} access was blocked. Click the camera/mic icon at the left of Chrome's address bar, choose "Allow", then press Retry.`;
    case 'NotFoundError':
    case 'DevicesNotFoundError':
      return `No ${device} was found. Connect one (or check System Settings → Privacy & Security), then press Retry.`;
    case 'NotReadableError':
    case 'TrackStartError':
      return `The ${device} is in use by another app or couldn't be started. Close other apps using it, then press Retry.`;
    case 'OverconstrainedError':
      return `The ${device} doesn't support the requested settings.`;
    case 'SecurityError':
      return `The browser blocked ${device} access. The app must be opened from https:// or http://localhost.`;
    default:
      return `Couldn't open the ${device}${name ? ` (${name})` : ''}.`;
  }
}

export async function requestMedia(wantCamera: boolean, inputPref = 'auto', inputPrefLabel = ''): Promise<MediaResult> {
  const res: MediaResult = { mic: null, micError: null, camera: null, cameraError: null, inputLabel: '', direct: false, inputWhy: 'default' };
  if (!navigator.mediaDevices?.getUserMedia) {
    res.micError = 'This browser does not support microphone access here. Use desktop Chrome on https:// or http://localhost.';
    return res;
  }
  // Request separately so a missing/denied camera never blocks audio-only practice.
  try {
    const r = await openInput(inputPref, inputPrefLabel);
    res.mic = r.stream;
    res.inputWhy = r.why;
    Object.assign(res, (({ label, direct }) => ({ inputLabel: label, direct }))(describeInput(r.stream)));
  } catch (e) {
    res.micError = explain(e, 'microphone');
  }
  if (wantCamera) {
    try {
      res.camera = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 30 } } });
    } catch (e) {
      res.cameraError = explain(e, 'camera');
    }
  }
  return res;
}

/** Reported mic input latency (seconds), or null if the browser doesn't expose it. */
export function micInputLatency(stream: MediaStream | null): number | null {
  const t = stream?.getAudioTracks()[0];
  const l = (t?.getSettings() as { latency?: number } | undefined)?.latency;
  return typeof l === 'number' && l >= 0 && l < 1 ? l : null;
}

export function stopStream(s: MediaStream | null | undefined): void {
  s?.getTracks().forEach((t) => t.stop());
}

/** Records camera video together with the mic audio (used later to align video to the raw capture). */
export class CameraRecorder {
  private rec: MediaRecorder | null = null;
  private parts: Blob[] = [];
  /** Approximate AudioContext time when recording started (refined later by audio alignment). */
  startedAt = 0;
  mimeType = '';

  start(video: MediaStreamTrack, audio: MediaStreamTrack | null, now: () => number): boolean {
    const types = ['video/webm;codecs=vp8,opus', 'video/webm;codecs=vp9,opus', 'video/webm'];
    this.mimeType = types.find((t) => MediaRecorder.isTypeSupported(t)) ?? '';
    const tracks = audio ? [video, audio] : [video];
    try {
      this.rec = new MediaRecorder(new MediaStream(tracks), this.mimeType ? { mimeType: this.mimeType, videoBitsPerSecond: 1_500_000 } : undefined);
    } catch {
      this.rec = null;
      return false;
    }
    this.parts = [];
    this.rec.ondataavailable = (e) => e.data.size && this.parts.push(e.data);
    const requested = now();
    this.startedAt = requested;
    // onstart normally fires within a few ms; if it's very late (e.g. no frames yet), it's not a usable start time.
    this.rec.onstart = () => {
      const t = now();
      if (t - requested < 0.5) this.startedAt = t;
    };
    this.rec.start(1000);
    return true;
  }

  async stop(): Promise<Blob | null> {
    const rec = this.rec;
    if (!rec) return null;
    if (rec.state !== 'inactive') {
      await new Promise<void>((r) => {
        rec.onstop = () => r();
        rec.stop();
      });
    }
    this.rec = null;
    return this.parts.length ? new Blob(this.parts, { type: this.mimeType || 'video/webm' }) : null;
  }
}

export interface Zone {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * Lightweight frame differencing inside the strumming zone. Runs on every camera frame
 * (requestVideoFrameCallback) at 160×120. Each sample is stamped on the take timeline.
 */
export class MotionTracker {
  private canvas = document.createElement('canvas');
  private c2d: CanvasRenderingContext2D;
  private prev: Float32Array | null = null;
  private running = false;
  private recording = false;
  samples: MotionSample[] = [];
  /** Most recent frame's energy, for the live "movement in zone" meter. */
  liveEnergy = 0;
  liveBrightness = 0;
  zone: Zone;

  constructor(
    private video: HTMLVideoElement,
    zone: Zone,
    private toTakeTime: (perfMs: number) => number,
  ) {
    this.canvas.width = 160;
    this.canvas.height = 120;
    this.c2d = this.canvas.getContext('2d', { willReadFrequently: true })!;
    this.zone = zone;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    const step = (now: number, meta?: VideoFrameCallbackMetadata) => {
      if (!this.running) return;
      const m = meta as (VideoFrameCallbackMetadata & { captureTime?: number }) | undefined;
      this.process(m?.captureTime ?? m?.presentationTime ?? now);
      this.schedule(step);
    };
    this.schedule(step);
  }

  private schedule(step: (now: number, meta?: VideoFrameCallbackMetadata) => void) {
    if ('requestVideoFrameCallback' in this.video) this.video.requestVideoFrameCallback(step);
    else requestAnimationFrame((t) => step(t));
  }

  stop(): void {
    this.running = false;
  }

  beginRecording(): void {
    this.samples = [];
    this.recording = true;
  }

  endRecording(): MotionSample[] {
    this.recording = false;
    return this.samples;
  }

  private process(perfMs: number): void {
    if (this.video.readyState < 2) return;
    const W = 160;
    const H = 120;
    this.c2d.drawImage(this.video, 0, 0, W, H);
    const img = this.c2d.getImageData(0, 0, W, H).data;
    const x0 = Math.floor(this.zone.x * W);
    const y0 = Math.floor(this.zone.y * H);
    const x1 = Math.min(W, Math.ceil((this.zone.x + this.zone.w) * W));
    const y1 = Math.min(H, Math.ceil((this.zone.y + this.zone.h) * H));
    const zw = x1 - x0;
    const zh = y1 - y0;
    if (zw <= 2 || zh <= 2) return;
    const cur = new Float32Array(zw * zh);
    let lum = 0;
    for (let y = 0; y < zh; y++) {
      for (let x = 0; x < zw; x++) {
        const i = ((y0 + y) * W + (x0 + x)) * 4;
        const v = 0.299 * img[i] + 0.587 * img[i + 1] + 0.114 * img[i + 2];
        cur[y * zw + x] = v;
        lum += v;
      }
    }
    let count = 0;
    let sy = 0;
    if (this.prev && this.prev.length === cur.length) {
      for (let i = 0; i < cur.length; i++) {
        if (Math.abs(cur[i] - this.prev[i]) > 18) {
          count++;
          sy += Math.floor(i / zw);
        }
      }
    }
    this.prev = cur;
    const energy = count / cur.length;
    this.liveEnergy = energy;
    this.liveBrightness = lum / cur.length;
    if (this.recording) {
      this.samples.push({
        t: this.toTakeTime(perfMs),
        energy,
        cy: count > 0 && energy >= 0.004 ? sy / count / zh : null,
        brightness: this.liveBrightness,
      });
    }
  }
}
