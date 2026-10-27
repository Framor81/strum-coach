import { COUNT_LABELS, type Stroke } from '../core/patterns';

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
  opts: { editable?: boolean; id?: string; size?: 'lg' | 'md' | 'sm'; labels?: readonly string[] } = {},
): string {
  const labels = opts.labels ?? COUNT_LABELS;
  const cells = strokes
    .map((s, i) => {
      const dir = i % 2 === 0 ? 'down' : 'up';
      const tag = opts.editable ? 'button' : 'div';
      const word = labels[i] === '&' ? 'and' : labels[i];
      const aria = `${word}: ${dir}stroke, ${s === 'strum' ? 'strum' : 'ghost, don’t hit the strings'}`;
      const onBeat = /^\d/.test(labels[i]);
      return `<${tag} class="cell ${s} ${dir} ${onBeat ? 'num' : 'and'}" data-pos="${i}" ${
        opts.editable ? `type="button" aria-pressed="${s === 'strum'}" title="Click to switch between strum and ghost"` : ''
      } aria-label="${aria}">
        <span class="count">${labels[i]}</span>
        ${arrowSvg(s === 'ghost')}
        <span class="kind">${s === 'ghost' ? 'Ghost' : ''}</span>
      </${tag}>`;
    })
    .join('');
  const cols = strokes.length === 8 ? '' : ` style="grid-template-columns: repeat(${strokes.length}, minmax(0, 1fr))"`;
  return `<div class="strip ${opts.size ?? 'lg'} ${opts.editable ? 'editable' : ''}" ${opts.id ? `id="${opts.id}"` : ''}${cols}>${cells}</div>`;
}

export function legendHtml(): string {
  return `<div class="legend">
    <span>${arrowSvg(false).replace('class="arrow"', 'class="arrow sw down"')} Downstroke</span>
    <span>${arrowSvg(false).replace('class="arrow"', 'class="arrow sw up"')} Upstroke</span>
    <span>${arrowSvg(true).replace('class="arrow"', 'class="arrow sw ghost"')} Ghost <span class="muted">· move without hitting strings</span></span>
  </div>`;
}

/** Move the "now" highlight to a position (or clear it with -1). Cheap enough to call every frame. */
export function setStripPosition(strip: HTMLElement | null, pos: number): void {
  if (!strip) return;
  if (strip.dataset.now === String(pos)) return;
  strip.dataset.now = String(pos);
  strip.querySelectorAll('.cell').forEach((c, i) => c.classList.toggle('now', i === pos));
}
