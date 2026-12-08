import { randomUUID } from 'node:crypto';
import { lstatSync, readFileSync, readlinkSync } from 'node:fs';
import { readFile, rename, symlink, unlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { BACKUP_SUFFIX, copyBackup, writeFileAtomic } from './fs.ts';

function entry(path: string) {
  try {
    return lstatSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

/** Refuse ambiguous root documents before any planned writes, including during dry runs. */
export function preflightProjectAlias(canonical: string): void {
  const alias = join(dirname(canonical), 'CLAUDE.md');
  const document = entry(canonical);
  if (document && !document.isFile()) {
    throw new Error(`Project instruction document must be a regular file: ${canonical}`);
  }
  const link = entry(alias);
  if (!link) return;
  if (link.isSymbolicLink()) {
    if (readlinkSync(alias) !== 'AGENTS.md') {
      throw new Error(`Project instruction alias must point to AGENTS.md: ${alias}`);
    }
    return;
  }
  if (!link.isFile()) {
    throw new Error(`Project instruction alias must be a regular file or AGENTS.md link: ${alias}`);
  }
  if (document && !readFileSync(alias).equals(readFileSync(canonical))) {
    throw new Error(
      `Reconcile differing project instruction files before continuing: ${alias} and ${canonical}`,
    );
  }
}

/** Seed the canonical document before atomically converting a matching legacy document. */
export async function ensureProjectAlias(canonical: string, backups: Set<string>): Promise<void> {
  preflightProjectAlias(canonical);
  const alias = join(dirname(canonical), 'CLAUDE.md');
  const current = entry(alias);
  if (current?.isSymbolicLink()) {
    backups.add(alias + BACKUP_SUFFIX);
    return;
  }
  if (!current) {
    await symlink('AGENTS.md', alias);
    return;
  }
  if (!entry(canonical)) {
    await writeFileAtomic(canonical, await readFile(alias), undefined, backups);
  }
  await copyBackup(alias, alias + BACKUP_SUFFIX);
  backups.add(alias + BACKUP_SUFFIX);
  const tempLink = `${alias}.${randomUUID()}.tmp`;
  await symlink('AGENTS.md', tempLink);
  try {
    await rename(tempLink, alias);
  } catch (error) {
    await unlink(tempLink);
    throw error;
  }
}
