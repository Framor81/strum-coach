import { PRESETS, SLOTS_PER_BAR, cleanMarks, describePattern, findPreset, patternBars } from '../core/patterns';
import { app, go, preview, save, session, visualNow } from '../app/state';
import { $, $$, esc } from './dom';
import { legendHtml, miniPatternHtml, patternStripsHtml, setPatternPosition } from './patternStrip';
import { applyFlash } from './practiceView';

export function renderPatterns(root: HTMLElement): void {
  root.innerHTML = `
  <header>
    <h1 class="page-title">Patterns</h1>
    <p class="page-sub">Pick a preset, or click any position to switch it between strum and ghost. Patterns can be one or two bars long.</p>
  </header>
  <div class="grid cols-2" style="margin-top:22px">
    <section class="card stage" id="pt-stage">
      <div class="row" style="margin-bottom:12px"><span class="ink2">Length</span><div class="seg" id="pt-len">${[1, 2].map((n) => `<button data-len="${n}">${n} bar${n > 1 ? 's' : ''}</button>`).join('')}</div></div>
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
            <span>${esc(p.name)}</span>${miniPatternHtml(p.strokes, p.marks)}
          </button>`,
        ).join('')}
      </div>
    </section>
  </div>`;
  drawEditor();
  $$('#pt-presets [data-preset]').forEach((b) =>
    b.addEventListener('click', () => {
      const p = PRESETS.find((x) => x.id === b.dataset.preset)!;
      app.settings.strokes = [...p.strokes];
      app.settings.strokeMarks = cleanMarks(p.strokes, p.marks);
      save();
      drawEditor();
    }),
  );
  $$('#pt-len button').forEach((b) =>
    b.addEventListener('click', () => {
      const n = Number(b.dataset.len);
      if (n === patternBars(app.settings.strokes)) return;
      const first = app.settings.strokes.slice(0, SLOTS_PER_BAR);
      const firstMarks = app.settings.strokeMarks.slice(0, SLOTS_PER_BAR);
      app.settings.strokes = n === 2 ? [...first, ...first] : first;
      app.settings.strokeMarks = n === 2 ? [...firstMarks, ...firstMarks] : firstMarks;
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
    setPatternPosition($('#pt-strip-wrap'), -1, -1);
    $('#pt-preview').innerHTML = '▶&nbsp; Preview';
  });
  $('#pt-use').addEventListener('click', () => go('practice'));
}

function drawEditor() {
  $('#pt-strip-wrap').innerHTML = patternStripsHtml(app.settings.strokes, { idPrefix: 'pt-strip', editable: true, marks: app.settings.strokeMarks });
  $$('#pt-len button').forEach((b) => b.setAttribute('aria-pressed', String(Number(b.dataset.len) === patternBars(app.settings.strokes))));
  $$('#pt-strip-wrap .cell').forEach((c) =>
    c.addEventListener('click', () => {
      const i = Number(c.dataset.index);
      app.settings.strokes[i] = app.settings.strokes[i] === 'strum' ? 'ghost' : 'strum';
      app.settings.strokeMarks[i] = null;
      save();
      drawEditor();
    }),
  );
  const d = describePattern(app.settings.strokes);
  $('#pt-explain').innerHTML = `<h3 class="serif" style="font-size:1.35rem">${esc(d.title)}</h3><p class="ink2">${esc(d.summary)}</p><p><b>Focus:</b> ${esc(d.focus)}</p><p class="small muted">${esc(d.stats)}</p>`;
  const id = findPreset(app.settings.strokes, app.settings.strokeMarks)?.id;
  $$('#pt-presets [data-preset]').forEach((b) => b.style.setProperty('border-color', b.dataset.preset === id ? 'var(--accent)' : ''));
}

export function updatePatternsLive(): void {
  const strip = $('#pt-strip-wrap');
  if (!strip || !session.engine.ready) return;
  const cur = preview.current(visualNow());
  const status = $('#pt-status');
  if (!cur) {
    setPatternPosition(strip, -1, -1);
    applyFlash($('#pt-stage'), false, false);
    if (status) status.textContent = preview.state === 'paused' ? 'Paused' : '';
    return;
  }
  const now = visualNow();
  if (cur.kind === 'countin') {
    setPatternPosition(strip, -1, -1);
    if (status) status.textContent = `Count-in ${4 - cur.pos}`;
    applyFlash($('#pt-stage'), now - cur.time < 0.09, cur.pos === 0);
  } else {
    setPatternPosition(strip, cur.bar, cur.pos);
    if (status) status.textContent = `Bar ${cur.bar + 1}`;
    applyFlash($('#pt-stage'), cur.pos % 2 === 0 && now - cur.time < 0.09, cur.pos === 0);
  }
}
