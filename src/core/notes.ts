import { positionName } from './patterns';
import type { GradeResult } from './grade';

export interface Note {
  text: string;
  /** Slot indices this note is based on, so the UI can jump to the evidence. */
  evidence: number[];
}

const pct = (a: number, b: number) => Math.round((100 * a) / b);

/**
 * Concise audio findings. Each note is computed from the graded events and cites them, with no
 * guesses about technique. Thresholds: a pattern is "repeated" if it happens at least twice
 * and in at least 40% of the relevant opportunities.
 */
export function audioNotes(g: GradeResult): Note[] {
  const notes: Note[] = [];
  const strums = g.slots.filter((r) => r.slot.stroke === 'strum');
  if (!strums.length) return notes;

  // Per-position tendencies (same spot in the pattern across repeats), one note per kind.
  const patternLength = Math.max(...g.slots.map((r) => r.slot.patternPos)) + 1;
  for (const kind of ['late', 'early', 'missed'] as const) {
    const parts: string[] = [];
    const evidence: number[] = [];
    for (let pos = 0; pos < patternLength; pos++) {
      const at = strums.filter((r) => r.slot.patternPos === pos);
      const hits = at.filter((r) => r.outcome === kind);
      if (at.length < 2 || hits.length < 2 || hits.length / at.length < 0.4) continue;
      // For misses, say where the closest strums landed if they were played but too far off.
      const near = hits.filter((h) => h.nearest).map((h) => h.nearest!.offsetMs);
      const avg =
        kind !== 'missed'
          ? `, average ${fmt(hits.reduce((a, h) => a + (h.offsetMs ?? 0), 0) / hits.length)}`
          : near.length >= hits.length / 2
            ? `, your closest strums were ${fmt(near.reduce((a, b) => a + b, 0) / near.length)}, too far off to count`
            : '';
      parts.push(`"${positionName(pos)}" (${hits.length} of ${at.length} ${patternLength > 8 ? 'times' : 'bars'}${avg})`);
      evidence.push(...hits.map((h) => h.slot.index));
    }
    if (parts.length) notes.push({ text: `Repeatedly ${kind}: ${parts.join(', ')}.`, evidence: evidence.sort((a, b) => a - b) });
  }

  // Upbeat vs downbeat positions (by expected position, not by detected stroke direction).
  const ups = strums.filter((r) => r.slot.pos % 2 === 1 && r.offsetMs !== undefined);
  const downs = strums.filter((r) => r.slot.pos % 2 === 0 && r.offsetMs !== undefined);
  const mean = (rs: typeof ups) => rs.reduce((a, r) => a + (r.offsetMs ?? 0), 0) / rs.length;
  let splitExplainsDrift = false;
  if (ups.length >= 3 && downs.length >= 3) {
    const mu = mean(ups);
    const md = mean(downs);
    const half = (ups[0].tolerance * 1000) / 2;
    if (Math.abs(mu - md) > half) {
      splitExplainsDrift = true;
      notes.push({
        text: `Strums on the "&" positions averaged ${mu > md ? 'later' : 'earlier'} than on the numbers (${fmt(mu)} vs ${fmt(md)}).`,
        evidence: (mu > md ? ups.filter((r) => (r.offsetMs ?? 0) > half) : ups.filter((r) => (r.offsetMs ?? 0) < -half)).map((r) => r.slot.index),
      });
    }
  }

  // Ghost strokes that sounded.
  const ghostHits = g.extras.filter((e) => e.kind === 'ghost-hit');
  if (ghostHits.length) {
    const byPos = new Map<number, number>();
    for (const e of ghostHits) byPos.set(e.slot.patternPos, (byPos.get(e.slot.patternPos) ?? 0) + 1);
    const top = [...byPos.entries()].sort((a, b) => b[1] - a[1])[0];
    const ghostsTotal = g.slots.filter((r) => r.slot.stroke === 'ghost').length;
    notes.push({
      text: `Audible attacks during ghost strokes: ${ghostHits.length} (out of ${ghostsTotal} ghost positions)${byPos.size > 1 ? `, most often at "${positionName(top[0])}" (${top[1]}×)` : ` at "${positionName(top[0])}"`}.`,
      evidence: ghostHits.map((e) => e.slot.index),
    });
  }
  const doubles = g.extras.filter((e) => e.kind === 'double');
  if (doubles.length >= 2) {
    notes.push({ text: `${doubles.length} extra attacks landed next to a strum that already sounded (double hits or flams).`, evidence: doubles.map((e) => e.slot.index) });
  }

  // Overall drift, only when it isn't explained by an "&"-vs-numbers difference.
  if (g.meanOffsetMs !== null && strums.length >= 4 && !splitExplainsDrift) {
    const tol = strums[0].tolerance * 1000;
    if (Math.abs(g.meanOffsetMs) > tol / 2) {
      const matched = strums.filter((r) => r.offsetMs !== undefined);
      notes.push({
        text: `Overall you were ${g.meanOffsetMs > 0 ? 'behind' : 'ahead of'} the beat by ${Math.abs(Math.round(g.meanOffsetMs))} ms on average${Math.abs(g.meanOffsetMs) < tol ? ' (inside the on-time window, but consistent)' : ''}. If this happens on every take, check the latency setting before changing how you play.`,
        evidence: matched.filter((r) => Math.sign(r.offsetMs!) === Math.sign(g.meanOffsetMs!)).map((r) => r.slot.index),
      });
    }
  }

  // First half vs second half.
  const half = Math.floor(strums.length / 2);
  if (strums.length >= 16) {
    const a = strums.slice(0, half);
    const b = strums.slice(half);
    const ra = pct(a.filter((r) => r.outcome === 'on-time').length, a.length);
    const rb = pct(b.filter((r) => r.outcome === 'on-time').length, b.length);
    if (Math.abs(ra - rb) >= 25) {
      notes.push({
        text: `On-time rate ${rb < ra ? 'dropped' : 'improved'} from ${ra}% in the first half to ${rb}% in the second half.`,
        evidence: (rb < ra ? b : a).filter((r) => r.outcome !== 'on-time').map((r) => r.slot.index),
      });
    }
  }

  if (!notes.length && g.score !== null && g.score >= 90) {
    notes.push({ text: 'No repeated timing problems were found in this take.', evidence: [] });
  }
  return notes;
}

function fmt(ms: number): string {
  return `${ms >= 0 ? '+' : ''}${Math.round(ms)} ms`;
}
