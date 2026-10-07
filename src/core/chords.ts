// Chord library: standard open-position shapes (plus F and Bm barre shapes).
// Strings are listed low → high: E A D G B e. Frets: 'x' = don't play, 0 = open.
// Fingers: 1 index, 2 middle, 3 ring, 4 pinky (0 = no finger).

export type Fret = number | 'x';
export type Finger = 0 | 1 | 2 | 3 | 4;

export interface ChordShape {
  id: string;
  name: string;
  /** Other common spellings, e.g. "AM7" for Amaj7. */
  aliases: string[];
  group: ChordGroup;
  frets: Fret[];
  fingers: Finger[];
  /** Barre: one finger presses several strings at `fret` (string indices inclusive, low E = 0). */
  barre?: { fret: number; from: number; to: number; finger: Finger };
  /** Pitch classes that define the chord (root first), for validation and feedback. */
  tones: string[];
}

export type ChordGroup = 'Major' | 'Minor' | 'Dominant 7' | 'Major 7' | 'Minor 7' | 'Sus & add';
export const GROUPS: ChordGroup[] = ['Major', 'Minor', 'Dominant 7', 'Major 7', 'Minor 7', 'Sus & add'];

export const OPEN_STRINGS_MIDI = [40, 45, 50, 55, 59, 64]; // E2 A2 D3 G3 B3 E4
export const STRING_NAMES = ['E', 'A', 'D', 'G', 'B', 'e'];
export const PITCH_CLASSES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

const c = (id: string, name: string, group: ChordGroup, frets: string, fingers: string, tones: string, extra: Partial<ChordShape> = {}): ChordShape => ({
  id,
  name,
  aliases: [],
  group,
  frets: [...frets].map((f) => (f === 'x' ? 'x' : Number(f))),
  fingers: [...fingers].map((f) => Number(f) as Finger),
  tones: tones.split(' '),
  ...extra,
});

export const CHORDS: ChordShape[] = [
  // Major
  c('A', 'A', 'Major', 'x02220', '001230', 'A C# E'),
  c('C', 'C', 'Major', 'x32010', '032010', 'C E G'),
  c('D', 'D', 'Major', 'xx0232', '000132', 'D F# A'),
  c('E', 'E', 'Major', '022100', '023100', 'E G# B'),
  c('F', 'F', 'Major', '133211', '134211', 'F A C', { barre: { fret: 1, from: 0, to: 5, finger: 1 } }),
  c('G', 'G', 'Major', '320003', '210003', 'G B D'),
  // Minor
  c('Am', 'Am', 'Minor', 'x02210', '002310', 'A C E', { aliases: ['A minor'] }),
  c('Bm', 'Bm', 'Minor', 'x24432', '013421', 'B D F#', { aliases: ['B minor'], barre: { fret: 2, from: 1, to: 5, finger: 1 } }),
  c('Dm', 'Dm', 'Minor', 'xx0231', '000231', 'D F A', { aliases: ['D minor'] }),
  c('Em', 'Em', 'Minor', '022000', '023000', 'E G B', { aliases: ['E minor', 'Eminor'] }),
  // Dominant 7
  c('A7', 'A7', 'Dominant 7', 'x02020', '002030', 'A C# E G'),
  c('B7', 'B7', 'Dominant 7', 'x21202', '021304', 'B D# F# A'),
  c('C7', 'C7', 'Dominant 7', 'x32310', '032410', 'C E A#'), // common shape omits the 5th (G)
  c('D7', 'D7', 'Dominant 7', 'xx0212', '000213', 'D F# A C'),
  c('E7', 'E7', 'Dominant 7', '020100', '020100', 'E G# B D'),
  c('G7', 'G7', 'Dominant 7', '320001', '320001', 'G B D F'),
  // Major 7
  c('Amaj7', 'Amaj7', 'Major 7', 'x02120', '002130', 'A C# E G#', { aliases: ['AM7', 'AΔ7'] }),
  c('Cmaj7', 'Cmaj7', 'Major 7', 'x32000', '032000', 'C E G B', { aliases: ['CM7'] }),
  c('Dmaj7', 'Dmaj7', 'Major 7', 'xx0222', '000123', 'D F# A C#', { aliases: ['DM7'] }),
  c('Emaj7', 'Emaj7', 'Major 7', '021100', '031200', 'E G# B D#', { aliases: ['EM7'] }),
  c('Fmaj7', 'Fmaj7', 'Major 7', 'xx3210', '003210', 'F A C E', { aliases: ['FM7'] }),
  c('Gmaj7', 'Gmaj7', 'Major 7', '320002', '320001', 'G B D F#', { aliases: ['GM7'] }),
  // Minor 7
  c('Am7', 'Am7', 'Minor 7', 'x02010', '002010', 'A C E G'),
  c('Dm7', 'Dm7', 'Minor 7', 'xx0211', '000211', 'D F A C', { barre: { fret: 1, from: 4, to: 5, finger: 1 } }),
  c('Em7', 'Em7', 'Minor 7', '022030', '012030', 'E G B D'),
  // Sus & add
  c('Asus2', 'Asus2', 'Sus & add', 'x02200', '001200', 'A B E'),
  c('Asus4', 'Asus4', 'Sus & add', 'x02230', '001230', 'A D E'),
  c('Dsus2', 'Dsus2', 'Sus & add', 'xx0230', '000130', 'D E A'),
  c('Dsus4', 'Dsus4', 'Sus & add', 'xx0233', '000134', 'D G A'),
  c('Esus4', 'Esus4', 'Sus & add', '022200', '023400', 'E A B'),
  c('Cadd9', 'Cadd9', 'Sus & add', 'x32033', '021034', 'C E G D'),
];

export const CHORD_BY_ID = new Map(CHORDS.map((ch) => [ch.id, ch]));

/** The user's list, saved as a starting set. */
export const MY_LIST = ['A', 'Amaj7', 'Dmaj7', 'D7', 'Em'];

/** MIDI note numbers actually sounded by the shape (muted strings omitted). */
export function chordMidi(ch: ChordShape): number[] {
  return ch.frets.flatMap((f, s) => (f === 'x' ? [] : [OPEN_STRINGS_MIDI[s] + f]));
}

export function pitchClassName(midi: number): string {
  return PITCH_CLASSES[((midi % 12) + 12) % 12];
}

/** Display label, e.g. "Amaj7 (AM7)". */
export function chordLabel(ch: ChordShape): string {
  return ch.aliases.length ? `${ch.name} (${ch.aliases[0]})` : ch.name;
}
