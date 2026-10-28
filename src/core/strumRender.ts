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
import { applyBody, chorus, cleanAmp, lowpass, pickScrape, roomReverb, strikeString } from './guitarSynth';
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
  /** How loud `room` plays under the dry guitar (the electric's chorus lives there too). */
  roomLevel: number;
  clicks: Float32Array<ArrayBuffer>;
  /** Every grid position in the loop (including ghosts), in time order. */
  events: StrumEvent[];
  bars: number;
  barsPerChord: number;
}

/** Bars each chord lasts; 0 means "one full pass of the pattern". Loops stay under this. */
export const MAX_LOOP_BARS = 64;

const DAMP_S = 0.03;

export type GuitarKind = 'acoustic' | 'electric';
export type Brightness = 'warm' | 'medium' | 'bright';
export interface GuitarTone { kind: GuitarKind; brightness: Brightness }
export const DEFAULT_TONE: GuitarTone = { kind: 'acoustic', brightness: 'warm' };

/**
 * `pick` scales the attack's brightness, `topHz` is where the top end rolls off (the acoustic's
 * final filter, the electric amp's speaker cabinet).
 */
const TONES: Record<GuitarKind, Record<Brightness, { pick: number; topHz: number }>> = {
  acoustic: { warm: { pick: 0.62, topHz: 3600 }, medium: { pick: 0.8, topHz: 5600 }, bright: { pick: 1, topHz: 9000 } },
  // A clean neck-pickup tone through a small amp, as in mellow indie (wave to earth, Malcolm Todd).
  electric: { warm: { pick: 0.55, topHz: 2600 }, medium: { pick: 0.7, topHz: 3400 }, bright: { pick: 0.9, topHz: 4800 } },
};

export function renderStrumming(opts: {
  sampleRate: number;
  slots: StrumMark[];
  slotsPerBar: SlotsPerBar;
  bpm: number;
  chords: ChordShape[];
  barsPerChord: number;
  /** Per pattern position: hit harder. */
  accents?: readonly boolean[];
  tone?: GuitarTone;
  seed?: number;
}): RenderedStrumming {
  const tone = opts.tone ?? DEFAULT_TONE;
  const electric = tone.kind === 'electric';
  const voice = TONES[tone.kind][tone.brightness];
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
  const slaps: { at: number; level: number }[] = [];
  for (const e of events) {
    if (e.chordIdx !== prevChord && prevChord !== -2) for (const d of dampAt) d.push(Math.round(e.time * sr));
    prevChord = e.chordIdx;
    if (!e.mark || e.chordIdx < 0) continue;
    if (e.mark === 'X') {
      // A slap stops every string and makes a percussive thump instead of a chord.
      const at = Math.round(e.time * sr);
      for (const d of dampAt) d.push(at);
      slaps.push({ at, level: 0.9 * (1 + 0.08 * rand()) });
      continue;
    }
    const ch = chords[e.chordIdx];
    const sounded = ch.frets.map((f, s) => (f === 'x' ? -1 : s)).filter((s) => s >= 0);
    const down = e.mark === 'D';
    // Upstrokes catch the top few strings; downstrokes all of them.
    const strings = down ? sounded : sounded.slice(-Math.min(sounded.length, 3 + (rand() > 0.3 ? 1 : 0))).reverse();
    const onBeatOne = e.slot % slotsPerBar === 0;
    // The electric is strummed lightly, the way mellow clean parts are played.
    const accented = opts.accents?.[e.slot] ?? false;
    // Plain strums leave headroom so an accent (on any beat) really is harder.
    const base = Math.min(1, (down ? (onBeatOne ? 0.95 : 0.82) : 0.6) * 0.75 * (electric ? 0.85 : 1) * (accented ? 1.5 : 1) * (1 + 0.08 * rand()));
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
      // Electric strings sustain longer (solid body); the neck pickup hears them about a quarter of the way up.
      const note = strikeString({
        freq: f, sampleRate: sr, samples: len, velocity: h.level, pickPosition: h.pick, rand,
        t60: 7 * Math.pow(82.4 / f, 0.35) * (electric ? 1.6 : 1), brightness: voice.pick, pickup: electric ? 0.25 : undefined,
      });
      for (let k = 0; k < note.length; k++) {
        const env = k > end - h.at ? 1 - (k - (end - h.at)) / fade : 1;
        guitar[(h.at + k) % n] += note[k] * 0.18 * Math.max(0, env);
      }
      const scrape = pickScrape(sr, h.level * voice.pick, rand);
      for (let k = 0; k < scrape.length; k++) guitar[(h.at + k) % n] += scrape[k] * (electric ? 0.015 : 0.05);
    });
  }
  for (const sl of slaps) {
    // Palm on the strings: a low thump from the body plus a short, dull burst of string noise.
    const len = Math.round(0.09 * sr);
    let lp = 0;
    for (let k = 0; k < len; k++) {
      const env = Math.exp(-k / (0.012 * sr));
      lp = 0.85 * lp + 0.15 * rand();
      const thump = Math.sin((2 * Math.PI * 95 * k) / sr) * Math.exp(-k / (0.03 * sr));
      guitar[(sl.at + k) % n] += sl.level * (0.22 * thump + 0.5 * lp * env);
    }
  }
  if (electric) cleanAmp(guitar, sr, voice.topHz);
  else {
    applyBody(guitar, sr);
    lowpass(guitar, sr, voice.topHz);
  }
  let peak = 0;
  for (let k = 0; k < n; k++) peak = Math.max(peak, Math.abs(guitar[k]));
  // Peaks are sharper than the old tone's (real pick attacks), so this lands at a similar loudness.
  // The electric's amp compresses it (and its chorus adds a voice), so it peaks lower to sound as loud.
  const g = (electric ? 0.5 : 0.9) / (peak || 1);
  for (let k = 0; k < n; k++) guitar[k] *= g;
  const room = roomReverb(guitar, sr);
  if (electric) {
    // The chorus "wave" plays as a stereo pair around the dry guitar, with a bigger reverb.
    const [cl, cr] = chorus(guitar, sr);
    for (let k = 0; k < n; k++) {
      room[0][k] = 1.3 * room[0][k] + 0.75 * cl[k];
      room[1][k] = 1.3 * room[1][k] + 0.75 * cr[k];
    }
  }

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
  return { sampleRate: sr, loopSeconds, guitar, room, roomLevel: electric ? 0.7 : 0.45, clicks, events, bars, barsPerChord };
}

export type KitHit = 'D' | 'U' | '>D' | '>U' | 'X';
export const KIT_HITS: KitHit[] = ['D', 'U', '>D', '>U', 'X'];
const KIT_SLOT_S = 1.5;

/**
 * Single strums of one chord (down, up, accented down/up, slap), for playing along with a live
 * metronome. They're cut from one render so they share its levels: accents stay louder than plain
 * strums and ups lighter than downs. Each includes the room, mixed to mono. About 1.4 s long; the
 * player damps a strum when the next one starts.
 */
export function renderStrumKit(opts: { sampleRate: number; chord: ChordShape; tone?: GuitarTone }): Record<KitHit, Float32Array<ArrayBuffer>> {
  const sr = opts.sampleRate;
  // One hit per slot, 1.5 s apart (a bar at 20 BPM), in the order of KIT_HITS.
  const slots: StrumMark[] = ['D', 'U', 'D', 'U', 'X', null, null, null];
  const accents = [false, false, true, true, false, false, false, false];
  const r = renderStrumming({ sampleRate: sr, slots, slotsPerBar: 8, bpm: 60 / (2 * KIT_SLOT_S), chords: [opts.chord], barsPerChord: 1, accents, tone: opts.tone, seed: 5 });
  const len = Math.round((KIT_SLOT_S - 0.05) * sr);
  const fade = Math.round(0.04 * sr);
  const kit = {} as Record<KitHit, Float32Array<ArrayBuffer>>;
  KIT_HITS.forEach((hit, i) => {
    const from = Math.round(i * KIT_SLOT_S * sr);
    const out = new Float32Array(len);
    for (let k = 0; k < len; k++) {
      const j = from + k;
      const v = r.guitar[j] + (r.roomLevel * (r.room[0][j] + r.room[1][j])) / 2;
      out[k] = k > len - fade ? (v * (len - k)) / fade : v;
    }
    kit[hit] = out;
  });
  return kit;
}
