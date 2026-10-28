import { PRESETS, SLOTS_PER_BAR, cleanMarks, describePattern, findPreset, patternBars, positionName, type Stroke, type StrokeMark } from '../core/patterns';
import { DIFFICULTIES, generatePattern, type GeneratedPattern } from '../core/patternGen';
import { parseChordList } from '../core/chords';
import type { KitHit } from '../core/strumRender';
import { PracticeGuitar } from '../app/practiceGuitar';
import { strumToText } from '../core/strumText';
import { MAX_BPM, MIN_BPM, clamp, lastAtOrBefore } from '../core/timing';
import type { TakeRecord } from '../app/session';
import { BAR_CHOICES } from '../app/settings';
import { addTake, app, ensureConnected, go, latestTake, notify, preview, save, session, visualNow } from '../app/state';
import { isDeadInput } from './inputWatch';
import { $, $$, esc } from './dom';
import { legendHtml, miniPatternHtml, patternStripsHtml, setPatternPosition } from './patternStrip';
import { flagsOf, disposeTake } from './sessionsView';
import { ICONS, switchHtml } from './widgets';

// ───────────────────────── Render ─────────────────────────

export function renderPractice(root: HTMLElement): void {
  const s = app.settings;
  const preset = findPreset(s.strokes, s.strokeMarks);
  root.innerHTML = `
  <div class="practice-grid">
    <div class="practice-main">
      <header>
        <h1 class="page-title">Strumming practice</h1>
        <p class="page-sub" id="pr-sub"></p>
      </header>

      <section class="card controlbar" aria-label="Practice settings">
        <div class="ctl"><span class="lbl">Pattern</span>
          <select id="pr-pattern" aria-label="Pattern">
            ${PRESETS.map((p) => `<option value="${p.id}" ${preset?.id === p.id ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}
            ${preset ? '' : '<option value="custom" selected>Custom</option>'}
          </select>
        </div>
        <div class="ctl"><span class="lbl">Length</span>
          <div class="seg" id="pr-len">${[1, 2].map((n) => `<button data-len="${n}" aria-pressed="${patternBars(s.strokes) === n}">${n} bar${n > 1 ? 's' : ''}</button>`).join('')}</div>
        </div>
        <div class="vsep"></div>
        <div class="ctl"><span class="lbl">Random</span>
          <div class="seg" id="pr-diff">${DIFFICULTIES.map((d) => `<button data-diff="${d}" aria-pressed="${s.random.difficulty === d}">${d[0].toUpperCase() + d.slice(1)}</button>`).join('')}</div>
          <button class="btn small" id="pr-dice" title="A new random pattern at this difficulty">🎲 New</button>
        </div>
        <div class="vsep"></div>
        <div class="ctl"><span class="lbl">Tempo</span>
          <span class="stepper">
            <button id="bpm-dn" aria-label="Slower">−</button>
            <span class="val"><input id="bpm" type="number" min="${MIN_BPM}" max="${MAX_BPM}" value="${s.bpm}" aria-label="Tempo in BPM"/>BPM</span>
            <button id="bpm-up" aria-label="Faster">+</button>
          </span>
        </div>
        <div class="vsep"></div>
        <div class="ctl">
          <select id="pr-bars" aria-label="Session length" title="Session length">${BAR_CHOICES.map((b) => `<option value="${b}" ${b === s.bars ? 'selected' : ''}>${b} bars</option>`).join('')}</select>
        </div>
        <div class="vsep"></div>
        <div class="ctl"><span class="lbl">Time</span><span class="pill-static" title="Time signature. This version supports 4/4 with eighth-note strokes.">4/4</span></div>
      </section>

      <section class="card stage" id="pr-stage">
        <div class="stage-head">
          <div class="bar-label" id="pr-bar">Ready</div>
          <div class="progress" aria-label="Take progress"><div id="pr-progress"></div></div>
          <div class="beats" id="pr-beats">${[1, 2, 3, 4].map((n) => `<div class="b"><span>${n}</span><i></i></div>`).join('')}</div>
        </div>
        <div style="position:relative">
          <div id="pr-strip-wrap"></div>
          <div id="pr-next"></div>
          <div class="countin-overlay hidden" id="pr-count"><div class="n"></div><div class="t"></div></div>
        </div>
        <div class="stage-foot"><span id="pr-legend"></span><button class="btn link small" id="pr-hear" title="Open this pattern on the Listen page to hear it played over chords">Hear it on guitar →</button></div>
      </section>

      <div class="actions" id="pr-actions"></div>
      <div id="pr-msg">${app.message}</div>
    </div>

    <aside class="practice-side">
      <section class="card" id="pr-camera"></section>
      <section class="card" id="pr-mic"></section>
    </aside>

    <section class="card practice-bottom" id="pr-last"></section>
  </div>`;

  renderStrip();
  bindControls();
  refreshPractice();
  // Render the guitar's strums ahead of time (they take a moment), once audio has been started.
  if (s.practiceGuitar !== 'off' && session.engine.ready) void guitar.prepare(guitarChords(), guitarTone());
}

// ───────────────────────── Random patterns ─────────────────────────

/** Random mode: the pattern after this one (shown as "Up next"), or null when you picked your own. */
let upNext: GeneratedPattern | null = null;
// While the guide plays, pattern switches are decided on the scheduling clock (~0.12 s ahead) so the
// guitar plays the new pattern from its first stroke; the arrows switch when that bar is heard.
/** Bar at which the queued pattern takes over (scheduled), and the last switch the screen has shown. */
let switchAtBar: number | null = null;
let shownSwitch: number | null = null;
/** Bar where the current pattern started playing (for "example first"); null = from the next bar. */
let patternStartBar: number | null = null;

const guitar = new PracticeGuitar(session.engine);
const guitarTone = () => ({ kind: app.settings.listen.guitar, brightness: app.settings.listen.brightness });
const guitarChords = () => parseChordList(app.settings.listen.chords).chords;
/** "Example first": how long the guitar plays a new pattern before it's your turn. */
const exampleBars = (strokes: Stroke[]) => Math.max(2, patternBars(strokes));

function setPattern(strokes: Stroke[], marks: readonly StrokeMark[] = [], restartExample = true) {
  if (restartExample) patternStartBar = null;
  app.settings.strokes = [...strokes];
  app.settings.strokeMarks = cleanMarks(strokes, marks);
  save();
  renderStrip();
  syncPatternSelect();
}

/** A fresh random pattern now, and another one queued as "up next". */
function rollRandom() {
  const d = app.settings.random.difficulty;
  const now = generatePattern(d);
  upNext = generatePattern(d, Math.random, now.text);
  setPattern(now.strokes, now.marks);
}

/** Move on to the queued pattern and queue another. */
function useNext(restartExample = true) {
  if (!upNext) return;
  const now = upNext;
  upNext = generatePattern(app.settings.random.difficulty, Math.random, now.text);
  setPattern(now.strokes, now.marks, restartExample);
}

/** Each guide slot as it's scheduled: queue a random switch on a bar line, and play the guitar stroke. */
function onGuideSlot(e: { time: number; pos: number; bar: number }) {
  if (app.view !== 'practice') return;
  const s = app.settings;
  const every = s.random.changeEvery;
  if (patternStartBar === null && e.pos === 0) patternStartBar = e.bar;
  if (upNext && !s.grading && every && e.pos === 0 && e.bar > 0 && e.bar % every === 0 && switchAtBar !== e.bar) {
    switchAtBar = e.bar;
    patternStartBar = e.bar;
  }
  const pending = switchAtBar !== null && e.bar >= switchAtBar && shownSwitch !== switchAtBar && upNext;
  const strokes = pending ? upNext!.strokes : s.strokes;
  const marks = pending ? upNext!.marks : s.strokeMarks;
  if (s.practiceGuitar === 'off' || patternStartBar === null) return;
  if (s.practiceGuitar === 'example' && e.bar - patternStartBar >= exampleBars(strokes)) return;
  const chords = guitarChords();
  const pb = patternBars(strokes);
  const i = (e.bar % pb) * SLOTS_PER_BAR + e.pos;
  if (!chords.length || strokes[i] !== 'strum') return;
  const hit = (marks[i] === 'slap' ? 'X' : `${marks[i] === 'accent' ? '>' : ''}${i % 2 ? 'U' : 'D'}`) as KitHit;
  // The chord moves on each time the pattern comes round.
  const chord = chords[Math.floor(Math.max(0, e.bar - patternStartBar) / pb) % chords.length];
  void guitar.strum(e.time, chord, hit, guitarTone(), s.listen.guitarVolume);
}

preview.onSlot = onGuideSlot;
preview.onRestart = () => {
  switchAtBar = shownSwitch = patternStartBar = null;
  guitar.silence();
  if (app.settings.practiceGuitar !== 'off' && session.engine.ready) void guitar.prepare(guitarChords(), guitarTone());
};

/** Is the guitar playing this bar ("Listen") or is it your turn? Null when the guitar is off. */
function guitarPhase(bar: number): 'listen' | 'you' | null {
  const s = app.settings;
  if (s.practiceGuitar === 'off') return null;
  if (s.practiceGuitar === 'along') return 'listen';
  return patternStartBar !== null && bar >= patternStartBar && bar - patternStartBar < exampleBars(s.strokes) ? 'listen' : 'you';
}

function renderNext() {
  const el = $('#pr-next');
  if (!el) return;
  if (!upNext) {
    el.innerHTML = '';
    return;
  }
  const s = app.settings;
  const auto = !s.grading && s.random.changeEvery > 0;
  el.innerHTML = `<div class="up-next-pattern">
      <div class="k">Up next <span class="muted">· ${upNext.difficulty}</span></div>
      <code>${esc(upNext.text)}</code>
      ${miniPatternHtml(upNext.strokes, upNext.marks)}
      <div class="row">
        <button class="btn small" id="pr-use-next">Use it now →</button>
        ${
          s.grading
            ? '<span class="small muted">Record this one, then move on when you’re ready.</span>'
            : `<span class="small ink2">Change every</span><div class="seg" id="pr-every">${[4, 8, 0]
                .map((n) => `<button data-every="${n}" aria-pressed="${s.random.changeEvery === n}">${n ? `${n} bars` : 'Manual'}</button>`)
                .join('')}</div>${auto ? '<span class="small muted" id="pr-next-in"></span>' : ''}`
        }
      </div>
    </div>`;
  $('#pr-use-next').addEventListener('click', () => !app.inTake && !app.calibrating && useNext());
  $$('#pr-every button').forEach((b) =>
    b.addEventListener('click', () => {
      s.random.changeEvery = Number(b.dataset.every) as 0 | 4 | 8;
      save();
      renderNext();
    }),
  );
}

function renderStrip() {
  const st = app.settings.strokes;
  const marks = app.settings.strokeMarks;
  const pb = patternBars(st);
  // One strip per pattern bar; a 2-bar pattern uses slightly smaller arrows so both fit.
  $('#pr-strip-wrap').innerHTML = patternStripsHtml(st, { idPrefix: 'pr-strip', editable: true, marks });
  $('#pr-legend').innerHTML = legendHtml({ marks: marks.some(Boolean) });
  renderNext();
  $$('#pr-strip-wrap .cell').forEach((c) =>
    c.addEventListener('click', () => {
      if (app.inTake || app.calibrating) return;
      const i = Number(c.dataset.index);
      app.settings.strokes[i] = app.settings.strokes[i] === 'strum' ? 'ghost' : 'strum';
      // Clicking a position makes it a plain strum or a ghost (dropping any accent or slap).
      app.settings.strokeMarks[i] = null;
      upNext = null;
      save();
      renderStrip();
      syncPatternSelect();
    }),
  );
  $$('#pr-len button').forEach((b) => b.setAttribute('aria-pressed', String(Number(b.dataset.len) === pb)));
  const d = describePattern(app.settings.strokes);
  $('#pr-sub').textContent = d.focus;
}

function syncPatternSelect() {
  const sel = $('#pr-pattern') as HTMLSelectElement;
  const preset = findPreset(app.settings.strokes, app.settings.strokeMarks);
  if (!preset && !sel.querySelector('option[value="custom"]')) sel.insertAdjacentHTML('beforeend', '<option value="custom">Custom</option>');
  sel.value = preset?.id ?? 'custom';
}

function bindControls() {
  const s = app.settings;
  // Going to 2 bars starts bar 2 as a copy of bar 1, ready to change; back to 1 keeps bar 1.
  $$('#pr-len button').forEach((b) =>
    b.addEventListener('click', () => {
      if (app.inTake || app.calibrating) return;
      const n = Number(b.dataset.len);
      if (n === patternBars(s.strokes)) return;
      const first = s.strokes.slice(0, SLOTS_PER_BAR);
      const firstMarks = s.strokeMarks.slice(0, SLOTS_PER_BAR);
      upNext = null;
      setPattern(n === 2 ? [...first, ...first] : first, n === 2 ? [...firstMarks, ...firstMarks] : firstMarks);
    }),
  );
  $$('#pr-diff button').forEach((b) =>
    b.addEventListener('click', () => {
      if (app.inTake || app.calibrating) return;
      s.random.difficulty = b.dataset.diff as typeof s.random.difficulty;
      $$('#pr-diff button').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
      rollRandom();
    }),
  );
  $('#pr-dice').addEventListener('click', () => !app.inTake && !app.calibrating && rollRandom());
  $('#pr-hear').addEventListener('click', () => {
    if (app.inTake || app.calibrating) return;
    app.settings.listen.pattern = strumToText(
      s.strokes.map((x, i) => (x === 'ghost' ? null : s.strokeMarks[i] === 'slap' ? 'X' : i % 2 ? 'U' : 'D')),
      8,
      s.strokes.map((_, i) => s.strokeMarks[i] === 'accent'),
    );
    app.settings.listen.slotsPerBar = 8;
    app.settings.listen.bpm = s.bpm;
    save();
    go('listen');
  });
  $('#pr-pattern').addEventListener('change', (e) => {
    const p = PRESETS.find((x) => x.id === (e.target as HTMLSelectElement).value);
    if (!p) return;
    upNext = null;
    setPattern(p.strokes, p.marks);
    $('#pr-pattern option[value="custom"]')?.remove();
  });
  const setBpm = (v: number) => {
    s.bpm = clamp(Math.round(v) || 80, MIN_BPM, MAX_BPM);
    ($('#bpm') as HTMLInputElement).value = String(s.bpm);
    save();
  };
  $('#bpm-dn').addEventListener('click', () => !app.inTake && setBpm(s.bpm - 5));
  $('#bpm-up').addEventListener('click', () => !app.inTake && setBpm(s.bpm + 5));
  $('#bpm').addEventListener('change', (e) => setBpm(Number((e.target as HTMLInputElement).value)));
  $('#pr-bars').addEventListener('change', (e) => {
    s.bars = Number((e.target as HTMLSelectElement).value);
    save();
  });
}

/** Re-render the parts that depend on session state (buttons, camera, mic, last take). */
export function refreshPractice(): void {
  if (!$('#pr-actions')) return;
  renderActions();
  renderCamera();
  renderMic();
  renderLastTake();
  const busy = app.inTake || app.calibrating;
  ['#pr-pattern', '#bpm', '#bpm-dn', '#bpm-up', '#pr-bars', '#pr-hear', '#pr-dice'].forEach((sel) => (($(sel) as HTMLInputElement).disabled = busy));
  $$('#pr-len button, #pr-diff button').forEach((b) => ((b as HTMLButtonElement).disabled = busy));
}

function setMsg(html: string) {
  app.message = html;
  const el = $('#pr-msg');
  if (el) el.innerHTML = html;
}

function renderActions() {
  const el = $('#pr-actions');
  const s = app.settings;
  let primary: string;
  let secondary = '';
  if (app.connecting) {
    primary = `<button class="btn primary big" disabled>Waiting for microphone…</button>`;
    secondary = `<span class="muted">Allow access in Chrome's prompt near the address bar.</span>`;
  } else if (app.inTake) {
    primary = `<button class="btn primary big" id="pr-finish"><span class="ic-sq"></span>Finish take</button>`;
    secondary = `<span class="muted">Just play. Feedback appears after the take.</span>`;
  } else if (app.calibrating) {
    primary = `<button class="btn big" id="pr-cancel">Cancel calibration</button>`;
  } else if (!s.grading) {
    // Plain practice: the guide plays (with a count-in); nothing is recorded or scored.
    const label = preview.state === 'running' ? '❚❚&nbsp; Pause' : preview.state === 'paused' ? '▶&nbsp; Resume' : '▶&nbsp; Start practice';
    primary = `<button class="btn primary big" id="pr-preview" title="Play along with the guide. Nothing is recorded or graded.">${label}</button>`;
    secondary = preview.state !== 'stopped' ? '<button class="btn small" id="pr-reset" title="Back to bar 1">↺ Reset</button>' : '<span class="muted">Grading is off: just play along.</span>';
  } else {
    primary = `<button class="btn primary big" id="pr-start"><span class="ic-dot"></span>Start take</button>`;
    const label = preview.state === 'running' ? '❚❚&nbsp; Pause' : preview.state === 'paused' ? '▶&nbsp; Resume' : '▶&nbsp; Preview';
    secondary = `<button class="btn big" id="pr-preview" title="Play the guide without recording">${label}</button>${
      preview.state !== 'stopped' ? '<button class="btn small" id="pr-reset" title="Reset preview to bar 1">↺ Reset</button>' : ''
    }`;
  }
  const gtr = `<div class="ctl gtr-ctl" title="The Listen guitar plays with the guide (never while recording). It uses the chords and sound set on the Listen page."><span class="lbl">Guitar</span><div class="seg" id="pr-gtr">${(
    [['off', 'Off'], ['along', 'Play along'], ['example', 'Example first']] as const
  )
    .map(([v, l]) => `<button data-gtr="${v}" aria-pressed="${s.practiceGuitar === v}">${l}</button>`)
    .join('')}</div></div>`;
  el.innerHTML = `${primary}${secondary}<div class="vsep"></div>${gtr}${switchHtml('pr-grading', 'Grading', s.grading)}${switchHtml('pr-click', 'Click sound', s.clickSound)}${switchHtml('pr-flash', 'Visual flash', s.flash)}`;
  ($('#pr-grading') as HTMLInputElement).disabled = app.inTake || app.calibrating || app.connecting;
  $$('#pr-gtr button').forEach((b) =>
    b.addEventListener('click', () => {
      s.practiceGuitar = b.dataset.gtr as typeof s.practiceGuitar;
      save();
      if (s.practiceGuitar === 'off') guitar.silence();
      else void guitar.prepare(guitarChords(), guitarTone());
      patternStartBar = null; // an example starts from the next bar
      renderActions();
    }),
  );
  $('#pr-grading').addEventListener('change', (e) => {
    s.grading = (e.target as HTMLInputElement).checked;
    save();
    renderActions();
    renderNext();
  });
  $('#pr-flash').addEventListener('change', (e) => {
    s.flash = (e.target as HTMLInputElement).checked;
    save();
  });
  $('#pr-finish')?.addEventListener('click', () => session.requestStop('You finished the take early.'));
  $('#pr-cancel')?.addEventListener('click', () => session.requestStop('Calibration cancelled.'));
  $('#pr-start')?.addEventListener('click', () => startTake());
  $('#pr-preview')?.addEventListener('click', async () => {
    if (preview.state === 'running') preview.pause();
    else await preview.start();
    renderActions();
  });
  $('#pr-reset')?.addEventListener('click', () => {
    preview.reset();
    resetLive();
    renderActions();
  });
  $('#pr-click').addEventListener('change', (e) => {
    s.clickSound = (e.target as HTMLInputElement).checked;
    save();
    renderMic();
  });
}

function renderCamera() {
  const el = $('#pr-camera');
  const s = app.settings;
  const live = !!session.camera;
  const status = live
    ? `<span class="status-tag"><span class="dot ok"></span>Live</span>`
    : !s.camera
      ? `<span class="status-tag"><span class="dot"></span>Off</span>`
      : session.cameraError
        ? `<span class="status-tag"><span class="dot bad"></span>Unavailable</span>`
        : `<span class="status-tag"><span class="dot"></span>Not started</span>`;
  let body: string;
  if (live) {
    body = `<div class="cam ${s.mirror ? 'mirrored' : ''} ${app.inTake ? 'recording' : ''}" id="cam" title="Click to move the box over your strumming hand">
        <div class="mirror" id="cam-mirror"><div class="zone" id="zone"></div></div>
        <div class="rec">REC</div>
      </div>
      <div class="cam-foot" id="cam-foot"></div>`;
  } else if (!s.camera) {
    body = `<div class="cam-empty">Camera is off. Practice is audio-only.<button class="btn small" id="cam-on">Turn camera on</button></div>`;
  } else if (session.cameraError) {
    body = `<div class="cam-empty">${esc(session.cameraError)}<span class="small">Practice continues audio-only.</span>${session.connected ? '' : '<button class="btn small" id="cam-connect">Retry</button>'}</div>`;
  } else {
    body = `<div class="cam-empty">Optional. The camera records your strumming hand so you can replay mistakes.<button class="btn small" id="cam-connect">Enable camera &amp; mic</button></div>`;
  }
  el.innerHTML = `<div class="card-head"><h2>Camera</h2>${status}</div>${body}`;

  $('#cam-on')?.addEventListener('click', async () => {
    s.camera = true;
    save();
    session.disconnect();
    await ensureConnected();
  });
  $('#cam-connect')?.addEventListener('click', async () => {
    session.disconnect();
    await ensureConnected();
  });
  if (live) {
    const cam = $('#cam');
    $('#cam-mirror').prepend(session.video);
    session.video.play().catch(() => undefined);
    placeZone();
    cam.addEventListener('click', (e) => {
      const r = cam.getBoundingClientRect();
      let fx = (e.clientX - r.left) / r.width;
      const fy = (e.clientY - r.top) / r.height;
      if (s.mirror) fx = 1 - fx;
      const z = s.zone;
      z.x = clamp(fx - z.w / 2, 0, 1 - z.w);
      z.y = clamp(fy - z.h / 2, 0, 1 - z.h);
      save();
      if (session.tracker) session.tracker.zone = { ...z };
      placeZone();
    });
  }
}

function placeZone() {
  const z = app.settings.zone;
  const el = $('#zone');
  if (el) Object.assign(el.style, { left: `${z.x * 100}%`, top: `${z.y * 100}%`, width: `${z.w * 100}%`, height: `${z.h * 100}%` });
}

function renderMic() {
  const el = $('#pr-mic');
  const s = app.settings;
  const cal = session.calibration;
  let status = `<span class="status-tag" id="mic-status"><span class="dot"></span>Off</span>`;
  let extra = '';
  if (app.connecting) status = `<span class="status-tag"><span class="dot warn"></span>Waiting…</span>`;
  else if (!session.connected && session.micError) {
    status = `<span class="status-tag"><span class="dot bad"></span>Blocked</span>`;
    extra = `<div class="note err small">${esc(session.micError)}<div class="row" style="margin-top:8px"><button class="btn small" id="mic-retry">Retry</button><span class="muted">You can still use ▶ Preview without grading.</span></div></div>`;
  } else if (session.connected) status = `<span class="status-tag" id="mic-status"><span class="dot ok"></span>Listening</span>`;
  const calLine = !session.connected
    ? `<span class="muted">Starts when you press Start take.</span>`
    : app.calibrating
      ? `<span class="muted">Calibrating…</span>`
      : cal
        ? `<span class="${cal.ok ? 'ink2' : 'c-late'}">${cal.ok ? 'Calibrated' : 'Calibration found problems'}${cal.snrDb !== null ? ` · strums ${cal.snrDb.toFixed(0)} dB above noise` : ''}</span> <button class="btn link small" id="mic-cal">Recalibrate</button>`
        : `<span class="muted">Not calibrated yet. It runs automatically before your first take.</span>`;
  el.innerHTML = `
    <div class="card-head"><h2>${session.input.direct ? 'Guitar input' : 'Microphone'}</h2>${status}</div>
    ${session.mic && session.input.label ? `<div class="input-badge" style="margin-bottom:8px">${esc(session.input.label)}${session.input.direct ? '<span class="tag">DIRECT · USB</span>' : ''}</div>` : ''}
    <div class="segmeter" id="mic-meter" aria-hidden="true">${'<i></i>'.repeat(24)}</div>
    ${extra}
    <div class="hint">${ICONS.headphones}<span>${
      session.input.direct
        ? 'Direct guitar signal: no room noise or click bleed. Keep onboard effects off.'
        : s.clickSound
          ? 'Use headphones for accurate timing.'
          : 'Silent metronome: follow the arrows and flash.'
    }</span></div>
    <div class="small" style="margin-top:10px">${calLine}</div>`;
  $('#mic-retry')?.addEventListener('click', async () => {
    session.disconnect();
    await ensureConnected();
  });
  $('#mic-cal')?.addEventListener('click', () => runCalibration());
}

// ───────────────────────── Last take ─────────────────────────

function renderLastTake() {
  const el = $('#pr-last');
  const t = latestTake();
  if (!t) {
    el.innerHTML = `<div class="empty-take"><span class="card-title">Last take</span><span>Your score, timing chart and feedback will appear here after your first take.</span></div>`;
    return;
  }
  const a = t.analysis;
  const g = a.grade;
  const c = a.confidence;
  const d = describePattern(t.strokes);
  const extras = g.counts.extras;
  const feedback = c.gradable
    ? [...a.notes.map((n) => n.text), ...(a.camera.status === 'observed' ? a.camera.notes.slice(0, 1).map((n) => `Camera (estimated): ${n.text}`) : [])].slice(0, 3)
    : c.reasons.slice(0, 2);
  const flags = flagsOf(t);
  const dur = t.recording.samples.length / t.recording.sampleRate;
  el.innerHTML = `
  <div class="lasttake">
    <section>
      <div class="lt-head"><span class="card-title">Last take</span><span class="lt-meta">${a.completedBars} of ${a.totalBars} bars · ${t.bpm} BPM · ${esc(d.title)}</span></div>
      <div class="lt-scoreline">
        ${c.gradable ? `<div class="bigscore">${g.score}<small>/ 100</small></div>` : `<div class="bigscore na">Not graded</div>`}
        ${
          c.gradable
            ? `<div class="lt-stats">
                <div><div class="k">Timing</div><div class="v teal">${g.timingAccuracy}%</div></div>
                <div><div class="k">Missed</div><div class="v">${g.counts.missed}</div></div>
                <div><div class="k">Extra</div><div class="v ${extras ? 'amber' : ''}">${extras}</div></div>
              </div>`
            : ''
        }
      </div>
      ${c.gradable ? dotChartHtml(t) : ''}
    </section>
    <section class="feedback">
      <h3>${ICONS.wave.replace('<svg', '<svg width="20" height="20" style="color:var(--accent)"')}Feedback</h3>
      <ul>${feedback.length ? feedback.map((f) => `<li>${esc(f)}</li>`).join('') : '<li>No repeated timing problems in this take.</li>'}</ul>
      <button class="btn" id="lt-review">▶&nbsp; Review evidence</button>
    </section>
    <section>
      <div class="ink2" style="margin-bottom:10px">Evidence</div>
      <button class="evidence-thumb" id="lt-thumb" aria-label="Open the take review">
        ${t.video ? `<video id="lt-video" src="${t.video.url}" muted playsinline preload="auto"></video>` : `<canvas id="lt-wave"></canvas>`}
        <span class="play"></span>
        <span class="time">${t.video ? '' : 'audio · '}${mmss(dur)}</span>
      </button>
    </section>
  </div>`;
  const open = () => {
    app.currentTakeId = t.id;
    app.selected = flags[0]?.id ?? null;
    go('sessions');
  };
  $('#lt-review').addEventListener('click', open);
  $('#lt-thumb').addEventListener('click', open);
  const v = $('#lt-video') as HTMLVideoElement | null;
  if (v && t.video) {
    const at = Math.max(0, (flags[0]?.time ?? t.schedule.startTime) - t.video.offset);
    v.addEventListener('loadedmetadata', () => {
      if (v.duration === Infinity) {
        v.currentTime = 1e101;
        v.addEventListener('timeupdate', () => (v.currentTime = at), { once: true });
      } else v.currentTime = at;
    });
  }
  const cv = $('#lt-wave') as HTMLCanvasElement | null;
  if (cv) drawMiniWave(cv, t);
}

function mmss(sec: number): string {
  const m = Math.floor(sec / 60);
  return `${String(m).padStart(2, '0')}:${String(Math.floor(sec % 60)).padStart(2, '0')}`;
}

/** One dot per position: average timing across bars (above centre = early, below = late), with the spread as a line. */
function dotChartHtml(t: TakeRecord): string {
  const g = t.analysis.grade;
  const length = t.strokes.length;
  const cols = Array.from({ length }, (_, pos) => {
    const rs = g.slots.filter((r) => r.slot.patternPos === pos);
    if (!rs.length) return '<div class="col"></div>';
    const half = (rs[0].slot.dur / 2) * 1000;
    const tol = rs[0].tolerance * 1000;
    const y = (ms: number) => 50 + clamp(ms / half, -1, 1) * 38;
    const name = positionName(pos);
    if (rs[0].slot.stroke === 'ghost') {
      const hits = rs.filter((r) => r.outcome === 'ghost-hit').length;
      return hits
        ? `<div class="col c-ghost" title="“${name}” ghost: audible in ${hits} of ${rs.length} bars"><span class="pt" style="top:50%"></span></div>`
        : `<div class="col" title="“${name}” ghost: silent in every bar"><span class="pt ghost" style="top:50%"></span></div>`;
    }
    const offs = rs.filter((r) => r.offsetMs !== undefined).map((r) => r.offsetMs!);
    const missed = rs.filter((r) => r.outcome === 'missed').length;
    if (!offs.length && !missed) return `<div class="col" title="“${name}”: too faint to judge"><span class="pt ghost" style="top:50%"></span></div>`;
    if (!offs.length || missed / rs.length >= 0.5) {
      // Mostly missed: put the ✕ where the closest strums actually landed, if there were any.
      const near = rs.filter((r) => r.outcome === 'missed' && r.nearest).map((r) => r.nearest!.offsetMs);
      const at = near.length ? near.reduce((a, b) => a + b, 0) / near.length : null;
      const hint = at !== null ? `; closest strums averaged ${Math.abs(Math.round(at))} ms ${at > 0 ? 'late' : 'early'}` : '';
      return `<div class="col c-miss" title="“${name}”: missed in ${missed} of ${rs.length} bars${hint}"><span class="pt x" style="top:${at !== null ? y(at) : 50}%"></span></div>`;
    }
    const mean = offs.reduce((a, b) => a + b, 0) / offs.length;
    const cls = Math.abs(mean) <= tol ? 'c-ok' : mean > 0 ? 'c-late' : 'c-early';
    const lo = y(Math.min(...offs));
    const hi = y(Math.max(...offs));
    return `<div class="col ${cls}" title="“${name}”: average ${mean >= 0 ? '+' : ''}${Math.round(mean)} ms${missed ? `, missed ${missed}×` : ''}">
      <span class="rng" style="top:${lo}%;height:${Math.max(2, hi - lo)}%"></span><span class="pt" style="top:${y(mean)}%"></span></div>`;
  }).join('');
  const grid = length > SLOTS_PER_BAR ? ` style="grid-template-columns: repeat(${length}, minmax(0, 1fr))"` : '';
  const labels = Array.from({ length }, (_, i) => positionName(i % SLOTS_PER_BAR));
  return `<div class="dotchart${length > SLOTS_PER_BAR ? ' two-bar' : ''}" role="img" aria-label="Average timing per position"${grid}>${cols}</div>
    <div class="dot-labels"${grid}>${labels.map((l) => `<span>${l.replace(/^\d&$/, '&')}</span>`).join('')}</div>
    ${length > SLOTS_PER_BAR ? '<div class="dot-bars"><span>Bar 1</span><span>Bar 2</span></div>' : ''}
    <div class="small muted" style="margin-top:4px">Dot above the line = early, below = late. The line shows the spread across bars.</div>`;
}

function drawMiniWave(cv: HTMLCanvasElement, t: TakeRecord) {
  const W = (cv.width = 480);
  const H = (cv.height = 330);
  const c = cv.getContext('2d')!;
  c.fillStyle = '#161616';
  c.fillRect(0, 0, W, H);
  c.fillStyle = '#43d6b0';
  const x = t.recording.samples;
  const step = Math.max(1, Math.floor(x.length / W));
  for (let px = 0; px < W; px++) {
    let p = 0;
    for (let i = px * step; i < Math.min(x.length, (px + 1) * step); i++) p = Math.max(p, Math.abs(x[i]));
    const h = Math.min(1, Math.sqrt(p) * 1.3) * (H * 0.42);
    c.fillRect(px, H / 2 - h, 1, 2 * h);
  }
}

// ───────────────────────── Actions ─────────────────────────

async function runCalibration(): Promise<boolean> {
  if (!(await ensureConnected())) return false;
  app.calibrating = true;
  setMsg('');
  refreshPractice();
  let ok = false;
  try {
    const r = await session.calibrate();
    ok = r.ok;
    setMsg(
      r.ok
        ? ''
        : `<div class="note warn small"><b>Calibration found problems:</b><ul class="notes-list">${r.messages.map((m) => `<li>${esc(m)}</li>`).join('')}</ul></div>`,
    );
  } catch (e) {
    setMsg(`<div class="note warn small">${esc((e as Error).message)}</div>`);
  }
  app.calibrating = false;
  resetLive();
  refreshPractice();
  return ok;
}

async function startTake(force = false): Promise<void> {
  preview.reset();
  resetLive();
  setMsg('');
  if (!(await ensureConnected())) {
    setMsg(`<div class="note err small">The microphone isn't available, so takes can't be graded. See the Microphone panel. ▶ Preview still works without it.</div>`);
    return;
  }
  // First take of the session: calibrate automatically (≈10 s).
  if (!session.calibration && !force) {
    const ok = await runCalibration();
    if (!ok) {
      setMsg(
        `${app.message}<div class="row" style="margin-top:8px"><button class="btn small" id="pr-anyway">Record anyway</button><button class="btn small" id="pr-recal">Calibrate again</button></div>`,
      );
      $('#pr-anyway')?.addEventListener('click', () => startTake(true));
      $('#pr-recal')?.addEventListener('click', () => runCalibration());
      return;
    }
  }
  app.inTake = true;
  lockNav(true);
  refreshPractice();
  try {
    const take = await session.runTake();
    addTake(take, disposeTake);
    app.inTake = false;
    lockNav(false);
    resetLive();
    notify();
    $('#pr-last')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  } catch (e) {
    app.inTake = false;
    lockNav(false);
    setMsg(`<div class="note err small">The take failed: ${esc((e as Error).message)}</div>`);
    refreshPractice();
  }
}

function lockNav(lock: boolean) {
  $$('.nav-btn').forEach((b) => ((b as HTMLButtonElement).disabled = lock && b.dataset.view !== 'practice'));
}

// ───────────────────────── Live (every frame) ─────────────────────────

let micHold = 0;
let lastMotion = 0;

const setStrips = (bar: number, pos: number) => setPatternPosition($('#pr-strip-wrap'), bar, pos);

/**
 * Plain practice with a random pattern queued: move on to it every N bars, exactly on a bar line
 * (N is even, so a 2-bar pattern always starts on its first bar), and count down to it.
 */
function autoAdvance(bar: number) {
  const s = app.settings;
  const every = s.random.changeEvery;
  if (switchAtBar !== null && bar >= switchAtBar && shownSwitch !== switchAtBar) {
    shownSwitch = switchAtBar;
    useNext(false);
  }
  if (!upNext || s.grading || !every) return;
  const left = every - (bar % every);
  const el = $('#pr-next-in');
  const text = left === 1 ? 'next pattern after this bar' : `next pattern in ${left} bars`;
  if (el && el.textContent !== text) el.textContent = text;
}

function resetLive() {
  const bar = $('#pr-bar');
  if (bar) bar.textContent = 'Ready';
  const pr = $('#pr-progress');
  if (pr) pr.style.width = '0';
  setStrips(-1, -1);
  showOverlay(null);
  setBeat(-1);
  applyFlash($('#pr-stage'), false, false);
}

function showOverlay(n: string | null, t = '') {
  const el = $('#pr-count');
  if (!el) return;
  el.classList.toggle('hidden', n === null);
  if (n === null) return;
  const nEl = el.querySelector('.n')!;
  const tEl = el.querySelector('.t')!;
  if (nEl.textContent !== n) nEl.textContent = n;
  if (tEl.textContent !== t) tEl.textContent = t;
}

function setBeat(beat: number) {
  $$('#pr-beats .b').forEach((b, i) => b.classList.toggle('on', i === beat));
}

function setText(sel: string, text: string) {
  const el = $(sel);
  if (el && el.textContent !== text) el.textContent = text;
}

export function applyFlash(el: HTMLElement | null, on: boolean, bar: boolean): void {
  if (!el) return;
  const show = on && app.settings.flash;
  el.classList.toggle('flash', show && !bar);
  el.classList.toggle('flash-bar', show && bar);
}

export function updatePracticeLive(): void {
  const eng = session.engine;
  // Mic meter + status
  const meter = $('#mic-meter');
  if (meter && eng.ready && session.connected) {
    micHold = Math.max(eng.level, micHold * 0.94);
    const db = 20 * Math.log10(micHold + 1e-6);
    const lit = Math.round(clamp((db + 60) / 60, 0, 1) * 24);
    meter.querySelectorAll('i').forEach((seg, i) => {
      seg.classList.toggle('on', i < lit);
      seg.classList.toggle('hot', i >= 21);
    });
    const st = $('#mic-status');
    if (st) {
      const [cls, txt] = isDeadInput() ? ['bad', 'No signal from guitar'] : micHold > 0.97 ? ['bad', 'Too loud'] : db > -45 ? ['ok', 'Signal good'] : ['', 'Quiet'];
      const html = `<span class="dot ${cls}"></span>${txt}`;
      if (st.innerHTML !== html) st.innerHTML = html;
    }
  }
  // Camera hand status
  const foot = $('#cam-foot');
  if (foot && session.tracker) {
    if (session.tracker.liveEnergy > 0.01) lastMotion = performance.now();
    $('#zone')?.classList.toggle('moving', performance.now() - lastMotion < 400);
    const visible = performance.now() - lastMotion < 1500;
    const html = visible
      ? '<span class="okmark">✓</span><span>Hand visible</span>'
      : '<span class="dot"></span><span>No movement in the box. Click the preview to move it over your strumming hand.</span>';
    if (foot.dataset.v !== String(visible)) {
      foot.dataset.v = String(visible);
      foot.innerHTML = html;
    }
  }

  if (!eng.ready) return;
  const ph = session.phase;
  const stage = $('#pr-stage');
  const prog = $('#pr-progress');
  if (!stage) return;
  const now = visualNow();

  if (ph.kind === 'calibrating') {
    setStrips(-1, -1);
    if (ph.step === 'quiet') {
      setText('#pr-bar', 'Calibrating');
      showOverlay('…', 'Stay quiet. Measuring room noise.');
      setBeat(-1);
      applyFlash(stage, false, false);
    } else {
      const i = lastAtOrBefore(ph.beats.map((time) => ({ time })), now);
      setText('#pr-bar', 'Calibrating');
      if (i < 4) showOverlay(i < 0 ? '…' : String(4 - i), 'Then strum once on each click');
      else showOverlay(i <= 7 ? '↓' : '…', i <= 7 ? `Test strum ${i - 3} of 4` : 'Checking…');
      setBeat(i >= 0 ? i % 4 : -1);
      applyFlash(stage, i >= 0 && now - ph.beats[i] < 0.09, i === 0 || i === 4);
    }
    return;
  }

  if (ph.kind === 'take') {
    const s = ph.schedule;
    const bars = s.slots[s.slots.length - 1].bar + 1;
    if (now < s.countIn[0].time - 0.02) {
      setText('#pr-bar', 'Get ready');
      showOverlay('…', 'Count-in');
    } else if (now < s.startTime) {
      const i = Math.max(0, lastAtOrBefore(s.countIn, now));
      setText('#pr-bar', 'Count-in');
      showOverlay(String(4 - i), 'Start on the next 1');
      setBeat(i);
      setStrips(-1, -1);
      applyFlash(stage, now - s.countIn[i].time < 0.09, i === 0);
    } else if (now < s.endTime) {
      showOverlay(null);
      const sl = s.slots[lastAtOrBefore(s.slots, now)];
      setText('#pr-bar', `Bar ${sl.bar + 1} of ${bars}`);
      setStrips(sl.bar, sl.pos);
      setBeat(Math.floor(sl.pos / 2));
      applyFlash(stage, sl.pos % 2 === 0 && now - sl.time < 0.09, sl.pos === 0);
      prog.style.width = `${((now - s.startTime) / (s.endTime - s.startTime)) * 100}%`;
    } else {
      setText('#pr-bar', 'Analysing…');
      showOverlay(null);
      setStrips(-1, -1);
      setBeat(-1);
      applyFlash(stage, false, false);
      prog.style.width = '100%';
    }
    return;
  }

  // Preview metronome (no recording).
  const cur = preview.current(visualNow());
  if (!cur) {
    if (preview.state === 'running') setText('#pr-bar', 'Starting…');
    return;
  }
  if (cur.kind === 'countin') {
    setText('#pr-bar', 'Count-in');
    showOverlay(String(4 - cur.pos), 'Preview');
    setBeat(cur.pos);
    setStrips(-1, -1);
    applyFlash(stage, now - cur.time < 0.09, cur.pos === 0);
  } else {
    showOverlay(null);
    autoAdvance(cur.bar);
    const phase = guitarPhase(cur.bar);
    const who = phase === 'listen' && app.settings.practiceGuitar === 'example' ? ' · 🎧 Listen' : phase === 'you' ? ' · Your turn' : '';
    setText('#pr-bar', `${app.settings.grading ? 'Preview · bar' : 'Bar'} ${cur.bar + 1}${who}`);
    setStrips(cur.bar, cur.pos);
    setBeat(Math.floor(cur.pos / 2));
    applyFlash(stage, cur.pos % 2 === 0 && now - cur.time < 0.09, cur.pos === 0);
  }
}
