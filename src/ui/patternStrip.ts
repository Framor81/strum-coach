import { COUNT_LABELS, type Stroke } from '../core/patterns';

/** Large 8-position pattern indicator. Editable strips toggle strum/ghost on click. */
export function patternStripHtml(strokes: Stroke[], opts: { editable?: boolean; id?: string; size?: 'xl' | 'md' } = {}): string {
  const cells = strokes
    .map((s, i) => {
      const dir = i % 2 === 0 ? 'down' : 'up';
      const tag = opts.editable ? 'button' : 'div';
      const aria = `${COUNT_LABELS[i] === '&' ? 'and' : COUNT_LABELS[i]}: ${dir}stroke, ${s === 'strum' ? 'strum' : 'ghost (don’t hit the strings)'}`;
      return `<${tag} class="cell ${s} ${dir}" data-pos="${i}" ${opts.editable ? `type="button" aria-pressed="${s === 'strum'}" title="Click to toggle strum / ghost"` : ''} aria-label="${aria}">
        <span class="count">${COUNT_LABELS[i]}</span>
        <span class="arrow" aria-hidden="true">${dir === 'down' ? '↓' : '↑'}</span>
        <span class="kind">${s === 'strum' ? 'strum' : 'ghost'}</span>
      </${tag}>`;
    })
    .join('');
  return `<div class="strip ${opts.size ?? 'xl'} ${opts.editable ? 'editable' : ''}" ${opts.id ? `id="${opts.id}"` : ''}>${cells}</div>`;
}

/** Move the "now" highlight to a position (or clear it with -1). Cheap enough to call every frame. */
export function setStripPosition(strip: HTMLElement | null, pos: number): void {
  if (!strip) return;
  const prev = strip.dataset.now;
  if (prev === String(pos)) return;
  strip.dataset.now = String(pos);
  strip.querySelectorAll('.cell').forEach((c, i) => c.classList.toggle('now', i === pos));
}
