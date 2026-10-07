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
};

const KEY = 'strum-coach.settings.v1';

export function loadSettings(): Settings {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return structuredClone(DEFAULTS);
    const s = { ...structuredClone(DEFAULTS), ...JSON.parse(raw) } as Settings;
    s.bpm = clamp(Math.round(s.bpm) || DEFAULTS.bpm, MIN_BPM, MAX_BPM);
    if (!BAR_CHOICES.includes(s.bars)) s.bars = DEFAULTS.bars;
    if (!Array.isArray(s.strokes) || s.strokes.length !== 8 || s.strokes.some((x) => x !== 'strum' && x !== 'ghost')) s.strokes = [...DEFAULTS.strokes];
    if (s.arrowPalette !== 'green-red' && s.arrowPalette !== 'amber-blue') s.arrowPalette = DEFAULTS.arrowPalette;
    if (!(s.clickPitch in CLICK_PITCHES)) s.clickPitch = DEFAULTS.clickPitch;
    s.outputDelayMs = clamp(Number(s.outputDelayMs) || 0, 0, 400);
    s.offsetMs = clamp(Number(s.offsetMs) || 0, -150, 250);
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
