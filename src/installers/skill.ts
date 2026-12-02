import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { NonZeroExitError } from 'tinyexec';
import type { Command, SkillItem } from '../catalog/types.ts';
import { capture } from '../exec.ts';
import type { Target } from '../target.ts';
import type { Change, InstallContext, Installer } from './types.ts';

const DETAIL_LIMIT = 600;

export class SkillInstaller implements Installer<SkillItem> {
  plan(item: SkillItem, target: Target): Change[] {
    return [{ type: 'run', ...addSkill(item, target) }];
  }

  async install(item: SkillItem, target: Target, { log, signal }: InstallContext): Promise<void> {
    if (existsSync(join(target.dir, 'skills', item.skill))) {
      log(`skill ${item.skill} is already installed`);
      return;
    }
    try {
      await capture(addSkill(item, target), { cwd: target.projectDir, env: target.env, signal });
    } catch (error) {
      if (error instanceof NonZeroExitError) throw skillFailure(error);
      throw error;
    }
  }
}

function addSkill(item: SkillItem, target: Target): Command {
  // The skills CLI installs Codex's skills into ~/.agents/skills, which oh-my-pi reads too.
  const agent = target.agent === 'claude' ? 'claude-code' : 'codex';
  return {
    cmd: 'pnpm',
    args: ['dlx', 'skills', 'add', item.source, '-g', '-a', agent, '-s', item.skill, '-y'],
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
