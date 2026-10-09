import type { HandObs } from '../core/fretboard';

// Hand tracking for the visual chord check, using MediaPipe's Hand Landmarker (Apache-2.0).
// The WASM runtime is served from this app (public/mediapipe/wasm). The ~8 MB model is downloaded
// once from Google's model storage the first time the camera check is turned on, then cached by the
// browser. Video frames are processed in the browser and never uploaded.

const MODEL_URL = 'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/latest/hand_landmarker.task';
const RATE_HZ = 12;
const KEEP_S = 4;

export interface HandFrame {
  /** performance.now() when the frame was analysed. */
  at: number;
  /** One entry per detected hand: 21 landmarks in normalized, un-mirrored image coordinates, plus which hand. */
  hands: HandObs[];
}

type Landmarker = {
  detectForVideo(v: HTMLVideoElement, ts: number): { landmarks: { x: number; y: number }[][]; handedness?: { categoryName: string; score: number }[][] };
  close(): void;
};

export class HandTracker {
  state: 'off' | 'loading' | 'ready' | 'error' = 'off';
  error = '';
  frames: HandFrame[] = [];
  private landmarker: Landmarker | null = null;
  private timer = 0;
  private video: HTMLVideoElement | null = null;

  async start(video: HTMLVideoElement, onState: () => void): Promise<void> {
    this.video = video;
    if (!this.landmarker) {
      this.state = 'loading';
      onState();
      try {
        const { FilesetResolver, HandLandmarker } = await import('@mediapipe/tasks-vision');
        const fileset = await FilesetResolver.forVisionTasks(`${import.meta.env.BASE_URL}mediapipe/wasm`);
        const opts = (delegate: 'GPU' | 'CPU') => ({ baseOptions: { modelAssetPath: MODEL_URL, delegate }, runningMode: 'VIDEO' as const, numHands: 2 });
        this.landmarker = (await HandLandmarker.createFromOptions(fileset, opts('GPU')).catch(() => HandLandmarker.createFromOptions(fileset, opts('CPU')))) as unknown as Landmarker;
      } catch (e) {
        this.state = 'error';
        this.error = `Couldn't load the hand-tracking model: ${(e as Error).message}`;
        onState();
        return;
      }
    }
    this.state = 'ready';
    onState();
    clearInterval(this.timer);
    this.timer = window.setInterval(() => this.tick(), 1000 / RATE_HZ);
  }

  stop(): void {
    clearInterval(this.timer);
    this.timer = 0;
    this.frames = [];
    if (this.state === 'ready') this.state = 'off';
  }

  private tick() {
    const v = this.video;
    if (!v || !this.landmarker || v.readyState < 2) return;
    const at = performance.now();
    try {
      const r = this.landmarker.detectForVideo(v, at);
      this.frames.push({
        at,
        hands: r.landmarks.map((h, i) => {
          // MediaPipe labels handedness as if the image were mirrored (selfie view). We pass the
          // camera's un-mirrored frames, so its "Left" is the player's actual right hand.
          const label = r.handedness?.[i]?.[0];
          const hand = label && label.score > 0.6 ? (label.categoryName === 'Left' ? 'right' : 'left') : undefined;
          return { lm: h.map((p) => ({ x: p.x, y: p.y })), hand };
        }),
      });
    } catch {
      return;
    }
    while (this.frames.length && this.frames[0].at < at - KEEP_S * 1000) this.frames.shift();
  }

  /** Frames analysed between two performance.now() times. */
  between(from: number, to: number): HandFrame[] {
    return this.frames.filter((f) => f.at >= from && f.at <= to);
  }

  latest(): HandFrame | null {
    return this.frames[this.frames.length - 1] ?? null;
  }
}
