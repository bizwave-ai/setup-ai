import { type Frame, paint, text, truncate, widthOf, wrap } from 'tui';
import { type Action, actions, BODY_TOP, fits, header } from './layout.ts';

export { header } from './layout.ts';
export { show } from './session.ts';

export interface Line {
  title: string;
  badge: string;
  detail: string;
  extra?: string[];
  mark?: string;
}
interface Page {
  heading: string;
  trail: string;
  lines: Line[];
  index: number;
  notice: string;
  help: [string, string];
  buttons: Action[];
}
export function geometry(f: Frame, index: number, total: number) {
  const { columns, rows } = f.rect;
  const wide = columns >= 80;
  const width = wide ? Math.min(56, Math.floor(columns * 0.49)) : columns - 4;
  const count = Math.max(1, wide ? rows - 11 : Math.floor((rows - 11) / 2));
  const start = Math.min(Math.max(0, total - count), Math.max(0, index - Math.floor(count / 2)));
  return { width, count, start, wide };
}
export function draw(f: Frame, page: Page) {
  const { columns: w, rows: h } = f.rect;
  const { index, lines } = page;
  const { width, count, start, wide } = geometry(f, index, lines.length);
  const theme = f.theme;
  const selected = lines[Math.min(index, lines.length - 1)];
  if (!fits(f)) return [];
  header(f, page.trail, truncate(page.heading, w - 14));
  text(
    f,
    w - 10,
    3,
    index < lines.length ? `${String(index + 1)} / ${lines.length}` : '',
    theme.info,
  );
  for (const [i, row] of lines.slice(start, start + count).entries()) {
    const y = BODY_TOP + i;
    const focus = i + start === index;
    const style = focus ? { bold: true, inverse: true } : undefined;
    if (focus) paint(f, { x: 2, y, columns: width, rows: 1 }, style);
    const prefix = (focus ? '› ' : '  ') + (row.mark ? `${row.mark}  ` : '');
    text(f, 2, y, truncate(prefix + row.title, width - widthOf(row.badge) - 2), style);
    text(f, 1 + width - widthOf(row.badge), y, row.badge, style ?? theme.primary);
  }
  const x = wide ? width + 6 : 2;
  const dx = Math.max(1, w - x - 2);
  let y = wide ? BODY_TOP : BODY_TOP + 1 + Math.min(count, lines.length);
  if (wide) for (let i = BODY_TOP; i < h - 6; i++) text(f, width + 3, i, '│', theme.border);
  if (selected) {
    if (wide) {
      text(f, x, y++, truncate(selected.title, dx), theme.primary);
      y++;
    }
    for (const line of wrap(selected.detail, dx)) if (y < h - 6) text(f, x, y++, line);
    if (wide) y++;
    for (const extra of selected.extra ?? [])
      for (const line of wrap(extra, dx)) if (y < h - 6) text(f, x, y++, line, theme.info);
  }
  const notice = wrap(page.notice, w - 4);
  for (const [i, line] of notice.slice(0, 2).entries()) text(f, 2, h - 6 + i, line, theme.warning);
  for (const [i, line] of page.help.entries())
    text(f, 2, h - 4 + i, truncate(line, w - 4), theme.muted);
  return actions(f, page.buttons);
}
