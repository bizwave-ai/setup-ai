import { existsSync, readdirSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import type { Scope } from './catalog/types.ts';

/** Variables for the `claude` commands run against a target; `undefined` removes one. */
export type TargetEnv = Readonly<Record<string, string | undefined>>;

export interface Target {
  scope: Scope;
  /** The Claude config dir this target writes to: `~/.claude`, a ccs instance or `<project>/.claude`. */
  dir: string;
  projectDir: string;
  /** Claude Code's user state, which holds user-scope MCP servers. */
  userState: string;
  /** Points `claude` at this config dir. */
  env: TargetEnv;
  /** The config dir's name in the plan, such as a ccs instance. */
  name?: string;
}

export interface ConfigDir {
  name: string;
  dir: string;
  env: TargetEnv;
  userState: string;
}

function homeOf(env: NodeJS.ProcessEnv): string {
  return env.HOME || homedir();
}

function sameDir(a: string, b: string): boolean {
  try {
    return realpathSync(a) === realpathSync(b);
  } catch {
    return a === b;
  }
}

/**
 * Every Claude config dir on this machine: the default one (or `$CLAUDE_CONFIG_DIR`) and each
 * ccs instance. ccs keeps plugins and MCP servers per instance, so each needs its own install.
 */
export function findConfigDirs(env: NodeJS.ProcessEnv = process.env): ConfigDir[] {
  const home = homeOf(env);
  const dirs: ConfigDir[] = [];
  if (env.CLAUDE_CONFIG_DIR) {
    const dir = env.CLAUDE_CONFIG_DIR;
    dirs.push({
      name: basename(dir),
      dir,
      env: { CLAUDE_CONFIG_DIR: dir },
      userState: join(dir, '.claude.json'),
    });
  } else {
    dirs.push({
      name: 'default',
      dir: join(home, '.claude'),
      env: { CLAUDE_CONFIG_DIR: undefined },
      userState: join(home, '.claude.json'),
    });
  }

  const instances = join(home, '.ccs', 'instances');
  if (!existsSync(instances)) return dirs;
  for (const entry of readdirSync(instances, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
    const dir = join(instances, entry.name);
    if (dirs.some((known) => sameDir(known.dir, dir))) continue;
    dirs.push({
      name: entry.name,
      dir,
      env: { CLAUDE_CONFIG_DIR: dir },
      userState: join(dir, '.claude.json'),
    });
  }
  return dirs;
}

/**
 * Where files for a config dir go: the dir its settings.json really lives in. ccs instances
 * usually symlink settings.json, CLAUDE.md and rules/ to one shared dir, and hooks registered
 * once per instance in that shared settings.json would run once per instance.
 */
export function filesDir(dir: string): string {
  try {
    return dirname(realpathSync(join(dir, 'settings.json')));
  } catch {
    return dir;
  }
}

export function globalTarget(config: ConfigDir, projectDir: string): Target {
  return {
    scope: 'global',
    projectDir,
    dir: config.dir,
    userState: config.userState,
    env: config.env,
    name: config.name,
  };
}

export function resolveTarget(
  scope: Scope,
  projectDir: string,
  env: NodeJS.ProcessEnv = process.env,
): Target {
  const [current] = findConfigDirs(env);
  if (!current) throw new Error('no Claude config dir found');
  if (scope === 'global') return globalTarget(current, projectDir);
  return {
    scope: 'project',
    projectDir,
    dir: join(projectDir, '.claude'),
    userState: current.userState,
    env: {},
  };
}

export const PAYLOAD_DIR = new URL('../payload/', import.meta.url);
