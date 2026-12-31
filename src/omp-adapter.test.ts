import { copyFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { blockReason, hookCommand, preToolUse } from '../payload/omp/claude-hooks.ts';
import { PAYLOAD_DIR } from './target.ts';

const bash = (command: string) => ({ toolName: 'bash', input: { command } });
let dir: string;
let groups: { matcher: string; hooks: { command: string }[] }[];

// The hook is CommonJS, which this repo's "type": "module" would break, so it runs from outside.
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'setup-ai-omp-'));
  const script = join(dir, 'block-dangerous-commands.js');
  await copyFile(new URL('hooks/block-dangerous-commands.js', PAYLOAD_DIR), script);
  const secrets = join(dir, 'protect-secrets.js');
  await copyFile(new URL('hooks/protect-secrets.js', PAYLOAD_DIR), secrets);
  groups = [
    { matcher: 'Bash', hooks: [{ command: `node "${script}"` }] },
    { matcher: 'Grep', hooks: [{ command: `node "${secrets}"` }] },
  ];
});

afterAll(() => rm(dir, { recursive: true, force: true }));

describe('oh-my-pi hook adapter', () => {
  it('blocks a command a Claude hook denies', () => {
    expect(preToolUse(groups, bash('rm -rf ~'), dir)).toMatchObject({ block: true });
  });

  it('blocks a grep through secret files a Claude hook denies', () => {
    const grep = { toolName: 'grep', input: { pattern: 'KEY', path: '.', glob: '.env*' } };
    expect(preToolUse(groups, grep, dir)).toMatchObject({ block: true });
  });

  it('lets through what the hook allows and tools no group matches', () => {
    expect(preToolUse(groups, bash('ls -la'), dir)).toBeUndefined();
    expect(preToolUse(groups, { toolName: 'read', input: { path: '.env' } }, dir)).toBeUndefined();
  });

  it('names the hook directory itself on Windows, where the shell cannot expand it', () => {
    const command = 'node "$OMP_HOOK_DIR"/hooks/guard.js';
    expect(hookCommand(command, 'C:\\My $& app\\.omp', 'win32')).toBe(
      'node "C:\\My $& app\\.omp"/hooks/guard.js',
    );
    expect(hookCommand(command, '/home/u/.omp', 'linux')).toBe(command);
  });

  it('reads exit code 2 as a block and fails closed on a crash', () => {
    expect(blockReason(2, '', 'no\n')).toBe('no');
    expect(() => blockReason(1, '', 'boom')).toThrow('hook failed (1): boom');
    expect(() => blockReason(0, 'not json', '')).toThrow();
  });
});
