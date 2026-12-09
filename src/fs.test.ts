import { existsSync } from 'node:fs';
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { BACKUP_SUFFIX, removeInstallBackups, writeFileAtomic } from './fs.ts';

let root: string;

beforeEach(async () => {
  // writeFileAtomic tracks backups by real path, and macOS links tmpdir() to /private/var.
  root = await realpath(await mkdtemp(join(tmpdir(), 'setup-ai-fs-')));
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

describe('writeFileAtomic with tracked backups', () => {
  it('keeps the copy of the first overwrite when several writes replace one file', async () => {
    const path = join(root, 'CLAUDE.md');
    await writeFile(path, 'original\n');
    const backups = new Set<string>();

    await writeFileAtomic(path, 'first\n', undefined, backups);
    await writeFileAtomic(path, 'second\n', undefined, backups);

    expect(await readFile(path, 'utf8')).toBe('second\n');
    expect(await readFile(path + BACKUP_SUFFIX, 'utf8')).toBe('original\n');
    expect(backups).toEqual(new Set([path + BACKUP_SUFFIX]));
  });

  it('tracks a file it leaves as it found it, without copying it', async () => {
    const fresh = join(root, 'fresh.md');
    const backups = new Set<string>();

    expect(await writeFileAtomic(fresh, 'same\n', undefined, backups)).toBe('created');
    expect(backups.size).toBe(0);
    expect(await writeFileAtomic(fresh, 'same\n', undefined, backups)).toBe('unchanged');
    expect(await writeFileAtomic(fresh, 'same\n', 0o755, backups)).toBe('updated');

    expect(backups).toEqual(new Set([fresh + BACKUP_SUFFIX]));
    expect(existsSync(fresh + BACKUP_SUFFIX)).toBe(false);
  });

  it('fails before replacing a file whose backup name is taken by a symlink', async () => {
    const path = join(root, 'CLAUDE.md');
    const elsewhere = join(root, 'elsewhere');
    await writeFile(path, 'original\n');
    await writeFile(elsewhere, 'keep\n');
    await symlink(elsewhere, path + BACKUP_SUFFIX);

    await expect(writeFileAtomic(path, 'next\n')).rejects.toMatchObject({ code: 'EEXIST' });

    expect(await readFile(path, 'utf8')).toBe('original\n');
    expect(await readFile(elsewhere, 'utf8')).toBe('keep\n');
  });
});

describe('removeInstallBackups', () => {
  it('removes regular files, skips other entries and collects what else fails', async () => {
    const file = join(root, 'settings.json.bak-setup-ai');
    const dir = join(root, 'rules.bak-setup-ai');
    const plain = join(root, 'CLAUDE.md');
    await writeFile(file, 'old');
    await mkdir(dir);
    await writeFile(plain, 'mine');
    const underFile = join(plain, 'under.bak-setup-ai');

    const failures = await removeInstallBackups(
      new Set([file, dir, join(root, 'missing.bak-setup-ai'), underFile]),
    );

    expect(existsSync(file)).toBe(false);
    expect(existsSync(dir)).toBe(true);
    expect(failures).toEqual([
      { path: underFile, error: expect.objectContaining({ code: 'ENOTDIR' }) },
    ]);
  });
});
