import { createTestApp } from 'tui';
import { expect, it, vi } from 'vitest';
import type { Result, Results } from './execution.ts';
import { report } from './report.ts';
import { resolveItems } from './selection.ts';
import { locale, switchLocale, t } from './ui/locale.ts';
import { selectView } from './ui/prompts.ts';

it.each(['pl', 'en'])(
  'keeps recovery visible before the 64-operation transcript (%s)',
  (language) => {
    const change = language !== locale;
    if (change) switchLocale();
    try {
      const results: Results = new Map();
      const planned = resolveItems(
        {
          categories: [],
          global: [],
          agents: ['claude'],
          projectItems: ['context7'],
          globalItems: ['firecrawl'],
        },
        '/repo',
        { HOME: '/unused' },
      );
      for (const entry of planned) {
        const project = entry.target.scope === 'project';
        const n = project ? 34 : entry.item.id === 'firecrawl' ? 29 : 1;
        for (let i = 0; i < n; i++) {
          const isLast = !project && i === n - 1;
          const isBlocked = isLast && n === 1;
          const isFailed = isLast && n > 1;
          const isAvailable = project && i < 2;
          let status: Result['status'] = 'installed';
          let reason: string | undefined;
          if (isBlocked) [status, reason] = ['blocked', 'firecrawl'];
          if (isFailed) [status, reason] = ['failed', 'FIRECRAWL_API_KEY'];
          if (isAvailable) status = 'available';
          results.set(
            { ...entry },
            {
              status,
              reason,
              details: ['diagnostic'],
            },
          );
        }
      }
      expect(results.size).toBe(64);
      const backups = Array.from({ length: 9 }, (_, i) => `/long/path/${i}`);
      const describe = (expanded = false) =>
        report(
          results,
          (e) => e.item.id,
          backups,
          {
            skips: [],
            actions: [],
            issues: [],
            compatibility: ['codex: plugin'],
            cleanupIssues: backups.map((path) => `EACCES ${path}`),
          },
          expanded,
        );
      const compact = describe();
      for (const text of ['(34)', '(30)', '· 9', 'web-search-rule', t('ponów', 'retry')])
        expect(compact).toContain(text);
      for (const text of [...backups, 'diagnostic', 'codex: plugin']) {
        expect(compact).not.toContain(text);
        expect(describe(true)).toContain(text);
      }
      const done = vi.fn();
      const app = createTestApp({
        ...selectView(
          {
            message: t('Błędy', 'Errors'),
            options: ['retry', 'details', 'finish'].map((value) => ({ value, label: value })),
            initialValue: 'finish',
          },
          describe,
          done,
        ),
        columns: 98,
        rows: 26,
      });
      for (const [w, h] of [
        [98, 26],
        [40, 15],
        [98, 26],
      ] as const) {
        app.resize(w, h);
        expect(app.screen().join('\n')).toContain('FIRECRAWL_API_KEY');
        expect(app.screen().join('\n')).toContain('retry');
      }
      app.press('up');
      app.press('up');
      app.press('enter');
      expect(done).toHaveBeenCalledWith('retry');
      for (const result of results.values()) {
        result.status = 'installed';
        result.reason = undefined;
      }
      expect(describe()).not.toContain('FIRECRAWL_API_KEY');
    } finally {
      if (change) switchLocale();
    }
  },
);
