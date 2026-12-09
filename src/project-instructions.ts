import { lstatSync, readFileSync, readlinkSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { upsertSections } from './claude-md.ts';
import { BACKUP_SUFFIX } from './fs.ts';
import { assertProjectWrites } from './project-boundary.ts';

export const PROJECT_DOCUMENT = 'AGENTS.md';
export const PROJECT_IMPORT_SECTION = {
  id: 'shared-project-instructions',
  body: `@${PROJECT_DOCUMENT}`,
};
const managedImport = upsertSections('', [PROJECT_IMPORT_SECTION]).trimEnd();

function importsAgents(text: string): boolean {
  let fence: string | undefined;
  for (const line of text.replace(/<!--[\s\S]*?(?:-->|$)/g, '').split(/\r?\n/)) {
    const [, marker = '', tail = ''] = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line) ?? [];
    if (fence) {
      if (marker.startsWith(fence) && !tail.trim()) fence = undefined;
    } else if (marker) {
      fence = marker;
    } else if (/^ {0,3}@(?:\.\/)?AGENTS\.md[ \t]*$/.test(line)) {
      return true;
    }
  }
  return false;
}

function pointsTo(path: string, peer: string): boolean {
  const link = readlinkSync(path);
  return link === peer || link.replace(/^\.[/\\]/, '') === basename(peer);
}

/** A direct link in either direction already shares the document; keep it in place. */
export function sharedProjectLayout(canonical: string): { document: string; importPath?: string } {
  const root = dirname(canonical);
  const claude = join(root, 'CLAUDE.md');
  const agentsStat = lstatSync(canonical, { throwIfNoEntry: false });
  const claudeStat = lstatSync(claude, { throwIfNoEntry: false });
  const choose = (document: string, importPath?: string) => {
    const paths = importPath ? [document, importPath] : [document];
    assertProjectWrites(root, paths);
    for (const path of paths) {
      const backup = path + BACKUP_SUFFIX;
      const stat = lstatSync(backup, { throwIfNoEntry: false });
      if (stat && !stat.isFile()) throw new Error(`Not a regular backup file: ${backup}`);
    }
    return { document, importPath };
  };
  const ordinary = (stat: typeof agentsStat) => !stat || stat.isFile();
  if (agentsStat?.isSymbolicLink() && ordinary(claudeStat) && pointsTo(canonical, claude)) {
    return choose(claude);
  }
  if (!ordinary(agentsStat)) {
    throw new Error(`Expected a regular file or a direct link to ${claude}: ${canonical}`);
  }
  if (claudeStat?.isSymbolicLink() && pointsTo(claude, canonical)) return choose(canonical);
  if (!ordinary(claudeStat)) {
    throw new Error(`Expected a regular file or a direct link to ${canonical}: ${claude}`);
  }
  const text = claudeStat ? readFileSync(claude, 'utf8') : '';
  const unmanagedImport = importsAgents(text) && !text.includes(managedImport);
  return choose(canonical, unmanagedImport ? undefined : claude);
}
