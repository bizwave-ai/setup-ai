import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Command, SkillItem } from '../catalog/types.ts';
import { exec } from '../exec.ts';
import type { Target } from '../target.ts';
import type { Change, InstallContext, Installer } from './types.ts';

function addSkill(item: SkillItem): Command {
  return {
    cmd: 'pnpm',
    args: ['dlx', 'skills', 'add', item.source, '-g', '-a', 'claude-code', '-s', item.skill, '-y'],
  };
}

export class SkillInstaller implements Installer<SkillItem> {
  plan(item: SkillItem): Change[] {
    return [{ type: 'run', ...addSkill(item) }];
  }

  async install(item: SkillItem, target: Target, { log, signal }: InstallContext): Promise<void> {
    if (existsSync(join(target.dir, 'skills', item.skill))) {
      log(`skill ${item.skill} is already installed`);
      return;
    }
    await exec(addSkill(item), { cwd: target.projectDir, env: target.env, signal, onLine: log });
  }
}
