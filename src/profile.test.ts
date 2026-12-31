import { describe, expect, it } from 'vitest';
import { parseProfile } from './profile.ts';
import { resolveItems } from './selection.ts';

const path = '/dots/setup-ai.json';

describe('parseProfile', () => {
  it('turns personal entries into global items and keeps the selections', () => {
    const profile = parseProfile(
      JSON.stringify({
        only: ['security-hooks'],
        instances: ['default'],
        mcpServers: [
          {
            name: 'treg',
            url: 'https://treg.example/mcp/',
            headers: { Authorization: { env: 'TREG_TOKEN', prefix: 'Bearer ' } },
          },
        ],
        skills: [{ source: 'blader/humanizer', name: 'humanizer' }],
      }),
      path,
    );

    expect(profile.only).toEqual(['security-hooks']);
    expect(profile.instances).toEqual(['default']);
    expect(profile.items).toMatchObject([
      { kind: 'mcp', server: { name: 'treg' } },
      { kind: 'skill', source: 'blader/humanizer', skill: 'humanizer' },
    ]);
  });

  it('plans personal items globally, as chosen rather than forced', () => {
    const { items } = parseProfile(
      JSON.stringify({
        mcpServers: [{ name: 'treg', url: 'https://treg.example/mcp/' }],
        skills: [{ source: 'blader/humanizer', name: 'humanizer' }],
      }),
      path,
    );

    const planned = resolveItems({ categories: [], global: [], personal: items }, '/proj', {
      CLAUDE_CONFIG_DIR: '/cfg',
      HOME: '/no-home',
    });

    expect(planned.map(({ target, forced }) => [target.scope, forced])).toEqual([
      ['global', false],
      ['global', false],
    ]);
  });

  it('installs a skill once when the catalog offers it too', () => {
    const { items } = parseProfile(
      JSON.stringify({ skills: [{ source: 'blader/humanizer', name: 'humanizer' }] }),
      path,
    );

    const planned = resolveItems({ categories: ['skills'], global: [], personal: items }, '/proj', {
      CLAUDE_CONFIG_DIR: '/cfg',
      HOME: '/no-home',
    });
    expect(
      planned.filter(({ item }) => item.kind === 'skill' && item.skill === 'humanizer'),
    ).toHaveLength(1);
  });

  it('sends an entry to every agent unless it names its own', () => {
    const { items } = parseProfile(
      JSON.stringify({
        mcpServers: [{ name: 'treg', url: 'https://treg.example/mcp/', agents: ['claude'] }],
        skills: [{ source: 'blader/humanizer', name: 'humanizer' }],
      }),
      path,
    );

    expect(items.map((item) => item.agents)).toEqual([['claude'], ['claude', 'codex', 'omp']]);
    expect(items[0]).not.toHaveProperty('server.agents');
  });

  it('rejects an unknown agent', () => {
    const raw = '{"skills":[{"source":"a/b","name":"x","agents":["gemini"]}]}';

    expect(() => parseProfile(raw, path)).toThrow(
      `${path}: skill x: unknown agents gemini; choose from claude, codex, omp`,
    );
  });

  it('sends a profile plugin to Claude and oh-my-pi unless it names its agents', () => {
    const { items } = parseProfile(
      JSON.stringify({
        plugins: [{ plugin: 'p', marketplace: { name: 'm', source: 'o/r' } }],
      }),
      path,
    );

    expect(items).toMatchObject([
      { kind: 'plugin', id: 'plugin-p@m', agents: ['claude', 'omp'], plugin: 'p' },
    ]);
  });

  it('rejects a plugin meant for Codex', () => {
    const raw = JSON.stringify({
      plugins: [{ plugin: 'p', marketplace: { name: 'm', source: 'o/r' }, agents: ['codex'] }],
    });

    expect(() => parseProfile(raw, path)).toThrow(
      `${path}: plugin p@m: Codex plugins are not supported`,
    );
  });

  it('rejects a plugin without its marketplace', () => {
    expect(() => parseProfile('{"plugins":[{"plugin":"p"}]}', path)).toThrow(
      'every plugin needs a plugin name and a marketplace',
    );
  });

  it('rejects an unknown category', () => {
    expect(() => parseProfile('{"only":["nope"]}', path)).toThrow(`${path}: unknown only nope`);
  });

  it('keeps exact selections and recognizes profile item IDs', () => {
    const profile = parseProfile(
      JSON.stringify({
        agents: ['omp'],
        scope: 'global-and-project',
        globalItems: ['mcp-custom'],
        projectItems: [],
        mcpServers: [{ name: 'custom', url: 'https://example.com' }],
      }),
      path,
    );
    expect(profile).toMatchObject({
      agents: ['omp'],
      scope: 'global-and-project',
      globalItems: ['mcp-custom'],
      projectItems: [],
    });
    expect(
      resolveItems({ ...profile, categories: [], global: [], personal: profile.items }, '/proj', {
        HOME: '/no-home',
      }).map(({ item, target }) => [item.id, target.agent]),
    ).toEqual([['mcp-custom', 'omp']]);
  });

  it.each([
    [{ agents: [] }, 'at least one agent'],
    [{ scope: 'local' }, 'unknown scope'],
    [{ projectItems: ['unknown'] }, 'unknown item ID: unknown'],
    [{ globalItems: ['web-search-rule'] }, 'list firecrawl instead'],
    [{ projectItems: ['tests'], globalItems: ['tests'] }, 'both globalItems and projectItems'],
    [{ scope: 'project', globalItems: ['context7'] }, 'globalItems must be empty'],
    [
      {
        skills: [
          { name: 'same', source: 'a/b' },
          { name: 'same', source: 'c/d' },
        ],
      },
      'duplicate item ID: skill-same',
    ],
  ])('rejects invalid exact selections (%j)', (data, error) => {
    expect(() => parseProfile(JSON.stringify(data), path)).toThrow(error);
  });

  it('keeps an omitted rule filter distinct from an explicitly empty one', () => {
    expect(parseProfile('{}', path).rules).toBeUndefined();
    expect(parseProfile('{"rules":[]}', path).rules).toEqual([]);
    expect(parseProfile('{"rules":["comments","plan-first","plannotator"]}', path).rules).toEqual([
      'comments',
      'plan-first',
      'plannotator',
    ]);
  });

  it('rejects invalid rule filters with the profile path and valid choices', () => {
    expect(() => parseProfile('{"rules":"comments"}', path)).toThrow(
      `${path}: rules must be a list of strings`,
    );
    expect(() => parseProfile('{"rules":["comments",1]}', path)).toThrow(
      `${path}: rules must be a list of strings`,
    );
    const unknownRule = () => parseProfile('{"rules":["not-a-rule"]}', path);
    expect(unknownRule).toThrow(`${path}: unknown rules not-a-rule; choose from `);
    expect(unknownRule).toThrow(/choose from (?=.*\bcomments\b)(?=.*\bplannotator\b)/);
  });

  it('rejects a header without an env variable', () => {
    const raw = JSON.stringify({
      mcpServers: [{ name: 'x', url: 'https://x/mcp', headers: { Authorization: 'Bearer k' } }],
    });

    expect(() => parseProfile(raw, path)).toThrow(
      `${path}: MCP server x: header Authorization needs an env variable name`,
    );
  });

  it.each([
    [
      'an MCP server without a url',
      '{"mcpServers":[{"name":"x"}]}',
      'every MCP server needs a name and a url',
    ],
    [
      'a skill without a name',
      '{"skills":[{"source":"a/b"}]}',
      'every skill needs a source and a name',
    ],
    [
      'a skill without a source',
      '{"skills":[{"name":"x"}]}',
      'every skill needs a source and a name',
    ],
  ])('rejects %s', (_, raw, message) => {
    expect(() => parseProfile(raw, path)).toThrow(`${path}: ${message}`);
  });
});

it('keeps personal skills out of projects unless explicitly requested', () => {
  const { items } = parseProfile(
    JSON.stringify({ skills: [{ name: 'mine', source: 'owner/private' }] }),
    path,
  );
  const scope = { scope: 'project', global: [], categories: [], personal: items } as const;
  expect(resolveItems(scope, '/proj', { HOME: '/tmp/home' })).toEqual([]);
  expect(
    resolveItems({ ...scope, projectItems: ['skill-mine'] }, '/proj', { HOME: '/tmp/home' }),
  ).toMatchObject([{ item: { id: 'skill-mine' }, target: { scope: 'project' } }]);
});
