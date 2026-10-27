import './styles.css';
import { app, applyTheme, harnessMode, onSessionChange, preview, session, setNavigator, type View } from './app/state';
import { $, $$ } from './ui/dom';
import { renderChords, stopChords, updateChordsLive } from './ui/chordsView';
import { renderListen, stopListen, updateListenLive } from './ui/listenView';
import { renderPatterns, updatePatternsLive } from './ui/patternsView';
import { refreshPractice, renderPractice, updatePracticeLive } from './ui/practiceView';
import { flagsOf, renderSessions, stopReplay, updateSessionsLive } from './ui/sessionsView';
import { renderSettings, updateSettingsLive } from './ui/settingsView';
import { ICONS } from './ui/widgets';
import { watchInputs } from './ui/inputWatch';

const NAV: { view: View; label: string }[] = [
  { view: 'practice', label: 'Strumming' },
  { view: 'chords', label: 'Chords' },
  { view: 'listen', label: 'Listen' },
  { view: 'sessions', label: 'Sessions' },
  { view: 'patterns', label: 'Patterns' },
  { view: 'settings', label: 'Settings' },
];

$('#app').innerHTML = `
  ${harnessMode ? '<div class="harness-banner">Test harness: mic and camera are replaced by a scripted virtual guitarist. Remove ?harness from the URL for real practice.</div>' : ''}
  <div class="shell">
    <aside class="side"><div class="side-inner">
      <div class="brand"><span class="pick" aria-hidden="true"></span>Strum</div>
      <nav aria-label="Main">
        ${NAV.map((n) => `<button class="nav-btn" data-view="${n.view}">${ICONS[n.view]}<span>${n.label}</span>${n.view === 'sessions' ? '<span class="count-badge hidden" id="take-count"></span>' : ''}</button>`).join('')}
      </nav>
      <div class="foot">Runs entirely in this browser tab. Nothing is uploaded.</div>
    </div></aside>
    <main class="content" id="view"></main>
  </div>`;
const viewEl = $('#view');
$$('.nav-btn').forEach((b) => b.addEventListener('click', () => go(b.dataset.view as View)));

function go(v: View) {
  if (app.inTake || app.calibrating) return;
  preview.reset();
  stopReplay();
  stopChords();
  stopListen();
  app.view = v;
  $$('.nav-btn').forEach((b) => (b.dataset.view === v ? b.setAttribute('aria-current', 'page') : b.removeAttribute('aria-current')));
  updateTakeCount();
  if (v === 'practice') renderPractice(viewEl);
  else if (v === 'chords') renderChords(viewEl);
  else if (v === 'listen') renderListen(viewEl);
  else if (v === 'sessions') renderSessions(viewEl);
  else if (v === 'patterns') renderPatterns(viewEl);
  else renderSettings(viewEl);
  window.scrollTo({ top: 0 });
}

function updateTakeCount() {
  const el = $('#take-count');
  el.textContent = String(app.takes.length);
  el.classList.toggle('hidden', !app.takes.length);
}

setNavigator(go);
onSessionChange(() => {
  updateTakeCount();
  if (app.view === 'practice') refreshPractice();
});

function frame() {
  try {
    if (app.view === 'practice') updatePracticeLive();
    else if (app.view === 'chords') updateChordsLive();
    else if (app.view === 'listen') updateListenLive();
    else if (app.view === 'patterns') updatePatternsLive();
    else if (app.view === 'sessions') updateSessionsLive();
    else if (app.view === 'settings') updateSettingsLive();
  } catch (e) {
    console.error(e);
  }
  requestAnimationFrame(frame);
}

applyTheme();
go('practice');
requestAnimationFrame(frame);
watchInputs();

// Exposed for automated verification in the dev harness only.
if (harnessMode) (window as unknown as { __strum: unknown }).__strum = { app, session, preview, flagsOf };
