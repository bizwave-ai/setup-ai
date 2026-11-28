import { lstat, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { writeFileAtomic } from './fs.ts';

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'setup-ai-fs-'));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('writeFileAtomic', () => {
  it('writes through a chain of symlinks and keeps the links', async () => {
    const real = join(root, 'real.json');
    const shared = join(root, 'shared.json');
    const instance = join(root, 'instance.json');
    await writeFile(real, '{}\n');
    await symlink(real, shared);
    await symlink(shared, instance);

    expect(await writeFileAtomic(instance, '{"a":1}\n')).toBe('updated');

    expect((await lstat(instance)).isSymbolicLink()).toBe(true);
    expect((await lstat(shared)).isSymbolicLink()).toBe(true);
    expect(await readFile(real, 'utf8')).toBe('{"a":1}\n');
  });
});
