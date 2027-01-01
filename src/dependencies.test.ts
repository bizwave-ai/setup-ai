import { describe, expect, it } from 'vitest';
import type { Scope } from './catalog/types.ts';
import { BROWSER_RUNTIME, reconcilePlacement, SDLC_PLUGINS } from './dependencies.ts';

describe('catalog dependencies', () => {
  it('lets the browser runtime stand on its own', () => {
    const proposed = new Map<string, Scope>([[BROWSER_RUNTIME, 'global']]);
    expect(
      reconcilePlacement(proposed, {
        available: () => true,
        requested: new Set([BROWSER_RUNTIME]),
      }),
    ).toEqual({ selected: proposed, added: [], removed: [] });
  });

  it('adds a global provider for the project skill when it is offered', () => {
    const { selected, added } = reconcilePlacement(new Map([['agent-browser', 'project']]), {
      available: ({ scope }) => scope === 'global',
      requested: new Set(['agent-browser']),
    });
    expect(selected.get('agent-browser')).toBe('project');
    expect(selected.get(BROWSER_RUNTIME)).toBe('global');
    expect(added).toEqual([
      { id: 'agent-browser', scope: 'project', requires: { id: BROWSER_RUNTIME, scope: 'global' } },
    ]);
  });

  it('clears the skill when the user turns off the only provider', () => {
    const { selected, removed } = reconcilePlacement(new Map([['agent-browser', 'project']]), {
      available: () => true,
      requested: new Set(),
    });
    expect(selected.size).toBe(0);
    expect(removed.map(({ id }) => id)).toEqual(['agent-browser']);
  });

  it.each([false, true])(
    'requires a working browser in a project-only flow (ready: %s)',
    (ready) => {
      const { selected } = reconcilePlacement(new Map([['agent-browser', 'project']]), {
        available: ({ scope }) => scope === 'project',
        requested: new Set(['agent-browser']),
        readiness: { agentBrowser: ready },
      });
      expect(selected.has('agent-browser')).toBe(ready);
      expect(selected.has(BROWSER_RUNTIME)).toBe(false);
    },
  );

  it('clears an SDLC rule when the user moves an explicitly selected plugin to another scope', () => {
    const proposed = new Map<string, Scope>([
      ['ai-sdlc', 'project'],
      ...SDLC_PLUGINS.map((id) => [id, 'project'] as const),
      ['tester', 'global'],
    ]);
    const { selected, removed } = reconcilePlacement(proposed, {
      available: () => true,
      requested: new Set(proposed.keys()),
    });
    expect(selected.get('tester')).toBe('global');
    expect(selected.has('ai-sdlc')).toBe(false);
    expect(removed.map(({ requires }) => requires.id)).toEqual(['tester']);
    expect([...selected.keys()]).toEqual(SDLC_PLUGINS);
  });
});
