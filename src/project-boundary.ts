import { lstatSync, readlinkSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { BACKUP_SUFFIX } from './fs.ts';

// Linux's MAXSYMLINKS: the kernel itself fails with ELOOP past this depth.
const MAX_SYMLINK_HOPS = 40;

/** Refuse project writes whose destination or recovery copy escapes the project. */
export function assertProjectWrites(projectDir: string, paths: readonly string[]): void {
  const root = resolve(projectDir);
  const realRoot = realpathSync(root);
  const inside = (base: string, path: string) => {
    const rel = relative(base, path);
    return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
  };
  const fail = (path: string): never => {
    throw new Error(`Project write escapes ${root}: ${path}`);
  };

  // Process link components in filesystem order: a symlink followed by ".." is not lexical.
  const resolveWithin = (path: string): string => {
    let current = realRoot;
    let pending = relative(realRoot, path).split(sep);
    let links = 0;
    for (let i = 0; i < pending.length; i++) {
      const part = pending[i];
      if (!part || part === '.') continue;
      if (part === '..') {
        current = dirname(current);
        if (!inside(realRoot, current)) fail(current);
        continue;
      }
      const next = resolve(current, part);
      if (!inside(realRoot, next)) fail(next);
      if (!lstatSync(next, { throwIfNoEntry: false })?.isSymbolicLink()) {
        current = next;
        continue;
      }
      if (++links > MAX_SYMLINK_HOPS)
        throw new Error(`Too many symbolic links in project write: ${path}`);
      let link = readlinkSync(next);
      if (sep === '\\') link = link.replaceAll('/', sep);
      if (isAbsolute(link)) {
        const base = [realRoot, root].find(
          (dir) => link === dir || link.startsWith(`${dir}${sep}`),
        );
        if (!base) return fail(link);
        link = link.slice(base.length);
        current = realRoot;
      }
      pending = [...link.split(sep), ...pending.slice(i + 1)];
      i = -1;
    }
    return current;
  };

  for (const path of paths) {
    const absolute = resolve(path);
    if (!inside(root, absolute)) fail(absolute);
    const mapped = resolve(realRoot, relative(root, absolute));
    const destination = resolveWithin(mapped);
    const stat = lstatSync(destination, { throwIfNoEntry: false });
    if (stat?.isFile() && stat.nlink > 1) {
      throw new Error(`Project write destination has multiple hard links: ${destination}`);
    }
    for (const base of new Set([mapped, destination])) {
      resolveWithin(`${base}${BACKUP_SUFFIX}`);
    }
  }
}
