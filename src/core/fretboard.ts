import { STRING_NAMES, type ChordShape } from './chords';

// Camera fretboard geometry for the visual finger check.
//
// The player taps four points on the camera image: the nut and the 5th fret, each at the low-E and
// the high-e string. That defines a perspective mapping (homography) between the image and a flat
// fretboard plane with coordinates:
//   u = distance from the nut as a fraction of the scale length (fret f sits at u = 1 − 2^(−f/12))
//   v = string index (0 = low E … 5 = high e)
// Fingertips from a hand-landmark model are mapped into that plane to estimate which string and
// fret each finger is on. Frets get closer together up the neck, and using u keeps that exact.

export interface Pt {
  x: number;
  y: number;
}

/** Calibration taps in normalized, un-mirrored camera coordinates (0–1). */
export interface FretboardCalibration {
  nutLow: Pt;
  nutHigh: Pt;
  fret5High: Pt;
  fret5Low: Pt;
}

export const fretToU = (f: number) => 1 - Math.pow(2, -f / 12);
export const uToFret = (u: number) => -12 * Math.log2(Math.max(1e-6, 1 - u));
const U5 = fretToU(5);

type Mat3 = number[]; // row-major 3×3

/** Homography mapping 4 source points to 4 destination points (direct linear transform). */
export function homography(src: Pt[], dst: Pt[]): Mat3 {
  // Solve A h = b for h = [h0..h7], h8 = 1.
  const A: number[][] = [];
  const b: number[] = [];
  for (let i = 0; i < 4; i++) {
    const { x, y } = src[i];
    const { x: X, y: Y } = dst[i];
    A.push([x, y, 1, 0, 0, 0, -X * x, -X * y]);
    b.push(X);
    A.push([0, 0, 0, x, y, 1, -Y * x, -Y * y]);
    b.push(Y);
  }
  const h = solve(A, b);
  return [...h, 1];
}

function solve(A: number[][], b: number[]): number[] {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    [M[c], M[p]] = [M[p], M[c]];
    if (Math.abs(M[c][c]) < 1e-12) throw new Error('Degenerate calibration points');
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r][c] / M[c][c];
      for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  return M.map((row, i) => row[n] / row[i]);
}

export function apply(H: Mat3, p: Pt): Pt {
  const w = H[6] * p.x + H[7] * p.y + H[8];
  return { x: (H[0] * p.x + H[1] * p.y + H[2]) / w, y: (H[3] * p.x + H[4] * p.y + H[5]) / w };
}

/** Image → fretboard plane (u, v) and back. */
export function fretboardMaps(cal: FretboardCalibration) {
  const plane = [
    { x: 0, y: 0 },
    { x: 0, y: 5 },
    { x: U5, y: 5 },
    { x: U5, y: 0 },
  ];
  const img = [cal.nutLow, cal.nutHigh, cal.fret5High, cal.fret5Low];
  const toPlane = homography(img, plane);
  const toImage = homography(plane, img);
  return {
    /** Image point → { fret (continuous; 0 = nut), string (continuous; 0 = low E) }. */
    locate(p: Pt): { fret: number; string: number; u: number } {
      const q = apply(toPlane, p);
      return { fret: uToFret(q.x), string: q.y, u: q.x };
    },
    /** Fretboard position (fret wire f, string s) → image point. */
    project(fret: number, string: number): Pt {
      return apply(toImage, { x: fretToU(fret), y: string });
    },
  };
}

// MediaPipe hand landmark indices of the fingertips: thumb 4, index 8, middle 12, ring 16, pinky 20.
export const TIP_INDEX: Record<number, number> = { 1: 8, 2: 12, 3: 16, 4: 20, 5: 4 };
const FINGER_WORD: Record<number, string> = { 1: 'index', 2: 'middle', 3: 'ring', 4: 'pinky', 5: 'thumb' };

export interface FingerObservation {
  finger: number;
  /** Median position over the frames analysed (continuous). */
  fret: number;
  string: number;
  frames: number;
}

export interface FingerCheck {
  finger: number;
  expected: { string: number; fret: number };
  observed: FingerObservation | null;
  status: 'ok' | 'off' | 'not-seen';
  text: string;
}

export interface VisualCheck {
  verdict: 'match' | 'mismatch' | 'unclear';
  fingers: FingerCheck[];
  summary: string;
}

export const VISUAL_RULES = {
  /** A finger is on the right string if within ±0.6 of a string spacing. */
  stringTolerance: 0.6,
  /** Fretting finger sits between wire n−1 and n; allow this much slack past either wire. */
  fretSlack: 0.35,
  /** Need this many frames with the hand found for a confident verdict. */
  minFrames: 3,
};

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  return s[s.length >> 1];
}

/** One detected hand: 21 landmarks, and which hand it is if the tracker was confident. */
export interface HandObs {
  lm: Pt[];
  hand?: 'left' | 'right';
}

/** Palm landmarks (wrist and the four knuckles) — steadier than fingertips for locating the hand. */
const PALM = [0, 5, 9, 13, 17];
/** The fretting hand's palm sits under the first frets; the strumming hand's is out by the body. */
const MAX_PALM_FRET = 9;

/**
 * Choose the fretting hand in one frame, or null. A hand qualifies only if its palm lies by the
 * calibrated part of the neck (≤ fret 9, within a few string-widths of the strings) and ≥ 2 of its
 * fingertips are on the fingerboard. Among qualifying hands, the one with more fingertips on the
 * neck wins; the reported left/right label breaks ties. The strumming hand, whose palm
 * is over the body, is never used.
 */
export function pickFrettingHand(hands: HandObs[], cal: FretboardCalibration, frettingHand: 'left' | 'right' = 'left'): HandObs | null {
  const maps = fretboardMaps(cal);
  let best: { h: HandObs; score: number } | null = null;
  for (const h of hands) {
    const palm = PALM.map((i) => h.lm[i]).filter(Boolean);
    if (!palm.length) continue;
    const c = maps.locate({ x: palm.reduce((a, p) => a + p.x, 0) / palm.length, y: palm.reduce((a, p) => a + p.y, 0) / palm.length });
    if (!(c.u > -0.15 && c.fret <= MAX_PALM_FRET && c.string > -5 && c.string < 10)) continue;
    let tips = 0;
    for (const idx of Object.values(TIP_INDEX)) {
      const p = h.lm[idx];
      if (!p) continue;
      const loc = maps.locate(p);
      if (loc.u > -0.03 && loc.u < fretToU(8) && loc.string > -1 && loc.string < 6) tips++;
    }
    if (tips < 2) continue;
    // Left/right is only a tie-break: palm position is the more reliable signal.
    const score = tips + (h.hand === frettingHand ? 1 : h.hand ? -1 : 0);
    if (!best || score > best.score) best = { h, score };
  }
  return best?.h ?? null;
}

/** Fingertip positions of the fretting hand over several frames. */
export function frettingTips(
  frames: HandObs[][],
  cal: FretboardCalibration,
  frettingHand: 'left' | 'right' = 'left',
): { perFinger: Map<number, { fret: number; string: number }[]>; framesWithHand: number } {
  const maps = fretboardMaps(cal);
  const perFinger = new Map<number, { fret: number; string: number }[]>();
  let framesWithHand = 0;
  for (const hands of frames) {
    const h = pickFrettingHand(hands, cal, frettingHand);
    if (!h) continue;
    framesWithHand++;
    for (const [finger, idx] of Object.entries(TIP_INDEX)) {
      const p = h.lm[idx];
      if (!p) continue;
      const loc = maps.locate(p);
      if (!perFinger.has(Number(finger))) perFinger.set(Number(finger), []);
      perFinger.get(Number(finger))!.push({ fret: loc.fret, string: loc.string });
    }
  }
  return { perFinger, framesWithHand };
}

/** Compare observed fingertips (from several frames) with the chord's fingering. */
export function checkFingers(shape: ChordShape, perFinger: Map<number, { fret: number; string: number }[]>, framesWithHand: number): VisualCheck {
  const R = VISUAL_RULES;
  // Expected placement per finger: for a barre, the finger's tip sits on the highest barred string.
  const expected = new Map<number, { string: number; fret: number }>();
  shape.frets.forEach((f, s) => {
    const finger = shape.fingers[s];
    if (typeof f !== 'number' || f === 0 || !finger) return;
    const prev = expected.get(finger);
    if (!prev || s > prev.string) expected.set(finger, { string: s, fret: f });
  });
  const fingers: FingerCheck[] = [...expected.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([finger, exp]) => {
      const obs = perFinger.get(finger);
      const word = FINGER_WORD[finger];
      const where = (s: number, f: number) => `${STRING_NAMES[Math.min(5, Math.max(0, Math.round(s)))]} string, fret ${Math.max(0, Math.ceil(f))}`;
      if (!obs || obs.length < Math.min(R.minFrames, framesWithHand) || !framesWithHand) {
        return { finger, expected: exp, observed: null, status: 'not-seen', text: `${word} finger not clearly visible` };
      }
      const o: FingerObservation = { finger, fret: median(obs.map((x) => x.fret)), string: median(obs.map((x) => x.string)), frames: obs.length };
      const stringOk = Math.abs(o.string - exp.string) <= R.stringTolerance;
      const fretOk = o.fret > exp.fret - 1 - R.fretSlack && o.fret <= exp.fret + R.fretSlack;
      if (stringOk && fretOk) return { finger, expected: exp, observed: o, status: 'ok', text: `${word} finger on ${where(exp.string, exp.fret)} ✓` };
      return {
        finger,
        expected: exp,
        observed: o,
        status: 'off',
        text: `${word} finger looks like it's on the ${where(o.string, o.fret)} (should be ${where(exp.string, exp.fret)})`,
      };
    });
  const seen = fingers.filter((f) => f.status !== 'not-seen');
  const off = fingers.filter((f) => f.status === 'off');
  let verdict: VisualCheck['verdict'];
  let summary: string;
  if (framesWithHand < R.minFrames || seen.length < Math.ceil(fingers.length / 2)) {
    verdict = 'unclear';
    summary = framesWithHand < R.minFrames ? "Couldn't see your fretting hand clearly." : "Couldn't see enough of your fingers to check.";
  } else if (off.length) {
    verdict = 'mismatch';
    summary = off.map((f) => f.text).join('; ') + '.';
  } else {
    verdict = 'match';
    summary = `Finger placement matches the diagram${seen.length < fingers.length ? ' (for the fingers that were visible)' : ''}.`;
  }
  return { verdict, fingers, summary };
}
