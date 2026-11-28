import {
  chmod,
  copyFile,
  mkdir,
  readFile,
  realpath,
  rename,
  stat,
  unlink,
  writeFile,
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
async function resolveLink(path: string): Promise<string> {
  try {
    return await realpath(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return path;
    throw error;
  }
}

/**
 * Writes through a temp file and a rename, so an interrupted run never leaves a
 * half-written file; a file with other content is backed up first.
 */
export async function writeFileAtomic(
  linkOrPath: string,
  content: string | Buffer,
  mode?: number,
): Promise<WriteResult> {
  const path = await resolveLink(linkOrPath);
  const next = typeof content === 'string' ? Buffer.from(content) : content;
  const current = await readIfExists(path);

  if (current?.equals(next)) {
    if (mode === undefined || ((await stat(path)).mode & 0o777) === mode) return 'unchanged';
    await chmod(path, mode);
    return 'updated';
  }

  await mkdir(dirname(path), { recursive: true });
  if (current) await copyFile(path, path + BACKUP_SUFFIX);

  const tmp = `${path}.${process.pid}.tmp`;
  try {
    await writeFile(tmp, next, mode === undefined ? undefined : { mode });
    await rename(tmp, path);
  } catch (error) {
    await unlink(tmp).catch(() => {});
    throw error;
  }
  return current ? 'updated' : 'created';
}
