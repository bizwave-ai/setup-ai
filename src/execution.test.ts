import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  cleanDiagnostic,
  credentialExclusions,
  execute,
  operationId,
  type Results,
} from './execution.ts';
import { report } from './report.ts';
import { installationBlockers, requirements, sharedProfileBlockers } from './requirements.ts';
import { type PlannedItem, resolveItems } from './selection.ts';

let home: string;
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'setup-ai-execution-'));
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(home, { recursive: true, force: true });
});

function plan(globalItems: string[], agents: ('claude' | 'codex' | 'omp')[] = ['claude']) {
  return resolveItems({ categories: [], global: [], agents, globalItems, projectItems: [] }, home, {
    HOME: home,
  });
}

const attempt = {
  signal: new AbortController().signal,
  start: vi.fn(),
  log: vi.fn(),
  failed: vi.fn(),
};

describe('per-target execution', () => {
  it('blocks only the shared rule and retries its failed provider before writing it', async () => {
    const work = join(home, '.ccs/instances/work');
    await mkdir(work, { recursive: true });
    await mkdir(join(home, '.claude'));
    const settings = join(home, '.claude/settings.json');
    await writeFile(settings, '{}');
    await symlink(settings, join(work, 'settings.json'));
    const items = plan(['firecrawl', 'context7'], ['claude', 'codex', 'omp']);
    expect(new Set(items.map(operationId)).size).toBe(items.length);
    const results: Results = new Map();
    const run = vi.fn(async ({ item, target }: PlannedItem) => {
      if (item.id === 'firecrawl' && target.name === 'work') throw new Error('missing credential');
    });
    await execute([...items].reverse(), results, { ...attempt, run });
    const blocked = [...results]
      .filter(([, r]) => r.status === 'blocked')
      .map(([entry]) => [entry.item.id, entry.target.agent]);
    expect(blocked).toEqual([['web-search-rule', 'claude']]);
    expect(
      report(results, (e) => e.item.id, ['settings.json.bak-setup-ai'], {
        skips: [],
        actions: [],
        issues: [],
        compatibility: [],
      }),
    ).toContain('Retained backups · 1');
    run.mockReset().mockResolvedValue(undefined);
    await execute(items, results, { ...attempt, run });
    expect(run.mock.calls.map(([entry]) => entry.item.id)).toEqual([
      'firecrawl',
      'web-search-rule',
    ]);
  });

  it('keeps WebFetch available if the shared Firecrawl rule cannot be installed', async () => {
    const planned = resolveItems(
      {
        categories: [],
        global: [],
        agents: ['claude', 'codex'],
        projectItems: ['firecrawl', 'claude-no-web-fetch'],
      },
      home,
      { HOME: home },
    );
    const results: Results = new Map();
    await execute(planned, results, {
      ...attempt,
      async run({ item }) {
        if (item.id === 'web-search-rule') throw new Error('read-only document');
      },
    });
    expect(
      [...results].find(([entry]) => entry.item.id === 'claude-no-web-fetch')?.[1].status,
    ).toBe('blocked');
  });

  it('requires Firecrawl in unselected instances sharing CLAUDE.md', async () => {
    const work = join(home, '.ccs/instances/work');
    await mkdir(work, { recursive: true });
    await mkdir(join(home, '.claude'));
    const shared = join(home, '.claude/CLAUDE.md');
    await writeFile(shared, '');
    await symlink(shared, join(work, 'CLAUDE.md'));
    const items = resolveItems(
      {
        categories: [],
        global: [],
        agents: ['claude'],
        globalItems: ['firecrawl'],
        projectItems: [],
        instances: ['default'],
      },
      home,
      { HOME: home },
    );
    const blocked = await sharedProfileBlockers(items, { HOME: home });
    expect([...blocked.values()].join('')).toContain('work');
    await writeFile(
      join(work, '.claude.json'),
      JSON.stringify({
        mcpServers: {
          firecrawl: {
            type: 'http',
            url: 'https://mcp.firecrawl.dev/v2/mcp',
            headers: { Authorization: 'Bearer stored-key' },
          },
        },
      }),
    );
    expect((await sharedProfileBlockers(items, { HOME: home })).size).toBe(0);
  });

  it('retains the native test file as fallback when the plugin fails', async () => {
    const items = plan(['tests']);
    const results: Results = new Map();
    const covered: boolean[] = [];
    await execute(items, results, {
      ...attempt,
      run: async ({ item }, plugins) => {
        if (item.id === 'test-writing') throw new Error('offline');
        if (item.kind === 'files') covered.push(plugins.has('test-writing'));
      },
    });
    expect(covered).toEqual([false]);
    expect([...results.values()].map((r) => r.status)).toContain('failed');
  });

  it('respects interruption before starting dependent operations', async () => {
    const results: Results = new Map();
    const controller = new AbortController();
    const run = vi.fn(async () => controller.abort());
    await execute(plan(['firecrawl']), results, { ...attempt, signal: controller.signal, run });
    expect(run).toHaveBeenCalledTimes(1);
    expect([...results.values()].at(-1)?.status).toBe('interrupted');
  });

  it('checks registrations and warns about fallback without exposing key material', async () => {
    vi.stubEnv('FIRECRAWL_API_KEY', undefined);
    const items = plan(['firecrawl', 'claude-no-web-fetch'], ['claude', 'codex']);
    expect((await requirements(items, { HOME: home })).join(' ')).toContain(
      'Registration and dependent rules are blocked',
    );
    await writeFile(
      join(home, '.claude.json'),
      JSON.stringify({
        mcpServers: {
          firecrawl: {
            type: 'http',
            url: 'https://mcp.firecrawl.dev/v2/mcp',
            headers: { Authorization: 'Bearer secret' },
          },
        },
      }),
    );
    const notes = (await requirements(items, { HOME: home })).join(' ');
    expect(notes).not.toContain('blocked');
    expect(notes).toContain('before launch');
    expect(notes).toContain('WebFetch');
    expect(notes).not.toContain('secret');
    vi.stubEnv('FIRECRAWL_API_KEY', 'fc-test-only');
    expect(cleanDiagnostic('Bearer elsewhere fc-test-only')).toBe('Bearer [redacted] [redacted]');
  });
});

it('removes a shared rule and its WebFetch change even when a different project reader skips Firecrawl', () => {
  const planned = resolveItems(
    {
      categories: [],
      global: [],
      agents: ['claude', 'codex', 'omp'],
      projectItems: ['firecrawl', 'claude-no-web-fetch'],
    },
    home,
    { HOME: home },
  );
  const skipped = new Set(
    planned.filter((e) => e.item.id === 'firecrawl' && e.target.agent === 'omp'),
  );
  const excluded = credentialExclusions(planned, skipped, new Set());
  expect(planned.filter((e) => !excluded.has(e)).map((e) => [e.item.id, e.target.agent])).toEqual([
    ['firecrawl', 'claude'],
    ['firecrawl', 'codex'],
  ]);
  const deferred = new Set(planned.filter((e) => e.item.id === 'firecrawl'));
  expect([...credentialExclusions(planned, new Set(), deferred)].map((e) => e.item.id)).toEqual([
    'claude-no-web-fetch',
  ]);
});

it('limits exclusions to profiles sharing the affected instructions', async () => {
  const work = join(home, '.ccs/instances/work');
  await mkdir(work, { recursive: true });
  const items = plan(['firecrawl', 'claude-no-web-fetch'], ['claude', 'codex', 'omp']);
  const skipped = new Set(
    items.filter((e) => e.item.id === 'firecrawl' && e.target.name === 'work'),
  );
  const exclusions = () => [...credentialExclusions(items, skipped, new Set())];
  expect(exclusions().map((e) => e.target.dir)).toEqual([work, work, work]);
  await mkdir(join(home, '.claude'));
  await writeFile(join(home, '.claude/CLAUDE.md'), '');
  await symlink(join(home, '.claude/CLAUDE.md'), join(work, 'CLAUDE.md'));
  expect(
    exclusions()
      .map((e) => e.item.id)
      .sort(),
  ).toEqual([
    'claude-no-web-fetch',
    'claude-no-web-fetch',
    'firecrawl',
    'web-search-rule',
    'web-search-rule',
  ]);
});

it('rechecks successful Firecrawl registrations before retrying only WebFetch', async () => {
  vi.stubEnv('FIRECRAWL_API_KEY', undefined);
  const items = plan(['firecrawl', 'claude-no-web-fetch']);
  const results: Results = new Map();
  for (const entry of items)
    if (entry.item.id !== 'claude-no-web-fetch')
      results.set(entry, { status: 'installed', details: [] });
  const retry = async () => installationBlockers(items, { HOME: home }, results);
  expect([...(await retry()).keys()].map((e) => e.item.id)).toEqual(['claude-no-web-fetch']);
  await writeFile(
    join(home, '.claude.json'),
    JSON.stringify({
      mcpServers: {
        firecrawl: {
          type: 'http',
          url: 'https://mcp.firecrawl.dev/v2/mcp',
          headers: { Authorization: 'Bearer stored-key' },
        },
      },
    }),
  );
  expect((await retry()).size).toBe(0);
});

it('allows retrying a failed search rule for a deferred runtime key', async () => {
  vi.stubEnv('FIRECRAWL_API_KEY', undefined);
  const items = resolveItems(
    {
      categories: [],
      global: [],
      agents: ['claude'],
      projectItems: ['firecrawl', 'claude-no-web-fetch'],
    },
    home,
    { HOME: home },
  );
  await writeFile(
    join(home, '.mcp.json'),
    JSON.stringify({
      mcpServers: {
        firecrawl: {
          type: 'http',
          url: 'https://mcp.firecrawl.dev/v2/mcp',
          headers: { Authorization: `Bearer \${FIRECRAWL_API_KEY}` },
        },
      },
    }),
  );
  const results: Results = new Map();
  for (const entry of items)
    if (entry.item.id === 'firecrawl') results.set(entry, { status: 'installed', details: [] });
  const blocked = await installationBlockers(items, { HOME: home }, results);
  expect([...blocked.keys()].map((e) => e.item.id)).toEqual(['claude-no-web-fetch']);
});
