// Strumming patterns for 4/4 with eighth-note subdivisions (8 positions per bar), one or two bars
// long (a 2-bar pattern is 16 strokes: bar 1 then bar 2).
// Even positions (1, 2, 3, 4) are downstrokes, odd positions (&) are upstrokes.
// The hand moves on every position; only "strum" positions should make sound.

export type Stroke = 'strum' | 'ghost';
/**
 * How an audible stroke is played, on top of its timing: an accent is hit harder; a slap ("x") is
 * the strumming hand's palm or fingers hitting the strings for a percussive chop instead of a strum
 * (always on a down position). For timing and grading both are ordinary strums.
 */
export type StrokeMark = 'accent' | 'slap' | null;
export type Direction = 'down' | 'up';

export const SLOTS_PER_BAR = 8;
export const BEATS_PER_BAR = 4;
export const COUNT_LABELS = ['1', '&', '2', '&', '3', '&', '4', '&'] as const;
export const MAX_PATTERN_BARS = 2;

/** How many bars a pattern spans (1 or 2). */
export function patternBars(strokes: readonly unknown[]): number {
  return Math.max(1, Math.round(strokes.length / SLOTS_PER_BAR));
}

export function directionOf(pos: number): Direction {
  return pos % 2 === 0 ? 'down' : 'up';
}

/** Human label for a position, e.g. "2" or "2&"; positions in a pattern's second bar say so ("2& of bar 2"). */
export function positionName(pos: number): string {
  const inBar = pos % SLOTS_PER_BAR;
  const beat = Math.floor(inBar / 2) + 1;
  const name = inBar % 2 === 0 ? String(beat) : `${beat}&`;
  return pos >= SLOTS_PER_BAR ? `${name} of bar ${Math.floor(pos / SLOTS_PER_BAR) + 1}` : name;
}

export interface Pattern {
  id: string;
  name: string;
  strokes: Stroke[];
  marks?: StrokeMark[];
  summary: string;
  focus: string;
}

const S: Stroke = 'strum';
const G: Stroke = 'ghost';

export const PRESETS: Pattern[] = [
  {
    id: 'eighths',
    name: 'Straight eighths',
    strokes: [S, S, S, S, S, S, S, S],
    summary:
      'Every position is strummed: down on the numbers, up on each "&". This builds the steady down-up motion the other patterns use.',
    focus: 'Keep downs and ups evenly spaced. Upstrokes often rush, so listen for even gaps.',
  },
  {
    id: 'downs-ghost-ups',
    name: 'Downs + ghost ups',
    strokes: [S, G, S, G, S, G, S, G],
    summary:
      'Strum only on the numbers. On every "&", bring your hand back up past the strings without touching them.',
    focus: 'Keep your hand moving on the ghost upstrokes. Don\'t stop and wait for the next beat.',
  },
  {
    id: 'upstroke-focus',
    name: 'Upstroke focus',
    strokes: [G, S, G, S, G, S, G, S],
    summary:
      'Only the "&" upstrokes sound. Swing down past the strings on the numbers, then catch them on the way up. This isolates upstroke timing.',
    focus: 'Upstrokes should land exactly halfway between the clicks.',
  },
  {
    id: 'folk',
    name: 'Folk pop (D DU UDU)',
    strokes: [S, G, S, S, G, S, S, S],
    summary:
      'The classic "down, down-up, up-down-up". Beat 3 is a ghost: your hand still moves down but misses the strings, so the "3&" upstroke lands on time.',
    focus: 'The ghost on 3 is the hard part. Keep the motion going and don\'t hit the strings.',
  },
  {
    id: 'ghost-on-3',
    name: 'Ghost on 3',
    strokes: [S, S, S, S, G, S, S, S],
    summary:
      'Straight eighths with one silent downstroke on beat 3. It\'s a gentle introduction to skipping string contact mid-bar.',
    focus: 'Beat 3 should be silent, but your hand still travels down.',
  },
];

/** Two-bar patterns: the second bar answers the first. */
PRESETS.push(
  {
    id: 'folk-two-bar',
    name: 'Folk pop, 2 bars (D DU UDU | U DU UDU)',
    strokes: [S, G, S, S, G, S, S, S, G, S, S, S, G, S, S, S],
    summary:
      'Bar 1 is the classic "D, DU, UDU". Bar 2 skips the downstroke on beat 1 and goes straight into "U, DU, UDU", so the bar line floats. Typed as letters it is "D D U U DU U DU U DU".',
    focus: 'Beat 1 of bar 2 is a ghost: swing down past the strings and catch the "1&" upstroke on time.',
  },
  {
    id: 'downs-then-eighths',
    name: 'Downs, then eighths (2 bars)',
    strokes: [S, G, S, G, S, G, S, G, S, S, S, S, S, S, S, S],
    summary: 'Bar 1 is four downstrokes; bar 2 doubles up into straight eighths. A good builder for switching density without changing the hand motion.',
    focus: 'Your hand moves the same in both bars; only whether it touches the strings on the "&"s changes.',
  },
);

export function strokesEqual(a: Stroke[], b: Stroke[]): boolean {
  return a.length === b.length && a.every((s, i) => s === b[i]);
}

/** Marks for a pattern, as long as its strokes; ghosts can't carry one, and slaps only sit on downs. */
export function cleanMarks(strokes: Stroke[], marks: readonly (StrokeMark | undefined)[] = []): StrokeMark[] {
  return strokes.map((s, i) => {
    const m = marks[i] ?? null;
    if (s === 'ghost' || (m === 'slap' && i % 2 === 1)) return null;
    return m === 'accent' || m === 'slap' ? m : null;
  });
}

export function findPreset(strokes: Stroke[], marks: readonly StrokeMark[] = []): Pattern | undefined {
  const m = cleanMarks(strokes, marks);
  return PRESETS.find((p) => strokesEqual(p.strokes, strokes) && cleanMarks(p.strokes, p.marks).every((x, i) => x === m[i]));
}

/**
 * A pattern as letters, one group per beat: "D DU U DU", bars split by "|". "-" is a beat with
 * both strokes ghosted, ">" marks an accent, "X" a slap.
 */
export function patternText(strokes: Stroke[], marks: readonly StrokeMark[] = []): string {
  const m = cleanMarks(strokes, marks);
  const bars: string[] = [];
  for (let b = 0; b < strokes.length; b += SLOTS_PER_BAR) {
    const beats: string[] = [];
    for (let i = b; i < b + SLOTS_PER_BAR; i += 2) {
      const one = (k: number, letter: string) => (strokes[k] === 'ghost' ? '' : `${m[k] === 'accent' ? '>' : ''}${m[k] === 'slap' ? 'X' : letter}`);
      beats.push(one(i, 'D') + one(i + 1, 'U') || '-');
    }
    bars.push(beats.join(' '));
  }
  return bars.join(' | ');
}

/** Explanation for any pattern, including custom ones. */
export function describePattern(strokes: Stroke[]): { title: string; summary: string; focus: string; stats: string } {
  const preset = findPreset(strokes);
  const strums = strokes.filter((s) => s === 'strum').length;
  const downs = strokes.filter((s, i) => s === 'strum' && directionOf(i) === 'down').length;
  const ups = strums - downs;
  const ghosts = strokes.length - strums;
  const bars = patternBars(strokes);
  const stats = `${strums} audible strum${strums === 1 ? '' : 's'} (${downs} down, ${ups} up) and ${ghosts} ghost stroke${ghosts === 1 ? '' : 's'} ${bars > 1 ? `over ${bars} bars` : 'per bar'}`;
  if (preset) return { title: preset.name, summary: preset.summary, focus: preset.focus, stats };

  const ghostNames = strokes.map((s, i) => (s === 'ghost' ? positionName(i) : null)).filter(Boolean);
  const length = bars > 1 ? `${bars}-bar pattern` : 'pattern';
  const summary =
    ghosts === 0
      ? `Custom ${length}: every position is strummed.`
      : strums === 0
        ? `Custom ${length}: all ghost strokes. Nothing should sound. Use this to practice silent motion (grading needs at least one audible strum).`
        : `Custom ${length}: ghost strokes on ${ghostNames.join(', ')}. Your hand keeps moving down on the numbers and up on the "&"s and only touches the strings on the solid positions.`;
  return {
    title: 'Custom pattern',
    summary,
    focus: 'Count out loud and keep the motion continuous through every ghost stroke.',
    stats,
  };
}
