import { randomUUID } from 'node:crypto';
import {
  chmod,
  constants,
  copyFile,
  lstat,
  mkdir,
  open,
  readFile,
  realpath,
  rename,
  stat,
  unlink,
} from 'node:fs/promises';
import { dirname } from 'node:path';

export type WriteResult = 'created' | 'updated' | 'unchanged';

export const BACKUP_SUFFIX = '.bak-setup-ai';

export async function readIfExists(path: string): Promise<Buffer | undefined> {
  try {
    return await readFile(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

/** A rename onto a symlink replaces the link, so writes go to the file it points to. */
export async function resolveLink(path: string): Promise<string> {
  try {
    return await realpath(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return path;
    throw error;
  }
}

/**
 * Writes through a temp file and a rename, so an interrupted run never leaves a
 * half-written file; a file with other content is backed up first. The backup path goes
 * into `backups`, so the run can remove it once every item succeeded.
 */
export async function writeFileAtomic(
  linkOrPath: string,
  content: string | Buffer,
  mode?: number,
  backups?: Set<string>,
): Promise<WriteResult> {
  const path = await resolveLink(linkOrPath);
  const next = typeof content === 'string' ? Buffer.from(content) : content;
  const current = await readIfExists(path);
  const backupPath = path + BACKUP_SUFFIX;
  if (current) backups?.add(backupPath);

  if (current?.equals(next)) {
    if (mode === undefined || ((await stat(path)).mode & 0o777) === mode) return 'unchanged';
    await chmod(path, mode);
    return 'updated';
  }

  await mkdir(dirname(path), { recursive: true });
  if (current) await copyBackup(path, backupPath);

  const tmp = `${path}.${randomUUID()}.tmp`;
  const file = await open(tmp, 'wx', mode);
  try {
    try {
      await file.writeFile(next);
      if (mode !== undefined) await file.chmod(mode);
    } finally {
      await file.close();
    }
    await rename(tmp, path);
  } catch (error) {
    await unlink(tmp).catch(() => {});
    throw error;
  }
  return current ? 'updated' : 'created';
}

/** The copy of the first overwrite stays: it holds the contents from before this run. */
export async function copyBackup(path: string, backupPath: string): Promise<void> {
  try {
    await copyFile(path, backupPath, constants.COPYFILE_EXCL);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    if (!(await lstat(backupPath)).isFile()) throw error;
  }
}

/** Records the backup of a file an item left as it found it, so a successful run removes it. */
export async function trackExistingBackup(
  linkOrPath: string,
  backups?: Set<string>,
): Promise<void> {
  if (backups) backups.add((await resolveLink(linkOrPath)) + BACKUP_SUFFIX);
}

/** Removes the recovery copies of a complete install; anything else stays for a retry. */
export async function removeInstallBackups(
  backups: ReadonlySet<string>,
): Promise<{ path: string; error: unknown }[]> {
  const failures: { path: string; error: unknown }[] = [];
  for (const path of backups) {
    try {
      if ((await lstat(path)).isFile()) await unlink(path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
      failures.push({ path, error });
    }
  }
  return failures;
}
