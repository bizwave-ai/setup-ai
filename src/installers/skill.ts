import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Command, SkillItem } from '../catalog/types.ts';
import { exec } from '../exec.ts';
import type { Target } from '../target.ts';
import type { Change, InstallContext, Installer } from './types.ts';

function addSkill(item: SkillItem, target: Target): Command {
  // The skills CLI installs Codex's skills into ~/.agents/skills, which oh-my-pi reads too.
  const agent = target.agent === 'claude' ? 'claude-code' : 'codex';
  return {
    cmd: 'pnpm',
    args: ['dlx', 'skills', 'add', item.source, '-g', '-a', agent, '-s', item.skill, '-y'],
  };
}

export class SkillInstaller implements Installer<SkillItem> {
  plan(item: SkillItem, target: Target): Change[] {
    return [{ type: 'run', ...addSkill(item, target) }];
  }

  async install(item: SkillItem, target: Target, { log, signal }: InstallContext): Promise<void> {
    if (existsSync(join(target.dir, 'skills', item.skill))) {
      log(`skill ${item.skill} is already installed`);
      return;
    }
    const options = { cwd: target.projectDir, env: target.env, signal, onLine: log };
    await exec(addSkill(item, target), options);
  }
}
