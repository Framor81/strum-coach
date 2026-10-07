import { SCORE_RULES } from '../core/grade';
import { CLICK_PITCHES } from '../core/onsets';
import { describePattern, positionName } from '../core/patterns';
import { onTimeTolerance, slotDuration, type Slot } from '../core/timing';
import { encodeWav } from '../app/audio';
import type { TakeRecord } from '../app/session';
import { MAX_TAKES, app, currentTake, go, session } from '../app/state';
import { $, $$, download, esc, ms } from './dom';
import { drawTimeline } from './timeline';

export interface Flag {
  id: string;
  kind: 'early' | 'late' | 'missed' | 'ghost-hit' | 'double';
  slot: Slot;
  expected: number;
  detected: number | null;
  offsetMs: number | null;
  time: number;
  /** Missed strums: where the closest strum landed (ms from the beat) and which position it was counted at. */
  nearestMs: number | null;
  countedAt: string | null;
}

export function flagsOf(t: TakeRecord): Flag[] {
  const g = t.analysis.grade;
  const out: Flag[] = [];
  for (const r of g.slots) {
    if (r.outcome === 'early' || r.outcome === 'late' || r.outcome === 'missed' || r.outcome === 'ghost-hit') {
      const counted = r.nearest?.countedAt != null ? t.schedule.slots[r.nearest.countedAt] : null;
      out.push({
        id: `s${r.slot.index}`,
        kind: r.outcome,
        slot: r.slot,
        expected: r.expected,
        detected: r.attack?.time ?? null,
        offsetMs: r.offsetMs ?? null,
        time: r.attack?.time ?? r.expected,
        nearestMs: r.nearest?.offsetMs ?? null,
        countedAt: counted ? `“${positionName(counted.pos)}”${counted.bar !== r.slot.bar ? ` of bar ${counted.bar + 1}` : ''}` : null,
      });
    }
  }
  g.extras.forEach((e, i) => {
    if (e.kind === 'double') {
      const exp = e.slot.time + t.analysis.latencyUsed;
      out.push({ id: `d${i}`, kind: 'double', slot: e.slot, expected: exp, detected: e.attack.time, offsetMs: e.offsetMs, time: e.attack.time, nearestMs: null, countedAt: null });
    }
  });
  return out.sort((a, b) => a.time - b.time);
}

const KIND_LABEL: Record<Flag['kind'], string> = { early: 'Early', late: 'Late', missed: 'Missed', 'ghost-hit': 'Ghost hit', double: 'Double' };

/** Tag text: a miss with a nearby strum is really "way early/late", so say that. */
function flagTag(f: Flag): string {
  if (f.kind === 'missed' && f.nearestMs !== null) return f.nearestMs > 0 ? 'Way late' : 'Way early';
  return KIND_LABEL[f.kind];
}

function describeFlag(f: Flag): string {
  const where = `Bar ${f.slot.bar + 1}, “${positionName(f.slot.pos)}” (${f.slot.direction}stroke position)`;
  switch (f.kind) {
    case 'early':
    case 'late':
      return `${where}: strum expected; attack detected ${ms(f.offsetMs)} (${f.kind}).`;
    case 'missed':
      return f.nearestMs !== null
        ? `${where}: nothing landed within ±${Math.round((f.slot.dur / 2) * 1000)} ms of this beat. Your closest strum was ${Math.abs(Math.round(f.nearestMs))} ms ${f.nearestMs > 0 ? 'late' : 'early'}${f.countedAt ? `, so it was counted at ${f.countedAt} instead` : ''}.`
        : `${where}: strum expected; no strum detected within an eighth note of it.`;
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
  bufferFor: -1,
};

export function renderSessions(root: HTMLElement) {
  stopReplay();
  const t = currentTake();
  if (!t) {
    root.innerHTML = `<h1 class="page-title">Sessions</h1><p class="page-sub">No takes yet. Record one on the Practice page and it will appear here for review.</p><button class="btn primary" id="to-practice" style="margin-top:18px">Go to practice</button>`;
    $('#to-practice').addEventListener('click', () => go('practice'));
    return;
  }
  const a = t.analysis;
  const g = a.grade;
  const c = a.confidence;
  const flags = flagsOf(t);
  const latMs = Math.round(t.analysis.latencyUsed * 1000);
  const interruptedNote = t.interrupted
    ? `<div class="note warn"><b>Take stopped early.</b> ${esc(t.interrupted)} ${a.completedBars > 0 ? `Graded the ${a.completedBars} completed bar${a.completedBars === 1 ? '' : 's'} of ${a.totalBars}.` : 'No bar was completed.'}</div>`
    : '';
  const tol = Math.round(onTimeTolerance(slotDuration(t.bpm)) * 1000);
  const scoreHtml = c.gradable
    ? `<div class="score">${g.score}<small>/100</small></div>`
    : `<div class="score na">Not graded</div>`;

  root.innerHTML = `
  <div class="stack">
    <header class="row" style="align-items:flex-end"><div><h1 class="page-title">Sessions</h1><p class="page-sub">Takes from this tab. Pick a flagged moment to replay it.</p></div></header>
    <div class="take-list" role="list">${app.takes.slice().reverse().map((x) => `<button role="listitem" data-take="${x.id}" aria-pressed="${x.id === t.id}">Take ${x.id} <b>${x.analysis.confidence.gradable ? x.analysis.grade.score : '–'}</b><span class="muted small">${x.createdAt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span></button>`).join('')}</div>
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
          ${g.counts.uncertain ? `<div class="stat"><div class="v">${g.counts.uncertain}</div><div class="k">Too faint to judge (not scored)</div></div>` : ''}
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
        <h2 class="card-title">Evidence</h2>
        ${
          c.gradable
            ? `<div class="bargrid" id="bargrid">
            <div></div>${['1', '&', '2', '&', '3', '&', '4', '&'].map((l) => `<div class="h">${l}</div>`).join('')}
            ${Array.from({ length: a.completedBars }, (_, b) => {
              const cells = g.slots
                .filter((r) => r.slot.bar === b)
                .map((r) => {
                  const flagged = r.outcome !== 'on-time' && r.outcome !== 'ghost-ok';
                  const sym = { 'on-time': '✓', early: 'E', late: 'L', missed: '✕', uncertain: '?', 'ghost-hit': '!', 'ghost-ok': '·' }[r.outcome];
                  // Show how far off the beat it was: the strum's own offset, or for a miss, the closest strum's.
                  const off = r.outcome === 'missed' ? r.nearest?.offsetMs : r.outcome !== 'on-time' && r.outcome !== 'ghost-ok' ? r.offsetMs : undefined;
                  const sub = off !== undefined ? `<small>${off > 0 ? '+' : '−'}${Math.abs(Math.round(off))}</small>` : '';
                  const title =
                    r.outcome === 'missed'
                      ? `${positionName(r.slot.pos)} strum missed${r.nearest ? `. Closest strum was ${Math.abs(Math.round(r.nearest.offsetMs))} ms ${r.nearest.offsetMs > 0 ? 'late' : 'early'}` : ''}`
                      : `${positionName(r.slot.pos)} ${r.slot.stroke}: ${r.outcome}${r.offsetMs !== undefined ? ` (${ms(r.offsetMs)})` : ''}`;
                  return `<button class="c ${r.outcome}${sub ? ' has-ms' : ''}" data-flag="s${r.slot.index}" ${flagged || r.attack ? '' : 'disabled'} title="${esc(title)}" aria-label="${esc(title)}">${sym}${sub}</button>`;
                })
                .join('');
              return `<div class="bl">Bar ${b + 1}</div>${cells}`;
            }).join('')}
          </div>
          <div class="legend small"><span>✓ on time</span><span style="color:var(--early)">E early</span><span style="color:var(--late)">L late</span><span style="color:var(--miss)">✕ missed</span><span style="color:var(--ghosthit)">! hit on a ghost</span><span>· silent ghost (correct)</span><span>? too faint to judge</span></div>
          <p class="small muted" style="margin:4px 0 0">Numbers are milliseconds off the beat (− early, + late). Under a ✕, the number is where your closest strum landed: you played it, just too far off to count.</p>
          <h3>Flagged events (${flags.length})</h3>
          ${
            flags.length
              ? `<ul class="flags">${flags.map((f) => `<li><button data-flag="${f.id}"><span class="tag ${f.kind}">${flagTag(f)}</span><span>${esc(describeFlag(f))}</span></button></li>`).join('')}</ul>`
              : '<p class="ink2">Nothing flagged. Every expected strum was on time and every ghost stroke was silent.</p>'
          }`
            : '<p class="ink2">No per-stroke results are shown because detection was unreliable.</p>'
        }
      </section>

      <section class="card stack review">
        <h2 class="card-title">Review</h2>
        ${
          t.video
            ? `<video id="rv-video" src="${t.video.url}" playsinline controls preload="auto"></video>`
            : `<div class="audio-only">Audio-only take. Replay plays the recorded microphone audio.${app.settings.camera ? '' : ' Turn the camera on in Settings to record video evidence.'}</div>`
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
        <h2 class="card-title">Audio findings</h2>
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
        <h2 class="card-title">Camera observations <span class="badge ${a.camera.status === 'observed' ? 'medium' : 'low'}" style="vertical-align:2px">${a.camera.status === 'observed' ? 'estimated' : a.camera.status === 'none' ? 'no camera' : 'uncertain'}</span></h2>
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
          <p><b>Latency:</b> expected times are shifted by ${latMs} ms, ${
            t.analysis.latencySource === 'measured'
              ? `measured on this take from the count-in clicks reaching the mic (${t.analysis.clickDelay!.found} clicks agreeing within ${t.analysis.clickDelay!.madMs.toFixed(1)} ms)${t.latency.manual ? ` plus your adjustment of ${Math.round(t.latency.manual * 1000)} ms` : ''}`
              : `estimated: speaker output ${Math.round(t.latency.output * 1000)} ms + mic input ${Math.round(t.latency.input * 1000)} ms${t.latency.inputReported ? '' : ' (assumed)'} + your adjustment ${Math.round(t.latency.manual * 1000)} ms. The click wasn't audible to the mic, so it couldn't be measured`
          }.</p>
          <p><b>Finding each strum:</b> the app searches a window around every expected strum (±35% of an eighth note, at most 120 ms) for a sharp, broadband rise in the sound. The thresholds are learned from this take: the silence before you play, and the ringing between strums. A faint rise that might or might not be a strum is marked <b>?</b> (too faint to judge) and left out of the score rather than called missed.</p>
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
          <dt>Latency used</dt><dd>${latMs} ms (${t.analysis.latencySource})</dd>
          <dt>Strum detection</dt><dd>threshold ${a.detection.thStrum.toFixed(2)} · background ${a.detection.bgMed.toFixed(3)} (peaks ${a.detection.bgPeakHi.toFixed(2)}) · typical strum ${a.detection.ref.toFixed(2)} · click filtering ${a.detection.clickBandsExcluded ? 'at click moments' : 'off (click not heard)'} · too faint: ${g.counts.uncertain}</dd>${a.offsetHintMs !== null ? `
          <dt>Grid offset</dt><dd>strums lined up best ${a.offsetHintMs} ms from the expected beat</dd>` : ''}
          <dt>Metronome</dt><dd>${t.clickSound ? `audible, ${CLICK_PITCHES[t.clickPitch].label.toLowerCase()} pitch (${CLICK_PITCHES[t.clickPitch].bar}/${CLICK_PITCHES[t.clickPitch].beat} Hz, ignored by detection)` : 'silent (visual only)'}</dd>
          <dt>Video sync</dt><dd>${t.video ? (t.video.method === 'audio-match' ? `matched to mic audio (correlation ${t.video.score.toFixed(2)})` : 'estimated from recorder start time (audio match failed). Video may be off by up to ~100 ms') : 'no video'}</dd>
          ${a.motion ? `<dt>Camera analysis</dt><dd>${a.motion.fps.toFixed(0)} fps · movement visible in ${Math.round(a.motion.coverage * 100)}% of frames · beat periodicity ${a.motion.periodicity.toFixed(2)}</dd>` : ''}
        </dl>
      </details>
    </section>

    <section class="card stack">
      <div class="row">
        <button class="btn primary" id="again">← Back to practice</button>
        <button class="btn" id="dl-audio">Download audio (.wav)</button>
        <button class="btn" id="dl-debug" title="Audio plus everything the app measured and decided, so a misgraded take can be analysed">Save for debugging (.wav + .json)</button>
        ${t.video ? '<button class="btn" id="dl-video">Download video (.webm)</button>' : ''}
        <button class="btn danger" id="del">Delete take</button>
      </div>
      <p class="small muted">Takes live only in this tab's memory (the last ${MAX_TAKES} are kept). They're gone when you refresh or close the tab, or delete them. Nothing is uploaded. Download a take to keep it. Your settings are saved in this browser.</p>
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
  $('#dl-debug').addEventListener('click', () => {
    const stamp = t.createdAt.toISOString().replace(/[:.]/g, '-').slice(0, 19);
    download(encodeWav(t.recording.samples, t.recording.sampleRate), `strum-debug-${stamp}.wav`);
    setTimeout(() => download(new Blob([JSON.stringify(diagnostics(t), null, 1)], { type: 'application/json' }), `strum-debug-${stamp}.json`), 300);
  });
  $('#del').addEventListener('click', () => {
    if (!confirm('Delete this take? The recording is removed from memory and cannot be recovered.')) return;
    stopReplay();
    disposeTake(t);
    app.takes = app.takes.filter((x) => x !== t);
    app.currentTakeId = null;
    app.selected = null;
    renderSessions(root);
  });
  $$('[data-take]').forEach((b) =>
    b.addEventListener('click', () => {
      app.currentTakeId = Number(b.dataset.take);
      app.selected = null;
      renderSessions(root);
    }),
  );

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

  const chosen = flags.find((f) => f.id === app.selected) ?? flags[0];
  const start = t.schedule.slots[0].time + t.analysis.latencyUsed;
  if (chosen && c.gradable) {
    app.selected = chosen.id;
    setWindowAround(chosen.time);
    highlightSelection();
    const cap = $('#rv-caption');
    if (cap) cap.innerHTML = `<b>${flagTag(chosen)}:</b> ${esc(describeFlag(chosen))}`;
  } else setWindowAround(start + 1);
  drawReview();
}

function currentFlag(): Flag | undefined {
  return currentTake() ? flagsOf(currentTake()!).find((f) => f.id === app.selected) : undefined;
}

function setWindowAround(t: number) {
  replay.view = { t0: t - replay.window, t1: t + replay.window };
}

function selectFlag(id: string) {
  const f = flagsOf(currentTake()!).find((x) => x.id === id);
  if (!f) {
    // An on-time cell: show it without flagging.
    const idx = Number(id.slice(1));
    const r = currentTake()!.analysis.grade.slots.find((x) => x.slot.index === idx);
    if (!r) return;
    app.selected = id;
    setWindowAround(r.attack?.time ?? r.expected);
  } else {
    app.selected = id;
    setWindowAround(f.time);
    const cap = $('#rv-caption');
    if (cap) cap.innerHTML = `<b>${flagTag(f)}:</b> ${esc(describeFlag(f))}`;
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
  const t = currentTake();
  const cv = $('#rv-canvas') as HTMLCanvasElement | null;
  if (!t || !cv) return;
  drawTimeline(
    cv,
    {
      samples: t.recording.samples,
      sampleRate: t.recording.sampleRate,
      sampleStart: t.recording.startTime,
      slots: t.analysis.gradedSlots,
      latency: t.analysis.latencyUsed,
      grade: t.analysis.grade,
      motion: t.motion,
    },
    { t0: replay.view.t0, t1: replay.view.t1, selected: selectedSlotIndex(), playhead: replay.playhead },
  );
}

async function playRange(from: number, to: number, mode: 'segment' | 'full') {
  stopReplay();
  const t = currentTake()!;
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
    if (!replay.buffer || replay.bufferFor !== t.id) {
      replay.bufferFor = t.id;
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
  const t = currentTake()!;
  const from = t.schedule.countIn[0].time + t.analysis.latencyUsed - 0.2;
  playRange(from, t.recording.startTime + t.recording.samples.length / t.recording.sampleRate, 'full');
}

export function stopReplay() {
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

export function updateSessionsLive() {
  const t = currentTake();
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

export function disposeTake(t: TakeRecord) {
  if (t.video) URL.revokeObjectURL(t.video.url);
  if (replay.bufferFor === t.id) replay.buffer = null;
}


/**
 * Everything needed to re-run and audit the analysis offline: the timeline, latency, calibration,
 * every detected attack and every grading decision. Times are seconds on the take timeline; the WAV
 * starts at recording.startTime.
 */
function diagnostics(t: TakeRecord) {
  const a = t.analysis;
  return {
    kind: 'strum-coach-take',
    version: 1,
    createdAt: t.createdAt.toISOString(),
    userAgent: navigator.userAgent,
    bpm: t.bpm,
    bars: t.bars,
    strokes: t.strokes,
    clickSound: t.clickSound,
    clickPitch: t.clickPitch,
    latency: t.latency,
    recording: { sampleRate: t.recording.sampleRate, startTime: t.recording.startTime, seconds: t.recording.samples.length / t.recording.sampleRate, gapFraction: t.recording.gapFraction },
    calibration: t.calibrationSummary,
    schedule: {
      countIn: t.schedule.countIn.map((c) => c.time),
      slots: t.schedule.slots.map((s) => ({ i: s.index, bar: s.bar, pos: s.pos, time: s.time, dur: s.dur, stroke: s.stroke })),
    },
    signal: a.signal,
    noiseDb: a.noiseDb,
    latencyUsed: a.latencyUsed,
    latencySource: a.latencySource,
    clickDelay: a.clickDelay,
    offsetHintMs: a.offsetHintMs,
    detection: a.detection,
    confidence: a.confidence,
    attacks: a.attacks,
    grade: {
      score: a.grade.score,
      counts: a.grade.counts,
      ignored: a.grade.ignored,
      slots: a.grade.slots.map((r) => ({ i: r.slot.index, stroke: r.slot.stroke, expected: r.expected, outcome: r.outcome, attack: r.attack?.time ?? null, offsetMs: r.offsetMs ?? null })),
      extras: a.grade.extras.map((e) => ({ i: e.slot.index, kind: e.kind, attack: e.attack.time, offsetMs: e.offsetMs })),
    },
    interrupted: t.interrupted,
    harness: t.harness,
  };
}
