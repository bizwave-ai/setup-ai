import { createTestApp } from 'tui';
import { expect, it, vi } from 'vitest';
import { newEvalRow } from '../evals.ts';
import { evalGrid } from './evals.ts';
import { t } from './locale.ts';

it('navigates Evals by row and column in a compact terminal', () => {
  const at = { row: 0, column: 0, lastAgentRow: 0 };
  const rows = { claude: newEvalRow(), codex: newEvalRow(), omp: newEvalRow() };
  const finish = vi.fn();
  const app = createTestApp({
    ...evalGrid(['claude', 'codex', 'omp'], rows, 'project', at, ['copy', 'continue'], '', finish),
    columns: 40,
    rows: 15,
  });
  const screen = () => app.screen().join('\n');
  expect(screen()).toContain(t('Evals · Projekt', 'Evals · Project'));
  expect(screen()).toContain(t('Przegląd', 'Review'));
  app.press('tab');
  app.press('down');
  app.press('shift+tab');
  expect(finish).not.toHaveBeenCalled();
  app.press('enter');
  expect(finish).toHaveBeenLastCalledWith({ agent: 'codex', field: 'account' });
  app.press('down');
  app.press('down');
  expect(screen()).toContain(t('Kopiuj z oh-my-pi', 'Copy from oh-my-pi'));
  app.press('enter');
  expect(finish).toHaveBeenLastCalledWith('copy');
  app.press('end');
  app.press('enter');
  expect(finish).toHaveBeenLastCalledWith('continue');
});

it('edits limits in place and keeps invalid drafts out of review', () => {
  const at = { row: 0, column: 1, lastAgentRow: 0 };
  const rows = { claude: newEvalRow(), codex: newEvalRow(), omp: newEvalRow() };
  const finish = vi.fn();
  const onEdit = vi.fn();
  const app = createTestApp({
    ...evalGrid(['claude'], rows, 'project', at, ['continue'], '', finish, onEdit),
    columns: 40,
    rows: 15,
  });
  app.type('80');
  app.press('tab');
  expect(rows.claude.fiveHour).toBe('80');
  expect(onEdit).toHaveBeenCalledOnce();
  app.type('101');
  app.click(4, 10);
  expect(finish).not.toHaveBeenCalled();
  expect(at.column).toBe(2);
  app.press('delete');
  app.type('0,7');
  app.press('left');
  expect(rows.claude.weekly).toBe('0,7');
  app.type('3');
  app.press('escape');
  app.press('end');
  app.press('enter');
  expect(finish).toHaveBeenCalledWith('continue');
  expect(rows.claude.fiveHour).toBe('80');
});
