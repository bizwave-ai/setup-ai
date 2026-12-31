import { basename } from 'node:path';
import type { ClaudeMdSource } from './catalog/types.ts';
import { readIfExists, type WriteResult, writeFileAtomic } from './fs.ts';

export interface Section {
  id: string;
  body: string | ((previous: string | undefined) => string);
}

/** `claude-md/how-i-work.md` → `how-i-work` */
export function sectionId(source: ClaudeMdSource): string {
  return typeof source === 'string' ? basename(source, '.md') : source.id;
}

const begin = (id: string) => `<!-- setup-ai:${id} -->`;
const end = (id: string) => `<!-- /setup-ai:${id} -->`;

/** The text of a section the document already has. */
export function savedSection(doc: string, id: string): string | undefined {
  const start = doc.indexOf(begin(id));
  const stop = doc.indexOf(end(id), start);
  if (start === -1 || stop === -1) return undefined;
  return doc.slice(start + begin(id).length, stop).trim();
}

/**
 * Each section sits between its own markers, so installing one item later neither drops nor
 * reorders the others, and text outside the markers stays the user's.
 */
export function upsertSections(doc: string, sections: readonly Section[]): string {
  let next = doc;
  for (const { id, body } of sections) {
    const start = next.indexOf(begin(id));
    const stop = next.indexOf(end(id), start);
    const text =
      typeof body === 'string'
        ? body
        : body(
            start !== -1 && stop !== -1 ? next.slice(start + begin(id).length, stop) : undefined,
          );
    const block = `${begin(id)}\n${text.trim()}\n${end(id)}`;
    if (start !== -1 && stop !== -1) {
      next = next.slice(0, start) + block + next.slice(stop + end(id).length);
    } else {
      const needsSeparator = next !== '' && !/\r?\n\r?\n$/.test(next);
      if (needsSeparator) next += next.endsWith('\n') ? '\n' : '\n\n';
      next += `${block}\n`;
    }
  }
  return next;
}

export async function updateClaudeMd(
  path: string,
  sections: readonly Section[],
  backups?: Set<string>,
): Promise<WriteResult> {
  const current = (await readIfExists(path))?.toString('utf8') ?? '';
  return writeFileAtomic(path, upsertSections(current, sections), undefined, backups);
}
