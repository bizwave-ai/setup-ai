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
});
