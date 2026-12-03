import { CHORDS, CHORD_BY_ID, GROUPS, MY_LIST, STRING_NAMES, chordMidi, type ChordShape } from '../core/chords';
import type { ChordJudgement } from '../core/chordModel';
import { clamp } from '../core/timing';
import { ChordListener, type ListenState } from '../app/chordListener';
import { HandTracker } from '../app/handTracker';
import { checkFingers, fretboardMaps, frettingTips, pickFrettingHand, TIP_INDEX, type HandObs, type Pt, type VisualCheck } from '../core/fretboard';
import { PROGRESSIONS } from '../core/progressions';
import { app, ensureConnected, harnessMode, save, session } from '../app/state';
import { $, $$, esc } from './dom';
import { chordDiagramSvg, fingerLegendHtml } from './chordDiagram';
import { switchHtml } from './widgets';

interface PerChord {
  correct: number;
  wrong: number;
  unsure: number;
}

/** In-memory practice state (untimed, endless; resets on page refresh or "Reset stats"). */
const cs = {
  listener: null as ChordListener | null,
  running: false,
  current: null as ChordShape | null,
  number: 0,
  inOrderIdx: -1,
  last: null as ChordJudgement | null,
  listen: 'off' as ListenState,
  revealed: true,
  pickerOpen: false,
  randomPick: [] as string[],
  timer: 0,
  stats: { correct: 0, wrong: 0, unsure: 0, streak: 0, best: 0, per: new Map<string, PerChord>() },
  error: '',
  /** performance.now() when the current strum was heard (for picking camera frames). */
  heardAt: 0,
  visual: null as VisualCheck | null,
  /** Fretboard setup: which of the 4 taps we're on (null = not setting up). */
  calibStep: null as number | null,
  calibPts: [] as Pt[],
  tracker: new HandTracker(),
  /** Progression mode: position in the sequence and timing of chord changes. */
  prog: freshProg(),
  progStats: freshProgStats(),
};

type PassMark = 'ok' | 'retry' | 'skip' | null;
function freshProg() {
  return {
    idx: -1,
    /** Result per position in the current pass through the progression. */
    marks: [] as PassMark[],
    /** Wrong attempts on the current chord. */
    wrongs: 0,
    /** performance.now() of the last correct strum (0 = don't time the next change). */
    lastCorrectAt: 0,
    lastCorrectId: '',
    /** performance.now() of the correct strum that started this pass (0 = not started). */
    passStartAt: 0,
    passClean: true,
    /** The change that the last correct strum completed, for display. */
    lastChange: null as { from: string; to: string; ms: number } | null,
  };
}
function freshProgStats() {
  return { loops: 0, cleanLoops: 0, bestLoopMs: 0, lastLoopMs: 0, changes: new Map<string, number[]>() };
}
/** Gaps longer than this are treated as a pause, not a slow change. */
const MAX_CHANGE_MS = 15000;

// ───────────────────────── All-time progress (adaptive practice) ─────────────────────────

const PROGRESS_KEY = 'strum-coach.chordProgress.v1';
type Progress = Record<string, { c: number; w: number }>;
function loadProgress(): Progress {
  try {
    return JSON.parse(localStorage.getItem(PROGRESS_KEY) ?? '{}') as Progress;
  } catch {
    return {};
  }
}
function recordProgress(id: string, correct: boolean) {
  const p = loadProgress();
  const e = (p[id] ??= { c: 0, w: 0 });
  correct ? e.c++ : e.w++;
  try {
    localStorage.setItem(PROGRESS_KEY, JSON.stringify(p));
  } catch {
    /* storage unavailable */
  }
}
/**
 * Adaptive weight: chords you miss more often (or haven't tried) come up more. Error rate uses a
 * +1/+2 prior so a new chord starts at 50%; weight = 1 + 3 × error rate (1× when mastered, 2.5× new).
 */
function weakWeight(id: string, p: Progress): number {
  const e = p[id] ?? { c: 0, w: 0 };
  return 1 + (3 * (e.w + 1)) / (e.c + e.w + 2);
}

let root: HTMLElement;

function cfg() {
  return app.settings.chords;
}

function progChords(): ChordShape[] {
  return cfg().progression.map((id) => CHORD_BY_ID.get(id)!).filter(Boolean);
}

function isProg(): boolean {
  return cfg().mode === 'progression';
}

function rotation(): ChordShape[] {
  const c = cfg();
  if (c.mode === 'progression') return [...new Set(progChords())];
  if (c.source === 'random') {
    if (cs.randomPick.length !== c.randomCount) rollRandom();
    return cs.randomPick.map((id) => CHORD_BY_ID.get(id)!);
  }
  return c.chosen.map((id) => CHORD_BY_ID.get(id)!).filter(Boolean);
}

function rollRandom() {
  const ids = CHORDS.map((c) => c.id);
  for (let i = ids.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [ids[i], ids[j]] = [ids[j], ids[i]];
  }
  cs.randomPick = ids.slice(0, cfg().randomCount);
}

// ───────────────────────── Page ─────────────────────────

export function renderChords(el: HTMLElement): void {
  root = el;
  root.innerHTML = `
  <header>
    <h1 class="page-title">Chord practice</h1>
    <p class="page-sub" id="ch-sub">${subtitle()}</p>
  </header>
  <div class="chords-grid">
    <div class="chords-main">
      <section class="card chord-stage" id="ch-stage"></section>
      ${harnessMode ? '<section class="card" id="ch-harness"></section>' : ''}
    </div>
    <aside class="chords-side">
      <section class="card" id="ch-rotation"></section>
      <section class="card" id="ch-camera"></section>
      <section class="card" id="ch-stats"></section>
    </aside>
    <section class="card chords-picker hidden" id="ch-picker"></section>
  </div>`;
  renderStage();
  renderRotation();
  renderCamera();
  renderStats();
  renderPicker();
  renderHarness();
}

function subtitle(): string {
  return isProg()
    ? 'Play a progression in order. Strum each chord when you’re ready; it moves on when it hears the right one and times your changes.'
    : 'A chord appears. Strum it whenever you’re ready. There’s no timer, and it keeps going until you stop.';
}

export function stopChords(): void {
  clearTimeout(cs.timer);
  cs.listener?.stop();
  cs.tracker.stop();
  cs.calibStep = null;
  cs.running = false;
  cs.listen = 'off';
}

async function start() {
  cs.error = '';
  if (!rotation().length) {
    cs.error = isProg() ? 'Add at least one chord to the progression first.' : 'Pick at least one chord first.';
    renderStage();
    return;
  }
  if (!(await ensureConnected(cfg().cameraCheck))) {
    cs.error = session.micError ?? 'The microphone is not available.';
    renderStage();
    return;
  }
  if (cfg().cameraCheck && session.camera && cs.tracker.state !== 'ready') {
    renderCamera();
    void cs.tracker.start(session.video, () => renderCamera());
  }
  cs.listener ??= new ChordListener(session.engine, onResult, (s) => {
    cs.listen = s;
    if (s === 'heard') cs.heardAt = performance.now();
    renderStatus();
  });
  cs.listener.start();
  cs.running = true;
  cs.prog = freshProg();
  nextChord();
}

function nextChord() {
  clearTimeout(cs.timer);
  const rot = rotation();
  if (!rot.length) return;
  if (isProg()) {
    const seq = progChords();
    const p = cs.prog;
    // Moving on without a correct strum (the Next button) skips this position and pauses change timing.
    if (p.idx >= 0 && p.marks[p.idx] == null) {
      p.marks[p.idx] = 'skip';
      p.lastCorrectAt = 0;
      p.passClean = false;
    }
    p.idx = (p.idx + 1) % seq.length;
    if (p.idx === 0) p.marks = seq.map(() => null);
    p.wrongs = 0;
    cs.current = seq[p.idx];
  } else if (cfg().order === 'in-order') {
    cs.inOrderIdx = (cs.inOrderIdx + 1) % rot.length;
    cs.current = rot[cs.inOrderIdx];
  } else {
    const pool = rot.length > 1 ? rot.filter((c) => c !== cs.current) : rot;
    if (cfg().order === 'weak') {
      const p = loadProgress();
      const w = pool.map((c) => weakWeight(c.id, p));
      let r = Math.random() * w.reduce((a, b) => a + b, 0);
      cs.current = pool.find((_, i) => (r -= w[i]) <= 0) ?? pool[pool.length - 1];
    } else cs.current = pool[Math.floor(Math.random() * pool.length)];
  }
  cs.number++;
  cs.last = null;
  cs.visual = null;
  cs.revealed = !cfg().hideFingering;
  cs.listener?.arm(cs.current);
  renderStage();
}

function onResult(j: ChordJudgement) {
  cs.last = j;
  if (j.verdict !== 'unsure') recordProgress(j.expected.id, j.verdict === 'correct');
  // Camera: frames from just before the strum to while it rang.
  const fb = cfg().fretboard;
  cs.visual = null;
  if (cfg().cameraCheck && fb && cs.tracker.state === 'ready') {
    const frames = cs.tracker.between(cs.heardAt - 300, cs.heardAt + 800).map((f) => f.hands);
    const t = frettingTips(frames, fb, cfg().frettingHand);
    cs.visual = checkFingers(j.expected, t.perFinger, t.framesWithHand);
  }
  const st = cs.stats;
  const per = st.per.get(j.expected.id) ?? { correct: 0, wrong: 0, unsure: 0 };
  per[j.verdict]++;
  st.per.set(j.expected.id, per);
  st[j.verdict]++;
  if (j.verdict === 'correct') st.best = Math.max(st.best, ++st.streak);
  else if (j.verdict === 'wrong') st.streak = 0;
  if (j.verdict !== 'unsure') cs.revealed = true;
  if (isProg()) progResult(j);
  renderStage();
  renderStats();
  // In a progression the next chord is already shown as "up next", so move on almost at once.
  if (j.verdict === 'correct' && isProg()) cs.timer = window.setTimeout(nextChord, 150);
  else if (j.verdict === 'correct' && cfg().autoAdvance) cs.timer = window.setTimeout(nextChord, 1600);
  else cs.timer = window.setTimeout(() => cs.running && cs.current && cs.listener?.arm(cs.current), 700);
}

/** Progression bookkeeping: per-position marks, change times between chords, and loop times. */
function progResult(j: ChordJudgement) {
  const p = cs.prog;
  const ps = cs.progStats;
  if (j.verdict === 'wrong') {
    p.wrongs++;
    p.passClean = false;
    return;
  }
  if (j.verdict !== 'correct') return;
  const at = cs.heardAt;
  p.lastChange = null;
  p.marks[p.idx] = p.wrongs ? 'retry' : 'ok';
  if (p.lastCorrectAt && at - p.lastCorrectAt < MAX_CHANGE_MS) {
    const key = `${p.lastCorrectId}→${j.expected.id}`;
    const list = ps.changes.get(key) ?? [];
    list.push(at - p.lastCorrectAt);
    ps.changes.set(key, list.slice(-20));
    p.lastChange = { from: p.lastCorrectId, to: j.expected.id, ms: at - p.lastCorrectAt };
  }
  p.lastCorrectAt = at;
  p.lastCorrectId = j.expected.id;
  if (p.idx === 0) {
    // Back at the first chord: the previous pass is complete.
    if (p.passStartAt && at - p.passStartAt < MAX_CHANGE_MS * progChords().length) {
      const ms = at - p.passStartAt;
      ps.loops++;
      ps.lastLoopMs = ms;
      if (p.passClean) {
        ps.cleanLoops++;
        ps.bestLoopMs = ps.bestLoopMs ? Math.min(ps.bestLoopMs, ms) : ms;
      }
    }
    p.passStartAt = at;
    p.passClean = p.wrongs === 0;
  }
}

const secs = (ms: number) => `${(ms / 1000).toFixed(1)} s`;

// ───────────────────────── Stage ─────────────────────────

function renderStage() {
  const el = $('#ch-stage');
  if (!el) return;
  const ch = cs.current;
  if (!cs.running || !ch) {
    const rot = rotation();
    el.innerHTML = `
      <div class="ch-start">
        <div class="ch-preview">${rot.slice(0, 5).map((c) => `<div class="mini">${chordDiagramSvg(c, { size: 'sm' })}<span>${esc(c.name)}</span></div>`).join('')}</div>
        <p class="ink2">${
          isProg()
            ? `Progression: ${progChords().map((c) => esc(c.name)).join(' → ') || 'empty'}`
            : `${rot.length} chord${rot.length === 1 ? '' : 's'} in rotation`
        }${cfg().hideFingering ? ', fingering hidden' : ''}. The app asks for the microphone, then waits for each strum.</p>
        ${cs.error ? `<div class="note err small">${esc(cs.error)}</div>` : ''}
        <button class="btn primary big" id="ch-start">${isProg() ? 'Start progression' : 'Start chord practice'}</button>
      </div>`;
    $('#ch-start').addEventListener('click', start);
    return;
  }
  const hidden = !cs.revealed;
  const prog = isProg();
  el.innerHTML = `
    <div class="cs-top">
      <span class="muted">${prog ? `Chord ${cs.prog.idx + 1} of ${progChords().length} · pass ${cs.progStats.loops + 1}` : `Chord ${cs.number}`}</span>
      <span class="spacer"></span>
      ${cs.stats.streak >= 2 ? `<span class="streak">${cs.stats.streak} in a row</span>` : ''}
      <button class="btn small" id="ch-stop">Stop</button>
    </div>
    ${prog ? progStripHtml() : ''}
    <div class="cs-body">
      <div class="cs-name">
        <div class="big-chord">${esc(ch.name)}</div>
        ${ch.aliases.length ? `<div class="alias">also written ${esc(ch.aliases.join(', '))}</div>` : ''}
        ${hidden ? '' : `<div class="tones">${ch.tones.join(' · ')}</div>`}
        <div class="cs-status" id="ch-status"></div>
        <div id="ch-result">${resultHtml()}</div>
        ${prog ? upNextHtml() : ''}
      </div>
      <div class="cs-diagram ${hidden ? 'is-hidden' : ''}">
        ${hidden ? `<div class="hidden-diagram"><span>?</span><p>Fingering hidden.<br/>Play it from memory.</p><button class="btn small" id="ch-reveal">Show fingering</button></div>` : chordDiagramSvg(ch)}
      </div>
    </div>
    <div class="row cs-actions">
      <button class="btn ${prog ? '' : 'primary'}" id="ch-next">${prog ? 'Skip →' : 'Next chord →'}</button>
      <span class="spacer"></span>
      <div class="segmeter mini" id="ch-meter" aria-hidden="true">${'<i></i>'.repeat(16)}</div>
    </div>
    ${fingerLegendHtml()}`;
  $('#ch-stop').addEventListener('click', () => {
    stopChords();
    renderStage();
  });
  $('#ch-next').addEventListener('click', nextChord);
  $('#ch-reveal')?.addEventListener('click', () => {
    cs.revealed = true;
    renderStage();
  });
  renderStatus();
}

function progStripHtml(): string {
  const p = cs.prog;
  return `<div class="prog-strip" aria-label="Progression">${progChords()
    .map((c, i) => {
      const m = p.marks[i];
      const cls = i === p.idx ? 'now' : m ?? (i < p.idx ? 'skip' : 'todo');
      const tip = m === 'ok' ? 'first try' : m === 'retry' ? 'after a retry' : m === 'skip' ? 'skipped' : '';
      return `<span class="prog-step ${cls}" ${tip ? `title="${tip}"` : ''}>${esc(c.name)}${m === 'ok' ? ' ✓' : m === 'retry' ? ' ↻' : ''}</span>`;
    })
    .join('<span class="prog-arrow">→</span>')}</div>`;
}

function upNextHtml(): string {
  const seq = progChords();
  if (seq.length < 2) return '';
  const next = seq[(cs.prog.idx + 1) % seq.length];
  return `<div class="up-next">
    <div><div class="k">Up next</div><div class="name">${esc(next.name)}</div></div>
    ${cfg().hideFingering ? '' : chordDiagramSvg(next, { size: 'sm' })}
  </div>`;
}

function renderStatus() {
  const el = $('#ch-status');
  if (!el) return;
  const map: Record<ListenState, string> = {
    off: '',
    listening: `<span class="pulse"></span>${cs.last && cs.last.verdict !== 'correct' ? 'Try again. Strum when you’re ready.' : 'Listening… strum the chord when you’re ready.'}`,
    heard: '<span class="pulse on"></span>Heard a strum. Let it ring…',
    done: cs.last?.verdict === 'correct' && cfg().autoAdvance ? 'Next chord coming up…' : '',
  };
  el.innerHTML = map[cs.listen];
}

function resultHtml(): string {
  const j = cs.last;
  if (!j) return '';
  const tones = j.expected.tones;
  const heardIdx = (pc: string) => j.heard[['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'].indexOf(pc)] ?? 0;
  const chips = tones.map((t) => `<span class="note-chip ${heardIdx(t) >= 0.25 ? 'ok' : 'miss'}">${t}${heardIdx(t) >= 0.25 ? ' ✓' : ' missing'}</span>`);
  const extras = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'].filter((pc) => !tones.includes(pc) && heardIdx(pc) >= 0.45);
  extras.forEach((pc) => chips.push(`<span class="note-chip extra">${pc} extra</span>`));
  const quiet = j.quietStrings.length ? `<p class="small ink2">Didn't seem to ring: ${j.quietStrings.map((s) => `${STRING_NAMES[s]} string`).join(', ')}.</p>` : '';
  const close = j.closeCall ? `<p class="small muted">${esc(j.expected.name)} and ${esc(j.closeCall)} sound almost the same, so this check can't fully tell them apart.</p>` : '';
  const head =
    j.verdict === 'correct'
      ? `<div class="verdict ok">✓ Correct</div>`
      : j.verdict === 'wrong'
        ? `<div class="verdict bad">✗ Not quite. Sounded more like <b>${esc(j.best.chord.name)}</b></div>`
        : `<div class="verdict unsure">? Not sure. Strum again</div>`;
  const v = cs.visual;
  const visual = v
    ? `<div class="visual-check ${v.verdict}"><b>Camera (estimate):</b> ${
        v.verdict === 'match' ? '✓ ' : v.verdict === 'mismatch' ? '✗ ' : ''
      }${esc(v.summary)}</div>`
    : '';
  const lc = isProg() && j.verdict === 'correct' ? cs.prog.lastChange : null;
  const change = lc ? `<p class="change-time">Change ${esc(CHORD_BY_ID.get(lc.from)!.name)} → ${esc(CHORD_BY_ID.get(lc.to)!.name)}: <b>${secs(lc.ms)}</b></p>` : '';
  return `${head}${change}<p class="small ink2">${esc(j.reason)}</p>
    <div class="note-chips" title="Notes the model heard (pitch classes)">${chips.join('')}</div>${j.verdict !== 'correct' ? quiet : ''}${close}${visual}`;
}

// ───────────────────────── Side cards ─────────────────────────

const modeHtml = () => `<div class="seg mode-seg" id="ch-mode">
    <button data-mode="single" aria-pressed="${!isProg()}">Single chords</button>
    <button data-mode="progression" aria-pressed="${isProg()}">Progression</button>
  </div>`;

function bindMode() {
  $$('#ch-mode button').forEach((b) =>
    b.addEventListener('click', () => {
      const mode = b.dataset.mode as 'single' | 'progression';
      if (mode === cfg().mode) return;
      cfg().mode = mode;
      cs.pickerOpen = false;
      save();
      $('#ch-sub').textContent = subtitle();
      renderRotation();
      renderPicker();
      renderStats();
      if (cs.running) {
        cs.prog = freshProg();
        nextChord();
      } else renderStage();
    }),
  );
}

function renderRotation() {
  if (isProg()) return renderProgEditor();
  const el = $('#ch-rotation');
  const c = cfg();
  const rot = rotation();
  el.innerHTML = `
    ${modeHtml()}
    <div class="card-head"><h2>Chords in rotation</h2></div>
    <div class="seg" id="ch-source">
      <button data-src="chosen" aria-pressed="${c.source === 'chosen'}">Pick chords</button>
      <button data-src="random" aria-pressed="${c.source === 'random'}">Random</button>
    </div>
    ${
      c.source === 'random'
        ? `<div class="row" style="margin-top:14px"><span class="ink2">How many</span>
            <span class="stepper"><button id="rnd-dn" aria-label="Fewer">−</button><span class="val">${c.randomCount}</span><button id="rnd-up" aria-label="More">+</button></span>
            <button class="btn small" id="rnd-roll">New random set</button></div>`
        : ''
    }
    <div class="rot-chips">${rot.map((ch) => `<span class="rot-chip">${esc(ch.name)}</span>`).join('') || '<span class="muted">No chords picked yet.</span>'}</div>
    ${c.source === 'chosen' ? `<button class="btn small" id="ch-edit">${cs.pickerOpen ? 'Close chord picker' : 'Choose chords…'}</button>` : ''}
    <div class="setting"><div>Order</div><div class="seg" id="ch-order">
      <button data-ord="shuffle" aria-pressed="${c.order === 'shuffle'}">Shuffle</button>
      <button data-ord="in-order" aria-pressed="${c.order === 'in-order'}">In order</button>
      <button data-ord="weak" aria-pressed="${c.order === 'weak'}" title="Chords you miss more often come up more often (uses your results across sessions)">Focus weak</button></div></div>
    <div class="setting"><div><div>Hide fingering</div><div class="desc">Play from memory; the diagram appears after you're graded.</div></div>${switchHtml('ch-hide', '', c.hideFingering)}</div>
    <div class="setting"><div><div>Auto-advance</div><div class="desc">Move on after a correct chord.</div></div>${switchHtml('ch-auto', '', c.autoAdvance)}</div>`;
  bindMode();
  $$('#ch-source button').forEach((b) =>
    b.addEventListener('click', () => {
      c.source = b.dataset.src as 'chosen' | 'random';
      if (c.source === 'random') rollRandom();
      else cs.pickerOpen = false;
      save();
      renderRotation();
      renderPicker();
      if (cs.running) nextChord();
      else renderStage();
    }),
  );
  const setCount = (n: number) => {
    c.randomCount = clamp(n, 2, 12);
    rollRandom();
    save();
    renderRotation();
    if (!cs.running) renderStage();
  };
  $('#rnd-dn')?.addEventListener('click', () => setCount(c.randomCount - 1));
  $('#rnd-up')?.addEventListener('click', () => setCount(c.randomCount + 1));
  $('#rnd-roll')?.addEventListener('click', () => {
    rollRandom();
    renderRotation();
    if (cs.running) nextChord();
    else renderStage();
  });
  $('#ch-edit')?.addEventListener('click', () => {
    cs.pickerOpen = !cs.pickerOpen;
    renderRotation();
    renderPicker();
    if (cs.pickerOpen) $('#ch-picker').scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
  $$('#ch-order button').forEach((b) =>
    b.addEventListener('click', () => {
      c.order = b.dataset.ord as 'shuffle' | 'in-order' | 'weak';
      cs.inOrderIdx = -1;
      save();
      renderRotation();
    }),
  );
  $('#ch-hide').addEventListener('change', (e) => {
    c.hideFingering = (e.target as HTMLInputElement).checked;
    save();
    if (cs.running && !cs.last) cs.revealed = !c.hideFingering;
    renderStage();
  });
  $('#ch-auto').addEventListener('change', (e) => {
    c.autoAdvance = (e.target as HTMLInputElement).checked;
    save();
  });
}

/** Progression mode side card: presets, the sequence being edited, saved progressions. */
function renderProgEditor() {
  const el = $('#ch-rotation');
  const c = cfg();
  const seq = progChords();
  const presetIdx = PROGRESSIONS.findIndex((p) => p.chords.join() === c.progression.join());
  el.innerHTML = `
    ${modeHtml()}
    <div class="card-head"><h2>Progression</h2></div>
    <label class="field"><span class="ink2 small">Start from a common progression</span>
      <select id="pg-preset">
        <option value="">${presetIdx < 0 ? 'Custom' : 'Choose…'}</option>
        ${PROGRESSIONS.map((p, i) => `<option value="${i}" ${i === presetIdx ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}
      </select>
    </label>
    ${presetIdx >= 0 && PROGRESSIONS[presetIdx].note ? `<p class="small muted">${esc(PROGRESSIONS[presetIdx].note!)}</p>` : ''}
    <div class="prog-edit">${
      seq
        .map(
          (ch, i) => `<span class="prog-chip"><span class="n">${i + 1}</span>${esc(ch.name)}${
            i > 0 ? `<button data-left="${i}" aria-label="Move ${esc(ch.name)} earlier" title="Move earlier">←</button>` : ''
          }<button class="x" data-rm="${i}" aria-label="Remove ${esc(ch.name)}">✕</button></span>`,
        )
        .join('') || '<span class="muted">Empty. Add chords below.</span>'
    }</div>
    <div class="row">
      <select id="pg-add" aria-label="Chord to add">
        ${GROUPS.map((g) => `<optgroup label="${esc(g)}">${CHORDS.filter((ch) => ch.group === g).map((ch) => `<option value="${ch.id}">${esc(ch.name)}</option>`).join('')}</optgroup>`).join('')}
      </select>
      <button class="btn small" id="pg-add-btn" ${seq.length >= 16 ? 'disabled' : ''}>Add</button>
      <button class="btn small" id="pg-clear" ${seq.length ? '' : 'disabled'}>Clear</button>
    </div>
    <div class="sets">
      <span class="ink2 small">Saved</span>
      ${c.savedProgressions.map((sp, i) => `<span class="set-chip"><button data-pset="${i}" title="${esc(sp.ids.join(' → '))}">${esc(sp.name)}</button><button class="x" data-pdel="${i}" aria-label="Delete ${esc(sp.name)}">✕</button></span>`).join('') || '<span class="muted small">none yet</span>'}
      <form id="pg-save" class="row"><input id="pg-name" placeholder="Name it, e.g. Indecisions verse" maxlength="40" /><button class="btn small" type="submit">Save</button></form>
    </div>
    <div class="setting"><div><div>Hide fingering</div><div class="desc">Play from memory; the diagram appears after you're graded.</div></div>${switchHtml('ch-hide', '', c.hideFingering)}</div>`;
  bindMode();
  const changed = () => {
    cs.progStats = freshProgStats();
    save();
    renderProgEditor();
    renderStats();
    if (cs.running) {
      cs.prog = freshProg();
      if (progChords().length) nextChord();
      else {
        stopChords();
        renderStage();
      }
    } else renderStage();
  };
  $('#pg-preset').addEventListener('change', (e) => {
    const v = (e.target as HTMLSelectElement).value;
    if (v === '') return;
    c.progression = [...PROGRESSIONS[Number(v)].chords];
    changed();
  });
  $('#pg-add-btn').addEventListener('click', () => {
    if (c.progression.length >= 16) return;
    c.progression = [...c.progression, ($('#pg-add') as HTMLSelectElement).value];
    changed();
  });
  $('#pg-clear').addEventListener('click', () => {
    c.progression = [];
    changed();
  });
  $$('[data-rm]').forEach((b) =>
    b.addEventListener('click', () => {
      c.progression = c.progression.filter((_, i) => i !== Number(b.dataset.rm));
      changed();
    }),
  );
  $$('[data-left]').forEach((b) =>
    b.addEventListener('click', () => {
      const i = Number(b.dataset.left);
      const a = [...c.progression];
      [a[i - 1], a[i]] = [a[i], a[i - 1]];
      c.progression = a;
      changed();
    }),
  );
  $$('[data-pset]').forEach((b) =>
    b.addEventListener('click', () => {
      c.progression = [...c.savedProgressions[Number(b.dataset.pset)].ids];
      changed();
    }),
  );
  $$('[data-pdel]').forEach((b) =>
    b.addEventListener('click', () => {
      const i = Number(b.dataset.pdel);
      if (!confirm(`Delete the saved progression "${c.savedProgressions[i].name}"?`)) return;
      c.savedProgressions.splice(i, 1);
      save();
      renderProgEditor();
    }),
  );
  $('#pg-save').addEventListener('submit', (e) => {
    e.preventDefault();
    const name = ($('#pg-name') as HTMLInputElement).value.trim();
    if (!name || !c.progression.length) return;
    const existing = c.savedProgressions.find((x) => x.name.toLowerCase() === name.toLowerCase());
    if (existing) existing.ids = [...c.progression];
    else c.savedProgressions.push({ name, ids: [...c.progression] });
    save();
    renderProgEditor();
  });
  $('#ch-hide').addEventListener('change', (e) => {
    c.hideFingering = (e.target as HTMLInputElement).checked;
    save();
    if (cs.running && !cs.last) cs.revealed = !c.hideFingering;
    renderStage();
  });
}

function renderStats() {
  const el = $('#ch-stats');
  const st = cs.stats;
  const graded = st.correct + st.wrong;
  const rows = [...st.per.entries()]
    .map(([id, p]) => ({ id, ...p, rate: p.correct / Math.max(1, p.correct + p.wrong) }))
    .sort((a, b) => a.rate - b.rate);
  el.innerHTML = `
    <div class="card-head"><h2>This session</h2>${graded ? '<button class="btn small" id="ch-reset">Reset</button>' : ''}</div>
    <div class="ch-stats">
      <div><div class="v teal">${st.correct}</div><div class="k">Correct</div></div>
      <div><div class="v">${graded ? Math.round((100 * st.correct) / graded) : '–'}${graded ? '%' : ''}</div><div class="k">Accuracy</div></div>
      <div><div class="v amber">${st.best}</div><div class="k">Best streak</div></div>
    </div>
    ${
      rows.length
        ? `<table class="per-chord"><tbody>${rows
            .map((r) => `<tr><td>${esc(CHORD_BY_ID.get(r.id)!.name)}</td><td><div class="bar"><i style="width:${Math.round(r.rate * 100)}%"></i></div></td><td class="num">${r.correct}/${r.correct + r.wrong}${r.unsure ? ` <span class="muted">(${r.unsure}?)</span>` : ''}</td></tr>`)
            .join('')}</tbody></table>`
        : '<p class="muted small">Results appear here as you play. "Not sure" attempts don\'t count against you.</p>'
    }
    ${isProg() ? progStatsHtml() : ''}`;
  $('#ch-reset')?.addEventListener('click', () => {
    cs.stats = { correct: 0, wrong: 0, unsure: 0, streak: 0, best: 0, per: new Map() };
    cs.progStats = freshProgStats();
    renderStats();
  });
}

function progStatsHtml(): string {
  const ps = cs.progStats;
  const avg = (a: number[]) => a.reduce((x, y) => x + y, 0) / a.length;
  const rows = [...ps.changes.entries()].map(([k, v]) => ({ k, avg: avg(v), n: v.length })).sort((a, b) => b.avg - a.avg);
  const all = [...ps.changes.values()].flat();
  const name = (id: string) => esc(CHORD_BY_ID.get(id)?.name ?? id);
  return `
    <h3 class="sub-head">Chord changes</h3>
    <div class="ch-stats">
      <div><div class="v">${all.length ? secs(avg(all)) : '–'}</div><div class="k">Avg change</div></div>
      <div><div class="v teal">${ps.cleanLoops}<span class="muted small">/${ps.loops}</span></div><div class="k">Clean loops</div></div>
      <div><div class="v amber">${ps.bestLoopMs ? secs(ps.bestLoopMs) : '–'}</div><div class="k">Best loop</div></div>
    </div>
    ${
      rows.length
        ? `<p class="small ink2">Slowest changes first. Time is from one correct strum to the next.</p>
           <table class="per-chord changes"><tbody>${rows
             .map((r) => {
               const [a, b] = r.k.split('→');
               return `<tr><td>${name(a)} → ${name(b)}</td><td class="num">${secs(r.avg)} <span class="muted">×${r.n}</span></td></tr>`;
             })
             .join('')}</tbody></table>`
        : '<p class="muted small">Change times appear after your second correct chord. A clean loop is a full pass with every chord right first time.</p>'
    }`;
}

// ───────────────────────── Chord picker ─────────────────────────

function renderPicker() {
  const el = $('#ch-picker');
  el.classList.toggle('hidden', !cs.pickerOpen || cfg().source !== 'chosen' || isProg());
  if (el.classList.contains('hidden')) return;
  const c = cfg();
  const sel = new Set(c.chosen);
  el.innerHTML = `
    <div class="card-head"><h2>Choose chords</h2>
      <div class="row"><button class="btn small" id="pk-all">All</button><button class="btn small" id="pk-none">None</button><button class="btn small primary" id="pk-done">Done</button></div>
    </div>
    <div class="sets">
      <span class="ink2 small">Saved sets</span>
      ${c.sets.map((s, i) => `<span class="set-chip"><button data-set="${i}">${esc(s.name)} <span class="muted">${s.ids.length}</span></button><button class="x" data-del="${i}" aria-label="Delete set ${esc(s.name)}">✕</button></span>`).join('')}
      <form id="pk-save" class="row"><input id="pk-name" placeholder="Name this set, e.g. Coffee" maxlength="40" /><button class="btn small" type="submit">Save current</button></form>
    </div>
    ${GROUPS.map(
      (g) => `<h3 class="pk-group">${g}</h3><div class="pk-grid">${CHORDS.filter((ch) => ch.group === g)
        .map((ch) => `<button class="pk-item" data-id="${ch.id}" aria-pressed="${sel.has(ch.id)}">${chordDiagramSvg(ch, { size: 'sm' })}<span>${esc(ch.name)}</span></button>`)
        .join('')}</div>`,
    ).join('')}`;
  const commit = () => {
    save();
    renderRotation();
    if (!cs.running) renderStage();
  };
  $$('.pk-item').forEach((b) =>
    b.addEventListener('click', () => {
      const id = b.dataset.id!;
      c.chosen = c.chosen.includes(id) ? c.chosen.filter((x) => x !== id) : [...c.chosen, id];
      b.setAttribute('aria-pressed', String(c.chosen.includes(id)));
      commit();
    }),
  );
  $('#pk-all').addEventListener('click', () => {
    c.chosen = CHORDS.map((x) => x.id);
    commit();
    renderPicker();
  });
  $('#pk-none').addEventListener('click', () => {
    c.chosen = [];
    commit();
    renderPicker();
  });
  $('#pk-done').addEventListener('click', () => {
    cs.pickerOpen = false;
    renderPicker();
    renderRotation();
    if (cs.running && cs.current && !c.chosen.includes(cs.current.id)) nextChord();
  });
  $$('[data-set]').forEach((b) =>
    b.addEventListener('click', () => {
      c.chosen = [...c.sets[Number(b.dataset.set)].ids];
      commit();
      renderPicker();
    }),
  );
  $$('[data-del]').forEach((b) =>
    b.addEventListener('click', () => {
      const i = Number(b.dataset.del);
      if (!confirm(`Delete the saved set "${c.sets[i].name}"?`)) return;
      c.sets.splice(i, 1);
      save();
      renderPicker();
    }),
  );
  $('#pk-save').addEventListener('submit', (e) => {
    e.preventDefault();
    const name = ($('#pk-name') as HTMLInputElement).value.trim();
    if (!name || !c.chosen.length) return;
    const existing = c.sets.find((s) => s.name.toLowerCase() === name.toLowerCase());
    if (existing) existing.ids = [...c.chosen];
    else c.sets.push({ name, ids: [...c.chosen] });
    save();
    renderPicker();
  });
}

// ───────────────────────── Dev harness ─────────────────────────

function renderHarness() {
  const el = $('#ch-harness');
  if (!el) return;
  el.innerHTML = `<div class="card-head"><h2>Test harness</h2></div>
    <div class="row"><button class="btn small" id="vh-right">Virtual strum: shown chord</button><button class="btn small" id="vh-wrong">Virtual strum: a different chord</button></div>
    <p class="small muted">Synthesized strums go through the real listener and model.</p>`;
  const strum = (ch: ChordShape) => session.rig?.strumNotes(chordMidi(ch));
  $('#vh-right').addEventListener('click', () => cs.current && strum(cs.current));
  $('#vh-wrong').addEventListener('click', () => {
    if (!cs.current) return;
    const others = CHORDS.filter((c) => c.id !== cs.current!.id && MY_LIST.includes(c.id));
    strum(others[Math.floor(Math.random() * others.length)]);
  });
}

// ───────────────────────── Live ─────────────────────────

let hold = 0;
export function updateChordsLive(): void {
  drawOverlay();
  const meter = $('#ch-meter');
  if (!meter || !session.engine.ready) return;
  hold = Math.max(session.engine.level, hold * 0.93);
  const lit = Math.round(clamp((20 * Math.log10(hold + 1e-6) + 60) / 60, 0, 1) * 16);
  meter.querySelectorAll('i').forEach((s, i) => s.classList.toggle('on', i < lit));
}

// ───────────────────────── Camera finger check ─────────────────────────

const CALIB_STEPS = [
  'Tap where the thickest string (low E) meets the nut.',
  'Tap where the thinnest string (high e) meets the nut.',
  'Tap where the high e string crosses the 5th fret wire (the metal bar after the 5th fret).',
  'Tap where the low E string crosses the 5th fret wire.',
];

function renderCamera() {
  const el = $('#ch-camera');
  if (!el) return;
  const c = cfg();
  const live = !!session.camera;
  const tr = cs.tracker;
  const status = !c.cameraCheck
    ? ''
    : tr.state === 'loading'
      ? '<span class="status-tag"><span class="dot warn"></span>Loading hand model…</span>'
      : tr.state === 'error'
        ? '<span class="status-tag"><span class="dot bad"></span>Unavailable</span>'
        : tr.state === 'ready'
          ? '<span class="status-tag"><span class="dot ok"></span>Tracking</span>'
          : '';
  el.innerHTML = `
    <div class="card-head"><h2>Camera finger check</h2>${status}</div>
    <div class="setting"><div><div>Check fingers with the camera <span class="beta">beta</span></div><div class="desc">Adds a camera estimate of where your fingers are, next to the audio verdict. Grading still comes from the sound.</div></div>${switchHtml('ch-cam', '', c.cameraCheck)}</div>
    ${
      c.cameraCheck
        ? `<div class="setting"><div><div>Fretting hand</div><div class="desc">The hand on the neck. Your strumming hand is ignored.</div></div>
             <div class="seg" id="ch-hand">
               <button data-hand="left" aria-pressed="${c.frettingHand === 'left'}">Left</button>
               <button data-hand="right" aria-pressed="${c.frettingHand === 'right'}">Right</button>
             </div></div>
           ${tr.state === 'error' ? `<div class="note err small">${esc(tr.error)}</div>` : ''}
           ${session.cameraError ? `<div class="note err small">${esc(session.cameraError)}</div>` : ''}
           ${
             live
               ? `<div class="cam fb-cam ${app.settings.mirror ? 'mirrored' : ''}" id="fb-cam">
                    <div class="mirror" id="fb-mirror"><canvas id="fb-overlay"></canvas></div>
                  </div>
                  ${c.fretboard && cs.calibStep === null && tr.state === 'ready' ? '<div class="small" id="fb-hand"></div>' : ''}
                  <div class="small ${cs.calibStep !== null ? 'calib-step' : 'ink2'}" id="fb-help">${
                    cs.calibStep !== null
                      ? `Fretboard setup ${cs.calibStep + 1}/4: ${CALIB_STEPS[cs.calibStep]}`
                      : c.fretboard
                        ? 'Fretboard set up. The grid shows where the app thinks the strings and frets are; redo it if it drifts or the camera moves.'
                        : 'Point the camera at the guitar neck (frets 0–5 and your fretting hand), then set up the fretboard.'
                  }</div>
                  <div class="row">${
                    cs.calibStep !== null
                      ? '<button class="btn small" id="fb-cancel">Cancel setup</button>'
                      : `<button class="btn small ${c.fretboard ? '' : 'primary'}" id="fb-setup">${c.fretboard ? 'Redo fretboard setup' : 'Set up fretboard'}</button>`
                  }</div>`
               : `<p class="small ink2">${app.connecting ? 'Starting the camera…' : 'The camera starts with chord practice.'}</p>`
           }
           <p class="small muted">Uses Google's MediaPipe hand tracker in your browser. The ~8 MB model downloads once, and video never leaves your computer. It's an estimate: fingers can hide each other, and the check is only as good as the fretboard setup.</p>`
        : ''
    }`;

  $('#ch-cam').addEventListener('change', async (e) => {
    c.cameraCheck = (e.target as HTMLInputElement).checked;
    save();
    if (c.cameraCheck) await enableCamera();
    else cs.tracker.stop();
    renderCamera();
  });
  $$('#ch-hand button').forEach((b) =>
    b.addEventListener('click', () => {
      c.frettingHand = b.dataset.hand as 'left' | 'right';
      save();
      renderCamera();
    }),
  );
  $('#fb-setup')?.addEventListener('click', () => {
    cs.calibStep = 0;
    cs.calibPts = [];
    renderCamera();
  });
  $('#fb-cancel')?.addEventListener('click', () => {
    cs.calibStep = null;
    renderCamera();
  });
  const cam = $('#fb-cam');
  if (cam) {
    $('#fb-mirror').prepend(session.video);
    session.video.play().catch(() => undefined);
    const fit = () => session.video.videoWidth && (cam.style.aspectRatio = `${session.video.videoWidth} / ${session.video.videoHeight}`);
    fit();
    session.video.addEventListener('loadedmetadata', fit, { once: true });
    cam.addEventListener('click', (e) => {
      if (cs.calibStep === null) return;
      const r = cam.getBoundingClientRect();
      let x = (e.clientX - r.left) / r.width;
      const y = (e.clientY - r.top) / r.height;
      if (app.settings.mirror) x = 1 - x; // store un-mirrored camera coordinates
      cs.calibPts.push({ x, y });
      cs.calibStep++;
      if (cs.calibStep >= 4) {
        const [nutLow, nutHigh, fret5High, fret5Low] = cs.calibPts;
        try {
          fretboardMaps({ nutLow, nutHigh, fret5High, fret5Low }); // validates the points
          c.fretboard = { nutLow, nutHigh, fret5High, fret5Low };
          save();
        } catch {
          /* degenerate taps: ignore and let them redo */
        }
        cs.calibStep = null;
      }
      renderCamera();
    });
  }
}

async function enableCamera() {
  if (!session.camera) {
    const wasRunning = cs.running;
    if (wasRunning) cs.listener?.stop();
    session.disconnect();
    await ensureConnected(true);
    if (wasRunning && cs.current) {
      cs.listener?.start();
      cs.listener?.arm(cs.current);
    }
  }
  renderCamera();
  if (session.camera) await cs.tracker.start(session.video, () => renderCamera());
}

/** Draw the fretboard grid, calibration taps and detected fingertips over the camera preview. */
function drawOverlay() {
  const cv = $('#fb-overlay') as HTMLCanvasElement | null;
  if (!cv) return;
  const W = cv.clientWidth;
  const H = cv.clientHeight;
  if (cv.width !== W || cv.height !== H) {
    cv.width = W;
    cv.height = H;
  }
  const g = cv.getContext('2d')!;
  g.clearRect(0, 0, W, H);
  const fb = cfg().fretboard;
  if (fb && cs.calibStep === null) {
    const m = fretboardMaps(fb);
    g.strokeStyle = 'rgba(245,178,61,0.75)';
    g.lineWidth = 1.5;
    for (let f = 0; f <= 7; f++) {
      const a = m.project(f, -0.2);
      const b = m.project(f, 5.2);
      g.lineWidth = f === 0 ? 3 : 1.2;
      g.beginPath();
      g.moveTo(a.x * W, a.y * H);
      g.lineTo(b.x * W, b.y * H);
      g.stroke();
    }
    g.strokeStyle = 'rgba(255,255,255,0.45)';
    g.lineWidth = 1;
    for (let s = 0; s < 6; s++) {
      const a = m.project(0, s);
      const b = m.project(7, s);
      g.beginPath();
      g.moveTo(a.x * W, a.y * H);
      g.lineTo(b.x * W, b.y * H);
      g.stroke();
    }
  }
  g.fillStyle = '#f5b23d';
  for (const p of cs.calibPts.slice(0, cs.calibStep ?? 0)) {
    g.beginPath();
    g.arc(p.x * W, p.y * H, 6, 0, Math.PI * 2);
    g.fill();
  }
  // Only the fretting hand is drawn (and used for grading); the strumming hand is ignored.
  const fr = cs.tracker.latest();
  const hand = fr && performance.now() - fr.at < 500 ? frettingHandIn(fr.hands) : null;
  if (hand) {
    const css = getComputedStyle(document.documentElement);
    for (const [finger, idx] of Object.entries(TIP_INDEX)) {
      const p = hand.lm[idx];
      if (!p) continue;
      g.fillStyle = css.getPropertyValue(`--f${finger}`).trim() || '#fff';
      g.beginPath();
      g.arc(p.x * W, p.y * H, 5, 0, Math.PI * 2);
      g.fill();
    }
  }
  const label = $('#fb-hand');
  if (label) {
    const text = hand ? '● Fretting hand found' : '○ Fretting hand not in view (frets 0–8 near the setup grid)';
    if (label.textContent !== text) {
      label.textContent = text;
      label.className = `small ${hand ? 'ok-text' : 'muted'}`;
    }
  }
}

function frettingHandIn(hands: HandObs[]): HandObs | null {
  const fb = cfg().fretboard;
  if (fb) return pickFrettingHand(hands, fb, cfg().frettingHand);
  // Before the fretboard is set up, all we can go on is MediaPipe's left/right label.
  return hands.find((h) => h.hand === cfg().frettingHand) ?? null;
}
