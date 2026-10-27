// Render a strum pattern over a chord progression as guitar audio, for listening ("what should
// this sound like?"). Karplus–Strong strings, voiced from the real chord shapes:
//  - downstrokes hit every sounded string low→high; upstrokes hit the top 3–4 strings high→low,
//    a little softer (as a real hand does);
//  - beat 1 is accented slightly;
//  - a string rings until it's struck again; at a chord change the fretting hand lifts, so
//    everything still ringing is damped;
//  - the loop is seamless: the ringing tail of the last strum wraps around to the start.

import { OPEN_STRINGS_MIDI, type ChordShape } from './chords';
import { pluck, rng, synthClick, CLICK_PEAK_S } from './synth';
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
  clicks: Float32Array<ArrayBuffer>;
  /** Every grid position in the loop (including ghosts), in time order. */
  events: StrumEvent[];
  bars: number;
  barsPerChord: number;
}

/** Bars each chord lasts; 0 means "one full pass of the pattern". Loops stay under this. */
export const MAX_LOOP_BARS = 64;

const DOWN_SPREAD_S = 0.0045;
const UP_SPREAD_S = 0.0035;
const DAMP_S = 0.025;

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
  type Hit = { at: number; level: number; midi: number };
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
    const base = (down ? (onBeatOne ? 1 : 0.85) : 0.62) * (1 + 0.06 * rand());
    strings.forEach((s, k) => {
      const at = Math.round((e.time + k * (down ? DOWN_SPREAD_S : UP_SPREAD_S)) * sr);
      // Strings later in the sweep are hit a little softer.
      hits[s].push({ at, level: base * (1 - 0.05 * k), midi: OPEN_STRINGS_MIDI[s] + (ch.frets[s] as number) });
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
      // Low strings sustain longer than high ones; the pitch correction offsets KS's half-sample delay.
      const decay = 0.9975 + 0.0015 * Math.min(1, 110 / f);
      const tone = pluck(f * (1 + 0.5 / (sr / f)), sr, len / sr, rand, decay);
      for (let k = 0; k < tone.length; k++) {
        const env = k > end - h.at ? 1 - (k - (end - h.at)) / fade : 1;
        guitar[(h.at + k) % n] += tone[k] * h.level * 0.18 * Math.max(0, env);
      }
    });
  }
  // Gentle low-pass for a rounder acoustic tone, then normalise.
  const a = Math.exp((-2 * Math.PI * 5200) / sr);
  let y = 0;
  for (let k = 0; k < n; k++) guitar[k] = y = (1 - a) * guitar[k] + a * y;
  let peak = 0;
  for (let k = 0; k < n; k++) peak = Math.max(peak, Math.abs(guitar[k]));
  const g = 0.7 / (peak || 1);
  for (let k = 0; k < n; k++) guitar[k] *= g;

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
  return { sampleRate: sr, loopSeconds, guitar, clicks, events, bars, barsPerChord };
}
