import { existsSync } from 'node:fs';
import type * as FsPromises from 'node:fs/promises';
import { mkdir, mkdtemp, readFile, readlink, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BACKUP_SUFFIX } from './fs.ts';
import { ensureProjectAlias, preflightProjectAlias } from './project-alias.ts';

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>();
  return { ...actual, symlink: vi.fn(actual.symlink) };
});

let root: string;
let canonical: string;
let alias: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'setup-ai-alias-'));
  canonical = join(root, 'AGENTS.md');
  alias = join(root, 'CLAUDE.md');
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('project instruction alias', () => {
  it('creates a relative dangling link without creating an empty document', async () => {
    preflightProjectAlias(canonical);
    expect(existsSync(alias)).toBe(false);
    await ensureProjectAlias(canonical, new Set());
    expect(await readlink(alias)).toBe('AGENTS.md');
    expect(existsSync(canonical)).toBe(false);
    await ensureProjectAlias(canonical, new Set());
  });

  it('preserves a legacy document, backs it up and supports retry', async () => {
    await writeFile(alias, 'user text\n');
    const backups = new Set<string>();
    await ensureProjectAlias(canonical, backups);
    expect(await readFile(canonical, 'utf8')).toBe('user text\n');
    expect(await readFile(alias + BACKUP_SUFFIX, 'utf8')).toBe('user text\n');
    expect(await readlink(alias)).toBe('AGENTS.md');
    const retryBackups = new Set<string>();
    await ensureProjectAlias(canonical, retryBackups);
    expect(retryBackups.has(alias + BACKUP_SUFFIX)).toBe(true);
  });

  it('can retry a conversion after backup creation fails', async () => {
    await writeFile(alias, 'user text');
    await mkdir(alias + BACKUP_SUFFIX);
    await expect(ensureProjectAlias(canonical, new Set())).rejects.toThrow();
    expect(await readFile(alias, 'utf8')).toBe('user text');
    expect(await readFile(canonical, 'utf8')).toBe('user text');
    await rm(alias + BACKUP_SUFFIX, { recursive: true });
    await ensureProjectAlias(canonical, new Set());
    expect(await readlink(alias)).toBe('AGENTS.md');
  });

  it('does not fall back to a second document when symlinks are unsupported', async () => {
    await writeFile(alias, 'user text');
    vi.mocked(symlink).mockRejectedValueOnce(new Error('symlinks unsupported'));
    await expect(ensureProjectAlias(canonical, new Set())).rejects.toThrow('symlinks unsupported');
    expect(await readFile(alias, 'utf8')).toBe('user text');
    expect(await readFile(canonical, 'utf8')).toBe('user text');
    await ensureProjectAlias(canonical, new Set());
    expect(await readlink(alias)).toBe('AGENTS.md');
  });

  it('converts equal documents and refuses different ones without changing either', async () => {
    await writeFile(alias, 'original');
    await writeFile(canonical, 'different');
    expect(() => preflightProjectAlias(canonical)).toThrow(/reconcile/i);
    await expect(ensureProjectAlias(canonical, new Set())).rejects.toThrow(/reconcile/i);
    expect(await readFile(alias, 'utf8')).toBe('original');
    expect(await readFile(canonical, 'utf8')).toBe('different');
    await writeFile(canonical, 'original');
    await ensureProjectAlias(canonical, new Set());
    expect(await readlink(alias)).toBe('AGENTS.md');
  });

  it('refuses foreign or reverse links and non-file entries', async () => {
    await symlink('other.md', alias);
    expect(() => preflightProjectAlias(canonical)).toThrow();
    await rm(alias);
    await symlink('CLAUDE.md', canonical);
    expect(() => preflightProjectAlias(canonical)).toThrow();
    await rm(canonical);
    await mkdir(alias);
    expect(() => preflightProjectAlias(canonical)).toThrow();
  });
});
