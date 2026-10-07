import { STRING_NAMES, type ChordShape, type Finger } from '../core/chords';

export const FINGER_NAMES: Record<number, string> = { 1: 'Index', 2: 'Middle', 3: 'Ring', 4: 'Pinky', 5: 'Thumb' };
const fingerMark = (f: number) => (f === 5 ? 'T' : String(f));

/**
 * Standard chord chart: strings run vertically (low E on the left), frets horizontally, nut at top.
 * ○ above a string = play it open, ✕ = don't play it. Dots show where fingers go, numbered and
 * coloured per finger (see --f1…--f4). A barre is one bar across the strings it presses.
 */
export function chordDiagramSvg(ch: ChordShape, opts: { size?: 'lg' | 'sm'; showNames?: boolean } = {}): string {
  const showNames = opts.showNames ?? opts.size !== 'sm';
  const frets = Math.max(4, ...ch.frets.map((f) => (typeof f === 'number' ? f : 0)));
  const gap = 20; // string spacing
  const fh = 26; // fret height
  const x0 = 18;
  const y0 = 30; // nut
  const w = x0 * 2 + gap * 5;
  const h = y0 + fh * frets + (showNames ? 26 : 10);
  const sx = (s: number) => x0 + s * gap;
  const fy = (f: number) => y0 + (f - 0.5) * fh;
  const parts: string[] = [];

  // Frets and nut
  for (let f = 0; f <= frets; f++) {
    parts.push(`<line x1="${sx(0)}" x2="${sx(5)}" y1="${y0 + f * fh}" y2="${y0 + f * fh}" stroke="currentColor" stroke-opacity="${f === 0 ? 1 : 0.45}" stroke-width="${f === 0 ? 5 : 1.5}" stroke-linecap="round"/>`);
  }
  // Strings (low strings slightly thicker)
  for (let s = 0; s < 6; s++) {
    parts.push(`<line x1="${sx(s)}" x2="${sx(s)}" y1="${y0}" y2="${y0 + frets * fh}" stroke="currentColor" stroke-opacity="0.7" stroke-width="${2.2 - s * 0.25}"/>`);
  }
  // Open / muted markers
  ch.frets.forEach((f, s) => {
    if (f === 0) parts.push(`<circle cx="${sx(s)}" cy="${y0 - 14}" r="6" fill="none" stroke="currentColor" stroke-width="2"/>`);
    else if (f === 'x')
      parts.push(
        `<path d="M${sx(s) - 5} ${y0 - 19}l10 10M${sx(s) + 5} ${y0 - 19}l-10 10" stroke="var(--miss)" stroke-width="2.4" stroke-linecap="round"/>`,
      );
  });
  // Barre
  const b = ch.barre;
  if (b) {
    parts.push(
      `<rect x="${sx(b.from) - 9}" y="${fy(b.fret) - 9}" width="${sx(b.to) - sx(b.from) + 18}" height="18" rx="9" fill="var(--f${b.finger})"/>`,
      `<text x="${(sx(b.from) + sx(b.to)) / 2}" y="${fy(b.fret) + 4.5}" class="fnum">${b.finger}</text>`,
    );
  }
  // Finger dots (skipped where the barre already covers the same finger and fret)
  ch.frets.forEach((f, s) => {
    if (typeof f !== 'number' || f === 0) return;
    const finger = ch.fingers[s] as Finger;
    if (b && finger === b.finger && f === b.fret && s >= b.from && s <= b.to) return;
    parts.push(`<circle cx="${sx(s)}" cy="${fy(f)}" r="9" fill="var(--f${finger})"/>`, `<text x="${sx(s)}" y="${fy(f) + 4.5}" class="fnum">${fingerMark(finger)}</text>`);
  });
  if (showNames) {
    STRING_NAMES.forEach((n, s) => parts.push(`<text x="${sx(s)}" y="${h - 6}" class="sname">${n}</text>`));
  }
  const label = `${ch.name} chord diagram: ${ch.frets
    .map((f, s) => `${STRING_NAMES[s]} ${f === 'x' ? 'not played' : f === 0 ? 'open' : `fret ${f}, ${FINGER_NAMES[ch.fingers[s]].toLowerCase()}${ch.fingers[s] === 5 ? '' : ' finger'}`}`)
    .join('; ')}`;
  return `<svg class="chord-svg ${opts.size ?? 'lg'}" viewBox="0 0 ${w} ${h}" role="img" aria-label="${label}">${parts.join('')}</svg>`;
}

export function fingerLegendHtml(): string {
  return `<div class="finger-legend">
    ${[1, 2, 3, 4].map((f) => `<span><i style="background:var(--f${f})">${f}</i>${FINGER_NAMES[f]}</span>`).join('')}
    <span><i style="background:var(--f5)">T</i>Thumb (over the neck)</span>
    <span><b class="lg-open">○</b>Play open</span>
    <span><b class="lg-mute">✕</b>Don't play</span>
  </div>`;
}
