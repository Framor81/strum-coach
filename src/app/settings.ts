import { CHORD_BY_ID, MY_LIST } from '../core/chords';
import { cleanMarks } from '../core/patterns';
import type { FretboardCalibration } from '../core/fretboard';
import { CLICK_PITCHES, type ClickPitch } from '../core/onsets';
import { PRESETS, type Stroke } from '../core/patterns';
import { MAX_BPM, MIN_BPM, clamp } from '../core/timing';
import type { Zone } from './media';

export interface Settings {
  bpm: number;
  bars: number;
  strokes: Stroke[];
  clickSound: boolean; // false = silent (visual-only) metronome
  clickPitch: ClickPitch;
  clickOnAnd: boolean;
  clickVolume: number;
  flash: boolean;
  camera: boolean;
  /** User latency adjustment added on top of the automatic estimate (ms). */
  offsetMs: number;
  zone: Zone;
  mirror: boolean;
  /** Extra audio output delay the browser doesn't report (ms), from the sync check. */
  outputDelayMs: number;
  /** Arrow colours: down/up. */
  arrowPalette: 'green-red' | 'amber-blue';
  chords: ChordSettings;
  /** Accents and slaps for `strokes` (same length; null = a plain stroke). */
  strokeMarks: import('../core/patterns').StrokeMark[];
  /** Off = plain practice: the guide plays, nothing is recorded or scored. */
  grading: boolean;
  /**
   * The Listen guitar during practice (never while recording): 'along' plays every stroke with you;
   * 'example' plays each new pattern first, then leaves you to play it from memory.
   */
  practiceGuitar: 'off' | 'along' | 'example';
  /** Random patterns: difficulty, and in plain practice how many bars before moving to the next (0 = when you choose). */
  random: { difficulty: 'easy' | 'medium' | 'hard'; changeEvery: 0 | 4 | 8 };
  /** Audio input: 'auto' (a USB guitar if plugged in, else the default mic) or a deviceId. */
  inputDevice: string;
  /** Label saved with a chosen device, to find it again if its id changes. */
  inputLabel: string;
  listen: ListenSettings;
}

/** The Listen page: hear a typed strum pattern played over chords. */
export interface ListenSettings {
  /** Pattern as typed, e.g. "D D U U DU U DU U DU". */
  pattern: string;
  slotsPerBar: 8 | 16;
  bpm: number;
  /** Chords as typed, e.g. "A A Amaj7 Dmaj7 D7". */
  chords: string;
  /** Bars per chord; 0 = one full pass of the pattern. */
  barsPerChord: number;
  click: boolean;
  guitarVolume: number;
  guitar: 'acoustic' | 'electric';
  brightness: 'warm' | 'medium' | 'bright';
  /** Random patterns on Listen: difficulty, loops before the next one (0 = when you choose), and hear-then-play. */
  random: { difficulty: 'easy' | 'medium' | 'hard'; changeAfter: 0 | 1 | 2 | 4; yourTurn: boolean };
}

export interface ChordSettings {
  /** 'chosen' = the chords you picked; 'random' = a random handful from the whole library. */
  source: 'chosen' | 'random';
  chosen: string[];
  randomCount: number;
  /** 'weak' = adaptive: chords you get wrong more often come up more often. */
  order: 'shuffle' | 'in-order' | 'weak';
  hideFingering: boolean;
  autoAdvance: boolean;
  /** Named chord sets you saved (e.g. for a song). */
  sets: { name: string; ids: string[] }[];
  /** Check finger placement with the camera (supplements the audio verdict). */
  cameraCheck: boolean;
  /** Four tapped fretboard points (camera coordinates), or null until set up. */
  fretboard: FretboardCalibration | null;
  /** The hand on the neck; the other (strumming) hand is ignored by the camera check. */
  frettingHand: 'left' | 'right';
  /** 'single' = one chord at a time; 'progression' = play a sequence of chords in order, looping. */
  mode: 'single' | 'progression';
  /** The progression being practised (chord ids, repeats allowed). */
  progression: string[];
  /** Named progressions you saved. */
  savedProgressions: { name: string; ids: string[] }[];
}

export const BAR_CHOICES = [2, 4, 8, 12, 16];

const DEFAULTS: Settings = {
  bpm: 80,
  bars: 4,
  strokes: [...PRESETS[3].strokes],
  clickSound: true,
  clickPitch: 'low',
  clickOnAnd: false,
  clickVolume: 0.8,
  flash: true,
  camera: true,
  offsetMs: 0,
  zone: { x: 0.3, y: 0.2, w: 0.4, h: 0.6 },
  mirror: true,
  arrowPalette: 'green-red',
  outputDelayMs: 0,
  inputDevice: 'auto',
  inputLabel: '',
  strokeMarks: Array(8).fill(null),
  grading: true,
  practiceGuitar: 'off',
  random: { difficulty: 'easy', changeEvery: 4 },
  listen: { pattern: 'D D U U DU U DU U DU', slotsPerBar: 8, bpm: 119, chords: 'A A Amaj7 Dmaj7 D7', barsPerChord: 0, click: true, guitarVolume: 0.9, guitar: 'acoustic', brightness: 'warm', random: { difficulty: 'easy', changeAfter: 2, yourTurn: false } },
  chords: {
    source: 'chosen',
    chosen: [...MY_LIST],
    randomCount: 4,
    order: 'shuffle',
    hideFingering: false,
    autoAdvance: true,
    sets: [{ name: 'My list', ids: [...MY_LIST] }],
    cameraCheck: false,
    fretboard: null,
    frettingHand: 'left',
    mode: 'single',
    progression: ['G', 'D', 'Em', 'C'],
    savedProgressions: [],
  },
};

const KEY = 'strum-coach.settings.v1';

export function loadSettings(): Settings {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return structuredClone(DEFAULTS);
    const s = { ...structuredClone(DEFAULTS), ...JSON.parse(raw) } as Settings;
    s.bpm = clamp(Math.round(s.bpm) || DEFAULTS.bpm, MIN_BPM, MAX_BPM);
    if (!BAR_CHOICES.includes(s.bars)) s.bars = DEFAULTS.bars;
    if (!Array.isArray(s.strokes) || (s.strokes.length !== 8 && s.strokes.length !== 16) || s.strokes.some((x) => x !== 'strum' && x !== 'ghost')) s.strokes = [...DEFAULTS.strokes];
    if (s.arrowPalette !== 'green-red' && s.arrowPalette !== 'amber-blue') s.arrowPalette = DEFAULTS.arrowPalette;
    if (!(s.clickPitch in CLICK_PITCHES)) s.clickPitch = DEFAULTS.clickPitch;
    s.outputDelayMs = clamp(Number(s.outputDelayMs) || 0, 0, 400);
    s.offsetMs = clamp(Number(s.offsetMs) || 0, -150, 250);
    s.strokeMarks = cleanMarks(s.strokes, Array.isArray(s.strokeMarks) ? s.strokeMarks : []);
    s.grading = s.grading !== false;
    s.practiceGuitar = s.practiceGuitar === 'along' || s.practiceGuitar === 'example' ? s.practiceGuitar : 'off';
    const rnd = (s.random ?? {}) as Partial<Settings['random']>;
    s.random = {
      difficulty: rnd.difficulty === 'medium' || rnd.difficulty === 'hard' ? rnd.difficulty : 'easy',
      changeEvery: rnd.changeEvery === 0 || rnd.changeEvery === 8 ? rnd.changeEvery : 4,
    };
    if (typeof s.inputDevice !== 'string' || !s.inputDevice) s.inputDevice = 'auto';
    if (typeof s.inputLabel !== 'string') s.inputLabel = '';
    const ls = { ...structuredClone(DEFAULTS.listen), ...(s.listen ?? {}) };
    ls.pattern = typeof ls.pattern === 'string' ? ls.pattern.slice(0, 120) : DEFAULTS.listen.pattern;
    ls.chords = typeof ls.chords === 'string' ? ls.chords.slice(0, 200) : DEFAULTS.listen.chords;
    ls.slotsPerBar = ls.slotsPerBar === 16 ? 16 : 8;
    ls.bpm = clamp(Math.round(Number(ls.bpm)) || DEFAULTS.listen.bpm, MIN_BPM, MAX_BPM);
    ls.barsPerChord = [0, 1, 2, 4].includes(ls.barsPerChord) ? ls.barsPerChord : 0;
    ls.click = !!ls.click;
    ls.guitarVolume = clamp(Number(ls.guitarVolume) || 0, 0, 1);
    ls.guitar = ls.guitar === 'electric' ? 'electric' : 'acoustic';
    ls.brightness = ls.brightness === 'medium' || ls.brightness === 'bright' ? ls.brightness : 'warm';
    const lr = (ls.random ?? {}) as Partial<ListenSettings['random']>;
    ls.random = {
      difficulty: lr.difficulty === 'medium' || lr.difficulty === 'hard' ? lr.difficulty : 'easy',
      changeAfter: lr.changeAfter === 0 || lr.changeAfter === 1 || lr.changeAfter === 4 ? lr.changeAfter : 2,
      yourTurn: !!lr.yourTurn,
    };
    s.listen = ls;
    const ch = { ...structuredClone(DEFAULTS.chords), ...(s.chords ?? {}) };
    const valid = (ids: unknown) => (Array.isArray(ids) ? ids.filter((x) => typeof x === 'string' && CHORD_BY_ID.has(x)) : []);
    ch.chosen = valid(ch.chosen);
    if (!ch.chosen.length) ch.chosen = [...MY_LIST];
    ch.source = ch.source === 'random' ? 'random' : 'chosen';
    ch.order = ch.order === 'in-order' || ch.order === 'weak' ? ch.order : 'shuffle';
    ch.randomCount = clamp(Math.round(Number(ch.randomCount) || 4), 2, 12);
    ch.sets = Array.isArray(ch.sets) ? ch.sets.filter((x) => x && typeof x.name === 'string').map((x) => ({ name: x.name.slice(0, 40), ids: valid(x.ids) })) : [];
    const okPt = (p: unknown) => !!p && typeof (p as { x: unknown }).x === 'number' && typeof (p as { y: unknown }).y === 'number';
    const fb = ch.fretboard as FretboardCalibration | null;
    ch.fretboard = fb && okPt(fb.nutLow) && okPt(fb.nutHigh) && okPt(fb.fret5High) && okPt(fb.fret5Low) ? fb : null;
    ch.cameraCheck = !!ch.cameraCheck;
    ch.frettingHand = ch.frettingHand === 'right' ? 'right' : 'left';
    ch.mode = ch.mode === 'progression' ? 'progression' : 'single';
    ch.progression = valid(ch.progression).slice(0, 16);
    if (!ch.progression.length) ch.progression = [...DEFAULTS.chords.progression];
    ch.savedProgressions = Array.isArray(ch.savedProgressions)
      ? ch.savedProgressions.filter((x) => x && typeof x.name === 'string').map((x) => ({ name: x.name.slice(0, 40), ids: valid(x.ids).slice(0, 16) })).filter((x) => x.ids.length)
      : [];
    s.chords = ch;
    return s;
  } catch {
    return structuredClone(DEFAULTS);
  }
}

export function saveSettings(s: Settings): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(s));
  } catch {
    /* storage unavailable (private mode); settings just won't persist */
  }
}
