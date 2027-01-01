import { isComplete, type Results } from './execution.ts';
import type { PlannedItem } from './selection.ts';
import { scopeName, t } from './ui/locale.ts';

export interface ReportNotes {
  skips: readonly string[];
  compatibility: readonly string[];
  actions: readonly string[];
  issues: readonly string[];
  cleanupIssues?: readonly string[];
}

export interface ReportContent {
  results: Results;
  title: (entry: PlannedItem) => string;
  backups: readonly string[];
  notes: ReportNotes;
}

export function report({ results, title, backups, notes }: ReportContent, expanded = false) {
  const { skips, compatibility, actions, issues, cleanupIssues = [] } = notes;
  const lines: string[] = [];
  const labels = {
    installed: t('Wykonano', 'Installed'),
    available: t('Już dostępne', 'Already available'),
    failed: t('Błąd', 'Failed'),
    blocked: t('Zablokowano', 'Blocked'),
    interrupted: t('Przerwano', 'Interrupted'),
  };
  const pending = [...results].filter(([, r]) => !isComplete(r));
  if (!expanded) {
    const causes = pending.filter(([, r]) => r.status !== 'blocked');
    for (const [entry, result] of causes.length ? causes : pending)
      lines.push(`${title(entry)} — ${result.reason ?? labels[result.status]}`);
    if (causes.length && causes.length < pending.length)
      lines.push(
        t('Zablokowane zależności', 'Blocked dependents') +
          ' · ' +
          [
            ...new Set(
              pending.filter(([, r]) => r.status === 'blocked').map(([entry]) => title(entry)),
            ),
          ].join(', '),
      );
  }
  lines.push(...issues);
  if (cleanupIssues.length) {
    if (expanded) lines.push(...cleanupIssues);
    else
      lines.push(
        `${t('Nie udało się usunąć kopii', 'Backup cleanup failed')} · ${cleanupIssues.length}`,
      );
  }
  if (pending.length || issues.length || cleanupIssues.length)
    lines.push(
      t('Usuń przyczynę i ponów nieudane operacje.', 'Fix the cause and retry failed operations.'),
    );
  lines.push(...actions);
  for (const scope of ['project', 'global'] as const) {
    const entries = [...results].filter(([entry]) => entry.target.scope === scope);
    if (!entries.length) continue;
    const counts = Object.entries(labels)
      .map(([status, label]) => {
        const n = entries.filter(([, result]) => result.status === status).length;
        return n ? `${label} · ${n}` : '';
      })
      .filter(Boolean);
    lines.push(`${scopeName(scope)} (${entries.length})   ${counts.join('   ')}`);
    if (expanded)
      for (const [entry, result] of entries) {
        lines.push(
          `  ${labels[result.status]} · ${title(entry)}${result.reason ? ` — ${result.reason}` : ''}`,
          ...result.details.map((s) => `    ${s}`),
        );
      }
  }
  for (const [heading, rows] of [
    [t('Pominięto', 'Skipped'), skips],
    [t('Ograniczenia agentów', 'Agent compatibility'), compatibility],
    [t('Zachowane kopie', 'Retained backups'), backups],
  ] as const) {
    if (!rows.length) continue;
    lines.push(`${heading} · ${rows.length}`);
    if (expanded) lines.push(...rows.map((row) => `  ${row}`));
  }
  return lines.join('\n');
}
