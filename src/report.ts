import { complete, type Results } from './execution.ts';
import type { PlannedItem } from './selection.ts';
import { t } from './ui/locale.ts';

export function report(
  results: Results,
  title: (entry: PlannedItem) => string,
  backups: readonly string[],
  skips: readonly string[],
  expanded = false,
) {
  const lines: string[] = [];
  const labels = {
    installed: t('Wykonano', 'Installed'),
    available: t('Już dostępne', 'Already available'),
    failed: t('Błąd', 'Failed'),
    blocked: t('Zablokowano', 'Blocked'),
    interrupted: t('Przerwano', 'Interrupted'),
  };
  for (const scope of ['project', 'global'] as const) {
    const entries = [...results].filter(([entry]) => entry.target.scope === scope);
    if (!entries.length) continue;
    const counts = Object.entries(labels)
      .map(([status, label]) => {
        const n = entries.filter(([, result]) => result.status === status).length;
        return n ? `${label} · ${n}` : '';
      })
      .filter(Boolean);
    lines.push(
      (scope === 'project' ? t('Projekt', 'Project') : t('Globalnie', 'Global')) +
        '   ' +
        counts.join('   '),
    );
    for (const [entry, result] of entries) {
      if (!expanded && complete(result)) continue;
      lines.push(
        `  ${labels[result.status]} · ${title(entry)}${result.reason ? ` — ${result.reason}` : ''}`,
      );
      if (expanded) lines.push(...result.details.map((s) => `    ${s}`));
    }
  }
  lines.push(...skips);
  if (backups.length)
    lines.push(
      `${t('Zachowane kopie', 'Retained backups')} · ${backups.length}`,
      ...backups.map((path) => `  ${path}`),
    );
  return lines.join('\n');
}
