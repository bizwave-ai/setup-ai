import { readFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import type { FilesItem, HookSpec } from '../catalog/types.ts';
import { sectionId, updateClaudeMd } from '../claude-md.ts';
import { writeFileAtomic } from '../fs.ts';
import { type ResolvedHook, type SettingsPatch, updateSettingsFile } from '../settings.ts';
import { PAYLOAD_DIR, type Target } from '../target.ts';
import type { Change, InstallContext, Installer } from './types.ts';

/** Global paths are absolute so they work for any `CLAUDE_CONFIG_DIR`; project paths stay portable. */
export function scriptPath(script: string, target: Target): string {
  return target.scope === 'global'
    ? `"${join(target.dir, script)}"`
    : `"$CLAUDE_PROJECT_DIR"/.claude/${script}`;
}

function resolveHook(hook: HookSpec, target: Target): ResolvedHook {
  const path = scriptPath(hook.script, target);
  return {
    event: hook.event,
    matcher: hook.matcher,
    command: hook.run ? `${hook.run} ${path}` : path,
    timeout: hook.timeout,
    replaces: hook.replaces,
  };
}

function settingsPatch(item: FilesItem, target: Target): SettingsPatch | undefined {
  if (!item.hooks?.length && !item.statusLine) return undefined;
  return {
    hooks: item.hooks?.map((hook) => resolveHook(hook, target)),
    statusLine: item.statusLine && scriptPath(item.statusLine.script, target),
  };
}

function isExecutable(file: string): boolean {
  return file.startsWith('hooks/') || file.endsWith('.sh');
}

export class FileInstaller implements Installer<FilesItem> {
  plan(item: FilesItem, target: Target): Change[] {
    const changes: Change[] = item.files.map((file) => ({
      type: 'write-file',
      path: join(target.dir, file),
    }));
    if (item.claudeMd?.length) {
      changes.push({
        type: 'compose-claude-md',
        path: join(target.dir, 'CLAUDE.md'),
        sections: item.claudeMd.map(sectionId),
      });
    }
    const patch = settingsPatch(item, target);
    if (patch) {
      const entries = (item.hooks ?? []).map(
        (hook) => `${hook.event}${hook.matcher ? `(${hook.matcher})` : ''} → ${hook.script}`,
      );
      if (item.statusLine) entries.push(`statusLine → ${item.statusLine.script}`);
      changes.push({ type: 'merge-settings', path: join(target.dir, 'settings.json'), entries });
    }
    return changes;
  }

  async install(item: FilesItem, target: Target, { log }: InstallContext): Promise<void> {
    for (const file of item.files) {
      const content = await readFile(new URL(file, PAYLOAD_DIR));
      const path = join(target.dir, file);
      const result = await writeFileAtomic(path, content, isExecutable(file) ? 0o755 : undefined);
      log(`${result}: ${path}`);
    }

    if (item.claudeMd?.length) {
      const sections = await Promise.all(
        item.claudeMd.map(async (fragment) => ({
          id: sectionId(fragment),
          // Absolute paths are the user's own fragments from a --config profile.
          body: await readFile(
            isAbsolute(fragment) ? fragment : new URL(fragment, PAYLOAD_DIR),
            'utf8',
          ),
        })),
      );
      const path = join(target.dir, 'CLAUDE.md');
      log(`${await updateClaudeMd(path, sections)}: ${path}`);
    }

    const patch = settingsPatch(item, target);
    if (patch) {
      const path = join(target.dir, 'settings.json');
      log(`${await updateSettingsFile(path, patch)}: ${path}`);
    }
  }
}
