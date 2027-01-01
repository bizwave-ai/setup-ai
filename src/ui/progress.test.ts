import { createTestApp } from 'tui';
import { expect, it } from 'vitest';
import type { Results } from '../execution.ts';
import { resolveItems } from '../selection.ts';
import { drawProgress } from './progress.ts';

it('keeps progress, active target and log shortcut visible on compact and wide screens', () => {
  const planned = resolveItems(
    {
      categories: [],
      global: [],
      agents: ['claude', 'codex', 'omp'],
      projectItems: ['context7', 'firecrawl'],
    },
    '/repo',
    { HOME: '/unused' },
  );
  const results: Results = new Map();
  for (const entry of planned.slice(0, 3))
    results.set(entry, { status: 'installed', details: ['long path'] });
  const current = planned[3];
  if (!current) throw new Error('Missing Firecrawl');
  const app = createTestApp({
    columns: 40,
    rows: 15,
    view: (f) =>
      drawProgress(f, '7/8', {
        planned,
        results,
        current,
        title: (entry) => `${entry.item.id} ${entry.target.agent}`,
      }),
  });
  for (const [columns, rows] of [
    [40, 15],
    [140, 42],
  ] as const) {
    app.resize(columns, rows);
    const screen = app.screen().join('\n');
    expect(screen).toContain('3/7   42%');
    expect(screen).toContain('firecrawl claude');
    expect(screen).toContain('F1');
    expect(screen).not.toContain('long path');
  }
});
