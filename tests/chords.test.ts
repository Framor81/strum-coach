import { describe, expect, it } from 'vitest';
import { CHORDS, MY_LIST, CHORD_BY_ID, chordMidi, pitchClassName } from '../src/core/chords';

describe('chord library', () => {
  it('every shape sounds exactly its chord tones', () => {
    for (const ch of CHORDS) {
      const sounded = new Set(chordMidi(ch).map(pitchClassName));
      expect([...sounded].sort(), ch.id).toEqual([...new Set(ch.tones)].sort());
    }
  });

  it('every fretted string has a finger and open/muted strings have none', () => {
    for (const ch of CHORDS) {
      ch.frets.forEach((f, s) => {
        if (f === 'x' || f === 0) expect(ch.fingers[s], `${ch.id} string ${s}`).toBe(0);
        else expect(ch.fingers[s], `${ch.id} string ${s}`).toBeGreaterThan(0);
      });
      expect(ch.frets).toHaveLength(6);
    }
  });

  it('includes the requested chords', () => {
    for (const id of MY_LIST) expect(CHORD_BY_ID.has(id)).toBe(true);
    expect(CHORD_BY_ID.get('Amaj7')!.aliases).toContain('AM7');
    expect(CHORD_BY_ID.get('Em')!.aliases).toContain('Eminor');
  });

  it('has unique ids and distinct note sets', () => {
    expect(new Set(CHORDS.map((c) => c.id)).size).toBe(CHORDS.length);
    const keys = CHORDS.map((c) => chordMidi(c).join(','));
    expect(new Set(keys).size).toBe(CHORDS.length);
  });
});

import { PROGRESSIONS } from '../src/core/progressions';
describe('progression presets', () => {
  it('only use chords from the library', () => {
    for (const p of PROGRESSIONS) for (const id of p.chords) expect(CHORD_BY_ID.has(id), `${p.id}: ${id}`).toBe(true);
  });
});

import { findChord, parseChordList } from '../src/core/chords';
describe('typed chord names', () => {
  it('understands names, aliases and common spellings', () => {
    expect(findChord('AM7')?.id).toBe('Amaj7');
    expect(findChord('Am')?.id).toBe('Am');
    expect(findChord('Eminor')?.id).toBe('Em');
    expect(findChord('emin')?.id).toBe('Em');
    expect(findChord('dmaj7')?.id).toBe('Dmaj7');
    expect(findChord('A#')?.id).toBe('Bb');
  });
  it('parses a list and reports unknown names', () => {
    const r = parseChordList('A, A, Amaj7 Dmaj7 → D7 Zz9');
    expect(r.chords.map((c) => c.id)).toEqual(['A', 'A', 'Amaj7', 'Dmaj7', 'D7']);
    expect(r.unknown).toEqual(['Zz9']);
  });
});
