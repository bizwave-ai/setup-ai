import { homedir } from 'node:os';
import { join } from 'node:path';
import type { Scope } from './catalog/types.ts';

export interface Target {
  scope: Scope;
  /** The Claude config dir this scope writes to: `~/.claude` or `<project>/.claude`. */
  dir: string;
  projectDir: string;
  /** Claude Code's user state, which holds user-scope MCP servers. */
  userState: string;
}

export function globalConfigDir(env: NodeJS.ProcessEnv = process.env): string {
  return env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude');
}

function userStatePath(env: NodeJS.ProcessEnv): string {
  return env.CLAUDE_CONFIG_DIR
    ? join(env.CLAUDE_CONFIG_DIR, '.claude.json')
    : join(homedir(), '.claude.json');
}

export function resolveTarget(
  scope: Scope,
  projectDir: string,
  env: NodeJS.ProcessEnv = process.env,
): Target {
  return {
    scope,
    projectDir,
    userState: userStatePath(env),
    dir: scope === 'global' ? globalConfigDir(env) : join(projectDir, '.claude'),
  };
}

export const PAYLOAD_DIR = new URL('../payload/', import.meta.url);
