import { existsSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { NonZeroExitError } from 'tinyexec';
import type { Command, SkillItem } from '../catalog/types.ts';
import { capture } from '../exec.ts';
import { BACKUP_SUFFIX, copyBackup, trackExistingBackup } from '../fs.ts';
import { assertProjectWrites } from '../project-boundary.ts';
import type { Target } from '../target.ts';
import { t } from '../ui/locale.ts';
import type { Change, InstallContext, Installer } from './types.ts';

const DETAIL_LIMIT = 600;
const PROJECT_SKILLS_CLI = 'skills@1.13.1';
const lockfile = (target: Target) => join(target.projectDir, 'skills-lock.json');

function skillDir(item: SkillItem, target: Target) {
  return join(target.dir, 'skills', installedName(item.skill));
}

/** The directory name the skills CLI derives from a skill's name. */
function installedName(skill: string): string {
  const name = skill.toLowerCase().normalize('NFC');
  const allowed = /[a-z0-9]/.test(name) ? /[^a-z0-9._]+/g : /[^\p{L}\p{M}\p{N}]+/gu;
  return (
    name
      .replace(allowed, '-')
      .replace(/^[.-]+|[.-]+$/g, '')
      .slice(0, 255) || 'unnamed-skill'
  );
}

function projectWrites(item: SkillItem, target: Target): string[] {
  return [join(skillDir(item, target), 'SKILL.md'), lockfile(target)];
}

export class SkillInstaller implements Installer<SkillItem> {
  plan(item: SkillItem, target: Target): Change[] {
    const changes: Change[] = [{ type: 'run', ...addSkill(item, target) }];
    if (target.scope === 'project') {
      changes.push(
        ...projectWrites(item, target).map((path): Change => ({ type: 'write-file', path })),
      );
    }
    return changes;
  }

  async install(
    item: SkillItem,
    target: Target,
    { log, signal, backups }: InstallContext,
  ): Promise<void> {
    const local = target.scope === 'project';
    if (local) assertProjectWrites(target.projectDir, projectWrites(item, target));
    const installed = local ? join(skillDir(item, target), 'SKILL.md') : skillDir(item, target);
    if (existsSync(installed)) {
      if (local) await trackExistingBackup(lockfile(target), backups);
      log(
        t(
          `Skill ${item.skill} jest już zainstalowany.`,
          `skill ${item.skill} is already installed`,
        ),
        'unchanged',
      );
      return;
    }
    if (local && backups && existsSync(lockfile(target))) {
      const file = realpathSync(lockfile(target));
      const backup = file + BACKUP_SUFFIX;
      await copyBackup(file, backup);
      backups.add(backup);
    }
    try {
      await capture(addSkill(item, target), { cwd: target.projectDir, env: target.env, signal });
    } catch (error) {
      if (error instanceof NonZeroExitError) throw skillFailure(error);
      throw error;
    }
    if (local && !existsSync(installed)) {
      throw new Error(
        t(
          `CLI skills nie zainstalowało skilla ${item.skill} w ${installed}`,
          `The skills CLI did not install ${item.skill} at ${installed}`,
        ),
      );
    }
  }
}

function addSkill(item: SkillItem, target: Target): Command {
  // Codex and oh-my-pi use the same .agents/skills location.
  const agent = target.agent === 'claude' ? 'claude-code' : 'codex';
  const options = ['-a', agent, '-s', item.skill, '-y'];
  if (target.scope === 'global') {
    return { cmd: 'pnpm', args: ['dlx', 'skills', 'add', item.source, '-g', ...options] };
  }
  // Pin the CLI whose project layout we validate. A user's config can change its default scope.
  return {
    cmd: 'pnpm',
    args: [
      'dlx',
      PROJECT_SKILLS_CLI,
      'add',
      item.source,
      ...options,
      '--no-config',
      '--no-gitignore',
      '--copy',
    ],
  };
}

function skillFailure(error: NonZeroExitError): Error {
  const reason =
    error.signalCode === null
      ? `pnpm dlx skills exited with status ${error.exitCode}`
      : `pnpm dlx skills was killed by ${error.signalCode}`;
  const line = lastNonblankLine(error.output?.stderr) || lastNonblankLine(error.output?.stdout);
  const detail = line.length > DETAIL_LIMIT ? `${line.slice(0, DETAIL_LIMIT)}…` : line;
  return new Error(detail ? `${reason}: ${detail}` : reason, { cause: error });
}

function lastNonblankLine(output: string | undefined): string {
  const text = stripVTControlCharacters(output ?? '').trimEnd();
  const lastLineBreak = Math.max(text.lastIndexOf('\n'), text.lastIndexOf('\r'));
  return text.slice(lastLineBreak + 1).trimStart();
}
