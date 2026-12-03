// Random strum patterns at three difficulties, for "give me something new to practice".
//
// A pattern is built one beat at a time. Each beat is a down position then an up position:
//   "D-" down only · "DU" down-up · "-U" skipped down, up (syncopation) · "--" a silent beat
//   "X-" / "XU" a slap on the down position (hard only)
//
// Easy:   one bar, only the standard patterns everyone learns first (downs and ups only).
// Medium: downs and ups only, usually two bars, with syncopation (skipped downbeats); bar 2 is a
//         variation of bar 1. Includes "D D U U DU U DU U DU".
// Hard:   two bars that don't simply repeat, more syncopation and silent beats, accents on some
//         strokes, and often slaps (x) on the backbeat (2 and 4).

import { SLOTS_PER_BAR, cleanMarks, patternText, type Stroke, type StrokeMark } from './patterns';

export type Difficulty = 'easy' | 'medium' | 'hard';
export const DIFFICULTIES: Difficulty[] = ['easy', 'medium', 'hard'];

export interface GeneratedPattern {
  strokes: Stroke[];
  marks: StrokeMark[];
  difficulty: Difficulty;
  /** The pattern as letters, e.g. "D DU U DU". */
  text: string;
}

type Beat = 'D-' | 'DU' | '-U' | '--' | 'X-' | 'XU';

/** Standard first patterns (one bar, four beats each). */
const EASY: Beat[][] = [
  ['D-', 'D-', 'D-', 'D-'], // four downs
  ['D-', 'DU', 'D-', 'DU'], // D DU D DU
  ['DU', 'DU', 'DU', 'DU'], // straight eighths
  ['D-', 'DU', '-U', 'DU'], // D DU UDU, the folk-pop strum
  ['D-', 'D-', 'DU', 'DU'], // D D DU DU
  ['D-', 'DU', 'DU', 'DU'], // D DU DU DU
];

/** Well-known medium patterns, mixed in with generated ones. */
const MEDIUM_KNOWN: Beat[][] = [
  ['D-', 'DU', '-U', 'DU', '-U', 'DU', '-U', 'DU'], // D D U U DU U DU U DU
  ['D-', 'DU', '-U', 'DU', 'D-', 'DU', '-U', 'D-'], // folk pop, ending on a down
  ['D-', '-U', '-U', 'DU', 'D-', '-U', '-U', 'DU'], // island strum
  ['DU', '-U', 'DU', '-U', 'DU', '-U', 'DU', 'DU'],
];

const pick = <T>(rand: () => number, items: readonly T[]) => items[Math.floor(rand() * items.length) % items.length];
function weighted<T>(rand: () => number, items: [T, number][]): T {
  let r = rand() * items.reduce((a, [, w]) => a + w, 0);
  for (const [v, w] of items) if ((r -= w) <= 0) return v;
  return items[items.length - 1][0];
}

function toPattern(beats: Beat[], accents: Set<number>, difficulty: Difficulty): GeneratedPattern {
  const strokes: Stroke[] = [];
  const marks: StrokeMark[] = [];
  for (const b of beats) {
    for (const c of b) {
      strokes.push(c === '-' ? 'ghost' : 'strum');
      marks.push(c === 'X' ? 'slap' : null);
    }
  }
  for (const i of accents) if (strokes[i] === 'strum' && marks[i] !== 'slap') marks[i] = 'accent';
  const clean = cleanMarks(strokes, marks);
  return { strokes, marks: clean, difficulty, text: patternText(strokes, clean) };
}

const strumCount = (beats: Beat[]) => beats.join('').replace(/-/g, '').length;
const syncopations = (beats: Beat[]) => beats.filter((b) => b === '-U').length;

/** Bar 2 as a variation of bar 1: `changes` beats swapped for others (never beat 1 for a two-bar phrase start). */
function vary(rand: () => number, bar: Beat[], changes: number, cells: [Beat, number][]): Beat[] {
  const out = [...bar];
  const spots = [1, 2, 3].sort(() => rand() - 0.5).slice(0, changes);
  for (const i of spots) {
    let next = bar[i];
    for (let t = 0; t < 8 && next === bar[i]; t++) next = weighted(rand, cells);
    out[i] = next;
  }
  return out;
}

function medium(rand: () => number): Beat[] {
  if (rand() < 0.3) return pick(rand, MEDIUM_KNOWN);
  const cells: [Beat, number][] = [['D-', 2], ['DU', 3], ['-U', 2.5], ['--', 0.3]];
  for (;;) {
    const bar: Beat[] = [weighted(rand, [['D-', 2], ['DU', 1]]), weighted(rand, cells), weighted(rand, cells), weighted(rand, cells)];
    const twoBars = rand() < 0.75;
    const beats = twoBars ? [...bar, ...vary(rand, bar, 1 + Math.floor(rand() * 2), cells)] : bar;
    const perBar = strumCount(beats) / (beats.length / 4);
    // Busier and more syncopated than easy, but not a wall of notes.
    if (syncopations(beats) >= 1 && perBar >= 4 && perBar <= 7 && !beats.some((b, i) => b === '--' && beats[i + 1] === '--')) return beats;
  }
}

function hard(rand: () => number): { beats: Beat[]; accents: Set<number> } {
  const cells: [Beat, number][] = [['D-', 1.5], ['DU', 2], ['-U', 3], ['--', 0.8]];
  const slaps = rand() < 0.6;
  for (;;) {
    const bar1: Beat[] = [weighted(rand, [['D-', 1], ['DU', 1.5], ['-U', 0.5]]), weighted(rand, cells), weighted(rand, cells), weighted(rand, cells)];
    // Bar 2 differs in at least two beats, so the phrase doesn't just repeat.
    const bar2 = vary(rand, bar1, 2 + Math.floor(rand() * 2), cells);
    const beats = [...bar1, ...bar2];
    if (slaps) {
      // Slaps on the backbeat (2 and 4), the classic percussive chop; keep the up after it most of the time.
      for (const i of [1, 3, 5, 7]) if (rand() < 0.75) beats[i] = rand() < 0.65 ? 'XU' : 'X-';
    }
    if (syncopations(beats) < 2 || strumCount(beats) < 8) continue;
    // Accents on 1–3 audible strokes, favouring the "&"s, which is what makes them hard to place.
    const audible = beats.flatMap((b, i) => [...b].map((c, k) => (c === 'D' || c === 'U' ? i * 2 + k : -1))).filter((i) => i >= 0);
    const offbeats = audible.filter((i) => i % 2 === 1);
    const accents = new Set<number>();
    const want = 1 + Math.floor(rand() * 3);
    for (let t = 0; t < 20 && accents.size < want; t++) accents.add(pick(rand, offbeats.length && rand() < 0.7 ? offbeats : audible));
    return { beats, accents };
  }
}

/** A random pattern at `difficulty`. `avoid` (pattern text) is skipped so "next" is never the same as now. */
export function generatePattern(difficulty: Difficulty, rand: () => number = Math.random, avoid?: string): GeneratedPattern {
  for (let attempt = 0; ; attempt++) {
    const p =
      difficulty === 'easy'
        ? toPattern(pick(rand, EASY), new Set(), 'easy')
        : difficulty === 'medium'
          ? toPattern(medium(rand), new Set(), 'medium')
          : (({ beats, accents }) => toPattern(beats, accents, 'hard'))(hard(rand));
    if (p.text !== avoid || attempt > 20) return p;
  }
}

/** How many bars a generated pattern spans. */
export const generatedBars = (p: GeneratedPattern) => p.strokes.length / SLOTS_PER_BAR;
