import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { placementChoices, resolveItems } from '../selection.ts';
import { PAYLOAD_DIR } from '../target.ts';
import { copy } from '../ui/copy.ts';
import { CATEGORIES, ITEMS, RULE_IDS } from './catalog.ts';
import type { CategoryId } from './types.ts';

const payload = (path: string) => fileURLToPath(new URL(path, PAYLOAD_DIR));

describe('catalog', () => {
  it('has unique item ids', () => {
    const ids = ITEMS.map((item) => item.id);

    expect(new Set(ids).size).toBe(ids.length);
  });

  it('ships bilingual descriptions for every selectable built-in row', () => {
    const rows = new Set([
      ...RULE_IDS,
      ...ITEMS.filter(
        ({ id, partOf }) => !partOf && id !== 'engineering-rules' && id !== 'context-rules',
      ).map(({ id }) => id),
    ]);
    for (const id of rows) {
      expect(copy[id], id).toHaveLength(4);
      expect(
        copy[id]?.every((line) => line.length > 0),
        id,
      ).toBe(true);
    }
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
      for (const command of item.bundledCommands ?? []) {
        expect(existsSync(payload(command)), `${item.id}: ${command}`).toBe(true);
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
        'ai-docs',
        'ai-sdlc',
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
    expect(RULE_IDS).toHaveLength(19);
  });

  it('ships the worktree command and instruction as one choice', () => {
    expect(ITEMS.find((item) => item.id === 'git-worktrees')).toMatchObject({
      kind: 'files',
      bundledCommands: ['bin/wt', 'bin/wt-clean'],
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
      { id: 'test-writing', kind: 'plugin' },
      {
        id: 'tests',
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
      files: ['rules/comments.md', 'rules/engineering-rules.md'],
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

  it('places the project-only AI docs rule in the project when engineering rules go global', () => {
    const planned = resolveItems(
      { categories: ['engineering-rules'], global: ['engineering-rules'], rules: ['ai-docs'] },
      '/project',
      env,
      'linux',
    );

    expect(planned.map(({ item, target }) => [item.id, target.scope])).toEqual([
      ['ai-docs', 'project'],
    ]);
  });

  it('leaves the project-only AI docs rule out of a global run that names no rules', () => {
    const planned = resolveItems(
      { categories: ['engineering-rules'], global: ['engineering-rules'] },
      '/project',
      env,
      'linux',
    );

    expect(planned.filter(({ target }) => target.scope === 'project')).toEqual([]);
  });

  it.each(['global', 'project'] as const)(
    'installs tests and the matching plugin together in %s scope',
    (scope) => {
      const selection = {
        agents: ['claude', 'codex', 'omp'] as const,
        categories: [],
        global: [],
        globalItems: scope === 'global' ? ['tests', 'test-writing'] : [],
        projectItems: scope === 'project' ? ['tests', 'test-writing'] : [],
      };
      const choices = placementChoices({
        selection,
        projectDir: '/project',
        env,
        platform: 'linux',
      });
      expect(choices.rows(scope).map(({ value }) => value)).toContain('tests');
      expect(choices.rows(scope).map(({ value }) => value)).not.toContain('test-writing');
      const planned = choices.resolve();
      const plugins = planned.filter(({ item }) => item.id === 'test-writing');
      expect(plugins.map(({ target }) => [target.scope, target.agent])).toEqual([
        [scope, 'claude'],
        [scope, 'omp'],
      ]);
      expect(planned.filter(({ item }) => item.id === 'tests')).toHaveLength(
        scope === 'global' ? 3 : 1,
      );
    },
  );

  it('treats test-writing as a legacy alias and reports scope conflicts', () => {
    const selection = { categories: [], global: [], projectItems: ['test-writing'] };
    const plan = resolveItems(selection, '/project', env, 'linux');
    expect(plan.map(({ item }) => item.id)).toEqual(['test-writing', 'tests']);
    expect(() =>
      resolveItems({ ...selection, globalItems: ['tests'] }, '/project', env, 'linux'),
    ).toThrow('item tests is in both globalItems and projectItems');
  });

  it('keeps test-writing selectable by its legacy plugin category without bypassing a rule filter', () => {
    expect(select(['engineering-plugins']).map(({ id }) => id)).toContain('test-writing');
    expect(
      select(['engineering-rules', 'engineering-plugins'], []).map(({ id }) => id),
    ).not.toContain('test-writing');
  });

  it('leaves the AI SDLC rule out without the engineering plugins', () => {
    expect(select(['engineering-rules'], ['ai-sdlc'])).toEqual([]);
  });

  it('installs the AI SDLC rule with the engineering plugins', () => {
    const items = select(['engineering-rules', 'engineering-plugins'], ['ai-sdlc']);

    expect(items.map((item) => item.id)).toContain('ai-sdlc');
  });

  it('offers Collegium only to Claude and keeps it opt-in', () => {
    const selection = { categories: ['engineering-plugins'] as const, global: [] };
    const opts = (agents: readonly ('claude' | 'codex' | 'omp')[]) =>
      placementChoices({
        selection: { ...selection, agents },
        projectDir: '/project',
        env,
        platform: 'linux',
      });
    expect(
      opts(['codex', 'omp'])
        .rows('project')
        .map(({ value }) => value),
    ).not.toContain('collegium');
    const choices = opts(['claude', 'codex', 'omp']);
    expect(choices.rows('project').find(({ value }) => value === 'collegium')).toMatchObject({
      checked: false,
      consumers: ['claude'],
    });
    expect(choices.rows('global').find(({ value }) => value === 'collegium')).toMatchObject({
      checked: false,
      consumers: ['claude'],
    });
    expect(choices.resolve().some(({ item }) => item.id === 'collegium')).toBe(false);
  });

  it('plans project skill targets and output style separately', () => {
    const selection = {
      agents: ['claude', 'codex', 'omp'] as const,
      scope: 'project' as const,
      categories: [],
      global: [],
      projectItems: ['humanizer', 'attention-kind'],
    };
    const planned = resolveItems(selection, '/project', env, 'linux');
    expect(planned.map(({ item, target }) => [item.id, target.dir, target.agent])).toEqual([
      ['humanizer', '/project/.claude', 'claude'],
      ['humanizer', '/project/.agents', 'codex'],
      ['attention-kind', '/project/.claude', 'claude'],
    ]);
  });

  it('reports an unavailable project browser skill without installing global tools', () => {
    const choices = placementChoices({
      selection: {
        scope: 'project',
        categories: [],
        global: [],
        projectItems: ['agent-browser'],
      },
      projectDir: '/project',
      env,
      platform: 'linux',
      readiness: { agentBrowser: false },
    });
    expect(choices.resolve()).toEqual([]);
    expect(choices.skippedDependencies()).toEqual([
      {
        id: 'agent-browser',
        scope: 'project',
        requires: { id: 'agent-browser-runtime', scope: 'global' },
      },
    ]);
  });

  it('offers firecrawl as one choice that brings its web search rule', () => {
    const choices = placementChoices({
      selection: { categories: [], global: [], globalItems: ['firecrawl'] },
      projectDir: '/project',
      env,
      platform: 'linux',
    });

    const offered = [...choices.rows('global'), ...choices.rows('project')].map(
      ({ value }) => value,
    );
    expect(offered).toContain('firecrawl');
    expect(offered).not.toContain('web-search-rule');
    expect(choices.resolve().map(({ item, target }) => [item.id, target.scope])).toEqual([
      ['firecrawl', 'global'],
      ['web-search-rule', 'global'],
    ]);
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

  it('distinguishes unsupported rows from disabled default rules', () => {
    const choose = (rules: string[]) =>
      placementChoices({
        selection: { categories: ['engineering-rules'], global: [], rules },
        projectDir: '/project',
        env,
        platform: 'win32',
      });
    expect(choose([]).skippedPlatform()).toEqual([]);
    expect(
      choose(['git-worktrees'])
        .skippedPlatform()
        .map((item) => item.id),
    ).toEqual(['git-worktrees']);
    expect(
      choose(['git-worktrees'])
        .rows('project')
        .map(({ value }) => value),
    ).not.toContain('git-worktrees');
  });
});

it('respects explicit global exclusions when resolving a project browser skill', () => {
  const selection = {
    scope: 'global-and-project',
    agents: ['claude'],
    global: [],
    categories: [],
    projectItems: ['agent-browser'],
  } as const;
  const resolve = (globalItems?: string[]) =>
    placementChoices({
      selection: { ...selection, globalItems },
      projectDir: '/project',
      env: { HOME: '/tmp/home' },
      platform: 'linux',
      readiness: { agentBrowser: false },
    })
      .resolve()
      .map(({ item }) => item.id);
  expect(resolve([])).toEqual([]);
  expect(resolve(['context7'])).toEqual(['context7']);
  expect(resolve()).toEqual(['agent-browser-runtime', 'agent-browser']);
});
