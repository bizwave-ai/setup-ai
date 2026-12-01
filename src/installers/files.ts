import { readFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import type { Agent, FilesItem, HookSpec } from '../catalog/types.ts';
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

/** Codex reads Claude's hook format from its own file; oh-my-pi gets it through the adapter. */
const LAYOUT: Readonly<Record<Agent, { instructions: string; hooks: string }>> = {
  claude: { instructions: 'CLAUDE.md', hooks: 'settings.json' },
  codex: { instructions: 'AGENTS.md', hooks: 'hooks.json' },
  omp: { instructions: 'AGENTS.md', hooks: 'claude-hooks.json' },
};

const OMP_ADAPTER = { from: 'omp/claude-hooks.ts', to: 'hooks/pre/claude-hooks.ts' };

function settingsPatch(item: FilesItem, target: Target): SettingsPatch | undefined {
  const statusLine = target.agent === 'claude' ? item.statusLine : undefined;
  if (!item.hooks?.length && !statusLine) return undefined;
  return {
    hooks: item.hooks?.map((hook) => resolveHook(hook, target)),
    statusLine: statusLine && scriptPath(statusLine.script, target),
  };
}

/** Other agents have no use for Claude's rules, styles or status line, only for hook scripts. */
function copies(item: FilesItem, target: Target): { from: string; to: string }[] {
  const scripts = new Set((item.hooks ?? []).map((hook) => hook.script));
  const files = target.agent === 'claude' ? item.files : item.files.filter((f) => scripts.has(f));
  const list = files.map((file) => ({ from: file, to: file }));
  if (target.agent === 'omp' && scripts.size > 0) list.push(OMP_ADAPTER);
  return list;
}

function isExecutable(file: string): boolean {
  return file.startsWith('hooks/') || file.endsWith('.sh');
}

export class FileInstaller implements Installer<FilesItem> {
  plan(item: FilesItem, target: Target): Change[] {
    const layout = LAYOUT[target.agent];
    const changes: Change[] = copies(item, target).map(({ to }) => ({
      type: 'write-file',
      path: join(target.dir, to),
    }));
    if (item.claudeMd?.length) {
      changes.push({
        type: 'compose-claude-md',
        path: join(target.dir, layout.instructions),
        sections: item.claudeMd.map(sectionId),
      });
    }
    const patch = settingsPatch(item, target);
    if (patch) {
      const entries = (item.hooks ?? []).map(
        (hook) => `${hook.event}${hook.matcher ? `(${hook.matcher})` : ''} → ${hook.script}`,
      );
      if (patch.statusLine) entries.push(`statusLine → ${item.statusLine?.script}`);
      changes.push({ type: 'merge-settings', path: join(target.dir, layout.hooks), entries });
    }
    return changes;
  }

  async install(item: FilesItem, target: Target, { log, backups }: InstallContext): Promise<void> {
    const layout = LAYOUT[target.agent];
    for (const { from, to } of copies(item, target)) {
      const content = await readFile(new URL(from, PAYLOAD_DIR));
      const path = join(target.dir, to);
      const result = await writeFileAtomic(
        path,
        content,
        isExecutable(to) ? 0o755 : undefined,
        backups,
      );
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
      const path = join(target.dir, layout.instructions);
      log(`${await updateClaudeMd(path, sections, backups)}: ${path}`);
    }

    const patch = settingsPatch(item, target);
    if (patch) {
      const path = join(target.dir, layout.hooks);
      const result = await updateSettingsFile(path, patch, backups);
      log(`${result}: ${path}`);
      if (target.agent === 'codex' && result !== 'unchanged') {
        log('Codex runs new or changed hooks only after you trust them in /hooks');
      }
    }
  }
}
