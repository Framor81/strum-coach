// Built-in chord progressions for progression practice. Chord ids refer to the chord library.

export interface Progression {
  id: string;
  name: string;
  /** Chord ids in order; repeats allowed. */
  chords: string[];
  note?: string;
}

export const PROGRESSIONS: Progression[] = [
  { id: 'pop-g', name: 'Pop in G (I–V–vi–IV)', chords: ['G', 'D', 'Em', 'C'], note: 'The most common progression in pop.' },
  { id: 'pop-c', name: 'Pop in C (I–V–vi–IV)', chords: ['C', 'G', 'Am', 'F'], note: 'Same progression in C; the F is a barre chord.' },
  { id: 'pop-d', name: 'Pop in D (I–V–vi–IV)', chords: ['D', 'A', 'Bm', 'G'], note: 'Same progression in D; Bm is a barre chord.' },
  { id: 'fifties', name: "50s in C (I–vi–IV–V)", chords: ['C', 'Am', 'F', 'G'] },
  { id: 'folk-g', name: 'Folk in G (I–IV–V)', chords: ['G', 'C', 'D', 'G'] },
  { id: 'minor-am', name: 'Minor in Am (i–VI–III–VII)', chords: ['Am', 'F', 'C', 'G'] },
  { id: 'two-five-one', name: 'Jazz ii–V–I in C', chords: ['Dm7', 'G7', 'Cmaj7'] },
  { id: 'blues-a', name: '12-bar blues in A', chords: ['A7', 'A7', 'A7', 'A7', 'D7', 'D7', 'A7', 'A7', 'E7', 'D7', 'A7', 'E7'], note: 'One chord per bar; repeated chords are re-strums.' },
  { id: 'canon-d', name: 'Canon in D', chords: ['D', 'A', 'Bm', 'F#m', 'G', 'D', 'G', 'A'] },
  { id: 'your-list', name: 'Your chords (A → Amaj7 → Dmaj7 → D7 → Em)', chords: ['A', 'Amaj7', 'Dmaj7', 'D7', 'Em'] },
];
