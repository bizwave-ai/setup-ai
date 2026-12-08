import { randomUUID } from 'node:crypto';
import { lstatSync, readFileSync, readlinkSync } from 'node:fs';
import { readFile, rename, symlink, unlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { BACKUP_SUFFIX, copyBackup, writeFileAtomic } from './fs.ts';

export const PROJECT_DOCUMENT = 'AGENTS.md';
export const PROJECT_ALIAS = 'CLAUDE.md';

const aliasOf = (canonical: string) => join(dirname(canonical), PROJECT_ALIAS);

/** Refuse ambiguous root documents before any planned writes, including during dry runs. */
export function preflightProjectAlias(canonical: string): void {
  const alias = aliasOf(canonical);
  const document = lstatSync(canonical, { throwIfNoEntry: false });
  if (document && !document.isFile()) {
    throw new Error(`Project instruction document must be a regular file: ${canonical}`);
  }
  const link = lstatSync(alias, { throwIfNoEntry: false });
  if (!link) return;
  if (link.isSymbolicLink()) {
    if (readlinkSync(alias) !== PROJECT_DOCUMENT) {
      throw new Error(`Project instruction alias must point to ${PROJECT_DOCUMENT}: ${alias}`);
    }
    return;
  }
  if (!link.isFile()) {
    throw new Error(
      `Project instruction alias must be a regular file or ${PROJECT_DOCUMENT} link: ${alias}`,
    );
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
  const alias = aliasOf(canonical);
  const aliasBackup = alias + BACKUP_SUFFIX;
  const current = lstatSync(alias, { throwIfNoEntry: false });
  if (current?.isSymbolicLink()) {
    backups.add(aliasBackup);
    return;
  }
  if (!current) {
    await symlink(PROJECT_DOCUMENT, alias);
    return;
  }
  if (!lstatSync(canonical, { throwIfNoEntry: false })) {
    await writeFileAtomic(canonical, await readFile(alias), undefined, backups);
  }
  await copyBackup(alias, aliasBackup);
  backups.add(aliasBackup);
  const tempLink = `${alias}.${randomUUID()}.tmp`;
  await symlink(PROJECT_DOCUMENT, tempLink);
  try {
    await rename(tempLink, alias);
  } catch (error) {
    await unlink(tempLink);
    throw error;
  }
}
