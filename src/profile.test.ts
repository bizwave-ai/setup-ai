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

    const planned = resolveItems({ categories: [], global: [], personal: profile.items }, '/proj', {
      CLAUDE_CONFIG_DIR: '/cfg',
      HOME: '/no-home',
    });
    expect(planned.map(({ target }) => target.scope)).toEqual(['global', 'global']);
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

  it('rejects an unknown category', () => {
    expect(() => parseProfile('{"only":["nope"]}', path)).toThrow(`${path}: unknown only nope`);
  });

  it('rejects a header without an env variable', () => {
    const raw = JSON.stringify({
      mcpServers: [{ name: 'x', url: 'https://x/mcp', headers: { Authorization: 'Bearer k' } }],
    });

    expect(() => parseProfile(raw, path)).toThrow(
      `${path}: MCP server x: header Authorization needs an env variable name`,
    );
  });

  it('rejects a skill without a name', () => {
    expect(() => parseProfile('{"skills":[{"source":"a/b"}]}', path)).toThrow(
      'every skill needs a source and a name',
    );
  });
});
