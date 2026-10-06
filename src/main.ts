import './styles.css';
import { SCORE_RULES } from './core/grade';
import { CLICK_PITCHES, type ClickPitch } from './core/onsets';
import { PRESETS, describePattern, findPreset, positionName } from './core/patterns';
import { MAX_BPM, MIN_BPM, clamp, lastAtOrBefore, onTimeTolerance, slotDuration, type Slot } from './core/timing';
import { SCENARIOS } from './dev/harness';
import { encodeWav } from './app/audio';
import { PreviewMetronome } from './app/preview';
import { PracticeSession, type TakeRecord } from './app/session';
import { BAR_CHOICES, loadSettings, saveSettings } from './app/settings';
import { $, $$, download, esc, ms } from './ui/dom';
import { patternStripHtml, setStripPosition } from './ui/patternStrip';
import { drawTimeline } from './ui/timeline';

type View = 'setup' | 'practice' | 'results';

const params = new URLSearchParams(location.search);
const harnessMode = params.has('harness');

const app = {
  settings: loadSettings(),
  view: 'setup' as View,
  scenarioId: SCENARIOS.some((s) => s.id === params.get('harness')) ? params.get('harness')! : 'mixed',
  take: null as TakeRecord | null,
  selected: null as string | null,
  connecting: false,
  practiceMsg: '' as string,
  calibrating: false,
  inTake: false,
};

const session = new PracticeSession(
  () => app.settings,
  () => (harnessMode ? (SCENARIOS.find((s) => s.id === app.scenarioId) ?? SCENARIOS[0]) : null),
  () => {
    if (app.view === 'practice') renderPracticeSide();
  },
);
const preview = new PreviewMetronome(session.engine, () => app.settings);

function save() {
  saveSettings(app.settings);
}

// ───────────────────────────── Shell ─────────────────────────────

const root = $('#app');
root.innerHTML = `
  ${harnessMode ? '<div class="harness-banner">TEST HARNESS: the microphone and camera are replaced by a scripted virtual guitarist (synthetic audio + video). Remove ?harness from the URL for real practice.</div>' : ''}
  <header class="top">
    <div class="brand"><span class="dot"></span>Strum Coach</div>
    <nav class="steps" aria-label="Steps">
      <button data-view="setup">1 · Setup</button>
      <button data-view="practice">2 · Practice</button>
      <button data-view="results">3 · Results</button>
    </nav>
    <div class="privacy">Runs entirely in this browser tab. Nothing is uploaded.</div>
  </header>
  <main id="view"></main>`;
const viewEl = $('#view');
$$('nav.steps button').forEach((b) => b.addEventListener('click', () => go(b.dataset.view as View)));

function go(v: View) {
  if (app.inTake || app.calibrating) return;
  if (v === 'results' && !app.take) return;
  if (v !== 'setup') preview.reset();
  stopReplay();
  app.view = v;
  $$('nav.steps button').forEach((b) => {
    if (b.dataset.view === v) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
    (b as HTMLButtonElement).disabled = (b.dataset.view === 'results' && !app.take) || app.inTake;
  });
  if (v === 'setup') renderSetup();
  else if (v === 'practice') enterPractice();
  else renderResults();
  window.scrollTo({ top: 0 });
}

// ───────────────────────────── Setup ─────────────────────────────

function renderSetup() {
  const s = app.settings;
  viewEl.innerHTML = `
  <div class="grid cols-2">
    <section class="card stack">
      <h2>Pattern</h2>
      <div class="row" id="presets">
        ${PRESETS.map((p) => `<button class="chip" data-preset="${p.id}">${esc(p.name)}</button>`).join('')}
      </div>
      <div class="flash-wrap" id="pv-flash">${patternStripHtml(s.strokes, { editable: true, id: 'pv-strip' })}</div>
      <div class="legend">
        <span><span class="sw strum"></span>Strum: hit the strings</span>
        <span><span class="sw ghost"></span>Ghost: keep moving, miss the strings</span>
        <span>↓ on numbers, ↑ on “&amp;”. Click a position to toggle it.</span>
      </div>
      <div id="pattern-explain"></div>
      <div class="row">
        <button class="btn" id="pv-start">▶ Start</button>
        <button class="btn" id="pv-pause">⏸ Pause</button>
        <button class="btn" id="pv-reset">↺ Reset</button>
        <span class="muted" id="pv-status">Preview the guide with the metronome (no recording).</span>
      </div>
    </section>

    <section class="card stack">
      <h2>Session</h2>
      <div>
        <label class="field" for="bpm-range">Tempo</label>
        <div class="row">
          <button class="btn" id="bpm-down" aria-label="Slower">−5</button>
          <span class="tempo-num" id="bpm-num">${s.bpm}</span><span class="muted">BPM</span>
          <button class="btn" id="bpm-up" aria-label="Faster">+5</button>
          <input type="number" id="bpm-input" min="${MIN_BPM}" max="${MAX_BPM}" value="${s.bpm}" aria-label="Tempo in BPM" />
        </div>
        <input type="range" id="bpm-range" min="${MIN_BPM}" max="${MAX_BPM}" value="${s.bpm}" />
        <div class="small muted" id="tol-text"></div>
      </div>
      <div>
        <label class="field">Session length</label>
        <div class="row">
          <div class="seg" id="bars">${BAR_CHOICES.map((b) => `<button data-bars="${b}">${b}</button>`).join('')}</div>
          <span class="muted">bars <span id="bars-time"></span></span>
        </div>
      </div>
      <div class="stack">
        <label class="field">Metronome</label>
        <label class="check"><input type="checkbox" id="click-sound" ${s.clickSound ? 'checked' : ''}/> <span>Click sound <span class="small muted">(off = silent metronome; follow the visual flash and highlight)</span></span></label>
        <div class="row"><span class="small muted">Click pitch</span>
          <div class="seg" id="pitch">${(Object.keys(CLICK_PITCHES) as ClickPitch[]).map((p) => `<button data-pitch="${p}" aria-pressed="${p === s.clickPitch}" title="${CLICK_PITCHES[p].bar} / ${CLICK_PITCHES[p].beat} Hz">${CLICK_PITCHES[p].label}</button>`).join('')}</div>
          <span class="small muted">Press ▶ Start to hear it.</span></div>
        <label class="check"><input type="checkbox" id="click-and" ${s.clickOnAnd ? 'checked' : ''}/> <span>Soft click on every “&amp;”</span></label>
        <label class="check"><input type="checkbox" id="flash" ${s.flash ? 'checked' : ''}/> <span>Flash on each beat</span></label>
        <div class="row"><span class="small muted">Volume</span><input type="range" id="vol" min="0" max="1" step="0.05" value="${s.clickVolume}" style="max-width:200px"/></div>
        <div class="note small">🎧 <b>Use headphones if you can.</b> A click from speakers can leak into the mic. Click tones are filtered out of strum detection, but headphones or the silent metronome give the cleanest grading.</div>
      </div>
      <div class="stack">
        <label class="field">Camera</label>
        <label class="check"><input type="checkbox" id="camera" ${s.camera ? 'checked' : ''}/> <span>Use camera for review (optional)<br><span class="small muted">Records synchronized video so you can replay mistakes. Grading uses audio only. Without a camera the app works audio-only.</span></span></label>
      </div>
      <details>
        <summary>Latency adjustment (${s.offsetMs >= 0 ? '+' : ''}${s.offsetMs} ms)</summary>
        <p class="small ink2">The app measures speaker output delay automatically and adds the mic's reported input delay (or assumes 10 ms). If strums you're sure were on time grade consistently late or early, shift this. Calibration can suggest a value.</p>
        <div class="row"><input type="range" id="offset" min="-150" max="250" step="5" value="${s.offsetMs}" style="max-width:260px"/><span id="offset-val">${ms(s.offsetMs)}</span></div>
      </details>
      ${
        harnessMode
          ? `<div class="note warn small"><b>Test harness scenario</b><br><select id="scenario">${SCENARIOS.map((x) => `<option value="${x.id}" ${x.id === app.scenarioId ? 'selected' : ''}>${esc(x.label)}</option>`).join('')}</select></div>`
          : ''
      }
      <button class="btn primary big" id="go-practice">Start practice →</button>
      <p class="small muted">You'll be asked for microphone access (required for grading) and camera access (optional).</p>
    </section>
  </div>`;

  const refreshPattern = () => {
    const d = describePattern(app.settings.strokes);
    $('#pattern-explain').innerHTML = `<h3>${esc(d.title)}</h3><p class="ink2">${esc(d.summary)}</p><p><b>Focus:</b> ${esc(d.focus)}</p><p class="small muted">${esc(d.stats)}</p>`;
    const preset = findPreset(app.settings.strokes);
    $$('#presets .chip').forEach((c) => c.setAttribute('aria-pressed', String(c.dataset.preset === preset?.id)));
  };
  const redrawStrip = () => {
    $('#pv-flash').innerHTML = patternStripHtml(app.settings.strokes, { editable: true, id: 'pv-strip' });
    bindStrip();
    refreshPattern();
  };
  const bindStrip = () =>
    $$('#pv-strip .cell').forEach((c) =>
      c.addEventListener('click', () => {
        const i = Number(c.dataset.pos);
        app.settings.strokes[i] = app.settings.strokes[i] === 'strum' ? 'ghost' : 'strum';
        save();
        redrawStrip();
      }),
    );
  bindStrip();
  refreshPattern();
  $$('#presets .chip').forEach((c) =>
    c.addEventListener('click', () => {
      app.settings.strokes = [...PRESETS.find((p) => p.id === c.dataset.preset)!.strokes];
      save();
      redrawStrip();
    }),
  );

  const setBpm = (v: number) => {
    app.settings.bpm = clamp(Math.round(v) || 80, MIN_BPM, MAX_BPM);
    save();
    $('#bpm-num').textContent = String(app.settings.bpm);
    ($('#bpm-range') as HTMLInputElement).value = String(app.settings.bpm);
    ($('#bpm-input') as HTMLInputElement).value = String(app.settings.bpm);
    const tol = Math.round(onTimeTolerance(slotDuration(app.settings.bpm)) * 1000);
    $('#tol-text').textContent = `“On time” window at this tempo: ±${tol} ms (20% of an eighth note, kept within 30–70 ms).`;
    refreshBars();
  };
  const refreshBars = () => {
    $$('#bars button').forEach((b) => b.setAttribute('aria-pressed', String(Number(b.dataset.bars) === app.settings.bars)));
    const secs = ((app.settings.bars + 1) * 4 * 60) / app.settings.bpm;
    $('#bars-time').textContent = `(≈${Math.round(secs)} s including count-in)`;
  };
  setBpm(app.settings.bpm);
  $('#bpm-range').addEventListener('input', (e) => setBpm(Number((e.target as HTMLInputElement).value)));
  $('#bpm-input').addEventListener('change', (e) => setBpm(Number((e.target as HTMLInputElement).value)));
  $('#bpm-down').addEventListener('click', () => setBpm(app.settings.bpm - 5));
  $('#bpm-up').addEventListener('click', () => setBpm(app.settings.bpm + 5));
  $$('#bars button').forEach((b) =>
    b.addEventListener('click', () => {
      app.settings.bars = Number(b.dataset.bars);
      save();
      refreshBars();
    }),
  );
  const bindCheck = (id: string, key: 'clickSound' | 'clickOnAnd' | 'flash' | 'camera') =>
    $(`#${id}`).addEventListener('change', (e) => {
      app.settings[key] = (e.target as HTMLInputElement).checked;
      save();
      if (key === 'camera' && session.connected) session.disconnect();
    });
  bindCheck('click-sound', 'clickSound');
  bindCheck('click-and', 'clickOnAnd');
  bindCheck('flash', 'flash');
  bindCheck('camera', 'camera');
  $$('#pitch button').forEach((b) =>
    b.addEventListener('click', () => {
      app.settings.clickPitch = b.dataset.pitch as ClickPitch;
      save();
      $$('#pitch button').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
      // The detector ignores the click's frequencies, so a calibration made at another pitch no longer applies.
      session.calibration = null;
    }),
  );
  $('#vol').addEventListener('input', (e) => {
    app.settings.clickVolume = Number((e.target as HTMLInputElement).value);
    save();
  });
  $('#offset').addEventListener('input', (e) => {
    app.settings.offsetMs = Number((e.target as HTMLInputElement).value);
    $('#offset-val').textContent = ms(app.settings.offsetMs);
    save();
  });
  $('#scenario')?.addEventListener('change', (e) => {
    app.scenarioId = (e.target as HTMLSelectElement).value;
    if (session.connected) session.disconnect();
  });
  $('#pv-start').addEventListener('click', () => preview.start());
  $('#pv-pause').addEventListener('click', () => preview.pause());
  $('#pv-reset').addEventListener('click', () => {
    preview.reset();
    setStripPosition($('#pv-strip'), -1);
  });
  $('#go-practice').addEventListener('click', () => go('practice'));
}

function updateSetupLive() {
  const cur = preview.current();
  const strip = $('#pv-strip');
  const status = $('#pv-status');
  const flash = $('#pv-flash');
  if (!strip || !status) return;
  if (!cur) {
    setStripPosition(strip, -1);
    flash?.classList.remove('flash', 'flash-bar');
    if (preview.state === 'paused') status.textContent = 'Paused. Start resumes after a one-bar count-in.';
    else if (preview.state === 'running') status.textContent = 'Starting…';
    return;
  }
  const now = session.engine.audibleNow();
  if (cur.kind === 'countin') {
    setStripPosition(strip, -1);
    status.textContent = `Count-in: ${4 - cur.pos}…`;
    applyFlash(flash, now - cur.time < 0.09, cur.pos === 0);
  } else {
    setStripPosition(strip, cur.pos);
    status.textContent = `Bar ${cur.bar + 1} · “${positionName(cur.pos)}” · ${app.settings.strokes[cur.pos]}`;
    applyFlash(flash, cur.pos % 2 === 0 && now - cur.time < 0.09, cur.pos === 0);
  }
}

function applyFlash(el: HTMLElement | null, on: boolean, bar: boolean) {
  if (!el) return;
  const show = on && app.settings.flash;
  el.classList.toggle('flash', show && !bar);
  el.classList.toggle('flash-bar', show && bar);
}

// ───────────────────────────── Practice ─────────────────────────────

async function enterPractice() {
  const s = app.settings;
  const d = describePattern(s.strokes);
  viewEl.innerHTML = `
  <div class="grid cols-2">
    <section class="card stack">
      <div class="status-line">
        <div class="status-big" id="p-status">Ready</div>
        <div class="status-sub" id="p-sub">${esc(d.title)} · ${s.bpm} BPM · ${s.bars} bars</div>
      </div>
      <div class="progress" aria-label="Take progress"><div id="p-progress"></div></div>
      <div class="countin hidden" id="p-countin" aria-live="assertive"></div>
      <div class="flash-wrap" id="p-flash">${patternStripHtml(s.strokes, { id: 'p-strip' })}</div>
      <p class="ink2" id="p-explain">${esc(d.summary)} <b>${esc(d.focus)}</b></p>
      <div class="row" id="p-controls"></div>
      <div id="p-msg"></div>
    </section>
    <aside class="stack" id="p-side"></aside>
  </div>`;
  renderPracticeControls();
  renderPracticeSide();
  if (!session.connected && !app.connecting) {
    app.connecting = true;
    renderPracticeControls();
    try {
      await session.connect();
    } catch (e) {
      session.micError = `Couldn't start audio: ${(e as Error).message}`;
    }
    app.connecting = false;
    if (app.view === 'practice') {
      renderPracticeControls();
      renderPracticeSide();
    }
  }
}

function renderPracticeControls() {
  const el = $('#p-controls');
  if (!el) return;
  if (app.connecting) {
    el.innerHTML = `<div class="note" style="width:100%">Waiting for microphone${app.settings.camera ? ' and camera' : ''} access. If Chrome shows a permission prompt near the address bar, choose <b>Allow</b>.</div>
      <button class="btn" id="p-back-wait">← Back to setup</button>`;
    $('#p-back-wait').addEventListener('click', () => {
      app.connecting = false;
      go('setup');
    });
    return;
  }
  if (app.inTake) {
    el.innerHTML = `<button class="btn big danger" id="p-stop">■ Stop take</button><span class="muted">Feedback appears after the take, so just play.</span>`;
    $('#p-stop').addEventListener('click', () => session.requestStop('You stopped the take early.'));
    return;
  }
  if (app.calibrating) {
    el.innerHTML = `<button class="btn" id="p-cal-cancel">Cancel calibration</button>`;
    $('#p-cal-cancel').addEventListener('click', () => session.requestStop('Calibration cancelled.'));
    return;
  }
  if (!session.connected) {
    el.innerHTML = `<div class="note err stack" style="width:100%">
        <div><b>Microphone unavailable.</b> ${esc(session.micError ?? 'Not connected yet.')}</div>
        <div class="row"><button class="btn primary" id="p-retry">Retry</button>
        <button class="btn" id="p-metro">Practice with the metronome only (no grading)</button></div>
      </div>`;
    $('#p-retry').addEventListener('click', () => {
      session.disconnect();
      enterPractice();
    });
    $('#p-metro').addEventListener('click', () => go('setup'));
    return;
  }
  const cal = session.calibration;
  el.innerHTML = cal
    ? `<button class="btn primary big" id="p-start">● Start take</button><button class="btn" id="p-cal">Recalibrate</button><button class="btn" id="p-back">← Setup</button>`
    : `<button class="btn primary big" id="p-cal">Calibrate (≈10 s)</button><button class="btn" id="p-start">Skip calibration and start take</button><button class="btn" id="p-back">← Setup</button>`;
  $('#p-start').addEventListener('click', startTake);
  $('#p-cal').addEventListener('click', runCalibration);
  $('#p-back').addEventListener('click', () => go('setup'));
}

function setPracticeMsg(html: string) {
  app.practiceMsg = html;
  const el = $('#p-msg');
  if (el) el.innerHTML = html;
}

async function runCalibration() {
  app.calibrating = true;
  setPracticeMsg('');
  renderPracticeControls();
  try {
    const r = await session.calibrate();
    setPracticeMsg(
      r.ok
        ? `<div class="note ok">Calibration done. Ready to record a take.</div>`
        : `<div class="note warn">Calibration finished with problems. Check the notes on the right, fix what you can, and recalibrate. You can still record a take, but grading may refuse to score it.</div>`,
    );
  } catch (e) {
    setPracticeMsg(`<div class="note warn">${esc((e as Error).message)}</div>`);
  }
  app.calibrating = false;
  resetPracticeLive();
  renderPracticeControls();
  renderPracticeSide();
}

async function startTake() {
  app.inTake = true;
  setPracticeMsg('');
  go_lockNav(true);
  renderPracticeControls();
  $('.cam')?.classList.add('recording');
  try {
    const take = await session.runTake();
    if (app.take) disposeTake(app.take);
    app.take = take;
    app.selected = null;
    app.inTake = false;
    go_lockNav(false);
    go('results');
  } catch (e) {
    app.inTake = false;
    go_lockNav(false);
    setPracticeMsg(`<div class="note err">The take failed: ${esc((e as Error).message)}</div>`);
    renderPracticeControls();
  }
}

function go_lockNav(lock: boolean) {
  $$('nav.steps button').forEach((b) => ((b as HTMLButtonElement).disabled = lock || (b.dataset.view === 'results' && !app.take)));
}

function renderPracticeSide() {
  const side = $('#p-side');
  if (!side) return;
  const s = app.settings;
  const cal = session.calibration;
  const lat = session.latency();
  const micLine = session.connected
    ? `<span class="ic ok">✓</span><div><b>Microphone connected</b>${session.rig ? ' (virtual)' : ''}<div class="meter" id="mic-meter"><div></div></div><div class="small muted">Strum: the bar should jump well above where it sits in silence.</div></div>`
    : `<span class="ic bad">✕</span><div><b>Microphone</b><div class="small">${esc(session.micError ?? (app.connecting ? 'Waiting for permission…' : 'Not connected'))}</div></div>`;
  const camLine = !s.camera
    ? `<span class="ic na">–</span><div><b>Camera off</b><div class="small muted">Audio-only practice. Turn the camera on in Setup to get video review.</div></div>`
    : session.camera
      ? `<span class="ic ok">✓</span><div><b>Camera on</b>${session.cameraError ? `<div class="small">${esc(session.cameraError)}</div>` : ''}</div>`
      : `<span class="ic warn">!</span><div><b>No camera</b><div class="small">${esc(session.cameraError ?? 'Not connected.')}${session.connected ? ' Practice continues audio-only.' : ''}</div></div>`;
  const calLine = cal
    ? `<span class="ic ${cal.ok ? 'ok' : 'warn'}">${cal.ok ? '✓' : '!'}</span><div><b>Calibrated</b><div class="small ink2">Noise ${cal.noiseDb.toFixed(0)} dBFS · test strums ${cal.strumsDetected}/4${cal.snrDb !== null ? ` · ${cal.snrDb.toFixed(0)} dB above noise` : ''}</div></div>`
    : `<span class="ic warn">!</span><div><b>Not calibrated</b><div class="small muted">Calibration measures background noise, checks for click leakage and confirms your strums are detected.</div></div>`;
  const metroLine = s.clickSound
    ? `<span class="ic na">🎧</span><div><b>Metronome audible</b><div class="small muted">Headphones recommended. Or use the silent metronome in Setup.</div></div>`
    : `<span class="ic ok">✓</span><div><b>Silent metronome</b><div class="small muted">Follow the highlight and flash.</div></div>`;

  side.innerHTML = `
    <section class="card">
      <ul class="checklist">
        <li>${micLine}</li><li>${camLine}</li><li>${calLine}</li><li>${metroLine}</li>
      </ul>
      <div class="small muted" style="margin-top:8px">Latency compensation: ${Math.round(lat.total * 1000)} ms (output ${Math.round(lat.output * 1000)} + input ${Math.round(lat.input * 1000)}${lat.inputReported ? '' : ' assumed'} + adjustment ${Math.round(lat.manual * 1000)})</div>
    </section>
    ${
      session.camera
        ? `<section class="card stack">
        <h3>Framing</h3>
        <div class="cam ${s.mirror ? 'mirrored' : ''}" id="cam">
          <div class="mirror" id="cam-mirror"><div class="zone" id="zone"></div></div>
          <div class="rec">REC</div>
          <div class="cam-label">Box = strumming zone. Click to move it over your strumming hand.</div>
        </div>
        <div class="small ink2">Show the strumming hand and the guitar body, from the side or the front, in good light. Keep other moving things out of the box.</div>
        <div class="row small"><span class="muted">Movement in zone</span><div class="meter" style="flex:1" id="motion-meter"><div></div></div>
        <label class="check small"><input type="checkbox" id="mirror" ${s.mirror ? 'checked' : ''}/> Mirror</label></div>
      </section>`
        : ''
    }
    ${
      cal
        ? `<section class="card stack"><h3>Calibration notes</h3>
        ${cal.messages.length ? `<ul class="notes-list">${cal.messages.map((m) => `<li>${esc(m)}</li>`).join('')}</ul>` : '<p class="small ink2">No problems found.</p>'}
        ${
          cal.medianOffsetMs !== null
            ? `<p class="small ink2">Your test strums landed ${ms(cal.medianOffsetMs)} from the click (after compensation). This mixes your own timing with any unmeasured device delay, so only use it if you're confident you hit the beats.</p>
               <button class="btn" id="use-offset">Add ${ms(cal.medianOffsetMs)} to the latency adjustment</button>`
            : ''
        }
      </section>`
        : ''
    }`;

  if (session.camera) {
    const cam = $('#cam');
    const mirror = $('#cam-mirror');
    mirror.prepend(session.video);
    session.video.play().catch(() => undefined);
    placeZone();
    cam.addEventListener('click', (e) => {
      const r = cam.getBoundingClientRect();
      let fx = (e.clientX - r.left) / r.width;
      const fy = (e.clientY - r.top) / r.height;
      if (app.settings.mirror) fx = 1 - fx;
      const z = app.settings.zone;
      z.x = clamp(fx - z.w / 2, 0, 1 - z.w);
      z.y = clamp(fy - z.h / 2, 0, 1 - z.h);
      save();
      if (session.tracker) session.tracker.zone = { ...z };
      placeZone();
    });
    $('#mirror').addEventListener('change', (e) => {
      app.settings.mirror = (e.target as HTMLInputElement).checked;
      save();
      cam.classList.toggle('mirrored', app.settings.mirror);
    });
    if (app.inTake) cam.classList.add('recording');
  }
  $('#use-offset')?.addEventListener('click', () => {
    app.settings.offsetMs = clamp(Math.round(app.settings.offsetMs + (cal?.medianOffsetMs ?? 0)), -150, 250);
    save();
    renderPracticeSide();
    setPracticeMsg(`<div class="note">Latency adjustment is now ${ms(app.settings.offsetMs)}. Recalibrate to check.</div>`);
  });
}

function placeZone() {
  const z = app.settings.zone;
  const el = $('#zone');
  if (!el) return;
  Object.assign(el.style, { left: `${z.x * 100}%`, top: `${z.y * 100}%`, width: `${z.w * 100}%`, height: `${z.h * 100}%` });
}

function resetPracticeLive() {
  $('#p-status') && ($('#p-status').textContent = 'Ready');
  $('#p-countin')?.classList.add('hidden');
  setStripPosition($('#p-strip'), -1);
  const pr = $('#p-progress');
  if (pr) pr.style.width = '0';
}

function updatePracticeLive() {
  const eng = session.engine;
  const mm = $('#mic-meter');
  if (mm && eng.ready) {
    const db = 20 * Math.log10(eng.level + 1e-6);
    (mm.firstElementChild as HTMLElement).style.width = `${clamp((db + 60) / 60, 0, 1) * 100}%`;
    mm.classList.toggle('hot', eng.level > 0.95);
  }
  const mo = $('#motion-meter');
  if (mo && session.tracker) {
    const e = session.tracker.liveEnergy;
    (mo.firstElementChild as HTMLElement).style.width = `${clamp(e / 0.08, 0, 1) * 100}%`;
    $('#zone')?.classList.toggle('moving', e > 0.01);
  }
  const ph = session.phase;
  if (ph.kind === 'idle' || !eng.ready) return;
  const now = eng.audibleNow();
  const status = $('#p-status');
  const sub = $('#p-sub');
  const big = $('#p-countin');
  const strip = $('#p-strip');
  const flash = $('#p-flash');
  const prog = $('#p-progress');
  if (!status) return;

  if (ph.kind === 'calibrating') {
    if (ph.step === 'quiet') {
      status.textContent = 'Calibrating 1/2: stay quiet';
      sub.textContent = 'Measuring background noise, then checking whether the metronome click reaches the mic. Don’t play.';
      big.classList.add('hidden');
      applyFlash(flash, false, false);
    } else {
      const i = lastAtOrBefore(ph.beats.map((t) => ({ time: t })), now);
      if (i < 4) {
        status.textContent = 'Calibrating 2/2: count-in';
        sub.textContent = 'Strum once on each of the next 4 clicks.';
        big.classList.remove('hidden');
        big.textContent = i < 0 ? '…' : String(4 - i);
      } else {
        status.textContent = `Strum! (${Math.min(4, i - 3)} of 4)`;
        sub.textContent = 'One firm strum on each click.';
        big.classList.remove('hidden');
        big.textContent = i <= 7 ? '↓' : '…';
      }
      applyFlash(flash, i >= 0 && now - ph.beats[i] < 0.09, i === 0 || i === 4);
    }
    return;
  }

  const s = ph.schedule;
  const total = s.endTime - s.startTime;
  if (now < s.countIn[0].time - 0.02) {
    status.textContent = 'Get ready…';
    big.classList.remove('hidden');
    big.textContent = '…';
  } else if (now < s.startTime) {
    const i = Math.max(0, lastAtOrBefore(s.countIn, now));
    status.textContent = 'Count-in';
    sub.textContent = 'Start strumming on the beat after 1.';
    big.classList.remove('hidden');
    big.textContent = String(4 - i);
    setStripPosition(strip, -1);
    applyFlash(flash, now - s.countIn[i].time < 0.09, i === 0);
  } else if (now < s.endTime) {
    big.classList.add('hidden');
    const i = lastAtOrBefore(s.slots, now);
    const sl = s.slots[i];
    status.textContent = `Bar ${sl.bar + 1} of ${s.slots[s.slots.length - 1].bar + 1}`;
    sub.textContent = `“${positionName(sl.pos)}” ${sl.direction === 'down' ? '↓' : '↑'} ${sl.stroke === 'strum' ? 'strum' : 'ghost (don’t hit the strings)'}`;
    setStripPosition(strip, sl.pos);
    applyFlash(flash, sl.pos % 2 === 0 && now - sl.time < 0.09, sl.pos === 0);
    prog.style.width = `${((now - s.startTime) / total) * 100}%`;
  } else {
    status.textContent = 'Analysing…';
    setStripPosition(strip, -1);
    applyFlash(flash, false, false);
    prog.style.width = '100%';
  }
}

// ───────────────────────────── Results ─────────────────────────────

interface Flag {
  id: string;
  kind: 'early' | 'late' | 'missed' | 'ghost-hit' | 'double';
  slot: Slot;
  expected: number;
  detected: number | null;
  offsetMs: number | null;
  time: number;
}

function flagsOf(t: TakeRecord): Flag[] {
  const g = t.analysis.grade;
  const out: Flag[] = [];
  for (const r of g.slots) {
    if (r.outcome === 'early' || r.outcome === 'late' || r.outcome === 'missed' || r.outcome === 'ghost-hit') {
      out.push({ id: `s${r.slot.index}`, kind: r.outcome, slot: r.slot, expected: r.expected, detected: r.attack?.time ?? null, offsetMs: r.offsetMs ?? null, time: r.attack?.time ?? r.expected });
    }
  }
  g.extras.forEach((e, i) => {
    if (e.kind === 'double') {
      const exp = e.slot.time + t.latency.total;
      out.push({ id: `d${i}`, kind: 'double', slot: e.slot, expected: exp, detected: e.attack.time, offsetMs: e.offsetMs, time: e.attack.time });
    }
  });
  return out.sort((a, b) => a.time - b.time);
}

const KIND_LABEL: Record<Flag['kind'], string> = { early: 'Early', late: 'Late', missed: 'Missed', 'ghost-hit': 'Ghost hit', double: 'Double' };

function describeFlag(f: Flag): string {
  const where = `Bar ${f.slot.bar + 1}, “${positionName(f.slot.pos)}” (${f.slot.direction}stroke position)`;
  switch (f.kind) {
    case 'early':
    case 'late':
      return `${where}: strum expected; attack detected ${ms(f.offsetMs)} (${f.kind}).`;
    case 'missed':
      return `${where}: strum expected; no attack detected within ±${Math.round((f.slot.dur / 2) * 1000)} ms.`;
    case 'ghost-hit':
      return `${where}: ghost stroke (should be silent), but an attack was detected ${ms(f.offsetMs)} from it.`;
    case 'double':
      return `${where}: a second attack ${ms(f.offsetMs)} from the strum that was already matched.`;
  }
}

const replay = {
  mode: 'idle' as 'idle' | 'segment' | 'full',
  end: 0,
  src: null as AudioBufferSourceNode | null,
  startedCtx: 0,
  from: 0,
  rate: 1,
  window: 1,
  slow: false,
  view: { t0: 0, t1: 4 },
  playhead: null as number | null,
  buffer: null as AudioBuffer | null,
};

function renderResults() {
  const t = app.take!;
  const a = t.analysis;
  const g = a.grade;
  const c = a.confidence;
  const flags = flagsOf(t);
  const latMs = Math.round(t.latency.total * 1000);
  const interruptedNote = t.interrupted
    ? `<div class="note warn"><b>Take stopped early.</b> ${esc(t.interrupted)} ${a.completedBars > 0 ? `Graded the ${a.completedBars} completed bar${a.completedBars === 1 ? '' : 's'} of ${a.totalBars}.` : 'No bar was completed.'}</div>`
    : '';
  const tol = Math.round(onTimeTolerance(slotDuration(t.bpm)) * 1000);
  const scoreHtml = c.gradable
    ? `<div class="score">${g.score}<small>/100</small></div>`
    : `<div class="score na">Not graded</div>`;

  viewEl.innerHTML = `
  <div class="stack">
    ${t.harness ? `<div class="note warn small">Synthetic test take (harness scenario: ${esc(t.harness)}).</div>` : ''}
    ${interruptedNote}
    <section class="card stack">
      <div class="score-card">
        <div class="stack" style="min-width:200px">
          <div class="small muted">Take ${t.id} · ${esc(describePattern(t.strokes).title)} · ${t.bpm} BPM · ${a.completedBars} bar${a.completedBars === 1 ? '' : 's'}</div>
          ${scoreHtml}
          <div><span class="badge ${c.level}">Detection confidence: ${c.level}</span></div>
          <div class="small muted">The score rates your timing. Confidence rates how trustworthy the measurement is.</div>
        </div>
        ${
          c.gradable
            ? `<div class="stats">
          <div class="stat ok"><div class="v">${g.counts.onTime}<span class="small muted">/${g.counts.expected}</span></div><div class="k">On time (±${tol} ms)</div></div>
          <div class="stat early"><div class="v">${g.counts.early}</div><div class="k">Early</div></div>
          <div class="stat late"><div class="v">${g.counts.late}</div><div class="k">Late</div></div>
          <div class="stat miss"><div class="v">${g.counts.missed}</div><div class="k">Missed</div></div>
          <div class="stat extra"><div class="v">${g.counts.ghostHits}</div><div class="k">Extra: hit on a ghost</div></div>
          <div class="stat extra"><div class="v">${g.counts.doubles}</div><div class="k">Extra: double hit</div></div>
          <div class="stat"><div class="v">${g.timingAccuracy}%</div><div class="k">Timing accuracy</div></div>
          <div class="stat"><div class="v">${ms(g.meanOffsetMs)}</div><div class="k">Average offset (+ = behind)</div></div>
        </div>`
            : ''
        }
      </div>
      ${
        !c.gradable
          ? `<div class="note err"><b>This take couldn't be graded reliably</b>, so no score is shown rather than a misleading one.<ul class="notes-list">${c.reasons.map((r) => `<li>${esc(r)}</li>`).join('')}</ul>Fix the issue above, recalibrate, and record again. You can still replay the take below.</div>`
          : c.reasons.length
            ? `<div class="note ${c.level === 'high' ? '' : 'warn'} small"><b>About this measurement:</b><ul class="notes-list">${c.reasons.map((r) => `<li>${esc(r)}</li>`).join('')}</ul></div>`
            : ''
      }
    </section>

    <div class="grid cols-2">
      <section class="card stack">
        <h2>Evidence</h2>
        ${
          c.gradable
            ? `<div class="bargrid" id="bargrid">
            <div></div>${['1', '&', '2', '&', '3', '&', '4', '&'].map((l) => `<div class="h">${l}</div>`).join('')}
            ${Array.from({ length: a.completedBars }, (_, b) => {
              const cells = g.slots
                .filter((r) => r.slot.bar === b)
                .map((r) => {
                  const flagged = r.outcome !== 'on-time' && r.outcome !== 'ghost-ok';
                  const sym = { 'on-time': '✓', early: 'E', late: 'L', missed: '✕', 'ghost-hit': '!', 'ghost-ok': '·' }[r.outcome];
                  const title = `${positionName(r.slot.pos)} ${r.slot.stroke}: ${r.outcome}${r.offsetMs !== undefined ? ` (${ms(r.offsetMs)})` : ''}`;
                  return `<button class="c ${r.outcome}" data-flag="s${r.slot.index}" ${flagged || r.attack ? '' : 'disabled'} title="${esc(title)}" aria-label="${esc(title)}">${sym}</button>`;
                })
                .join('');
              return `<div class="bl">Bar ${b + 1}</div>${cells}`;
            }).join('')}
          </div>
          <div class="legend small"><span>✓ on time</span><span style="color:var(--early)">E early</span><span style="color:var(--late)">L late</span><span style="color:var(--miss)">✕ missed</span><span style="color:var(--ghosthit)">! hit on a ghost</span><span>· silent ghost (correct)</span></div>
          <h3>Flagged events (${flags.length})</h3>
          ${
            flags.length
              ? `<ul class="flags">${flags.map((f) => `<li><button data-flag="${f.id}"><span class="tag ${f.kind}">${KIND_LABEL[f.kind]}</span><span>${esc(describeFlag(f))}</span></button></li>`).join('')}</ul>`
              : '<p class="ink2">Nothing flagged. Every expected strum was on time and every ghost stroke was silent.</p>'
          }`
            : '<p class="ink2">No per-stroke results are shown because detection was unreliable.</p>'
        }
      </section>

      <section class="card stack review">
        <h2>Review</h2>
        ${
          t.video
            ? `<video id="rv-video" src="${t.video.url}" playsinline controls preload="auto"></video>`
            : `<div class="audio-only">Audio-only take. Replay plays the recorded microphone audio.${app.settings.camera ? '' : ' Turn the camera on in Setup to record video evidence.'}</div>`
        }
        <div id="rv-caption" class="small ink2">Select a flagged event to replay the moment around it. Solid lines are expected strums (shaded = on-time window), dashed lines are ghost strokes, and coloured markers are detected attacks${t.motion ? '. The purple trace is the estimated vertical position of movement in the strumming zone' : ''}.</div>
        <canvas id="rv-canvas" aria-label="Timeline of expected strokes and detected attacks"></canvas>
        <div class="row">
          <button class="btn" id="rv-seg">▶ Replay segment</button>
          <button class="btn" id="rv-full">▶ Play whole take</button>
          <button class="btn" id="rv-stop">■ Stop</button>
          <label class="check small"><input type="checkbox" id="rv-slow" ${replay.slow ? 'checked' : ''}/> Slow motion (0.5×)</label>
          <select id="rv-win" aria-label="Segment length"><option value="1">±1 s</option><option value="2">±2 s</option></select>
        </div>
      </section>
    </div>

    <div class="grid cols-2">
      <section class="card stack">
        <h2>Audio findings</h2>
        ${
          c.gradable
            ? a.notes.length
              ? `<ul class="notes-list">${a.notes.map((n, i) => `<li>${esc(n.text)} ${n.evidence.length ? `<button class="ev" data-note="${i}">show</button>` : ''}</li>`).join('')}</ul>`
              : '<p class="ink2">No repeated patterns stood out. See the flagged events for individual mistakes.</p>'
            : '<p class="ink2">No findings because the take was not graded.</p>'
        }
        <p class="small muted">Findings come from microphone attack timing only. Audio can't tell which chord you played or whether a strum went down or up.</p>
      </section>
      <section class="card stack">
        <h2>Camera observations <span class="badge ${a.camera.status === 'observed' ? 'medium' : 'low'}" style="vertical-align:2px">${a.camera.status === 'observed' ? 'estimated' : a.camera.status === 'none' ? 'no camera' : 'uncertain'}</span></h2>
        ${a.camera.notes.length ? `<ul class="notes-list">${a.camera.notes.map((n) => `<li>${esc(n.text)}</li>`).join('')}</ul>` : a.camera.status !== 'none' ? '<p class="ink2">No camera observation reached the confidence needed to report it.</p>' : ''}
        <ul class="notes-list small muted">${a.camera.caveats.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>
        ${t.cameraNote ? `<p class="small">${esc(t.cameraNote)}</p>` : ''}
      </section>
    </div>

    <section class="card stack">
      <details>
        <summary>How the score works</summary>
        <div class="stack small">
          <p><b>Detection:</b> the microphone audio is analysed after the take. Strum attacks are sudden broadband rises in the spectrum. Metronome click tones are excluded by frequency, and background noise is measured and ignored.</p>
          <p><b>Matching:</b> each detected attack belongs to the nearest eighth-note position (within half an eighth note, ±${Math.round(slotDuration(t.bpm) * 500)} ms at ${t.bpm} BPM). Each expected strum takes at most one attack, the closest one. Extra attacks at a strum position are “double” hits, and any attack at a ghost position is an “extra on a ghost”. Ghost positions never count as missed.</p>
          <p><b>On-time window:</b> ±${tol} ms at ${t.bpm} BPM (20% of an eighth note, kept within 30–70 ms, so it scales with tempo). Outside it but within the position's half-window: early or late.</p>
          <p><b>Latency:</b> expected times are shifted by ${latMs} ms (speaker output ${Math.round(t.latency.output * 1000)} ms + mic input ${Math.round(t.latency.input * 1000)} ms${t.latency.inputReported ? '' : ' (assumed)'} + your adjustment ${Math.round(t.latency.manual * 1000)} ms).</p>
          <table class="formula"><tr><td>On time</td><td>+${SCORE_RULES.onTime} point</td></tr><tr><td>Early or late</td><td>+${SCORE_RULES.earlyLate} point</td></tr><tr><td>Missed</td><td>0</td></tr><tr><td>Each extra attack</td><td>−${SCORE_RULES.extraPenalty} point</td></tr></table>
          <p><b>Score</b> = 100 × (points − penalties) ÷ expected strums, floored at 0.${
            c.gradable ? ` This take: 100 × (${g.counts.onTime} + ${(g.counts.early + g.counts.late) * SCORE_RULES.earlyLate} − ${g.penalty}) ÷ ${g.counts.expected} = <b>${g.score}</b>.` : ''
          }</p>
          <p><b>Detection confidence</b> is separate. It drops if strums are less than 15 dB above the noise, the audio clips, the click leaks into the mic, or the attack count is implausible. Below 8 dB, with nearly silent audio, with far too few or far too many attacks, or with missing audio, the take is not graded.</p>
        </div>
      </details>
      <details>
        <summary>Detection details</summary>
        <dl class="kv">
          <dt>Tempo / pattern</dt><dd>${t.bpm} BPM · ${t.strokes.map((s, i) => `${positionName(i)}:${s === 'strum' ? 'S' : 'g'}`).join(' ')}</dd>
          <dt>Bars graded</dt><dd>${a.completedBars} of ${a.totalBars}</dd>
          <dt>Attacks detected</dt><dd>${a.attacks.length} total · ${g.ignored} outside the graded window (count-in/tail)</dd>
          <dt>Background noise</dt><dd>${a.noiseDb.toFixed(1)} dBFS (${session.calibration ? 'calibration' : 'from the count-in'})</dd>
          <dt>Strum level above noise</dt><dd>${c.snrDb !== null ? `${c.snrDb.toFixed(1)} dB` : '–'}</dd>
          <dt>Peak level / clipping</dt><dd>${a.signal.peakDb.toFixed(1)} dBFS · ${(a.signal.clipFraction * 100).toFixed(2)}% clipped</dd>
          <dt>Audio gaps</dt><dd>${(t.recording.gapFraction * 100).toFixed(2)}%</dd>
          <dt>Latency used</dt><dd>${latMs} ms</dd>
          <dt>Metronome</dt><dd>${t.clickSound ? `audible, ${CLICK_PITCHES[t.clickPitch].label.toLowerCase()} pitch (${CLICK_PITCHES[t.clickPitch].bar}/${CLICK_PITCHES[t.clickPitch].beat} Hz, ignored by detection)` : 'silent (visual only)'}</dd>
          <dt>Video sync</dt><dd>${t.video ? (t.video.method === 'audio-match' ? `matched to mic audio (correlation ${t.video.score.toFixed(2)})` : 'estimated from recorder start time (audio match failed). Video may be off by up to ~100 ms') : 'no video'}</dd>
          ${a.motion ? `<dt>Camera analysis</dt><dd>${a.motion.fps.toFixed(0)} fps · movement visible in ${Math.round(a.motion.coverage * 100)}% of frames · beat periodicity ${a.motion.periodicity.toFixed(2)}</dd>` : ''}
        </dl>
      </details>
    </section>

    <section class="card stack">
      <div class="row">
        <button class="btn primary" id="again">● Practice again</button>
        <button class="btn" id="dl-audio">Download audio (.wav)</button>
        ${t.video ? '<button class="btn" id="dl-video">Download video (.webm)</button>' : ''}
        <button class="btn danger" id="del">Delete take</button>
      </div>
      <p class="small muted">This recording lives only in this tab's memory. It's gone when you refresh or close the tab, delete it, or record a new take. Nothing is uploaded. Download it if you want to keep it. Your settings (tempo, pattern, options) are saved in this browser.</p>
    </section>
  </div>`;

  $$('[data-flag]').forEach((b) => b.addEventListener('click', () => selectFlag(b.dataset.flag!)));
  $$('[data-note]').forEach((b) =>
    b.addEventListener('click', () => {
      const n = a.notes[Number(b.dataset.note)];
      const first = n.evidence.map((i) => `s${i}`).find((id) => flags.some((f) => f.id === id)) ?? `s${n.evidence[0]}`;
      selectFlag(first);
    }),
  );
  $('#rv-seg').addEventListener('click', () => playSegment());
  $('#rv-full').addEventListener('click', () => playFull());
  $('#rv-stop').addEventListener('click', () => stopReplay());
  $('#rv-slow').addEventListener('change', (e) => (replay.slow = (e.target as HTMLInputElement).checked));
  ($('#rv-win') as HTMLSelectElement).value = String(replay.window);
  $('#rv-win').addEventListener('change', (e) => {
    replay.window = Number((e.target as HTMLSelectElement).value);
    if (app.selected) setWindowAround(currentFlag()?.time ?? replay.view.t0);
  });
  $('#again').addEventListener('click', () => go('practice'));
  $('#dl-audio').addEventListener('click', () => download(encodeWav(t.recording.samples, t.recording.sampleRate), `strum-take-${t.id}.wav`));
  $('#dl-video')?.addEventListener('click', () => download(t.video!.blob, `strum-take-${t.id}.webm`));
  $('#del').addEventListener('click', () => {
    if (!confirm('Delete this take? The recording is removed from memory and cannot be recovered.')) return;
    disposeTake(t);
    app.take = null;
    go('practice');
    setPracticeMsg('<div class="note">Take deleted.</div>');
  });

  const v = $('#rv-video') as HTMLVideoElement | null;
  if (v) {
    // MediaRecorder WebM files have no duration header; force Chrome to index the file so seeking works.
    v.addEventListener('loadedmetadata', () => {
      if (v.duration === Infinity) {
        v.currentTime = 1e101;
        v.addEventListener('timeupdate', function fix() {
          v.removeEventListener('timeupdate', fix);
          v.currentTime = 0;
        });
      }
    });
  }

  const firstFlag = flags[0];
  const start = t.schedule.slots[0].time + t.latency.total;
  if (firstFlag && c.gradable) {
    app.selected = firstFlag.id;
    setWindowAround(firstFlag.time);
    highlightSelection();
  } else setWindowAround(start + 1);
  drawReview();
}

function currentFlag(): Flag | undefined {
  return app.take ? flagsOf(app.take).find((f) => f.id === app.selected) : undefined;
}

function setWindowAround(t: number) {
  replay.view = { t0: t - replay.window, t1: t + replay.window };
}

function selectFlag(id: string) {
  const f = flagsOf(app.take!).find((x) => x.id === id);
  if (!f) {
    // An on-time cell: show it without flagging.
    const idx = Number(id.slice(1));
    const r = app.take!.analysis.grade.slots.find((x) => x.slot.index === idx);
    if (!r) return;
    app.selected = id;
    setWindowAround(r.attack?.time ?? r.expected);
  } else {
    app.selected = id;
    setWindowAround(f.time);
    const cap = $('#rv-caption');
    if (cap) cap.innerHTML = `<b>${KIND_LABEL[f.kind]}:</b> ${esc(describeFlag(f))}`;
  }
  highlightSelection();
  playSegment();
}

function highlightSelection() {
  $$('[data-flag]').forEach((b) => b.classList.toggle('sel', b.dataset.flag === app.selected));
  $(`.flags [data-flag="${app.selected}"]`)?.scrollIntoView({ block: 'nearest' });
}

function selectedSlotIndex(): number | null {
  if (!app.selected) return null;
  const f = currentFlag();
  if (f) return f.slot.index;
  return app.selected.startsWith('s') ? Number(app.selected.slice(1)) : null;
}

function drawReview() {
  const t = app.take;
  const cv = $('#rv-canvas') as HTMLCanvasElement | null;
  if (!t || !cv) return;
  drawTimeline(
    cv,
    {
      samples: t.recording.samples,
      sampleRate: t.recording.sampleRate,
      sampleStart: t.recording.startTime,
      slots: t.analysis.gradedSlots,
      latency: t.latency.total,
      grade: t.analysis.grade,
      motion: t.motion,
    },
    { t0: replay.view.t0, t1: replay.view.t1, selected: selectedSlotIndex(), playhead: replay.playhead },
  );
}

async function playRange(from: number, to: number, mode: 'segment' | 'full') {
  stopReplay();
  const t = app.take!;
  replay.rate = replay.slow ? 0.5 : 1;
  replay.mode = mode;
  replay.end = to;
  const v = $('#rv-video') as HTMLVideoElement | null;
  if (t.video && v) {
    v.playbackRate = replay.rate;
    v.currentTime = Math.max(0, from - t.video.offset);
    await new Promise((r) => {
      v.addEventListener('seeked', r, { once: true });
      setTimeout(r, 1500); // don't hang if the browser never reports the seek
    });
    if (replay.mode !== mode) return;
    await v.play().catch(() => undefined);
  } else {
    const eng = session.engine;
    await eng.init();
    if (!replay.buffer) {
      replay.buffer = new AudioBuffer({ length: Math.max(1, t.recording.samples.length), sampleRate: t.recording.sampleRate, numberOfChannels: 1 });
      replay.buffer.copyToChannel(t.recording.samples, 0);
    }
    const src = new AudioBufferSourceNode(eng.ctx, { buffer: replay.buffer, playbackRate: replay.rate });
    src.connect(eng.ctx.destination);
    const off = Math.max(0, from - t.recording.startTime);
    src.start(0, off, Math.max(0.05, to - from));
    replay.src = src;
    replay.startedCtx = eng.ctx.currentTime;
    replay.from = t.recording.startTime + off;
  }
}

function playSegment() {
  const f = currentFlag();
  const center = f?.time ?? (replay.view.t0 + replay.view.t1) / 2;
  setWindowAround(center);
  playRange(center - replay.window, center + replay.window, 'segment');
}

function playFull() {
  const t = app.take!;
  const from = t.schedule.countIn[0].time + t.latency.total - 0.2;
  playRange(from, t.recording.startTime + t.recording.samples.length / t.recording.sampleRate, 'full');
}

function stopReplay() {
  replay.mode = 'idle';
  if (replay.src) {
    try {
      replay.src.stop();
    } catch {
      /* already stopped */
    }
    replay.src = null;
  }
  const v = $('#rv-video') as HTMLVideoElement | null;
  v?.pause();
}

function updateReplayLive() {
  const t = app.take;
  if (!t) return;
  const v = $('#rv-video') as HTMLVideoElement | null;
  let ph: number | null = null;
  if (t.video && v && (replay.mode !== 'idle' || !v.paused || v.currentTime > 0)) {
    ph = v.currentTime + t.video.offset;
    if (replay.mode !== 'idle' && ph >= replay.end) {
      v.pause();
      replay.mode = 'idle';
    }
  } else if (replay.src) {
    ph = replay.from + (session.engine.ctx.currentTime - replay.startedCtx) * replay.rate;
    if (ph >= replay.end) {
      replay.src = null;
      replay.mode = 'idle';
    }
  }
  replay.playhead = ph;
  if (ph !== null && (replay.mode === 'full' || (v && !v.paused && replay.mode === 'idle'))) {
    const w = 2;
    if (ph < replay.view.t0 + 0.2 || ph > replay.view.t1 - 0.2) replay.view = { t0: ph - 0.5, t1: ph - 0.5 + 2 * w };
  }
  drawReview();
}

function disposeTake(t: TakeRecord) {
  if (t.video) URL.revokeObjectURL(t.video.url);
  replay.buffer = null;
}

// ───────────────────────────── Loop ─────────────────────────────

function frame() {
  try {
    if (app.view === 'setup') updateSetupLive();
    else if (app.view === 'practice') updatePracticeLive();
    else if (app.view === 'results') updateReplayLive();
  } catch (e) {
    console.error(e);
  }
  requestAnimationFrame(frame);
}

go('setup');
requestAnimationFrame(frame);

// Exposed for automated verification in the dev harness only.
if (harnessMode) (window as unknown as { __strum: unknown }).__strum = { app, session, flagsOf };
