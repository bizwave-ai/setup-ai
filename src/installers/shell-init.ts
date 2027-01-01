import type { ShellInitItem } from '../catalog/types.ts';
import { readIfExists, writeFileAtomic } from '../fs.ts';
import type { Target } from '../target.ts';
import { logWrite } from './messages.ts';
import type { Change, InstallContext, Installer } from './types.ts';

const begin = '# >>> setup-ai >>>';
const end = '# <<< setup-ai <<<';

/** Adds or replaces the one marked block in a shell startup file; the rest stays the user's. */
export function upsertSourceLine(rc: string, script: string): string {
  const block = `${begin}\n[ -f "${script}" ] && . "${script}"\n${end}`;
  const start = rc.indexOf(begin);
  const stop = rc.indexOf(end, start);
  if (start !== -1 && stop !== -1) {
    return rc.slice(0, start) + block + rc.slice(stop + end.length);
  }
  const separator = rc === '' || rc.endsWith('\n\n') ? '' : rc.endsWith('\n') ? '\n' : '\n\n';
  return `${rc}${separator}${block}\n`;
}

export class ShellInitInstaller implements Installer<ShellInitItem> {
  plan(item: ShellInitItem, _target: Target): Change[] {
    return [
      { type: 'write-file', path: item.script },
      { type: 'source-in-rc', path: item.rcFile, script: item.script },
    ];
  }

  async install(item: ShellInitItem, _target: Target, { log, backups }: InstallContext) {
    logWrite(
      log,
      await writeFileAtomic(item.script, item.content, undefined, backups),
      item.script,
    );
    const rc = (await readIfExists(item.rcFile))?.toString('utf8') ?? '';
    const result = await writeFileAtomic(
      item.rcFile,
      upsertSourceLine(rc, item.script),
      undefined,
      backups,
    );
    logWrite(log, result, item.rcFile);
  }
}
