import { SCENARIOS } from '../dev/harness';
import { PreviewMetronome } from './preview';
import { PracticeSession, type TakeRecord } from './session';
import { loadSettings, saveSettings } from './settings';

export type View = 'practice' | 'chords' | 'listen' | 'sessions' | 'patterns' | 'settings';

const params = new URLSearchParams(location.search);
export const harnessMode = params.has('harness');

/** Takes kept in memory for the Sessions page (oldest dropped beyond this). */
export const MAX_TAKES = 10;

export const app = {
  settings: loadSettings(),
  view: 'practice' as View,
  scenarioId: SCENARIOS.some((s) => s.id === params.get('harness')) ? params.get('harness')! : 'mixed',
  takes: [] as TakeRecord[],
  currentTakeId: null as number | null,
  selected: null as string | null,
  connecting: false,
  calibrating: false,
  inTake: false,
  message: '' as string,
};

export function currentTake(): TakeRecord | null {
  return app.takes.find((t) => t.id === app.currentTakeId) ?? app.takes[app.takes.length - 1] ?? null;
}

export function latestTake(): TakeRecord | null {
  return app.takes[app.takes.length - 1] ?? null;
}

export function save(): void {
  saveSettings(app.settings);
  applyTheme();
  session.engine.extraOutputDelay = app.settings.outputDelayMs / 1000;
}

/**
 * A frame computed now reaches the screen roughly one to two refreshes later, so visuals are
 * drawn for slightly ahead of the audible clock to land together with the beep.
 */
export const DISPLAY_LEAD_S = 0.025;
export function visualNow(): number {
  return session.engine.audibleNow() + DISPLAY_LEAD_S;
}

/** Arrow palette is a document-level class so every strip picks it up. */
export function applyTheme(): void {
  document.documentElement.classList.toggle('palette-amber-blue', app.settings.arrowPalette === 'amber-blue');
}

const listeners = { change: () => {}, go: (_v: View) => {} };
export function onSessionChange(fn: () => void): void {
  listeners.change = fn;
}
export function setNavigator(fn: (v: View) => void): void {
  listeners.go = fn;
}
/** Tell the shell that session-level state changed (takes, connection, calibration). */
export function notify(): void {
  listeners.change();
}
export function go(v: View): void {
  listeners.go(v);
}

export const session = new PracticeSession(
  () => app.settings,
  () => (harnessMode ? (SCENARIOS.find((s) => s.id === app.scenarioId) ?? SCENARIOS[0]) : null),
  () => listeners.change(),
);
export const preview = new PreviewMetronome(session.engine, () => app.settings);
session.engine.extraOutputDelay = app.settings.outputDelayMs / 1000;

/** Ask for the mic (and camera if enabled) if we don't have them yet. Returns true when the mic is usable. */
export async function ensureConnected(withCamera = app.settings.camera): Promise<boolean> {
  if (session.connected) return true;
  if (app.connecting) return false;
  app.connecting = true;
  listeners.change();
  try {
    await session.connect(withCamera);
  } catch (e) {
    session.micError = `Couldn't start audio: ${(e as Error).message}`;
  }
  app.connecting = false;
  listeners.change();
  return session.connected;
}

export function addTake(t: TakeRecord, dispose: (t: TakeRecord) => void): void {
  app.takes.push(t);
  while (app.takes.length > MAX_TAKES) dispose(app.takes.shift()!);
  app.currentTakeId = t.id;
  app.selected = null;
}
