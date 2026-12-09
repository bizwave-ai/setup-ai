import { describe, expect, it } from 'vitest';
import { mergeSettings, type SettingsPatch } from './settings.ts';

const gate: SettingsPatch = {
  hooks: [{ event: 'PreToolUse', matcher: 'Bash', command: 'node "/c/hooks/gate.js"', timeout: 5 }],
};

describe('mergeSettings', () => {
  it('adds a hook and keeps keys it does not own', () => {
    const merged = mergeSettings({ model: 'opus', hooks: { Stop: [] } }, gate);

    expect(merged).toEqual({
      model: 'opus',
      hooks: {
        Stop: [],
        PreToolUse: [
          {
            matcher: 'Bash',
            hooks: [{ type: 'command', command: 'node "/c/hooks/gate.js"', timeout: 5 }],
          },
        ],
      },
    });
  });

  it('changes nothing when merged twice', () => {
    const once = mergeSettings({}, gate);

    expect(mergeSettings(once, gate)).toEqual(once);
  });

  it('treats the same command under another matcher as a new hook', () => {
    const merged = mergeSettings(mergeSettings({}, gate), {
      hooks: [{ event: 'PreToolUse', matcher: 'Read', command: 'node "/c/hooks/gate.js"' }],
    });

    expect(merged.hooks?.PreToolUse).toHaveLength(2);
  });

  it('removes hooks it replaces but never its own', () => {
    const upstream = { type: 'command', command: '/bin/cbm', args: ['hook-augment'] };
    const patch: SettingsPatch = {
      hooks: [
        {
          event: 'SessionStart',
          matcher: 'startup',
          command: 'python3 "/c/hooks/cbm-hook-augment"',
          replaces: 'hook-augment',
        },
      ],
    };

    const once = mergeSettings(
      {
        hooks: {
          SessionStart: [
            { matcher: 'startup', hooks: [upstream] },
            { hooks: [{ type: 'command', command: 'other' }] },
          ],
        },
      },
      patch,
    );

    expect(once.hooks?.SessionStart).toEqual([
      { hooks: [{ type: 'command', command: 'other' }] },
      {
        matcher: 'startup',
        hooks: [{ type: 'command', command: 'python3 "/c/hooks/cbm-hook-augment"' }],
      },
    ]);
    expect(mergeSettings(once, patch)).toEqual(once);
  });

  it('sets the status line command', () => {
    expect(mergeSettings({}, { statusLine: '"/c/statusline.sh"' }).statusLine).toEqual({
      type: 'command',
      command: '"/c/statusline.sh"',
    });
  });

  it('declares a plugin without disturbing existing marketplace metadata or settings', () => {
    const patch: SettingsPatch = {
      plugin: { id: 'tool@market', marketplace: { name: 'market', source: 'owner/repo' } },
    };
    const original = {
      model: 'opus',
      extraKnownMarketplaces: {
        market: { source: { source: 'github', repo: 'owner/repo' }, autoUpdate: false },
      },
      enabledPlugins: { 'other@market': true },
    };
    const merged = mergeSettings(original, patch);
    expect(merged).toEqual({
      ...original,
      enabledPlugins: { 'other@market': true, 'tool@market': true },
    });
    expect(mergeSettings(merged, patch)).toEqual(merged);
    expect(original.enabledPlugins).toEqual({ 'other@market': true });
  });

  it('refuses to replace a marketplace with a different source', () => {
    expect(() =>
      mergeSettings(
        {
          extraKnownMarketplaces: { market: { source: { source: 'github', repo: 'other/repo' } } },
        },
        { plugin: { id: 'tool@market', marketplace: { name: 'market', source: 'owner/repo' } } },
      ),
    ).toThrow('Marketplace market already has a different source');
  });

  it('sets values over the user’s own and keeps their other env variables', () => {
    const merged = mergeSettings(
      { cleanupPeriodDays: 30, env: { MY_VAR: 'keep' }, attribution: { commit: 'x' } },
      {
        values: {
          cleanupPeriodDays: 365,
          env: { CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY: '1' },
          attribution: { commit: '', pr: '' },
        },
      },
    );

    expect(merged).toEqual({
      cleanupPeriodDays: 365,
      env: { MY_VAR: 'keep', CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY: '1' },
      attribution: { commit: '', pr: '' },
    });
  });

  it('keeps the saved effort of models a values patch does not name', () => {
    const merged = mergeSettings(
      { modelSettings: { 'claude-sonnet-5-5': { effortLevel: 'high' } } },
      { values: { modelSettings: { 'claude-opus-5-5': { effortLevel: 'low' } } } },
    );

    expect(merged.modelSettings).toEqual({
      'claude-sonnet-5-5': { effortLevel: 'high' },
      'claude-opus-5-5': { effortLevel: 'low' },
    });
  });

  it('changes nothing when the same values are merged twice', () => {
    const patch: SettingsPatch = { values: { env: { A: '1' }, cleanupPeriodDays: 365 } };
    const once = mergeSettings({}, patch);

    expect(mergeSettings(once, patch)).toEqual(once);
  });
});
