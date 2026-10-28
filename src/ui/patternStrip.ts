import { COUNT_LABELS, type Stroke, type StrokeMark } from '../core/patterns';

// One arrow outline, drawn pointing down; up arrows are rotated in CSS.
// Strums fill it, ghosts trace it with a dashed stroke.
const ARROW_PATH = 'M22 6h16v34h15L30 74 7 40h15z';
const arrowSvg = (ghost: boolean) =>
  `<svg class="arrow" viewBox="0 0 60 80" aria-hidden="true"><path d="${ARROW_PATH}" ${
    ghost ? 'fill="none" stroke="currentColor" stroke-width="4" stroke-dasharray="7 6" stroke-linecap="round"' : 'fill="currentColor" stroke="currentColor" stroke-width="3"'
  } stroke-linejoin="round"/></svg>`;

/**
 * The 8-position pattern strip (1 & 2 & 3 & 4 &). Down strokes and up strokes use the two
 * palette colours (see --down/--up); ghost strokes are dashed outlines labelled "Ghost".
 * Editable strips toggle a position between strum and ghost on click.
 */
export function patternStripHtml(
  strokes: Stroke[],
  opts: { editable?: boolean; id?: string; size?: 'lg' | 'md' | 'sm'; labels?: readonly string[]; marks?: readonly StrokeMark[] } = {},
): string {
  const labels = opts.labels ?? COUNT_LABELS;
  const cells = strokes
    .map((s, i) => {
      const dir = i % 2 === 0 ? 'down' : 'up';
      const tag = opts.editable ? 'button' : 'div';
      const word = labels[i] === '&' ? 'and' : labels[i];
      const mark = s === 'strum' ? (opts.marks?.[i] ?? null) : null;
      const what = s === 'ghost' ? 'ghost, don’t hit the strings' : mark === 'slap' ? 'slap: chop the strings with your strumming hand' : mark === 'accent' ? 'accented strum, hit it harder' : 'strum';
      const aria = `${word}: ${dir}stroke, ${what}`;
      const onBeat = /^\d/.test(labels[i]);
      return `<${tag} class="cell ${s} ${dir} ${onBeat ? 'num' : 'and'}${mark ? ` ${mark}` : ''}" data-pos="${i}" ${
        opts.editable ? `type="button" aria-pressed="${s === 'strum'}" title="Click to switch between strum and ghost"` : ''
      } aria-label="${aria}">
        <span class="count">${labels[i]}</span>
        ${mark === 'slap' ? SLAP_SVG : arrowSvg(s === 'ghost')}
        <span class="kind">${s === 'ghost' ? 'Ghost' : mark === 'slap' ? 'Slap' : mark === 'accent' ? 'Accent' : ''}</span>
      </${tag}>`;
    })
    .join('');
  const cols = strokes.length === 8 ? '' : ` style="grid-template-columns: repeat(${strokes.length}, minmax(0, 1fr))"`;
  return `<div class="strip ${opts.size ?? 'lg'} ${opts.editable ? 'editable' : ''}" ${opts.id ? `id="${opts.id}"` : ''}${cols}>${cells}</div>`;
}

/** A slap is drawn as a bold X where the downstroke arrow would be. */
const SLAP_SVG = `<svg class="arrow slap-x" viewBox="0 0 60 80" aria-hidden="true"><path d="M14 20 46 60M46 20 14 60" stroke="currentColor" stroke-width="9" stroke-linecap="round"/></svg>`;

export function legendHtml(opts: { marks?: boolean } = {}): string {
  return `<div class="legend">
    <span>${arrowSvg(false).replace('class="arrow"', 'class="arrow sw down"')} Downstroke</span>
    <span>${arrowSvg(false).replace('class="arrow"', 'class="arrow sw up"')} Upstroke</span>
    <span>${arrowSvg(true).replace('class="arrow"', 'class="arrow sw ghost"')} Ghost <span class="muted">· move without hitting strings</span></span>
    ${opts.marks ? `<span><b class="acc-badge">&gt;</b> Accent <span class="muted">· hit harder</span></span><span>${SLAP_SVG.replace('class="arrow slap-x"', 'class="arrow sw slap-x"')} Slap <span class="muted">· chop the strings</span></span>` : ''}
  </div>`;
}

/** Move the "now" highlight to a position (or clear it with -1). Cheap enough to call every frame. */
export function setStripPosition(strip: HTMLElement | null, pos: number): void {
  if (!strip) return;
  if (strip.dataset.now === String(pos)) return;
  strip.dataset.now = String(pos);
  strip.querySelectorAll('.cell').forEach((c, i) => c.classList.toggle('now', i === pos));
}

/**
 * A whole pattern: one strip per bar (two for a 2-bar pattern, labelled), ids `${idPrefix}-0`, `-1`.
 * Editable cells carry their index in the whole pattern as `data-index`.
 */
export function patternStripsHtml(strokes: Stroke[], opts: { idPrefix: string; editable?: boolean; size?: 'lg' | 'md'; marks?: readonly StrokeMark[] }): string {
  const bars = Math.max(1, Math.round(strokes.length / 8));
  return Array.from({ length: bars }, (_, b) => {
    const html = patternStripHtml(strokes.slice(b * 8, b * 8 + 8), {
      id: `${opts.idPrefix}-${b}`, editable: opts.editable, size: bars > 1 && opts.size !== 'md' ? 'md' : opts.size, marks: opts.marks?.slice(b * 8, b * 8 + 8),
    });
    return `${bars > 1 ? `<div class="strip-bar-label">Bar ${b + 1}</div>` : ''}${html.replace(/data-pos="(\d)"/g, (_, p) => `data-pos="${p}" data-index="${b * 8 + Number(p)}"`)}`;
  }).join('');
}

/** A compact one-line preview of a pattern of any length (presets list). */
export function miniPatternHtml(strokes: Stroke[], marks?: readonly StrokeMark[]): string {
  const labels = strokes.map((_, i) => COUNT_LABELS[i % 8]);
  return patternStripHtml(strokes, { size: 'md', labels, marks }).replace('class="strip md', `class="strip md mini${strokes.length > 8 ? ' two-bar' : ''}`);
}

/** Highlight `pos` on the strip for take/preview bar `bar` (a 2-bar pattern alternates strips); -1 clears. */
export function setPatternPosition(container: Element | null, bar: number, pos: number): void {
  if (!container) return;
  const strips = container.querySelectorAll<HTMLElement>('.strip');
  const which = bar < 0 ? -1 : bar % strips.length;
  strips.forEach((s, i) => setStripPosition(s, i === which ? pos : -1));
}
