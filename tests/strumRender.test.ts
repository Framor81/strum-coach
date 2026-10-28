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

import type { Brightness, GuitarKind } from '../src/core/strumRender';
describe('every guitar sound', () => {
  const p = parseStrumText('D D U U DU U DU U DU');
  const kinds: GuitarKind[] = ['acoustic', 'electric'];
  const levels: Brightness[] = ['warm', 'medium', 'bright'];
  for (const kind of kinds)
    for (const brightness of levels)
      it(`${kind} / ${brightness}: strums audible, ghosts silent, chords recognisable`, () => {
        const r = renderStrumming({ sampleRate: SR, slots: p.slots, slotsPerBar: 8, bpm: 119, chords, barsPerChord: 0, tone: { kind, brightness } });
        expect(r.guitar.every(Number.isFinite) && r.room.every((c) => c.every(Number.isFinite))).toBe(true);
        const { onsets } = detectOnsets(r.guitar, { sampleRate: SR });
        const expected = r.events.filter((e) => e.mark).map((e) => e.time);
        expect(expected.filter((t) => onsets.some((o) => Math.abs(o.time - t) < 0.03)).length / expected.length).toBeGreaterThan(0.9);
        const ghosts = r.events.filter((e) => !e.mark).map((e) => e.time);
        expect(onsets.filter((o) => ghosts.some((t) => Math.abs(o.time - t) < 0.02)).length).toBeLessThanOrEqual(1);
        const barS = 4 * (60 / 119);
        for (const [bar, id] of [[0, 'A'], [4, 'Amaj7'], [6, 'Dmaj7'], [8, 'D7']] as const) {
          const from = Math.round((bar * barS + 0.08) * SR);
          expect(judgeChord(analyzeChord(r.guitar.slice(from, from + Math.round(0.6 * SR)), SR), CHORD_BY_ID.get(id)!).verdict, `${id}`).not.toBe('wrong');
        }
      });
});

describe('brightness', () => {
  it('warm < medium < bright, for both guitars', () => {
    const p = parseStrumText('D DU UDU');
    const hf = (kind: GuitarKind, brightness: Brightness) => {
      const g = renderStrumming({ sampleRate: SR, slots: p.slots, slotsPerBar: 8, bpm: 100, chords: [CHORD_BY_ID.get('G')!], barsPerChord: 0, tone: { kind, brightness } }).guitar;
      let d = 0, e = 0;
      for (let i = 1; i < g.length; i++) { d += (g[i] - g[i - 1]) ** 2; e += g[i] ** 2; }
      return d / e;
    };
    for (const kind of ['acoustic', 'electric'] as const) {
      expect(hf(kind, 'warm')).toBeLessThan(hf(kind, 'medium'));
      expect(hf(kind, 'medium')).toBeLessThan(hf(kind, 'bright'));
    }
  });
});

describe('slaps and accents in the Listen guitar', () => {
  it('a slap sounds (an attack, no chord ringing after it) and an accent is louder', () => {
    const p = parseStrumText('D XU >U DU');
    const opts = { sampleRate: SR, slots: p.slots, slotsPerBar: 8 as const, bpm: 90, chords: [CHORD_BY_ID.get('G')!], barsPerChord: 0, accents: p.accents };
    const r = renderStrumming(opts);
    const slot = 60 / 90 / 2;
    const { onsets } = detectOnsets(r.guitar, { sampleRate: SR });
    expect(onsets.some((o) => Math.abs(o.time - 2 * slot) < 0.03)).toBe(true); // the slap on beat 2
    const peak = (t: number) => Math.max(...r.guitar.slice(Math.round(t * SR), Math.round((t + 0.06) * SR)).map(Math.abs));
    const plain = renderStrumming({ ...opts, accents: undefined });
    const peakPlain = (t: number) => Math.max(...plain.guitar.slice(Math.round(t * SR), Math.round((t + 0.06) * SR)).map(Math.abs));
    expect(peak(5 * slot) / peak(7 * slot)).toBeGreaterThan(1.2 * (peakPlain(5 * slot) / peakPlain(7 * slot))); // accented 3& vs plain 4&
  });
});

import { renderStrumKit } from '../src/core/strumRender';
describe('strum kit for playing along', () => {
  it('accents louder than plain strums, ups lighter than downs, the slap short and dry', () => {
    const kit = renderStrumKit({ sampleRate: SR, chord: CHORD_BY_ID.get('G')! });
    const rms = (x: Float32Array, a = 0, b = 0.25) => Math.sqrt(x.slice(Math.round(a * SR), Math.round(b * SR)).reduce((t, v) => t + v * v, 0) / ((b - a) * SR));
    expect(rms(kit['>D'])).toBeGreaterThan(rms(kit.D) * 1.2);
    expect(rms(kit['>U'])).toBeGreaterThan(rms(kit.U) * 1.2);
    expect(rms(kit.U)).toBeLessThan(rms(kit.D));
    expect(rms(kit.X, 0.4, 1)).toBeLessThan(rms(kit.D, 0.4, 1) * 0.3); // nothing rings after a slap
    expect(judgeChord(analyzeChord(kit.D.slice(Math.round(0.08 * SR), Math.round(0.7 * SR)), SR), CHORD_BY_ID.get('G')!).verdict).not.toBe('wrong');
  });
});
