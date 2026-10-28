// Turn a typed strum pattern like "D D U U DU U DU U DU" into grid positions.
//
// The strumming hand never stops: it goes down on every count and up on every "&" (with eighth
// notes; with sixteenths, down on 1/&, up on e/a). So letters map onto the grid by direction:
// a D lands on the next down position and a U on the next up position. Two Ds in a row therefore
// have a silent (ghost) upstroke between them, which is exactly how the pattern is played.
//
//   D U  → strum, strum (adjacent)        D D  → strum, ghost up, strum
//   X    → a slap (the strumming hand chops the strings), on a down position like D
//   >D   → an accent: ">" before a letter means hit that one harder
//   -    → skip one position (an explicit ghost)
//   |    → jump to the start of the next bar
// Spaces and commas are just for readability.

export type StrumMark = 'D' | 'U' | 'X' | null;
export type SlotsPerBar = 8 | 16;

export interface ParsedStrum {
  /** One entry per grid position; null = ghost (hand moves, strings not hit). */
  slots: StrumMark[];
  slotsPerBar: SlotsPerBar;
  bars: number;
  strokes: number;
  /** Per position: hit this one harder (">" in the text). */
  accents: boolean[];
  /** Characters that aren't D, U, -, | or separators. */
  unknown: string[];
}

export const MAX_PATTERN_BARS = 4;

export function parseStrumText(text: string, slotsPerBar: SlotsPerBar = 8): ParsedStrum {
  const placed: { pos: number; mark: 'D' | 'U' | 'X'; accent: boolean }[] = [];
  const unknown: string[] = [];
  let pos = 0;
  let accent = false;
  for (const ch of text) {
    const c = ch.toUpperCase();
    if (c === 'D' || c === 'U' || c === 'X') {
      const wantEven = c !== 'U'; // slaps land where a downstroke would
      if ((pos % 2 === 0) !== wantEven) pos++; // ghost stroke in the other direction
      placed.push({ pos, mark: c, accent: accent && c !== 'X' });
      accent = false;
      pos++;
    } else if (c === '>') accent = true;
    else if (c === '-' || c === '_' || c === '.') pos++;
    else if (c === '|' || c === '/') pos = Math.ceil(pos / slotsPerBar) * slotsPerBar;
    else if (!/[\s,;]/.test(c)) unknown.push(ch);
  }
  const bars = Math.min(MAX_PATTERN_BARS, Math.max(1, Math.ceil(pos / slotsPerBar)));
  const slots: StrumMark[] = new Array(bars * slotsPerBar).fill(null);
  const accents: boolean[] = new Array(bars * slotsPerBar).fill(false);
  let strokes = 0;
  for (const p of placed) {
    if (p.pos >= slots.length) break;
    slots[p.pos] = p.mark;
    accents[p.pos] = p.accent;
    strokes++;
  }
  return { slots, slotsPerBar, bars, strokes, accents, unknown: [...new Set(unknown)] };
}

/** Write a grid back as text, one bar per group: "D-DU-UDU" (">" before accents, X for slaps). */
export function strumToText(slots: StrumMark[], slotsPerBar: SlotsPerBar, accents: readonly boolean[] = []): string {
  const bars: string[] = [];
  for (let b = 0; b < slots.length; b += slotsPerBar)
    bars.push(slots.slice(b, b + slotsPerBar).map((m, i) => (m ? `${accents[b + i] ? '>' : ''}${m}` : '-')).join(''));
  return bars.join(' | ');
}

/** Count labels for one bar: 1 & 2 & … or 1 e & a 2 e & a …. */
export function countLabels(slotsPerBar: SlotsPerBar): string[] {
  const per = slotsPerBar / 4;
  const sub = per === 2 ? ['', '&'] : ['', 'e', '&', 'a'];
  return Array.from({ length: slotsPerBar }, (_, i) => (i % per === 0 ? String(i / per + 1) : sub[i % per]));
}
