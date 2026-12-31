import { createTestApp } from 'tui';
import { afterAll, assert, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Result, Results } from './execution.ts';
import { report } from './report.ts';
import { type PlannedItem, resolveItems } from './selection.ts';
import { locale, switchLocale, t } from './ui/locale.ts';
import { selectView } from './ui/prompts.ts';

const backups = Array.from({ length: 9 }, (_, i) => `/long/path/${i}`);

/** 34 project entries, and 30 global ones that end in a failed server and the rule it blocks. */
function mixedResults(): Results {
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
  const inProject = planned.find(({ target }) => target.scope === 'project');
  const server = planned.find(({ item }) => item.id === 'firecrawl');
  const rule = planned.find(({ item }) => item.id === 'web-search-rule');
  assert(inProject && server && rule);

  const results: Results = new Map();
  const add = (entry: PlannedItem, count: number, status: Result['status'], reason?: string) => {
    for (let i = 0; i < count; i++)
      results.set({ ...entry }, { status, reason, details: ['diagnostic'] });
  };
  add(inProject, 2, 'available');
  add(inProject, 32, 'installed');
  add(server, 28, 'installed');
  add(server, 1, 'failed', 'FIRECRAWL_API_KEY');
  add(rule, 1, 'blocked', 'firecrawl');
  return results;
}

const describeResults = (results: Results, expanded = false) =>
  report(
    {
      results,
      title: (e) => e.item.id,
      backups,
      notes: {
        skips: [],
        actions: [],
        issues: [],
        compatibility: ['codex: plugin'],
        cleanupIssues: backups.map((path) => `EACCES ${path}`),
      },
    },
    expanded,
  );

describe.each(['pl', 'en'])('report of 64 operations (%s)', (language) => {
  const original = locale;
  beforeAll(() => {
    if (locale !== language) switchLocale();
  });
  afterAll(() => {
    if (locale !== original) switchLocale();
  });

  it('keeps recovery in the compact text and leaves the transcript out', () => {
    const compact = describeResults(mixedResults());

    for (const text of ['(34)', '(30)', '· 9', 'web-search-rule', t('ponów', 'retry')])
      expect(compact).toContain(text);
    for (const text of [...backups, 'diagnostic', 'codex: plugin'])
      expect(compact).not.toContain(text);
  });

  it('lists backups, diagnostics and compatibility when expanded', () => {
    const expanded = describeResults(mixedResults(), true);

    for (const text of [...backups, 'diagnostic', 'codex: plugin'])
      expect(expanded).toContain(text);
  });

  it('drops the failure once every operation is installed', () => {
    const results = mixedResults();
    for (const result of results.values()) {
      result.status = 'installed';
      result.reason = undefined;
    }

    expect(describeResults(results)).not.toContain('FIRECRAWL_API_KEY');
  });

  const reportScreen = (done = vi.fn()) => {
    const results = mixedResults();
    return createTestApp({
      ...selectView(
        {
          message: t('Błędy', 'Errors'),
          options: ['retry', 'details', 'finish'].map((value) => ({ value, label: value })),
          initialValue: 'finish',
        },
        () => describeResults(results),
        done,
      ),
      columns: 98,
      rows: 26,
    });
  };

  it('keeps the failure and the retry button on screen after resizing', () => {
    const app = reportScreen();

    for (const [columns, rows] of [
      [98, 26],
      [40, 15],
      [98, 26],
    ] as const) {
      app.resize(columns, rows);
      expect(app.screen().join('\n')).toContain('FIRECRAWL_API_KEY');
      expect(app.screen().join('\n')).toContain('retry');
    }
  });

  it('retries from the keyboard', () => {
    const done = vi.fn();
    const app = reportScreen(done);

    app.press('up');
    app.press('up');
    app.press('enter');

    expect(done).toHaveBeenCalledWith('retry');
  });
});
