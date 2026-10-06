// Strumming patterns for 4/4 with eighth-note subdivisions (8 positions per bar).
// Even positions (1, 2, 3, 4) are downstrokes, odd positions (&) are upstrokes.
// The hand moves on every position; only "strum" positions should make sound.

export type Stroke = 'strum' | 'ghost';
export type Direction = 'down' | 'up';

export const SLOTS_PER_BAR = 8;
export const BEATS_PER_BAR = 4;
export const COUNT_LABELS = ['1', '&', '2', '&', '3', '&', '4', '&'] as const;

export function directionOf(pos: number): Direction {
  return pos % 2 === 0 ? 'down' : 'up';
}

/** Human label for a position, e.g. "2" or "2&". */
export function positionName(pos: number): string {
  const beat = Math.floor(pos / 2) + 1;
  return pos % 2 === 0 ? String(beat) : `${beat}&`;
}

export interface Pattern {
  id: string;
  name: string;
  strokes: Stroke[];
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

export function strokesEqual(a: Stroke[], b: Stroke[]): boolean {
  return a.length === b.length && a.every((s, i) => s === b[i]);
}

export function findPreset(strokes: Stroke[]): Pattern | undefined {
  return PRESETS.find((p) => strokesEqual(p.strokes, strokes));
}

/** Explanation for any pattern, including custom ones. */
export function describePattern(strokes: Stroke[]): { title: string; summary: string; focus: string; stats: string } {
  const preset = findPreset(strokes);
  const strums = strokes.filter((s) => s === 'strum').length;
  const downs = strokes.filter((s, i) => s === 'strum' && directionOf(i) === 'down').length;
  const ups = strums - downs;
  const ghosts = strokes.length - strums;
  const stats = `${strums} audible strum${strums === 1 ? '' : 's'} (${downs} down, ${ups} up) and ${ghosts} ghost stroke${ghosts === 1 ? '' : 's'} per bar`;
  if (preset) return { title: preset.name, summary: preset.summary, focus: preset.focus, stats };

  const ghostNames = strokes.map((s, i) => (s === 'ghost' ? positionName(i) : null)).filter(Boolean);
  const summary =
    ghosts === 0
      ? 'Custom pattern: every position is strummed.'
      : strums === 0
        ? 'Custom pattern: all ghost strokes. Nothing should sound. Use this to practice silent motion (grading needs at least one audible strum).'
        : `Custom pattern: ghost strokes on ${ghostNames.join(', ')}. Your hand keeps moving down on the numbers and up on the "&"s and only touches the strings on the solid positions.`;
  return {
    title: 'Custom pattern',
    summary,
    focus: 'Count out loud and keep the motion continuous through every ghost stroke.',
    stats,
  };
}
