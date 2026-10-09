import { CLICK_PITCHES, type ClickPitch } from '../core/onsets';
import { clamp } from '../core/timing';
import { SCENARIOS } from '../dev/harness';
import { app, ensureConnected, harnessMode, preview, save, session, visualNow } from '../app/state';
import { $, $$, esc, ms } from './dom';
import { switchHtml } from './widgets';
import { cleanLabel, isGuitarInput, listableInputs } from '../core/inputDevice';
import { listAudioInputs } from '../app/media';
import { notify } from '../app/state';

export function renderSettings(root: HTMLElement): void {
  const s = app.settings;
  const cal = session.calibration;
  const lat = session.latency();
  const row = (title: string, desc: string, control: string) =>
    `<div class="setting"><div><div>${title}</div>${desc ? `<div class="desc">${desc}</div>` : ''}</div>${control}</div>`;
  root.innerHTML = `
  <header>
    <h1 class="page-title">Settings</h1>
    <p class="page-sub">Saved in this browser.</p>
  </header>
  <div class="settings-grid" style="margin-top:22px">
    <section class="card" id="st-input"></section>
    <section class="card">
      <div class="card-head"><h2>Metronome</h2></div>
      ${row('Click sound', 'Off = silent metronome. Follow the arrows and flash.', switchHtml('st-click', '', s.clickSound))}
      ${row(
        'Click pitch',
        'Detection ignores whichever pitch you pick.',
        `<div class="seg" id="st-pitch">${(Object.keys(CLICK_PITCHES) as ClickPitch[])
          .map((p) => `<button data-pitch="${p}" aria-pressed="${p === s.clickPitch}" title="${CLICK_PITCHES[p].bar} / ${CLICK_PITCHES[p].beat} Hz">${CLICK_PITCHES[p].label}</button>`)
          .join('')}</div>`,
      )}
      ${row('Volume', '', `<input type="range" id="st-vol" min="0" max="1" step="0.05" value="${s.clickVolume}" style="max-width:180px"/>`)}
      ${row('Soft click on every “&”', '', switchHtml('st-and', '', s.clickOnAnd))}
      ${row('Visual flash on each beat', '', switchHtml('st-flash', '', s.flash))}
    </section>

    <section class="card">
      <div class="card-head"><h2>Display</h2></div>
      ${row(
        'Arrow colours',
        'Downstroke / upstroke.',
        `<div class="seg" id="st-palette">
          <button data-pal="green-red" aria-pressed="${s.arrowPalette === 'green-red'}">Green / Red</button>
          <button data-pal="amber-blue" aria-pressed="${s.arrowPalette === 'amber-blue'}">Amber / Blue</button>
        </div>`,
      )}
      <div class="card-head" style="margin-top:18px"><h2>Camera</h2></div>
      ${row('Use camera', 'Optional. Records synchronized video for reviewing mistakes. Grading uses audio only.', switchHtml('st-camera', '', s.camera))}
      ${row('Mirror preview', '', switchHtml('st-mirror', '', s.mirror))}
    </section>

    <section class="card">
      <div class="card-head"><h2>Timing &amp; calibration</h2></div>
      ${row(
        'Calibration',
        cal
          ? `${cal.ok ? 'Done' : 'Found problems'}: noise ${cal.noiseDb.toFixed(0)} dBFS, test strums ${cal.strumsDetected}/4${cal.snrDb !== null ? `, ${cal.snrDb.toFixed(0)} dB above noise` : ''}.`
          : 'Measures room noise, checks for click leakage and asks for 4 test strums. Runs automatically before your first take.',
        `<button class="btn small" id="st-cal">${cal ? 'Recalibrate' : 'Calibrate now'}</button>`,
      )}
      ${cal?.messages.length ? `<ul class="notes-list small ink2">${cal.messages.map((m) => `<li>${esc(m)}</li>`).join('')}</ul>` : ''}
      ${row(
        `Latency adjustment <span class="ink2" id="st-off-val">${ms(s.offsetMs)}</span>`,
        `Added to the automatic estimate (now ${Math.round(lat.total * 1000 - s.offsetMs)} ms: output ${Math.round(lat.output * 1000)} + input ${Math.round(lat.input * 1000)}${lat.inputReported ? '' : ' assumed'}). Shift it if strums you're sure were on time grade consistently early or late.`,
        `<input type="range" id="st-offset" min="-150" max="250" step="5" value="${s.offsetMs}" style="max-width:180px"/>`,
      )}
      ${
        cal?.medianOffsetMs != null
          ? row(
              'Calibration suggestion',
              `Test strums landed ${ms(cal.medianOffsetMs)} from the click. This mixes device delay with your own timing.`,
              `<button class="btn small" id="st-use-offset">Apply</button>`,
            )
          : ''
      }
      <p class="small muted" id="st-cal-msg"></p>
    </section>

    <section class="card">
      <div class="card-head"><h2>Beep / flash sync</h2></div>
      <div class="row" style="gap:18px;align-items:center">
        <div class="sync-dot" id="sync-dot" aria-hidden="true"></div>
        <div class="stack" style="flex:1;min-width:200px">
          <p class="ink2 small" style="margin:0">Start the test, then watch the dot and listen. If the flash comes <b>before</b> the beep, slide right until they land together. Bluetooth headphones usually need 100–250 ms. Wired headphones and built-in speakers usually need 0.</p>
          <div class="row"><button class="btn small" id="sync-test">▶ Test sync</button><span class="muted small" id="sync-note">${s.clickSound ? '' : 'Turn Click sound on to hear the beep.'}</span></div>
        </div>
      </div>
      ${row(
        `Extra audio delay <span class="ink2" id="st-delay-val">${s.outputDelayMs} ms</span>`,
        'Also used when grading, because you strum to the beep you hear.',
        `<input type="range" id="st-delay" min="0" max="400" step="5" value="${s.outputDelayMs}" style="max-width:200px"/>`,
      )}
    </section>

    <section class="card">
      <div class="card-head"><h2>Privacy</h2></div>
      <p class="ink2">Everything runs in this browser tab. Audio and video are never uploaded. Takes are kept in memory only and disappear when you refresh or close the tab. Download a take from Sessions to keep it.</p>
      ${
        harnessMode
          ? `<div class="card-head" style="margin-top:18px"><h2>Test harness</h2></div>
             <select id="st-scenario" style="width:100%">${SCENARIOS.map((x) => `<option value="${x.id}" ${x.id === app.scenarioId ? 'selected' : ''}>${esc(x.label)}</option>`).join('')}</select>`
          : ''
      }
    </section>
  </div>`;

  const bindSwitch = (id: string, key: 'clickSound' | 'clickOnAnd' | 'flash' | 'camera' | 'mirror') =>
    $(`#${id}`).addEventListener('change', (e) => {
      app.settings[key] = (e.target as HTMLInputElement).checked;
      save();
      if (key === 'camera' && session.connected) session.disconnect();
    });
  void renderInputCard();
  bindSwitch('st-click', 'clickSound');
  bindSwitch('st-and', 'clickOnAnd');
  bindSwitch('st-flash', 'flash');
  bindSwitch('st-camera', 'camera');
  bindSwitch('st-mirror', 'mirror');
  $$('#st-pitch button').forEach((b) =>
    b.addEventListener('click', () => {
      s.clickPitch = b.dataset.pitch as ClickPitch;
      save();
      // Detection ignores the click's frequencies, so a calibration at another pitch no longer applies.
      session.calibration = null;
      renderSettings(root);
    }),
  );
  $$('#st-palette button').forEach((b) =>
    b.addEventListener('click', () => {
      s.arrowPalette = b.dataset.pal as typeof s.arrowPalette;
      save();
      $$('#st-palette button').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    }),
  );
  $('#st-vol').addEventListener('input', (e) => {
    s.clickVolume = Number((e.target as HTMLInputElement).value);
    save();
  });
  $('#st-offset').addEventListener('input', (e) => {
    s.offsetMs = Number((e.target as HTMLInputElement).value);
    $('#st-off-val').textContent = ms(s.offsetMs);
    save();
  });
  $('#st-use-offset')?.addEventListener('click', () => {
    s.offsetMs = clamp(Math.round(s.offsetMs + (cal?.medianOffsetMs ?? 0)), -150, 250);
    save();
    renderSettings(root);
  });
  $('#st-cal').addEventListener('click', async () => {
    const msg = $('#st-cal-msg');
    if (!(await ensureConnected())) {
      msg.textContent = session.micError ?? 'Microphone unavailable.';
      return;
    }
    app.calibrating = true;
    msg.textContent = 'Calibrating… stay quiet, then strum once on each of the 4 clicks after the count-in.';
    try {
      await session.calibrate();
    } catch (e) {
      msg.textContent = (e as Error).message;
    }
    app.calibrating = false;
    renderSettings(root);
  });
  $('#sync-test').addEventListener('click', async () => {
    if (preview.state === 'running') preview.reset();
    else await preview.start();
    $('#sync-test').textContent = preview.state === 'running' ? '■ Stop test' : '▶ Test sync';
  });
  $('#st-delay').addEventListener('input', (e) => {
    s.outputDelayMs = Number((e.target as HTMLInputElement).value);
    $('#st-delay-val').textContent = `${s.outputDelayMs} ms`;
    save();
  });
  $('#st-scenario')?.addEventListener('change', (e) => {
    app.scenarioId = (e.target as HTMLSelectElement).value;
    if (session.connected) session.disconnect();
  });
}

/** Light the sync dot on every click while the sync test runs. */
export function updateSettingsLive(): void {
  const dot = $('#sync-dot');
  if (!dot || !session.engine.ready) return;
  const now = visualNow();
  const cur = preview.current(now);
  const beat = !!cur && (cur.kind === 'countin' || cur.pos % 2 === 0) && now - cur.time < 0.1;
  dot.classList.toggle('on', beat);
}

// ───────────────────────── Audio input ─────────────────────────

/** Input picker: auto (a USB guitar when plugged in), or a specific mic/interface. */
export async function renderInputCard(): Promise<void> {
  const el = $('#st-input');
  if (!el) return;
  const s = app.settings;
  const devices = harnessMode ? [] : listableInputs(await listAudioInputs());
  if (!$('#st-input')) return;
  const named = devices.some((d) => d.label);
  const inUse = session.mic ? session.input : null;
  const status = harnessMode
    ? '<span class="muted">Test harness: virtual guitar.</span>'
    : inUse
      ? `<span class="input-badge">Using <b>${esc(inUse.label)}</b>${inUse.direct ? '<span class="tag">DIRECT · USB</span>' : ''}</span>${
          inUse.why === 'chosen-missing' ? '<div class="note warn small">The input you chose isn’t connected, so the default mic is being used.</div>' : ''
        }`
      : '<span class="muted">Not connected yet. The input opens when you start practising.</span>';
  el.innerHTML = `
    <div class="card-head"><h2>Audio input</h2></div>
    <div class="setting"><div><div>Listen to</div><div class="desc">Auto switches to a guitar plugged in over USB (e.g. Enya Nova Go) when it's detected, and back to the mic when it's unplugged.</div></div>
      <select id="st-dev" ${harnessMode ? 'disabled' : ''} style="max-width:240px">
        <option value="auto" ${s.inputDevice === 'auto' ? 'selected' : ''}>Auto (USB guitar if plugged in)</option>
        ${devices
          .map((d, i) => {
            const label = d.label ? cleanLabel(d.label) : `Input ${i + 1}`;
            return `<option value="${esc(d.deviceId)}" ${s.inputDevice === d.deviceId ? 'selected' : ''}>${esc(label)}${isGuitarInput(d.label) ? ' 🎸' : ''}</option>`;
          })
          .join('')}
      </select></div>
    <div style="margin-top:6px">${status}</div>
    ${!named && !harnessMode ? '<div class="row" style="margin-top:10px"><button class="btn small" id="st-dev-allow">Show device names</button><span class="small muted">Chrome shows names after mic permission.</span></div>' : ''}
    ${
      inUse?.direct
        ? `<ul class="notes-list small ink2">
            <li>Turn the guitar's onboard reverb/chorus/delay <b>off</b> (or to a dry preset): effects smear strum attacks and can blur chords.</li>
            <li>No mic means no room noise and no metronome bleed. Latency is estimated from what the browser reports rather than measured from the click, so if hits look consistently early or late, run the beep/flash sync check or adjust the timing offset.</li>
            <li>The camera still works for strum direction and finger checks.</li>
          </ul>`
        : '<p class="small muted">Not seeing your guitar? Use a USB-C cable that carries data (many are charge-only), power the guitar on, and check that macOS lists it under System Settings → Sound → Input.</p>'
    }`;
  $('#st-dev')?.addEventListener('change', async (e) => {
    const sel = e.target as HTMLSelectElement;
    s.inputDevice = sel.value;
    s.inputLabel = sel.value === 'auto' ? '' : (devices.find((d) => d.deviceId === sel.value)?.label ?? '');
    save();
    if (session.mic) await session.reopenInput();
    notify();
    void renderInputCard();
  });
  $('#st-dev-allow')?.addEventListener('click', async () => {
    await ensureConnected(false);
    void renderInputCard();
  });
}
