import type { GradeResult } from '../core/grade';
import type { MotionSample } from '../core/motion';
import type { Slot } from '../core/timing';

export interface TimelineData {
  samples: Float32Array;
  sampleRate: number;
  sampleStart: number;
  slots: Slot[];
  latency: number;
  grade: GradeResult;
  motion: MotionSample[] | null;
}

export const OUTCOME_COLORS: Record<string, string> = {
  'on-time': '--ok',
  early: '--early',
  late: '--late',
  missed: '--miss',
  'ghost-hit': '--ghosthit',
  double: '--ghosthit',
  'ghost-ok': '--muted',
};

function css(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || '#888';
}

/**
 * Draw a window of the take: waveform, expected strokes (solid = strum, dashed = ghost) with the
 * on-time window, detected attacks coloured by outcome, optional camera motion trace, a highlight
 * around the selected event and a playhead. All x positions are take-timeline seconds.
 */
export function drawTimeline(canvas: HTMLCanvasElement, d: TimelineData, view: { t0: number; t1: number; selected: number | null; playhead: number | null }): void {
  const dpr = window.devicePixelRatio || 1;
  const W = canvas.clientWidth;
  const H = canvas.clientHeight;
  if (canvas.width !== Math.round(W * dpr) || canvas.height !== Math.round(H * dpr)) {
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
  }
  const c = canvas.getContext('2d')!;
  c.setTransform(dpr, 0, 0, dpr, 0, 0);
  c.clearRect(0, 0, W, H);
  const { t0, t1 } = view;
  const x = (t: number) => ((t - t0) / (t1 - t0)) * W;
  const ink = css('--ink');
  const muted = css('--muted');
  const line = css('--line');

  const top = 34; // label band
  const waveTop = top + 6;
  const waveH = H - top - 46;
  const mid = waveTop + waveH / 2;
  const attackY = H - 26;

  // Waveform (peak per pixel).
  c.fillStyle = css('--wave');
  const sr = d.sampleRate;
  for (let px = 0; px < W; px++) {
    const ta = t0 + (px / W) * (t1 - t0);
    const tb = t0 + ((px + 1) / W) * (t1 - t0);
    const a = Math.max(0, Math.floor((ta - d.sampleStart) * sr));
    const b = Math.min(d.samples.length, Math.floor((tb - d.sampleStart) * sr));
    let p = 0;
    for (let i = a; i < b; i++) p = Math.max(p, Math.abs(d.samples[i]));
    const h = Math.min(1, Math.sqrt(p) * 1.2) * (waveH / 2);
    if (h > 0.5) c.fillRect(px, mid - h, 1, 2 * h);
  }

  // Motion trace (vertical position of movement in the zone, 0 = top).
  if (d.motion?.length) {
    c.strokeStyle = css('--motion');
    c.lineWidth = 1.5;
    c.beginPath();
    let pen = false;
    for (const m of d.motion) {
      if (m.t < t0 - 0.1 || m.t > t1 + 0.1) continue;
      if (m.cy === null) {
        pen = false;
        continue;
      }
      const yy = waveTop + m.cy * waveH;
      if (pen) c.lineTo(x(m.t), yy);
      else c.moveTo(x(m.t), yy);
      pen = true;
    }
    c.stroke();
  }

  // Expected strokes.
  const byIndex = new Map(d.grade.slots.map((r) => [r.slot.index, r]));
  for (const s of d.slots) {
    const e = s.time + d.latency;
    if (e < t0 - s.dur || e > t1 + s.dur) continue;
    const r = byIndex.get(s.index);
    const X = x(e);
    if (s.stroke === 'strum' && r) {
      c.fillStyle = css('--tolerance');
      c.fillRect(x(e - r.tolerance), waveTop, x(e + r.tolerance) - x(e - r.tolerance), waveH);
    }
    c.strokeStyle = s.stroke === 'strum' ? ink : muted;
    c.lineWidth = s.stroke === 'strum' ? 1.5 : 1;
    c.setLineDash(s.stroke === 'strum' ? [] : [4, 4]);
    c.beginPath();
    c.moveTo(X, top);
    c.lineTo(X, attackY - 8);
    c.stroke();
    c.setLineDash([]);
    c.fillStyle = s.stroke === 'strum' ? ink : muted;
    c.font = `${s.stroke === 'strum' ? 600 : 400} 13px system-ui, sans-serif`;
    c.textAlign = 'center';
    c.fillText(`${s.label}${s.direction === 'down' ? '↓' : '↑'}`, X, 14);
    c.font = '10px system-ui, sans-serif';
    c.fillText(s.stroke === 'strum' ? 'strum' : 'ghost', X, 27);
    if (r && r.outcome === 'uncertain') {
      c.fillStyle = css('--muted');
      c.font = '700 12px system-ui, sans-serif';
      c.fillText('? too faint', X, attackY + 4);
    }
    if (r && r.outcome === 'missed') {
      c.fillStyle = css('--miss');
      c.font = '700 12px system-ui, sans-serif';
      const nm = r.nearest?.offsetMs;
      c.fillText(nm !== undefined ? `missed (${nm > 0 ? '+' : '−'}${Math.abs(Math.round(nm))})` : 'missed', X, attackY + 4);
    }
  }

  // Detected attacks.
  const outcomeOf = new Map<number, string>();
  for (const r of d.grade.slots) if (r.attack && r.slot.stroke === 'strum') outcomeOf.set(r.attack.time, r.outcome);
  for (const e of d.grade.extras) outcomeOf.set(e.attack.time, e.kind);
  const allAttacks = [...new Set([...d.grade.slots.filter((r) => r.attack).map((r) => r.attack!), ...d.grade.extras.map((e) => e.attack)])];
  for (const a of allAttacks) {
    if (a.time < t0 || a.time > t1) continue;
    const kind = outcomeOf.get(a.time) ?? 'on-time';
    c.strokeStyle = c.fillStyle = css(OUTCOME_COLORS[kind] ?? '--ink');
    c.lineWidth = 2.5;
    c.beginPath();
    c.moveTo(x(a.time), waveTop + 4);
    c.lineTo(x(a.time), attackY);
    c.stroke();
    c.beginPath();
    c.arc(x(a.time), attackY + 6, 5, 0, Math.PI * 2);
    c.fill();
  }

  // Selected event.
  if (view.selected !== null) {
    const r = byIndex.get(view.selected);
    if (r) {
      const a = r.attack?.time ?? r.expected;
      const lo = Math.min(a, r.expected) - 0.04;
      const hi = Math.max(a, r.expected) + 0.04;
      c.strokeStyle = css('--accent');
      c.lineWidth = 2;
      c.strokeRect(x(lo), top - 4, x(hi) - x(lo), attackY - top + 22);
    }
  }

  // Playhead.
  if (view.playhead !== null && view.playhead >= t0 && view.playhead <= t1) {
    c.strokeStyle = css('--accent');
    c.lineWidth = 2;
    c.beginPath();
    c.moveTo(x(view.playhead), 0);
    c.lineTo(x(view.playhead), H);
    c.stroke();
  }

  c.strokeStyle = line;
  c.lineWidth = 1;
  c.strokeRect(0.5, 0.5, W - 1, H - 1);
}
