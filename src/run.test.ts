import * as p from '@clack/prompts';
import { describe, expect, it, vi } from 'vitest';
import { run } from './run.ts';
import { resolveItems, scopeChoices } from './selection.ts';

vi.mock('@clack/prompts', () => ({
  intro: vi.fn(),
  outro: vi.fn(),
  note: vi.fn(),
  cancel: vi.fn(),
  isCancel: vi.fn(() => false),
  multiselect: vi.fn(),
  confirm: vi.fn(),
}));

const env = { CLAUDE_CONFIG_DIR: '/cfg' };

describe('run', () => {
  it('plans every category for the project without prompting when not interactive', async () => {
    const planned = await run({ interactive: false, dryRun: true, projectDir: '/proj', env });

    expect(p.multiselect).not.toHaveBeenCalled();
    expect(new Set(planned.map(({ item }) => item.category)).size).toBe(7);
    expect(
      planned.filter(({ target }) => target.scope === 'global').map(({ item }) => item.id),
    ).toEqual(['codebase-memory-mcp', 'statusline']);
  });
});

describe('resolveItems', () => {
  it('sends the chosen categories global and keeps the rest in the project', () => {
    const planned = resolveItems(
      { categories: ['security-hooks', 'context-saving'], global: ['security-hooks'] },
      '/proj',
      env,
    );

    expect(planned.map(({ item, target }) => [item.id, target.dir])).toEqual([
      ['context-rules', '/proj/.claude'],
      ['fast-jev-compaction', '/proj/.claude'],
      ['security-hooks', '/cfg'],
      ['1password-rule', '/cfg'],
    ]);
  });

  it('keeps a global-only item global and flags it', () => {
    const [cbm] = resolveItems({ categories: ['code-graph'], global: [] }, '/proj', env);

    expect(cbm).toMatchObject({ item: { id: 'codebase-memory-mcp' }, forced: true });
    expect(cbm?.target.scope).toBe('global');
  });
});

describe('scopeChoices', () => {
  it('offers only categories with an item that supports both scopes', () => {
    expect(scopeChoices(['code-graph', 'conveniences'])).toEqual(['code-graph', 'conveniences']);
  });
});
