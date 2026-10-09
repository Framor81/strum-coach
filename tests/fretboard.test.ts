import { describe, expect, it } from 'vitest';
import { CHORD_BY_ID } from '../src/core/chords';
import { checkFingers, fretboardMaps, frettingTips, fretToU, homography, apply, pickFrettingHand, TIP_INDEX, type FretboardCalibration, type HandObs, type Pt } from '../src/core/fretboard';

// A tilted, perspective-distorted fretboard as a camera might see it.
const cal: FretboardCalibration = {
  nutLow: { x: 0.22, y: 0.62 },
  nutHigh: { x: 0.2, y: 0.42 },
  fret5High: { x: 0.52, y: 0.45 },
  fret5Low: { x: 0.55, y: 0.7 },
};
const maps = fretboardMaps(cal);

/** Fake hand landmarks with fingertips placed where a finger fretting (string, fret) would be. */
function hand(placements: Record<number, [number, number]>, jitter = 0, which: 'left' | 'right' = 'left'): HandObs {
  // Palm just below the neck around fret 2–3, where a fretting hand's palm sits.
  const palm = maps.project(2.5, -1.5);
  const lm: Pt[] = Array.from({ length: 21 }, () => ({ ...palm }));
  for (const [finger, [s, f]] of Object.entries(placements)) {
    // Fingertip sits between wire f−1 and f, nearer the higher wire (just behind the fret).
    const p = maps.project(f - 0.3, s);
    lm[TIP_INDEX[Number(finger)]] = { x: p.x + jitter, y: p.y - jitter };
  }
  return { lm, hand: which };
}

/** A strumming hand: palm over the body (far up the neck, past fret 15), fingertips wherever given. */
function strummingHand(tipsAt?: Pt): HandObs {
  const palm = maps.project(18, 2.5);
  const lm: Pt[] = Array.from({ length: 21 }, () => ({ ...palm }));
  if (tipsAt) for (const idx of Object.values(TIP_INDEX)) lm[idx] = { ...tipsAt };
  return { lm, hand: 'right' };
}

describe('fretboard geometry', () => {
  it('maps the calibration points exactly', () => {
    const H = homography(
      [cal.nutLow, cal.nutHigh, cal.fret5High, cal.fret5Low],
      [{ x: 0, y: 0 }, { x: 0, y: 5 }, { x: fretToU(5), y: 5 }, { x: fretToU(5), y: 0 }],
    );
    const p = apply(H, cal.fret5High);
    expect(p.x).toBeCloseTo(fretToU(5), 6);
    expect(p.y).toBeCloseTo(5, 6);
  });

  it('round-trips string and fret positions through the camera image (frets shrink up the neck)', () => {
    for (const [s, f] of [[0, 1], [2, 2], [4, 3], [5, 7]]) {
      const loc = maps.locate(maps.project(f, s));
      expect(loc.string).toBeCloseTo(s, 4);
      expect(loc.fret).toBeCloseTo(f, 4);
    }
  });
});

describe('visual finger check', () => {
  const amaj7 = CHORD_BY_ID.get('Amaj7')!; // x02120: D2 middle, G1 index, B2 ring
  const frames = (p: Record<number, [number, number]>, n = 5) => Array.from({ length: n }, (_, i) => [hand(p, (i % 3) * 0.002)]);

  it('confirms correct finger placement', () => {
    const t = frettingTips(frames({ 2: [2, 2], 1: [3, 1], 3: [4, 2] }), cal);
    const r = checkFingers(amaj7, t.perFinger, t.framesWithHand);
    expect(r.verdict).toBe('match');
    expect(r.fingers.every((f) => f.status === 'ok')).toBe(true);
  });

  it('names a finger on the wrong string', () => {
    // Ring finger one string too high (on high e instead of B).
    const t = frettingTips(frames({ 2: [2, 2], 1: [3, 1], 3: [5, 2] }), cal);
    const r = checkFingers(amaj7, t.perFinger, t.framesWithHand);
    expect(r.verdict).toBe('mismatch');
    expect(r.summary).toMatch(/ring finger looks like it's on the e string, fret 2 \(should be B string, fret 2\)/);
  });

  it('names a finger on the wrong fret', () => {
    const t = frettingTips(frames({ 2: [2, 2], 1: [3, 2], 3: [4, 2] }), cal);
    const r = checkFingers(amaj7, t.perFinger, t.framesWithHand);
    expect(r.verdict).toBe('mismatch');
    expect(r.summary).toMatch(/index finger .* fret 2 \(should be G string, fret 1\)/);
  });

  it('says unclear when no hand is on the neck', () => {
    const t = frettingTips([[], [], []], cal);
    expect(t.framesWithHand).toBe(0);
    const r = checkFingers(amaj7, t.perFinger, t.framesWithHand);
    expect(r.verdict).toBe('unclear');
  });

  it('ignores the strumming hand even when its fingertips overlap the neck in the image', () => {
    // Strumming-hand fingertips projected right onto the fingerboard (e.g. reaching across), palm by the body.
    const sneaky = strummingHand(maps.project(2, 3));
    expect(pickFrettingHand([sneaky], cal)).toBeNull();
    const t = frettingTips(Array.from({ length: 4 }, () => [sneaky]), cal);
    expect(t.framesWithHand).toBe(0);
  });

  it('uses left/right only to break ties', () => {
    const a = hand({ 2: [2, 2], 1: [3, 1], 3: [4, 2] }, 0, 'right');
    const b = hand({ 2: [2, 2], 1: [3, 1], 3: [4, 2] }, 0, 'left');
    expect(pickFrettingHand([a, b], cal, 'left')).toBe(b);
    expect(pickFrettingHand([a, b], cal, 'right')).toBe(a);
  });

  it('picks the fretting hand when both hands are visible', () => {
    const t = frettingTips(Array.from({ length: 4 }, () => [strummingHand(), hand({ 2: [2, 2], 1: [3, 1], 3: [4, 2] })]), cal);
    expect(t.framesWithHand).toBe(4);
    expect(checkFingers(amaj7, t.perFinger, t.framesWithHand).verdict).toBe('match');
  });
});
