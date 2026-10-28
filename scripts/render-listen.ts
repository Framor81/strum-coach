// Render the Listen page's default example to a WAV, to hear the guitar outside the browser.
// Usage: npx vite-node scripts/render-listen.ts recordings/listen.wav [pattern] [bpm] [chords] [acoustic|electric] [warm|medium|bright]

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { parseChordList } from '../src/core/chords';
import { renderStrumming, type Brightness, type GuitarKind } from '../src/core/strumRender';
import { parseStrumText } from '../src/core/strumText';

const [out, pattern = 'D D U U DU U DU U DU', bpm = '119', chordText = 'A A Amaj7 Dmaj7 D7', kind = 'acoustic', brightness = 'warm'] = process.argv.slice(2);
if (!out) throw new Error('usage: render-listen.ts <out.wav> [pattern] [bpm] [chords]');

const sr = 48000;
const strum = parseStrumText(pattern);
const t0 = performance.now();
const r = renderStrumming({ sampleRate: sr, slots: strum.slots, slotsPerBar: strum.slotsPerBar, bpm: Number(bpm), chords: parseChordList(chordText).chords, barsPerChord: 0, tone: { kind: kind as GuitarKind, brightness: brightness as Brightness } });
const ms = performance.now() - t0;

// Stereo, mixed like the Listen page plays it (dry guitar + room), twice through so the loop's
// wrap-around is audible too. Older renders without a room come out as plain stereo of the dry guitar.
const n = r.guitar.length;
const [roomL, roomR] = (r as { room?: [Float32Array, Float32Array] }).room ?? [new Float32Array(n), new Float32Array(n)];
const roomLevel = (r as { roomLevel?: number }).roomLevel ?? 0;
const bytes = n * 2 * 2 * 2;
const wav = Buffer.alloc(44 + bytes);
const header: [string | number, number, 'str' | 'u32' | 'u16'][] = [
  ['RIFF', 0, 'str'], [36 + bytes, 4, 'u32'], ['WAVE', 8, 'str'], ['fmt ', 12, 'str'], [16, 16, 'u32'], [1, 20, 'u16'], [2, 22, 'u16'],
  [sr, 24, 'u32'], [sr * 4, 28, 'u32'], [4, 32, 'u16'], [16, 34, 'u16'], ['data', 36, 'str'], [bytes, 40, 'u32'],
];
for (const [v, at, kind] of header) {
  if (kind === 'str') wav.write(v as string, at);
  else if (kind === 'u32') wav.writeUInt32LE(v as number, at);
  else wav.writeUInt16LE(v as number, at);
}
const pcm = (v: number) => Math.round(Math.max(-1, Math.min(1, v)) * 32767);
for (let pass = 0; pass < 2; pass++)
  for (let i = 0; i < n; i++) {
    const at = 44 + (pass * n + i) * 4;
    wav.writeInt16LE(pcm(0.8 * (r.guitar[i] + roomLevel * roomL[i])), at);
    wav.writeInt16LE(pcm(0.8 * (r.guitar[i] + roomLevel * roomR[i])), at + 2);
  }
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, wav);
console.log(`${out}: ${(2 * r.loopSeconds).toFixed(1)} s stereo (loop played twice), rendered in ${ms.toFixed(0)} ms`);
