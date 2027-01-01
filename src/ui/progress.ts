import { type Frame, text, truncate, widthOf } from 'tui';
import { isComplete, type Results } from '../execution.ts';
import type { PlannedItem } from '../selection.ts';
import { header } from './layout.ts';
import { t } from './locale.ts';

export interface InstallProgress {
  planned: readonly PlannedItem[];
  results: Results;
  current: PlannedItem;
  title: (entry: PlannedItem) => string;
}

export function drawProgress(
  f: Frame,
  stage: string,
  { planned, results, current, title }: InstallProgress,
) {
  const { theme } = f;
  const w = Math.min(92, f.rect.columns - 4);
  const h = f.rect.rows;
  const done = results.size;
  const errors = [...results.values()].filter((r) => !isComplete(r)).length;
  const percent = Math.floor((100 * done) / planned.length);
  const meter = `${done}/${planned.length}   ${percent}%`;
  const length = w - widthOf(meter) - 2;
  const fill = Math.floor((length * done) / planned.length);
  header(f, stage, t('Postęp instalacji', 'Installation progress'));
  text(f, 2, 4, '━'.repeat(fill), theme.success);
  text(f, 2 + fill, 4, '─'.repeat(length - fill), theme.muted);
  text(f, 2 + length + 2, 4, meter, theme.primary);
  const counts = t(
    `✓ Gotowe ${done - errors}   ! Problemy ${errors}`,
    `✓ Done ${done - errors}   ! Issues ${errors}`,
  );
  text(f, 2, 5, counts, errors ? theme.warning : theme.muted);

  const n = Math.min(5, Math.floor((h - 12) / 2));
  const recent = [...results].slice(-n);
  const next = planned.filter((e) => e !== current && !results.has(e)).slice(0, n);
  let y = 7;
  for (const [entry, result] of recent) {
    const ok = isComplete(result);
    text(f, 2, y, ok ? '✓' : '!', ok ? theme.success : theme.destructive);
    text(f, 5, y++, truncate(title(entry), w - 3), ok ? theme.muted : theme.warning);
  }
  if (!results.has(current)) {
    const pulse = '⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏';
    const icon = pulse[Math.floor(f.time / 100) % pulse.length];
    text(f, 2, y + 1, truncate(`${icon}  ${title(current)}`, w), theme.primary);
    f.animate();
    y += 3;
  }
  for (const entry of next) text(f, 2, y++, truncate(`○  ${title(entry)}`, w), theme.muted);
  text(
    f,
    2,
    h - 2,
    t('F1  Dziennik   Ctrl+C  Przerwij', 'F1  Activity log   Ctrl+C  Stop'),
    theme.info,
  );
}
