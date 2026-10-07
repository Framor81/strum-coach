// Copies MediaPipe's WASM runtime into public/ so the hand tracker loads from this app (no CDN).
import { cpSync, existsSync, mkdirSync } from 'node:fs';
const from = 'node_modules/@mediapipe/tasks-vision/wasm';
const to = 'public/mediapipe/wasm';
if (existsSync(from)) {
  mkdirSync(to, { recursive: true });
  cpSync(from, to, { recursive: true });
  console.log('copied MediaPipe wasm →', to);
}
