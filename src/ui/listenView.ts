import { parseChordList, type ChordShape } from '../core/chords';
import { PRESETS, type StrokeMark } from '../core/patterns';
import { DIFFICULTIES, generatePattern, type GeneratedPattern } from '../core/patternGen';
import { PROGRESSIONS } from '../core/progressions';
import { renderStrumming, type RenderedStrumming } from '../core/strumRender';
import { countLabels, parseStrumText, strumToText, type ParsedStrum, type SlotsPerBar } from '../core/strumText';
import { clamp, MAX_BPM, MIN_BPM } from '../core/timing';
import { StrumPlayer } from '../app/strumPlayer';
import { app, go, save, session, visualNow } from '../app/state';
import { chordDiagramSvg } from './chordDiagram';
import { $, $$, esc } from './dom';
import { legendHtml, patternStripHtml, setStripPosition } from './patternStrip';
import { switchHtml } from './widgets';

// "Listen": type a strum pattern and a chord list, and hear a guitar play it at your tempo, with
// the arrows and chord following along. Nothing is recorded or graded here.

const player = new StrumPlayer(session.engine);
let rendered: RenderedStrumming | null = null;
/** Settings the current render was made from, to know whether a change needs a restart. */
let renderedKey = '';
let rerenderTimer = 0;
let lastChord = -2;

// Random patterns: the queued one, the text queued to take over at the next loop boundary, and
// which loop pass was last handled (to schedule "your turn" mutes and switches once each).
let upNext: GeneratedPattern | null = null;
/** Letters of the random pattern playing now, so 🎲 never repeats it. */
let currentGen = '';
let queuedText: string | null = null;
let handledPass = -1;

/** A generated pattern as Listen text (eighth notes, X for slaps, > for accents). */
function genText(g: GeneratedPattern): string {
  return strumToText(
    g.strokes.map((s, i) => (s === 'ghost' ? null : g.marks[i] === 'slap' ? 'X' : i % 2 ? 'U' : 'D')),
    8,
    g.strokes.map((_, i) => g.marks[i] === 'accent'),
  );
}

function cfg() {
  return app.settings.listen;
}

function parsed(): { strum: ParsedStrum; chords: ChordShape[]; unknownChords: string[] } {
  const c = cfg();
  const strum = parseStrumText(c.pattern, c.slotsPerBar);
  const { chords, unknown } = parseChordList(c.chords);
  return { strum, chords, unknownChords: unknown };
}

const vol = () => ({ guitar: cfg().guitarVolume, click: cfg().click ? app.settings.clickVolume * 0.8 : 0 });

export function renderListen(el: HTMLElement): void {
  el.innerHTML = `
  <header>
    <h1 class="page-title">Listen</h1>
    <p class="page-sub">Hear how a strum pattern should sound over your chords, at your tempo. Type the pattern with D and U. Nothing is recorded here.</p>
  </header>
  <div class="chords-grid">
    <div class="chords-main">
      <section class="card" id="ls-stage"></section>
    </div>
    <aside class="chords-side">
      <section class="card" id="ls-pattern"></section>
      <section class="card" id="ls-chords"></section>
    </aside>
  </div>`;
  renderStage();
  renderPatternCard();
  renderChordCard();
}

export function stopListen(): void {
  clearTimeout(rerenderTimer);
  player.stop();
  lastChord = -2;
  queuedText = null;
  handledPass = -1;
}

// ───────────────────────── Stage ─────────────────────────

function renderStage() {
  const el = $('#ls-stage');
  if (!el) return;
  const c = cfg();
  const { strum, chords } = parsed();
  const labels = countLabels(c.slotsPerBar);
  const bars = Array.from({ length: strum.bars }, (_, b) => strum.slots.slice(b * c.slotsPerBar, (b + 1) * c.slotsPerBar));
  const first = chords[0];
  el.innerHTML = `
    <div class="ls-turn" id="ls-turn" aria-live="polite"></div>
    <div class="ls-top">
      <div class="ls-chord">
        <div class="k">${player.playing ? 'Now' : 'First chord'}</div>
        <div class="big-chord ls-name" id="ls-now">${first ? esc(first.name) : '–'}</div>
        <div class="ls-next" id="ls-next"></div>
      </div>
      <div class="ls-diagram" id="ls-diagram">${first ? chordDiagramSvg(first, { size: 'sm' }) : ''}</div>
    </div>
    <div class="ls-bars">
      ${bars
        .map(
          (b, i) => `<div class="ls-bar">${strum.bars > 1 ? `<div class="k">Bar ${i + 1} of ${strum.bars}</div>` : ''}
            ${patternStripHtml(b.map((m) => (m ? 'strum' : 'ghost')), { size: c.slotsPerBar === 16 ? 'sm' : 'md', labels, id: `ls-strip-${i}`, marks: marksOf(strum).slice(i * c.slotsPerBar, (i + 1) * c.slotsPerBar) })}</div>`,
        )
        .join('')}
    </div>
    ${legendHtml({ marks: marksOf(strum).some(Boolean) })}
    <div class="ls-controls">
      <button class="btn primary big" id="ls-play" ${chords.length && strum.strokes ? '' : 'disabled'}>${player.playing ? '■ Stop' : '▶ Play'}</button>
      <div class="ls-tempo">
        <span class="stepper"><button id="ls-bpm-dn" aria-label="Slower">−</button><input id="ls-bpm" type="number" min="${MIN_BPM}" max="${MAX_BPM}" value="${c.bpm}" aria-label="Tempo in BPM" /><button id="ls-bpm-up" aria-label="Faster">+</button></span>
        <span class="ink2">BPM</span>
      </div>
      <label class="ls-toggle">${switchHtml('ls-click', '', c.click)}<span>Click</span></label>
      <label class="ls-vol"><span class="ink2 small">Guitar</span><input type="range" id="ls-gvol" min="0" max="1" step="0.05" value="${c.guitarVolume}" /></label>
    </div>
    <div class="ls-sound">
      <span class="ink2">Sound</span>
      <div class="seg" id="ls-guitar">
        <button data-guitar="acoustic" aria-pressed="${c.guitar === 'acoustic'}">Acoustic</button>
        <button data-guitar="electric" aria-pressed="${c.guitar === 'electric'}" title="Clean, mellow electric with a slow chorus wave and reverb">Electric</button>
      </div>
      <div class="seg" id="ls-bright">
        ${(['warm', 'medium', 'bright'] as const).map((b) => `<button data-bright="${b}" aria-pressed="${c.brightness === b}">${b[0].toUpperCase() + b.slice(1)}</button>`).join('')}
      </div>
    </div>
    <div class="prog-strip" id="ls-prog">${chords.map((ch, i) => `<span class="prog-step todo" data-i="${i}">${esc(ch.name)}</span>`).join('<span class="prog-arrow">→</span>')}</div>
    <p class="small muted" id="ls-summary">${summary()}</p>`;

  $('#ls-play').addEventListener('click', togglePlay);
  const setBpm = (v: number) => {
    c.bpm = clamp(Math.round(v) || c.bpm, MIN_BPM, MAX_BPM);
    ($('#ls-bpm') as HTMLInputElement).value = String(c.bpm);
    save();
    $('#ls-summary').textContent = summary();
    scheduleRerender();
  };
  $('#ls-bpm-dn').addEventListener('click', () => setBpm(c.bpm - 1));
  $('#ls-bpm-up').addEventListener('click', () => setBpm(c.bpm + 1));
  $('#ls-bpm').addEventListener('change', (e) => setBpm(Number((e.target as HTMLInputElement).value)));
  // A new sound keeps your place in the loop (the tone changes, the timing doesn't).
  const setTone = (patch: Partial<typeof c>) => {
    Object.assign(c, patch);
    save();
    renderStage();
    scheduleRerender();
  };
  $$('#ls-guitar button').forEach((b) => b.addEventListener('click', () => setTone({ guitar: b.dataset.guitar as typeof c.guitar })));
  $$('#ls-bright button').forEach((b) => b.addEventListener('click', () => setTone({ brightness: b.dataset.bright as typeof c.brightness })));
  $('#ls-click').addEventListener('change', (e) => {
    c.click = (e.target as HTMLInputElement).checked;
    save();
    player.setVolumes(vol());
  });
  $('#ls-gvol').addEventListener('input', (e) => {
    c.guitarVolume = Number((e.target as HTMLInputElement).value);
    save();
    player.setVolumes(vol());
  });
}

function summary(): string {
  const c = cfg();
  const { strum, chords } = parsed();
  if (!strum.strokes) return 'Type a pattern with D (down) and U (up) to hear it.';
  if (!chords.length) return 'Add at least one chord.';
  const per = c.barsPerChord || strum.bars;
  const barS = (4 * 60) / c.bpm;
  return `${strum.strokes} strums over ${strum.bars} bar${strum.bars > 1 ? 's' : ''} · each chord lasts ${per} bar${per > 1 ? 's' : ''} (${(per * barS).toFixed(1)} s) · ${chords.length} chord${chords.length > 1 ? 's' : ''}, then it loops.`;
}

async function togglePlay() {
  if (player.playing) {
    stopListen();
    renderStage();
    return;
  }
  await start(0);
  renderStage();
}

function key(): string {
  const c = cfg();
  return JSON.stringify([c.pattern, c.slotsPerBar, c.chords, c.barsPerChord]);
}

async function start(fraction: number) {
  const c = cfg();
  const { strum, chords } = parsed();
  if (!chords.length || !strum.strokes) return;
  await session.engine.init();
  rendered = renderStrumming({
    sampleRate: session.engine.ctx.sampleRate, slots: strum.slots, slotsPerBar: c.slotsPerBar, bpm: c.bpm, chords, barsPerChord: c.barsPerChord, accents: strum.accents,
    tone: { kind: c.guitar, brightness: c.brightness },
  });
  renderedKey = key();
  lastChord = -2;
  queuedText = null;
  handledPass = -1;
  await player.play(rendered, vol(), fraction);
}

function renderFor(text: string): RenderedStrumming {
  const c = cfg();
  const strum = parseStrumText(text, 8);
  return renderStrumming({
    sampleRate: session.engine.ctx.sampleRate, slots: strum.slots, slotsPerBar: 8, bpm: c.bpm, chords: parsed().chords, barsPerChord: c.barsPerChord, accents: strum.accents,
    tone: { kind: c.guitar, brightness: c.brightness },
  });
}

/** Take a pattern (from 🎲 or "Use now") right away; playback restarts with it. */
function takePattern(g: GeneratedPattern) {
  const c = cfg();
  c.pattern = genText(g);
  c.slotsPerBar = 8;
  currentGen = g.text;
  upNext = generatePattern(c.random.difficulty, Math.random, g.text);
  save();
  renderPatternCard();
  renderStage();
  scheduleRerender();
}

/**
 * Once per loop pass, schedule what happens at the next boundary: the guitar going quiet for your
 * turn (every other pass) or coming back, and the next random pattern taking over.
 */
function planNextBoundary(pass: number) {
  const r = cfg().random;
  const at = player.nextBoundary();
  const nextPass = pass + 1;
  // Hear it, then your turn: odd passes since this pattern started are yours (guitar muted).
  player.guitarAt(!(r.yourTurn && nextPass % 2 === 1), at);
  const cycle = r.changeAfter * (r.yourTurn ? 2 : 1);
  if (upNext && cycle && nextPass % cycle === 0 && !queuedText) {
    queuedText = genText(upNext);
    player.queue(renderFor(queuedText), at);
  }
}

/** Re-render after an edit. A tempo-only change keeps your place; anything else starts over. */
function scheduleRerender() {
  clearTimeout(rerenderTimer);
  if (!player.playing) return;
  rerenderTimer = window.setTimeout(() => void start(key() === renderedKey ? player.fraction() : 0).then(renderStage), 250);
}

// ───────────────────────── Side cards ─────────────────────────

function renderPatternCard() {
  const el = $('#ls-pattern');
  const c = cfg();
  const { strum } = parsed();
  el.innerHTML = `
    <div class="card-head"><h2>Pattern</h2></div>
    <input class="ls-input" id="ls-text" value="${esc(c.pattern)}" placeholder="e.g. D DU UDU" spellcheck="false" autocomplete="off" aria-label="Strum pattern" />
    <div class="seg" id="ls-sub" style="margin-top:10px">
      <button data-sub="8" aria-pressed="${c.slotsPerBar === 8}">Eighth notes</button>
      <button data-sub="16" aria-pressed="${c.slotsPerBar === 16}">Sixteenths</button>
    </div>
    <p class="small ink2" id="ls-read">${readBack(strum)}</p>
    <div id="ls-practice">${practiceHtml(strum)}</div>
    <label class="field"><span class="ink2 small">Or start from a pattern</span>
      <select id="ls-preset"><option value="">Choose…</option>
        <option value="__strum">The Strumming page pattern</option>
        ${PRESETS.map((p) => `<option value="${p.id}">${esc(p.name)}</option>`).join('')}
      </select></label>
    <div class="ls-random">
      <div class="row"><span class="ink2 small">Random</span>
        <div class="seg" id="ls-diff">${DIFFICULTIES.map((d) => `<button data-diff="${d}" aria-pressed="${c.random.difficulty === d}">${d[0].toUpperCase() + d.slice(1)}</button>`).join('')}</div>
        <button class="btn small" id="ls-dice">🎲 New</button></div>
      ${
        upNext
          ? `<div class="ls-upnext"><span class="k">Up next</span> <code>${esc(upNext.text)}</code> <button class="btn small" id="ls-use-next">Use now</button></div>
             <div class="row small"><span class="ink2">Next pattern after</span><div class="seg" id="ls-after">${([1, 2, 4, 0] as const)
               .map((n) => `<button data-after="${n}" aria-pressed="${c.random.changeAfter === n}">${n ? `${n} loop${n > 1 ? 's' : ''}` : 'Manual'}</button>`)
               .join('')}</div></div>`
          : ''
      }
      <div class="setting"><div><div>Hear it, then your turn</div><div class="desc">The guitar plays the pattern once, then goes quiet for a loop (the click keeps going) so you play it from memory.</div></div>${switchHtml('ls-turn-sw', '', c.random.yourTurn)}</div>
    </div>
    <details class="small ink2 ls-help"><summary>How to type a pattern</summary>
      <p><b>D</b> = downstroke, <b>U</b> = upstroke. Your hand keeps moving down on the counts and up on the "&"s, so two Ds in a row automatically get a silent upstroke between them (a ghost), and two Us get a silent downstroke.</p>
      <p><b>X</b> is a slap (chop the strings with your strumming hand) on a down position, and <b>&gt;</b> before a letter is an accent (hit it harder), e.g. <code>D XU &gt;U DU</code>.</p>
      <p><b>-</b> skips one position, <b>|</b> starts a new bar. Spaces don't matter. The arrows on the left show exactly how it was read.</p>
    </details>`;
  $$('#ls-diff button').forEach((b) =>
    b.addEventListener('click', () => {
      c.random.difficulty = b.dataset.diff as typeof c.random.difficulty;
      takePattern(generatePattern(c.random.difficulty));
    }),
  );
  $('#ls-dice').addEventListener('click', () => takePattern(generatePattern(c.random.difficulty, Math.random, currentGen)));
  $('#ls-use-next')?.addEventListener('click', () => upNext && takePattern(upNext));
  $$('#ls-after button').forEach((b) =>
    b.addEventListener('click', () => {
      c.random.changeAfter = Number(b.dataset.after) as typeof c.random.changeAfter;
      save();
      renderPatternCard();
    }),
  );
  $('#ls-turn-sw').addEventListener('change', (e) => {
    c.random.yourTurn = (e.target as HTMLInputElement).checked;
    save();
    // Turning it off brings the guitar back at once; turning it on starts with a pass to listen to.
    if (player.playing && !c.random.yourTurn) player.guitarAt(true, session.engine.ctx.currentTime);
  });
  $('#ls-text').addEventListener('input', (e) => {
    c.pattern = (e.target as HTMLInputElement).value;
    upNext = null;
    save();
    $('#ls-read').innerHTML = readBack(parsed().strum);
    $('#ls-practice').innerHTML = practiceHtml(parsed().strum);
    bindPractice();
    renderStage();
    scheduleRerender();
  });
  bindPractice();
  $$('#ls-sub button').forEach((b) =>
    b.addEventListener('click', () => {
      c.slotsPerBar = Number(b.dataset.sub) as SlotsPerBar;
      save();
      renderPatternCard();
      renderStage();
      scheduleRerender();
    }),
  );
  $('#ls-preset').addEventListener('change', (e) => {
    const v = (e.target as HTMLSelectElement).value;
    if (!v) return;
    const preset = PRESETS.find((p) => p.id === v);
    const strokes = v === '__strum' ? app.settings.strokes : preset!.strokes;
    const marks = v === '__strum' ? app.settings.strokeMarks : (preset!.marks ?? []);
    c.pattern = strumToText(
      strokes.map((s, i) => (s === 'ghost' ? null : marks[i] === 'slap' ? 'X' : i % 2 ? 'U' : 'D')),
      8,
      strokes.map((_, i) => marks[i] === 'accent'),
    );
    c.slotsPerBar = 8;
    save();
    renderPatternCard();
    renderStage();
    scheduleRerender();
  });
}

/** The Strumming page grades eighth-note patterns of one or two bars. */
function practicable(p: ParsedStrum): boolean {
  return p.slotsPerBar === 8 && p.bars <= 2 && p.strokes > 0;
}

function practiceHtml(p: ParsedStrum): string {
  return practicable(p)
    ? '<button class="btn small primary" id="ls-practice-btn">Practice this on the Strumming page →</button>'
    : `<p class="small muted">${p.slotsPerBar === 16 ? 'Sixteenth-note patterns' : 'Patterns longer than 2 bars'} can be heard here but not graded yet.</p>`;
}

function bindPractice() {
  $('#ls-practice-btn')?.addEventListener('click', () => {
    const p = parsed().strum;
    if (!practicable(p)) return;
    stopListen();
    app.settings.strokes = p.slots.map((m) => (m ? 'strum' : 'ghost'));
    app.settings.strokeMarks = marksOf(p);
    app.settings.bpm = cfg().bpm;
    save();
    go('practice');
  });
}

/** Accents and slaps of a typed pattern, as the arrow strips and the Strumming page use them. */
function marksOf(p: ParsedStrum): StrokeMark[] {
  return p.slots.map((m, i) => (m === 'X' ? 'slap' : m && p.accents[i] ? 'accent' : null));
}

function readBack(p: ParsedStrum): string {
  if (!p.strokes) return '<span class="c-late">No D or U found yet.</span>';
  const bad = p.unknown.length ? ` <span class="c-late">Ignored: ${esc(p.unknown.join(' '))}</span>` : '';
  return `Read as <code>${esc(strumToText(p.slots, p.slotsPerBar, p.accents))}</code> (– = ghost) · ${p.bars} bar${p.bars > 1 ? 's' : ''}.${bad}`;
}

function renderChordCard() {
  const el = $('#ls-chords');
  const c = cfg();
  const { chords, unknownChords } = parsed();
  el.innerHTML = `
    <div class="card-head"><h2>Chords</h2></div>
    <input class="ls-input" id="ls-chordtext" value="${esc(c.chords)}" placeholder="e.g. A Amaj7 Dmaj7 D7" spellcheck="false" autocomplete="off" aria-label="Chords in order" />
    <div class="ls-chips" id="ls-chips">${chipsHtml(chords, unknownChords)}</div>
    <div class="setting"><div><div>Each chord lasts</div></div>
      <div class="seg" id="ls-per">
        ${[
          [0, 'The pattern'],
          [1, '1 bar'],
          [2, '2 bars'],
          [4, '4 bars'],
        ]
          .map(([v, l]) => `<button data-per="${v}" aria-pressed="${c.barsPerChord === v}">${l}</button>`)
          .join('')}
      </div></div>
    <label class="field"><span class="ink2 small">Or use a progression</span>
      <select id="ls-prog-pick"><option value="">Choose…</option>
        <option value="__chords">My Chords-tab progression</option>
        ${PROGRESSIONS.map((p) => `<option value="${p.id}">${esc(p.name)}</option>`).join('')}
      </select></label>`;
  $('#ls-chordtext').addEventListener('input', (e) => {
    c.chords = (e.target as HTMLInputElement).value;
    save();
    const p = parsed();
    $('#ls-chips').innerHTML = chipsHtml(p.chords, p.unknownChords);
    renderStage();
    scheduleRerender();
  });
  $$('#ls-per button').forEach((b) =>
    b.addEventListener('click', () => {
      c.barsPerChord = Number(b.dataset.per);
      save();
      renderChordCard();
      renderStage();
      scheduleRerender();
    }),
  );
  $('#ls-prog-pick').addEventListener('change', (e) => {
    const v = (e.target as HTMLSelectElement).value;
    if (!v) return;
    c.chords = (v === '__chords' ? app.settings.chords.progression : PROGRESSIONS.find((p) => p.id === v)!.chords).join(' ');
    save();
    renderChordCard();
    renderStage();
    scheduleRerender();
  });
}

function chipsHtml(chords: ChordShape[], unknown: string[]): string {
  return (
    chords.map((ch) => `<span class="rot-chip">${esc(ch.name)}</span>`).join('') +
    unknown.map((u) => `<span class="rot-chip bad" title="Not in the chord library">${esc(u)}?</span>`).join('')
  );
}

// ───────────────────────── Live ─────────────────────────

export function updateListenLive(): void {
  if (!player.playing || !rendered) return;
  // A queued random pattern has just taken over: show it, and queue another.
  if (player.rendered && player.rendered !== rendered && queuedText) {
    rendered = player.rendered;
    const c = cfg();
    c.pattern = queuedText;
    c.slotsPerBar = 8;
    renderedKey = key();
    currentGen = upNext?.text ?? '';
    upNext = upNext ? generatePattern(c.random.difficulty, Math.random, upNext.text) : null;
    queuedText = null;
    handledPass = -1;
    lastChord = -2;
    save();
    renderPatternCard();
    renderStage();
  }
  const pass = player.pass(visualNow());
  if (pass !== handledPass) {
    handledPass = pass;
    planNextBoundary(pass);
  }
  const turn = $('#ls-turn');
  if (turn) {
    const r = cfg().random;
    const text = r.yourTurn ? (pass % 2 === 1 ? 'Your turn: play it from memory' : '🎧 Listen') : '';
    if (turn.textContent !== text) {
      turn.textContent = text;
      turn.className = `ls-turn${pass % 2 === 1 ? ' you' : ''}`;
    }
  }
  const e = player.current(visualNow());
  const c = cfg();
  const { chords } = parsed();
  const per = c.slotsPerBar;
  $$('.ls-bar .strip').forEach((strip, i) => {
    const pos = e && Math.floor(e.slot / per) === i ? e.slot % per : -1;
    setStripPosition(strip as HTMLElement, pos);
  });
  if (!e || e.chordIdx === lastChord) return;
  lastChord = e.chordIdx;
  const now = chords[e.chordIdx];
  const next = chords[(e.chordIdx + 1) % chords.length];
  if (!now) return;
  $('#ls-now').textContent = now.name;
  $('#ls-diagram').innerHTML = chordDiagramSvg(now, { size: 'sm' });
  $('#ls-next').innerHTML = chords.length > 1 ? `Next: <b>${esc(next.name)}</b>` : '';
  $$('#ls-prog .prog-step').forEach((s, i) => (s.className = `prog-step ${i === e.chordIdx ? 'now' : 'todo'}`));
}
