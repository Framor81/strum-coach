import { cleanLabel, isGuitarInput, maybeGuitarInput, pickInput } from '../core/inputDevice';
import { listAudioInputs } from '../app/media';
import { app, harnessMode, notify, save, session } from '../app/state';
import { $, esc } from './dom';

// Watches for audio inputs being plugged in or removed. In "auto" input mode a USB guitar is switched
// to as soon as it appears (and back to the mic when it's unplugged), outside of takes.

let known = new Set<string>();
let toastTimer = 0;
/** When the direct input started reading exact digital silence (0 = it isn't). */
let zeroSince = 0;
let warnedDead = false;

/**
 * A USB guitar can be connected yet send exact zeros (e.g. the Enya SP1 when its pickup/effects
 * system is switched off: the USB chip runs on bus power but gets no audio). A real mic never
 * reads exactly zero, so 2.5 s of it means "no signal", not "quiet room".
 */
export function isDeadInput(): boolean {
  return zeroSince > 0 && performance.now() - zeroSince > 2500;
}

function watchSilence() {
  window.setInterval(() => {
    const live = !!session.mic && session.input.direct && session.engine.ready;
    if (!live || session.engine.level > 0) {
      zeroSince = 0;
      if (live) warnedDead = false;
      return;
    }
    zeroSince ||= performance.now();
    if (!isDeadInput() || warnedDead) return;
    warnedDead = true;
    toast(
      `<b>${esc(session.input.label)}</b> is connected but sending complete silence. Turn on the guitar's pickup/effects system (power button) and turn its volume up; check the battery.`,
      {
        label: 'Use the Mac mic',
        run: async () => {
          app.settings.inputDevice = 'default';
          app.settings.inputLabel = '';
          save();
          if (await session.reopenInput()) toast(`Listening with <b>${esc(session.input.label)}</b>. Set Settings → Audio input back to Auto to use the guitar.`);
          notify();
        },
      },
      30000,
    );
    notify();
  }, 250);
}

export function toast(html: string, action?: { label: string; run: () => void }, ms = 8000): void {
  let el = $('#toast') as HTMLElement | null;
  if (!el) {
    el = document.createElement('div');
    el.id = 'toast';
    el.setAttribute('role', 'status');
    document.body.append(el);
  }
  el.innerHTML = `<span>${html}</span>${action ? `<button class="btn small primary" id="toast-act">${esc(action.label)}</button>` : ''}<button class="btn small" id="toast-x" aria-label="Dismiss">✕</button>`;
  el.classList.add('show');
  const hide = () => el!.classList.remove('show');
  $('#toast-x').addEventListener('click', hide);
  $('#toast-act')?.addEventListener('click', () => {
    hide();
    action!.run();
  });
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(hide, ms);
}

export function watchInputs(): void {
  if (harnessMode || !navigator.mediaDevices?.addEventListener) return;
  watchSilence();
  void listAudioInputs().then((l) => (known = new Set(l.map((d) => d.deviceId))));
  navigator.mediaDevices.addEventListener('devicechange', () => void check());
  // The guitar may have been unplugged: in auto mode fall back to the default mic straight away.
  session.onDeviceLost = () => {
    if (app.settings.inputDevice === 'auto') window.setTimeout(() => void check(), 300);
  };
}

/** Switch inputs following the setting; retries later if a take is running. */
async function check(): Promise<void> {
  const inputs = await listAudioInputs();
  const added = inputs.filter((d) => !known.has(d.deviceId));
  known = new Set(inputs.map((d) => d.deviceId));
  // Before mic permission, labels are hidden; the right input is picked when practice starts.
  if (!session.mic && !session.micError) return;
  if (app.inTake || app.calibrating || session.phase.kind !== 'idle') {
    window.setTimeout(() => void check(), 2000);
    return;
  }
  const s = app.settings;
  const current = session.mic?.getAudioTracks()[0];
  const currentId = current?.readyState === 'live' ? current.getSettings().deviceId : undefined;
  if (s.inputDevice === 'auto') {
    const pick = pickInput(inputs, 'auto');
    const wantGuitar = !!pick.device && pick.device.deviceId !== currentId;
    const lostGuitar = !pick.device && (session.input.direct || !currentId);
    if (wantGuitar || lostGuitar) {
      const ok = await session.reopenInput();
      if (ok)
        toast(
          session.input.direct
            ? `🎸 <b>${esc(session.input.label)}</b> detected. Now listening to the guitar directly (USB).`
            : `Guitar disconnected. Back to <b>${esc(session.input.label)}</b>.`,
        );
      notify();
      return;
    }
  }
  // A USB audio device that might be a guitar but doesn't say so: offer it.
  const maybe = added.find((d) => maybeGuitarInput(d.label) && !isGuitarInput(d.label) && d.deviceId !== currentId);
  if (maybe)
    toast(`New audio input: <b>${esc(cleanLabel(maybe.label))}</b>. Is it your guitar?`, {
      label: 'Use it',
      run: async () => {
        s.inputDevice = maybe.deviceId;
        s.inputLabel = maybe.label;
        save();
        if (await session.reopenInput()) toast(`Now listening to <b>${esc(session.input.label)}</b>.`);
        notify();
      },
    });
}
