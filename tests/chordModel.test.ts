import { describe, expect, it } from 'vitest';
import { CHORDS, CHORD_BY_ID, MY_LIST, chordMidi, type ChordShape } from '../src/core/chords';
import { analyzeChord, judgeChord } from '../src/core/chordModel';
import { renderTake, synthChord } from '../src/core/synth';

const SR = 48000;
/** The ringing part of a synthesized strum, as the app analyses it (80–750 ms after the attack). */
function strum(ch: ChordShape, opts: { seed?: number; detuneCents?: number; jitterCents?: number; noise?: number; levels?: number[] } = {}) {
  const x = synthChord(SR, chordMidi(ch), { seconds: 1.2, ...opts });
  const n = renderTake({ sampleRate: SR, seconds: 1.2, strums: [], noiseLevel: opts.noise ?? 0.002, seed: opts.seed ?? 1 });
  for (let i = 0; i < x.length; i++) x[i] += n[i];
  return x.subarray(Math.round(0.08 * SR), Math.round(0.75 * SR));
}

describe('chord recognition model', () => {
  it('recognises every chord in the library (clean)', () => {
    CHORDS.forEach((ch, i) => {
      const j = judgeChord(analyzeChord(strum(ch, { seed: 17 + i }), SR), ch);
      expect(j.verdict, ch.id).toBe('correct');
    });
  });

  it('still recognises chords on an out-of-tune guitar with noise', () => {
    CHORDS.forEach((ch, i) => {
      const j = judgeChord(analyzeChord(strum(ch, { seed: 40 + i, detuneCents: -35, jitterCents: 6, noise: 0.01 }), SR), ch);
      expect(j.verdict, ch.id).toBe('correct');
    });
  });

  it('never accepts the wrong chord within the requested list (A, Amaj7, Dmaj7, D7, Em)', () => {
    const list = MY_LIST.map((id) => CHORD_BY_ID.get(id)!);
    list.forEach((played, i) => {
      const a = analyzeChord(strum(played, { seed: 70 + i, detuneCents: 15, jitterCents: 5 }), SR);
      for (const expected of list) {
        const v = judgeChord(a, expected).verdict;
        if (expected === played) expect(v, `${played.id} as itself`).toBe('correct');
        else expect(v, `${played.id} judged as ${expected.id}`).toBe('wrong');
      }
    });
  });

  it('names the chord it heard when the wrong one is played', () => {
    const a = analyzeChord(strum(CHORD_BY_ID.get('D7')!, { seed: 3 }), SR);
    const j = judgeChord(a, CHORD_BY_ID.get('Dmaj7')!);
    expect(j.verdict).toBe('wrong');
    expect(j.best.chord.id).toBe('D7');
    expect(j.reason).toMatch(/Sounded more like D7/);
  });

  it('reports heard pitch classes that match the chord', () => {
    const a = analyzeChord(strum(CHORD_BY_ID.get('Amaj7')!, { seed: 9 }), SR);
    const strong = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'].filter((_, i) => a.heard[i] > 0.3);
    expect(strong.sort()).toEqual(['A', 'C#', 'E', 'G#'].sort());
  });

  it('is unsure (not wrong) about room noise with no chord', () => {
    const noise = renderTake({ sampleRate: SR, seconds: 0.7, strums: [], noiseLevel: 0.02, seed: 4 });
    const j = judgeChord(analyzeChord(noise, SR), CHORD_BY_ID.get('A')!);
    expect(j.verdict).toBe('unsure');
  });

  it('points out a string that did not ring', () => {
    // A shape with the B string (C#, the chord's 3rd) muted. A string whose note is also an
    // overtone of a lower string (e.g. the high e in A) can't be detected this way.
    const ch = CHORD_BY_ID.get('A')!;
    const j = judgeChord(analyzeChord(strum(ch, { seed: 5, levels: [1, 1, 1, 0, 1] }), SR), ch);
    expect(j.verdict).not.toBe('correct');
    expect(j.quietStrings).toContain(4);
  });
});
