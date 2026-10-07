import { PRESETS, describePattern, findPreset } from '../core/patterns';
import { app, go, preview, save, session, visualNow } from '../app/state';
import { $, $$, esc } from './dom';
import { legendHtml, patternStripHtml, setStripPosition } from './patternStrip';
import { applyFlash } from './practiceView';

export function renderPatterns(root: HTMLElement): void {
  root.innerHTML = `
  <header>
    <h1 class="page-title">Patterns</h1>
    <p class="page-sub">Pick a preset, or click any position to switch it between strum and ghost.</p>
  </header>
  <div class="grid cols-2" style="margin-top:22px">
    <section class="card stage" id="pt-stage">
      <div id="pt-strip-wrap"></div>
      ${legendHtml()}
      <div id="pt-explain" style="margin-top:18px"></div>
      <div class="row" style="margin-top:16px">
        <button class="btn" id="pt-preview">▶&nbsp; Preview</button>
        <button class="btn small" id="pt-reset">↺ Reset</button>
        <span class="muted" id="pt-status"></span>
        <span class="spacer"></span>
        <button class="btn primary" id="pt-use">Practice this →</button>
      </div>
    </section>
    <section class="card">
      <div class="card-head"><h2>Presets</h2></div>
      <div class="stack" id="pt-presets">
        ${PRESETS.map(
          (p) => `<button class="btn" data-preset="${p.id}" style="width:100%;justify-content:space-between;flex-wrap:wrap">
            <span>${esc(p.name)}</span>${patternStripHtml(p.strokes, { size: 'md' }).replace('class="strip md', 'class="strip md mini')}
          </button>`,
        ).join('')}
      </div>
    </section>
  </div>`;
  drawEditor();
  $$('#pt-presets [data-preset]').forEach((b) =>
    b.addEventListener('click', () => {
      app.settings.strokes = [...PRESETS.find((p) => p.id === b.dataset.preset)!.strokes];
      save();
      drawEditor();
    }),
  );
  $('#pt-preview').addEventListener('click', async () => {
    if (preview.state === 'running') preview.pause();
    else await preview.start();
    $('#pt-preview').innerHTML = preview.state === 'running' ? '❚❚&nbsp; Pause' : '▶&nbsp; Preview';
  });
  $('#pt-reset').addEventListener('click', () => {
    preview.reset();
    setStripPosition($('#pt-strip'), -1);
    $('#pt-preview').innerHTML = '▶&nbsp; Preview';
  });
  $('#pt-use').addEventListener('click', () => go('practice'));
}

function drawEditor() {
  $('#pt-strip-wrap').innerHTML = patternStripHtml(app.settings.strokes, { editable: true, id: 'pt-strip' });
  $$('#pt-strip .cell').forEach((c) =>
    c.addEventListener('click', () => {
      const i = Number(c.dataset.pos);
      app.settings.strokes[i] = app.settings.strokes[i] === 'strum' ? 'ghost' : 'strum';
      save();
      drawEditor();
    }),
  );
  const d = describePattern(app.settings.strokes);
  $('#pt-explain').innerHTML = `<h3 class="serif" style="font-size:1.35rem">${esc(d.title)}</h3><p class="ink2">${esc(d.summary)}</p><p><b>Focus:</b> ${esc(d.focus)}</p><p class="small muted">${esc(d.stats)}</p>`;
  const id = findPreset(app.settings.strokes)?.id;
  $$('#pt-presets [data-preset]').forEach((b) => b.style.setProperty('border-color', b.dataset.preset === id ? 'var(--accent)' : ''));
}

export function updatePatternsLive(): void {
  const strip = $('#pt-strip');
  if (!strip || !session.engine.ready) return;
  const cur = preview.current(visualNow());
  const status = $('#pt-status');
  if (!cur) {
    setStripPosition(strip, -1);
    applyFlash($('#pt-stage'), false, false);
    if (status) status.textContent = preview.state === 'paused' ? 'Paused' : '';
    return;
  }
  const now = visualNow();
  if (cur.kind === 'countin') {
    setStripPosition(strip, -1);
    if (status) status.textContent = `Count-in ${4 - cur.pos}`;
    applyFlash($('#pt-stage'), now - cur.time < 0.09, cur.pos === 0);
  } else {
    setStripPosition(strip, cur.pos);
    if (status) status.textContent = `Bar ${cur.bar + 1}`;
    applyFlash($('#pt-stage'), cur.pos % 2 === 0 && now - cur.time < 0.09, cur.pos === 0);
  }
}
