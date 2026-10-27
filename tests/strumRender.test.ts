import { describe, expect, it } from 'vitest';
import { CHORD_BY_ID } from '../src/core/chords';
import { analyzeChord, judgeChord } from '../src/core/chordModel';
import { detectOnsets } from '../src/core/onsets';
import { renderStrumming } from '../src/core/strumRender';
import { parseStrumText } from '../src/core/strumText';

const SR = 48000;
const chords = ['A', 'A', 'Amaj7', 'Dmaj7', 'D7'].map((id) => CHORD_BY_ID.get(id)!);

describe('strum rendering', () => {
  const p = parseStrumText('D D U U DU U DU U DU');
  const r = renderStrumming({ sampleRate: SR, slots: p.slots, slotsPerBar: 8, bpm: 119, chords, barsPerChord: 0 });

  it('loops the pattern once per chord (2-bar pattern × 5 chords = 10 bars)', () => {
    expect(r.bars).toBe(10);
    expect(r.loopSeconds).toBeCloseTo(10 * 4 * (60 / 119), 6);
    expect(r.events.filter((e) => e.mark).length).toBe(12 * 5);
    expect(r.events.filter((e) => e.slot === 0).map((e) => e.chordIdx)).toEqual([0, 1, 2, 3, 4]);
  });

  it('puts an audible strum at every D/U and nowhere else', () => {
    const { onsets } = detectOnsets(r.guitar, { sampleRate: SR });
    const expected = r.events.filter((e) => e.mark).map((e) => e.time);
    const matched = expected.filter((t) => onsets.some((o) => Math.abs(o.time - t) < 0.03));
    expect(matched.length / expected.length).toBeGreaterThan(0.9);
    const ghosts = r.events.filter((e) => !e.mark).map((e) => e.time);
    const falseHits = onsets.filter((o) => ghosts.some((t) => Math.abs(o.time - t) < 0.02));
    expect(falseHits.length).toBeLessThanOrEqual(1);
  });

  it('sounds like the chords it claims (checked with the chord model)', () => {
    const barS = 4 * (60 / 119);
    for (const [bar, id] of [[0, 'A'], [4, 'Amaj7'], [6, 'Dmaj7'], [8, 'D7']] as const) {
      const from = Math.round((bar * barS + 0.08) * SR);
      const seg = r.guitar.slice(from, from + Math.round(0.6 * SR));
      expect(judgeChord(analyzeChord(seg, SR), CHORD_BY_ID.get(id)!).verdict, `${id} at bar ${bar}`).not.toBe('wrong');
    }
  });

  it('can change chord every bar regardless of pattern length', () => {
    const r1 = renderStrumming({ sampleRate: 8000, slots: p.slots, slotsPerBar: 8, bpm: 119, chords: chords.slice(1), barsPerChord: 1 });
    expect(r1.bars).toBe(4);
    expect(r1.events.filter((e) => e.slot % 8 === 0).map((e) => e.chordIdx)).toEqual([0, 1, 2, 3]);
  });
});
