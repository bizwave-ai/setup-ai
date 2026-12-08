import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { itemsNotFor, resolveItems, scopeChoices, unsupportedItems } from '../selection.ts';
import { PAYLOAD_DIR } from '../target.ts';
import { CATEGORIES, ITEMS, RULE_IDS } from './catalog.ts';
import type { CategoryId } from './types.ts';

const payload = (path: string) => fileURLToPath(new URL(path, PAYLOAD_DIR));

describe('catalog', () => {
  it('has unique item ids', () => {
    const ids = ITEMS.map((item) => item.id);

    expect(new Set(ids).size).toBe(ids.length);
  });

  it('gives every category at least one item', () => {
    for (const category of CATEGORIES) {
      expect(
        ITEMS.some((item) => item.category === category.id),
        category.id,
      ).toBe(true);
    }
  });

  it('gives every item at least one scope', () => {
    for (const item of ITEMS) {
      expect(item.scopes.length, item.id).toBeGreaterThan(0);
    }
  });

  it('ships every file, hook script and status line it references', () => {
    for (const item of ITEMS) {
      if (item.kind !== 'files') continue;
      const paths = [
        ...item.files,
        ...(item.hooks ?? []).map((h) => h.script),
        item.statusLine?.script ?? [],
      ].flat();
      for (const path of paths) {
        expect(existsSync(payload(path)), `${item.id}: ${path}`).toBe(true);
        expect(item.files, `${item.id} must copy ${path}`).toContain(path);
      }
      for (const fragment of item.claudeMd ?? []) {
        expect(typeof fragment, `${item.id}: catalog fragments are files`).toBe('string');
        expect(existsSync(payload(String(fragment))), `${item.id}: ${fragment}`).toBe(true);
      }
      if (item.bundledCommand) {
        expect(existsSync(payload(item.bundledCommand)), `${item.id}: ${item.bundledCommand}`).toBe(
          true,
        );
      }
    }
  });

  it('exports each selectable rule once', () => {
    expect(new Set(RULE_IDS).size).toBe(RULE_IDS.length);
    expect(RULE_IDS).toEqual(
      expect.arrayContaining([
        'how-i-work',
        'pnpm',
        'check-docs',
        'language',
        'scope-discipline',
        'commits',
        'comments',
        'readability',
        'tests',
        'evals',
        'git-worktrees',
        'plan-first',
        'plannotator',
        'save-context',
        'after-compaction',
        'fast-jev-compaction',
        'tool-call-hygiene',
      ]),
    );
    expect(RULE_IDS).toHaveLength(17);
  });

  it('ships the worktree command and instruction as one choice', () => {
    expect(ITEMS.find((item) => item.id === 'git-worktrees')).toMatchObject({
      kind: 'files',
      bundledCommand: 'bin/wt',
      claudeMd: ['claude-md/git-worktrees.md'],
      platforms: expect.arrayContaining(['darwin', 'linux']),
    });
  });
});

describe('rule selection', () => {
  const env = { HOME: '/no-home', CLAUDE_CONFIG_DIR: '/cfg' };
  const select = (categories: CategoryId[], rules?: string[]) =>
    resolveItems({ categories, global: [], rules }, '/project', env, 'linux').map(
      ({ item }) => item,
    );

  it('installs both comments artifacts and no other engineering content', () => {
    expect(select(['engineering-rules'], ['comments'])).toMatchObject([
      {
        id: 'engineering-rules',
        files: ['rules/comments.md'],
        claudeMd: ['claude-md/comments.md'],
      },
    ]);
  });

  it('separates test and source-design content', () => {
    expect(select(['engineering-rules'], ['tests'])).toMatchObject([
      {
        id: 'engineering-rules',
        files: ['rules/tests.md'],
        claudeMd: ['claude-md/tests.md'],
      },
    ]);
    expect(select(['engineering-rules'], ['readability'])).toMatchObject([
      {
        id: 'engineering-rules',
        files: ['rules/engineering-rules.md'],
        claudeMd: ['claude-md/readability.md'],
      },
    ]);
  });

  it('distinguishes an omitted rule filter from an empty one', () => {
    const all = select(['engineering-rules']);
    expect(all.map((item) => item.id)).toContain('git-worktrees');
    expect(all.find((item) => item.id === 'engineering-rules')).toMatchObject({
      files: ['rules/comments.md', 'rules/engineering-rules.md', 'rules/tests.md'],
    });
    expect(select(['engineering-rules'], [])).toEqual([]);
  });

  it('intersects enabled categories, ignores duplicate rules and retains catalog order', () => {
    const items = select(
      ['engineering-rules', 'process-flow'],
      ['plan-first', 'comments', 'comments', 'save-context'],
    );
    expect(items.map((item) => item.id)).toEqual(['engineering-rules', 'plan-first']);
    expect(items[0]).toMatchObject({
      files: ['rules/comments.md'],
      claudeMd: ['claude-md/comments.md'],
    });
  });

  it('selects individual context rules without the compaction plugin', () => {
    expect(select(['context-saving'], ['save-context'])).toMatchObject([
      { id: 'context-rules', claudeMd: ['claude-md/save-context.md'] },
    ]);
  });

  it('leaves unrelated categories and personal entries untouched by the rule filter', () => {
    const personal = {
      kind: 'skill',
      id: 'personal-skill',
      category: 'personal',
      label: 'Personal',
      scopes: ['global'],
      source: 'example/repo',
      skill: 'custom',
    } as const;
    const planned = resolveItems(
      { categories: ['security-hooks'], global: [], rules: [], personal: [personal] },
      '/project',
      env,
      'linux',
    );
    expect(planned.some(({ item }) => item.category === 'security-hooks')).toBe(true);
    expect(planned.some(({ item }) => item.id === 'personal-skill')).toBe(true);
  });

  it('preserves legacy category and scope choices after narrowing', () => {
    expect(select(['process-flow'], ['comments', 'plan-first']).map((item) => item.id)).toEqual([
      'plan-first',
    ]);
    expect(scopeChoices({ categories: ['context-saving'], rules: ['save-context'] })).toEqual([]);
    expect(
      scopeChoices({ categories: ['tool-call-hygiene'], rules: ['tool-call-hygiene'] }),
    ).toEqual(['tool-call-hygiene']);
    expect(scopeChoices({ categories: ['engineering-rules'], rules: [] })).toEqual([]);
    const planned = resolveItems(
      {
        categories: ['engineering-rules', 'process-flow'],
        global: ['process-flow'],
        rules: ['comments', 'plan-first'],
      },
      '/project',
      env,
      'linux',
    );
    expect(planned.map(({ item, target }) => [item.id, target.scope])).toEqual([
      ['engineering-rules', 'project'],
      ['plan-first', 'global'],
    ]);
  });

  it('limits agent and platform skips to selected rules', () => {
    expect(itemsNotFor('codex', { categories: ['context-saving'], rules: [] })).toEqual([]);
    expect(
      itemsNotFor('codex', { categories: ['context-saving'], rules: ['save-context'] }).map(
        (item) => item.id,
      ),
    ).toEqual(['context-rules']);
    expect(unsupportedItems({ categories: ['engineering-rules'], rules: [] }, 'win32')).toEqual([]);
    expect(
      unsupportedItems(
        { categories: ['engineering-rules'], rules: ['git-worktrees'] },
        'win32',
      ).map((item) => item.id),
    ).toEqual(['git-worktrees']);
  });
});
