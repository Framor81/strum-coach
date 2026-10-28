// Render a strum pattern over a chord progression as guitar audio, for listening ("what should
// this sound like?"). The acoustic-guitar voice is in guitarSynth.ts; this file decides who plays
// what and when, voiced from the real chord shapes:
//  - downstrokes hit every sounded string low→high; upstrokes hit the top 3–4 strings high→low,
//    a little softer and brighter, picked nearer the bridge (as a real hand does);
//  - harder strums sweep the strings faster; every strum varies a little in force and speed;
//  - beat 1 is accented slightly;
//  - a string rings until it's struck again; at a chord change the fretting hand lifts, so
//    everything still ringing is damped;
//  - the loop is seamless: the ringing tail of the last strum wraps around to the start.

import { OPEN_STRINGS_MIDI, type ChordShape } from './chords';
import { applyBody, pickScrape, roomReverb, strikeString } from './guitarSynth';
import { rng, synthClick, CLICK_PEAK_S } from './synth';
import type { StrumMark, SlotsPerBar } from './strumText';

export interface StrumEvent {
  /** Seconds from the start of the loop. */
  time: number;
  /** Position within the pattern (0 … pattern length − 1). */
  slot: number;
  /** Bar number within the loop. */
  bar: number;
  chordIdx: number;
  mark: StrumMark;
}

export interface RenderedStrumming {
  sampleRate: number;
  loopSeconds: number;
  /** Guitar and metronome are separate so their volumes can change while playing. */
  guitar: Float32Array<ArrayBuffer>;
  /** The room's reverb on the guitar (wet only), left and right, played under the dry guitar. */
  room: [Float32Array<ArrayBuffer>, Float32Array<ArrayBuffer>];
  clicks: Float32Array<ArrayBuffer>;
  /** Every grid position in the loop (including ghosts), in time order. */
  events: StrumEvent[];
  bars: number;
  barsPerChord: number;
}

/** Bars each chord lasts; 0 means "one full pass of the pattern". Loops stay under this. */
export const MAX_LOOP_BARS = 64;

const DAMP_S = 0.03;

export function renderStrumming(opts: {
  sampleRate: number;
  slots: StrumMark[];
  slotsPerBar: SlotsPerBar;
  bpm: number;
  chords: ChordShape[];
  barsPerChord: number;
  seed?: number;
}): RenderedStrumming {
  const { sampleRate: sr, slots, slotsPerBar, bpm } = opts;
  const chords = opts.chords.length ? opts.chords : [];
  const patternBars = Math.max(1, Math.round(slots.length / slotsPerBar));
  const barsPerChord = opts.barsPerChord > 0 ? opts.barsPerChord : patternBars;
  // Smallest loop that ends with both the pattern and the progression back at their start.
  const chordBars = Math.max(1, chords.length) * barsPerChord;
  let bars = chordBars;
  while (bars % patternBars !== 0 && bars < MAX_LOOP_BARS) bars += chordBars;
  const slotS = 60 / bpm / (slotsPerBar / 4);
  // Keep the loop (and its memory) bounded: at most 64 bars or two minutes.
  bars = Math.min(bars, MAX_LOOP_BARS, Math.max(patternBars, Math.floor(120 / (slotS * slotsPerBar))));
  const total = bars * slotsPerBar;
  const loopSeconds = total * slotS;
  const n = Math.round(loopSeconds * sr);
  const rand = rng(opts.seed ?? 11);

  const events: StrumEvent[] = [];
  for (let i = 0; i < total; i++) {
    const bar = Math.floor(i / slotsPerBar);
    events.push({ time: i * slotS, slot: i % slots.length, bar, chordIdx: chords.length ? Math.floor(bar / barsPerChord) % chords.length : -1, mark: slots[i % slots.length] });
  }

  // Each string's hits: start sample, level. A hit lasts until the next hit on that string or a chord change.
  type Hit = { at: number; level: number; midi: number; pick: number };
  const hits: Hit[][] = [[], [], [], [], [], []];
  const dampAt: number[][] = [[], [], [], [], [], []];
  let prevChord = -2;
  for (const e of events) {
    if (e.chordIdx !== prevChord && prevChord !== -2) for (const d of dampAt) d.push(Math.round(e.time * sr));
    prevChord = e.chordIdx;
    if (!e.mark || e.chordIdx < 0) continue;
    const ch = chords[e.chordIdx];
    const sounded = ch.frets.map((f, s) => (f === 'x' ? -1 : s)).filter((s) => s >= 0);
    const down = e.mark === 'D';
    // Upstrokes catch the top few strings; downstrokes all of them.
    const strings = down ? sounded : sounded.slice(-Math.min(sounded.length, 3 + (rand() > 0.3 ? 1 : 0))).reverse();
    const onBeatOne = e.slot % slotsPerBar === 0;
    const base = Math.min(1, (down ? (onBeatOne ? 0.95 : 0.82) : 0.6) * (1 + 0.08 * rand()));
    // A harder strum crosses the strings faster: about 25 ms across six strings when gentle, 15 ms when hard.
    const spread = (down ? 0.0062 - 0.0032 * base : 0.0042) * (1 + 0.15 * rand());
    const pick = down ? 0.14 + 0.02 * rand() : 0.09 + 0.01 * rand();
    strings.forEach((s, k) => {
      const at = Math.round((e.time + k * spread) * sr);
      // Strings later in the sweep are hit a little softer.
      hits[s].push({ at, level: base * (1 - 0.05 * k), midi: OPEN_STRINGS_MIDI[s] + (ch.frets[s] as number), pick });
    });
  }

  const guitar = new Float32Array(n);
  const ring = Math.round(3 * sr);
  const fade = Math.round(DAMP_S * sr);
  for (let s = 0; s < 6; s++) {
    const list = hits[s].sort((a, b) => a.at - b.at);
    list.forEach((h, i) => {
      // Stops at the next hit on this string, the next chord change, or after 3 s; wraps the loop.
      const nextHit = i + 1 < list.length ? list[i + 1].at : list.length ? list[0].at + n : Infinity;
      const nextDamp = [...dampAt[s], ...dampAt[s].map((d) => d + n)].find((d) => d > h.at) ?? Infinity;
      const end = Math.min(nextHit, nextDamp, h.at + ring);
      const len = Math.max(1, end - h.at + fade);
      const f = 440 * Math.pow(2, (h.midi - 69) / 12);
      // Low strings ring longer: about 7 s on the low E, 4 s on the high e.
      const tone = strikeString({ freq: f, sampleRate: sr, samples: len, velocity: h.level, pickPosition: h.pick, t60: 7 * Math.pow(82.4 / f, 0.35), rand });
      for (let k = 0; k < tone.length; k++) {
        const env = k > end - h.at ? 1 - (k - (end - h.at)) / fade : 1;
        guitar[(h.at + k) % n] += tone[k] * 0.18 * Math.max(0, env);
      }
      const scrape = pickScrape(sr, h.level, rand);
      for (let k = 0; k < scrape.length; k++) guitar[(h.at + k) % n] += scrape[k] * 0.05;
    });
  }
  applyBody(guitar, sr);
  // Only the harshest top end is rolled off: the strings are already shaped by the pick.
  const a = Math.exp((-2 * Math.PI * 9000) / sr);
  let y = 0;
  for (let k = 0; k < n; k++) guitar[k] = y = (1 - a) * guitar[k] + a * y;
  let peak = 0;
  for (let k = 0; k < n; k++) peak = Math.max(peak, Math.abs(guitar[k]));
  // Peaks are sharper than the old tone's (real pick attacks), so this lands at a similar loudness.
  const g = 0.9 / (peak || 1);
  for (let k = 0; k < n; k++) guitar[k] *= g;
  const room = roomReverb(guitar, sr);

  // Metronome on each beat (higher on beat 1), aligned so the click peaks on the beat.
  const clicks = new Float32Array(n);
  const hi = synthClick(sr, 1000, 0.55);
  const lo = synthClick(sr, 760, 0.42);
  const peakOff = Math.round(CLICK_PEAK_S * sr);
  for (let b = 0; b < bars * 4; b++) {
    const buf = b % 4 === 0 ? hi : lo;
    const at = Math.round(b * (60 / bpm) * sr) - peakOff;
    for (let k = 0; k < buf.length; k++) clicks[(((at + k) % n) + n) % n] += buf[k];
  }
  return { sampleRate: sr, loopSeconds, guitar, room, clicks, events, bars, barsPerChord };
}
