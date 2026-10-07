import { CHORDS, CHORD_BY_ID, GROUPS, MY_LIST, STRING_NAMES, chordMidi, type ChordShape } from '../core/chords';
import type { ChordJudgement } from '../core/chordModel';
import { clamp } from '../core/timing';
import { ChordListener, type ListenState } from '../app/chordListener';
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
};

let root: HTMLElement;

function cfg() {
  return app.settings.chords;
}

function rotation(): ChordShape[] {
  const c = cfg();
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
    <p class="page-sub">A chord appears. Strum it whenever you're ready. There's no timer, and it keeps going until you stop.</p>
  </header>
  <div class="chords-grid">
    <div class="chords-main">
      <section class="card chord-stage" id="ch-stage"></section>
      ${harnessMode ? '<section class="card" id="ch-harness"></section>' : ''}
    </div>
    <aside class="chords-side">
      <section class="card" id="ch-rotation"></section>
      <section class="card" id="ch-stats"></section>
    </aside>
    <section class="card chords-picker hidden" id="ch-picker"></section>
  </div>`;
  renderStage();
  renderRotation();
  renderStats();
  renderPicker();
  renderHarness();
}

export function stopChords(): void {
  clearTimeout(cs.timer);
  cs.listener?.stop();
  cs.running = false;
  cs.listen = 'off';
}

async function start() {
  cs.error = '';
  if (!rotation().length) {
    cs.error = 'Pick at least one chord first.';
    renderStage();
    return;
  }
  if (!(await ensureConnected(false))) {
    cs.error = session.micError ?? 'The microphone is not available.';
    renderStage();
    return;
  }
  cs.listener ??= new ChordListener(session.engine, onResult, (s) => {
    cs.listen = s;
    renderStatus();
  });
  cs.listener.start();
  cs.running = true;
  nextChord();
}

function nextChord() {
  clearTimeout(cs.timer);
  const rot = rotation();
  if (!rot.length) return;
  if (cfg().order === 'in-order') {
    cs.inOrderIdx = (cs.inOrderIdx + 1) % rot.length;
    cs.current = rot[cs.inOrderIdx];
  } else {
    const pool = rot.length > 1 ? rot.filter((c) => c !== cs.current) : rot;
    cs.current = pool[Math.floor(Math.random() * pool.length)];
  }
  cs.number++;
  cs.last = null;
  cs.revealed = !cfg().hideFingering;
  cs.listener?.arm(cs.current);
  renderStage();
}

function onResult(j: ChordJudgement) {
  cs.last = j;
  const st = cs.stats;
  const per = st.per.get(j.expected.id) ?? { correct: 0, wrong: 0, unsure: 0 };
  per[j.verdict]++;
  st.per.set(j.expected.id, per);
  st[j.verdict]++;
  if (j.verdict === 'correct') st.best = Math.max(st.best, ++st.streak);
  else if (j.verdict === 'wrong') st.streak = 0;
  if (j.verdict !== 'unsure') cs.revealed = true;
  renderStage();
  renderStats();
  if (j.verdict === 'correct' && cfg().autoAdvance) cs.timer = window.setTimeout(nextChord, 1600);
  else cs.timer = window.setTimeout(() => cs.running && cs.current && cs.listener?.arm(cs.current), 700);
}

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
        <p class="ink2">${rot.length} chord${rot.length === 1 ? '' : 's'} in rotation${cfg().hideFingering ? ', fingering hidden' : ''}. The app asks for the microphone, then waits for each strum.</p>
        ${cs.error ? `<div class="note err small">${esc(cs.error)}</div>` : ''}
        <button class="btn primary big" id="ch-start">Start chord practice</button>
      </div>`;
    $('#ch-start').addEventListener('click', start);
    return;
  }
  const hidden = !cs.revealed;
  el.innerHTML = `
    <div class="cs-top">
      <span class="muted">Chord ${cs.number}</span>
      <span class="spacer"></span>
      ${cs.stats.streak >= 2 ? `<span class="streak">${cs.stats.streak} in a row</span>` : ''}
      <button class="btn small" id="ch-stop">Stop</button>
    </div>
    <div class="cs-body">
      <div class="cs-name">
        <div class="big-chord">${esc(ch.name)}</div>
        ${ch.aliases.length ? `<div class="alias">also written ${esc(ch.aliases.join(', '))}</div>` : ''}
        ${hidden ? '' : `<div class="tones">${ch.tones.join(' · ')}</div>`}
        <div class="cs-status" id="ch-status"></div>
        <div id="ch-result">${resultHtml()}</div>
      </div>
      <div class="cs-diagram ${hidden ? 'is-hidden' : ''}">
        ${hidden ? `<div class="hidden-diagram"><span>?</span><p>Fingering hidden.<br/>Play it from memory.</p><button class="btn small" id="ch-reveal">Show fingering</button></div>` : chordDiagramSvg(ch)}
      </div>
    </div>
    <div class="row cs-actions">
      <button class="btn primary" id="ch-next">Next chord →</button>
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
  return `${head}<p class="small ink2">${esc(j.reason)}</p>
    <div class="note-chips" title="Notes the model heard (pitch classes)">${chips.join('')}</div>${j.verdict !== 'correct' ? quiet : ''}${close}`;
}

// ───────────────────────── Side cards ─────────────────────────

function renderRotation() {
  const el = $('#ch-rotation');
  const c = cfg();
  const rot = rotation();
  el.innerHTML = `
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
      <button data-ord="in-order" aria-pressed="${c.order === 'in-order'}">In order</button></div></div>
    <div class="setting"><div><div>Hide fingering</div><div class="desc">Play from memory; the diagram appears after you're graded.</div></div>${switchHtml('ch-hide', '', c.hideFingering)}</div>
    <div class="setting"><div><div>Auto-advance</div><div class="desc">Move on after a correct chord.</div></div>${switchHtml('ch-auto', '', c.autoAdvance)}</div>`;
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
      c.order = b.dataset.ord as 'shuffle' | 'in-order';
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
    }`;
  $('#ch-reset')?.addEventListener('click', () => {
    cs.stats = { correct: 0, wrong: 0, unsure: 0, streak: 0, best: 0, per: new Map() };
    renderStats();
  });
}

// ───────────────────────── Chord picker ─────────────────────────

function renderPicker() {
  const el = $('#ch-picker');
  el.classList.toggle('hidden', !cs.pickerOpen || cfg().source !== 'chosen');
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
    <p class="small muted">Synthesised strums go through the real listener and model.</p>`;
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
  const meter = $('#ch-meter');
  if (!meter || !session.engine.ready) return;
  hold = Math.max(session.engine.level, hold * 0.93);
  const lit = Math.round(clamp((20 * Math.log10(hold + 1e-6) + 60) / 60, 0, 1) * 16);
  meter.querySelectorAll('i').forEach((s, i) => s.classList.toggle('on', i < lit));
}
