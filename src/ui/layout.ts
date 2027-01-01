import { type Frame, type Key, text, truncate, widthOf, wrap } from 'tui';
import { locale, t } from './locale.ts';

export const BODY_TOP = 5;
const MIN_COLUMNS = 40;
const MIN_ROWS = 15;

export function header(f: Frame, trail: string, title?: string) {
  const { columns } = f.rect;
  text(f, 2, 1, truncate(`setup-ai   /   ${trail}`, columns - 17), f.theme.primary);
  text(f, columns - 13, 1, `F2  ${locale === 'pl' ? 'PL · en' : 'EN · pl'}`, f.theme.muted);
  if (title) text(f, 2, 3, truncate(title, columns - 4), f.theme.heading);
}

export function largeEnough(f: Frame) {
  return f.rect.columns >= MIN_COLUMNS && f.rect.rows >= MIN_ROWS;
}

/** Whether the screen can be drawn; asks for a larger terminal when it cannot. */
export function fits(f: Frame) {
  if (largeEnough(f)) return true;
  const size = `${MIN_COLUMNS} × ${MIN_ROWS}`;
  text(f, 0, 0, t(`Powiększ terminal do ${size}`, `Resize terminal to ${size}`), f.theme.warning);
  return false;
}

export function wrapped(value: string, columns: number) {
  return value.split(/\r?\n/).flatMap((line) => (line ? wrap(line, Math.max(1, columns)) : ['']));
}

export function scrollHelp(f: Frame) {
  const help = t('↑↓ PgUp/PgDn przewiń', '↑↓ PgUp/PgDn scroll');
  text(f, 2, f.rect.rows - 3, truncate(help, f.rect.columns - 4), f.theme.muted);
}

export function scrollKey(key: Key) {
  const mouse = key.mouse?.action;
  if (mouse === 'scroll-up') return 'pageup';
  if (mouse === 'scroll-down') return 'pagedown';
  return key.name;
}

/** One scroll position shared by keyboard and wheel, clamped after a terminal resize. */
export function scrolling(followEnd = false) {
  let index = 0;
  let follow = followEnd;
  let last = 0;
  let visible = 1;
  return {
    keys(key: Key, arrows = false) {
      switch (scrollKey(key)) {
        case 'home':
          index = 0;
          break;
        case 'end':
          index = last;
          break;
        case 'pageup':
          index -= visible;
          break;
        case 'pagedown':
          index += visible;
          break;
        case 'up':
          if (!arrows) return false;
          index--;
          break;
        case 'down':
          if (!arrows) return false;
          index++;
          break;
        default:
          return false;
      }
      index = Math.max(0, Math.min(last, index));
      follow = index === last;
      return true;
    },
    draw(
      f: Frame,
      content: string,
      {
        x = 2,
        y,
        columns = f.rect.columns - 3,
        rows,
      }: {
        x?: number;
        y: number;
        columns?: number;
        rows: number;
      },
    ) {
      if (rows < 1) return;
      const lines = wrapped(content, columns - 2);
      visible = rows;
      last = Math.max(0, lines.length - visible);
      index = follow ? last : Math.min(index, last);
      for (const [i, line] of lines.slice(index, index + visible).entries())
        text(f, x, y + i, line);
      if (index > 0) text(f, x + columns - 1, y, '↑', f.theme.info);
      if (index < last) text(f, x + columns - 1, y + rows - 1, '↓', f.theme.info);
    },
  };
}

export interface Action {
  label: string;
  focused?: boolean;
  primary?: boolean;
  onPress: () => void;
}

export interface ActionHitbox {
  x: number;
  y: number;
  width: number;
  onPress: () => void;
}

export function pressAction(key: Key, buttons: readonly ActionHitbox[]) {
  const { mouse } = key;
  if (mouse?.action !== 'press' || mouse.button !== 'left') return false;
  const hit = buttons.find(
    ({ x, y, width }) => mouse.y === y && mouse.x >= x && mouse.x < x + width,
  );
  if (!hit) return false;
  hit.onPress();
  return true;
}

export function actions(f: Frame, items: readonly Action[]): ActionHitbox[] {
  let left = 2;
  const right = f.rect.columns - 2;
  const y = f.rect.rows - 2;
  return items.map(({ label, focused, primary, onPress }) => {
    const title = `[ ${label} ]`;
    const width = widthOf(title);
    const x = items.length === 1 ? right - width : left;
    left += width + 2;
    text(
      f,
      x,
      y,
      title,
      focused
        ? { bold: true, inverse: true }
        : primary
          ? { ...f.theme.primary, bold: true, inverse: true }
          : items.length === 1
            ? f.theme.primary
            : f.theme.muted,
    );
    return { x, y, width, onPress };
  });
}
