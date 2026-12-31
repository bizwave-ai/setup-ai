import { existsSync, readdirSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import type { Agent, Scope } from './catalog/types.ts';

/** Variables for the `claude` commands run against a target; `undefined` removes one. */
export type TargetEnv = Readonly<Record<string, string | undefined>>;

export interface Target {
  agent: Agent;
  scope: Scope;
  /** The config dir this target writes to: `~/.claude`, a ccs instance, `<project>/.claude`, `~/.codex` or `~/.omp/agent`. */
  dir: string;
  projectDir: string;
  /** MCP configuration file for this agent and scope. */
  mcpConfig: string;
  /** Points `claude` at this config dir. */
  env: TargetEnv;
  /** The config dir's name in the plan, such as a ccs instance. */
  name?: string;
  /** `~/.agents`, where Codex and oh-my-pi get the rules they cannot load from `dir`. */
  agentsDir?: string;
  strictProject?: boolean;
  projectDocument?: {
    agents?: readonly Agent[];
    path: string;
    shared: boolean;
    nativeClaude: boolean;
  };
}

export interface ConfigDir {
  agent: Agent;
  name: string;
  dir: string;
  env: TargetEnv;
  mcpConfig: string;
}

export function homeOf(env: NodeJS.ProcessEnv): string {
  return env.HOME || homedir();
}

export function setupAiConfigDir(env: NodeJS.ProcessEnv): string {
  return join(env.XDG_CONFIG_HOME || join(homeOf(env), '.config'), 'setup-ai');
}

function sameDir(a: string, b: string): boolean {
  try {
    return realpathSync(a) === realpathSync(b);
  } catch {
    return a === b;
  }
}

export function isHomeDir(dir: string, env: NodeJS.ProcessEnv = process.env): boolean {
  return sameDir(dir, homeOf(env));
}

/**
 * Every agent config dir on this machine. Claude's come first: the default one (or
 * `$CLAUDE_CONFIG_DIR`) and each ccs instance, since ccs keeps plugins and MCP servers per
 * instance. Codex and oh-my-pi follow when their dir exists or `explicitAgents` names them.
 */
export function findConfigDirs(
  env: NodeJS.ProcessEnv = process.env,
  explicitAgents: readonly Agent[] = [],
): ConfigDir[] {
  const home = homeOf(env);
  const dirs: ConfigDir[] = [];
  if (env.CLAUDE_CONFIG_DIR) {
    dirs.push(namedConfigDir(basename(env.CLAUDE_CONFIG_DIR), env.CLAUDE_CONFIG_DIR));
  } else {
    dirs.push({
      agent: 'claude',
      name: 'default',
      dir: join(home, '.claude'),
      env: { CLAUDE_CONFIG_DIR: undefined },
      mcpConfig: join(home, '.claude.json'),
    });
  }

  const instances = join(home, '.ccs', 'instances');
  if (existsSync(instances)) {
    for (const entry of readdirSync(instances, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
      const dir = join(instances, entry.name);
      if (dirs.some((known) => sameDir(known.dir, dir))) continue;
      dirs.push(namedConfigDir(entry.name, dir));
    }
  }

  const codex = env.CODEX_HOME || join(home, '.codex');
  if (explicitAgents.includes('codex') || existsSync(codex)) {
    dirs.push({
      agent: 'codex',
      name: 'codex',
      dir: codex,
      env: {},
      mcpConfig: join(codex, 'config.toml'),
    });
  }
  const omp = env.PI_CODING_AGENT_DIR || join(home, '.omp', 'agent');
  if (explicitAgents.includes('omp') || existsSync(omp)) {
    dirs.push({ agent: 'omp', name: 'omp', dir: omp, env: {}, mcpConfig: join(omp, 'mcp.json') });
  }
  return dirs;
}

function namedConfigDir(name: string, dir: string): ConfigDir {
  return {
    agent: 'claude',
    name,
    dir,
    env: { CLAUDE_CONFIG_DIR: dir },
    mcpConfig: join(dir, '.claude.json'),
  };
}

/**
 * Codex and oh-my-pi share `~/.agents`: both read skills from `skills/`, where the skills CLI
 * puts Codex's, and oh-my-pi reads rules from `rules/`.
 */
export function sharedAgentsDir(env: NodeJS.ProcessEnv = process.env): string {
  return join(homeOf(env), '.agents');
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

/** Where Claude Code finds output styles for a config dir; unlike hooks, nothing in settings.json can point elsewhere. */
export function outputStylesDir(dir: string): string {
  const path = join(dir, 'output-styles');
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

export function globalTarget(config: ConfigDir, projectDir: string): Target {
  return {
    agent: config.agent,
    scope: 'global',
    projectDir,
    dir: config.dir,
    mcpConfig: config.mcpConfig,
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
    agent: 'claude',
    scope: 'project',
    projectDir,
    dir: join(projectDir, '.claude'),
    mcpConfig: join(projectDir, '.mcp.json'),
    env: {},
  };
}

export const PAYLOAD_DIR = new URL('../payload/', import.meta.url);

export function sharesInstructions(first: string, second: string) {
  const a = filesDir(first),
    b = filesDir(second);
  return a === b || sameDir(join(a, 'CLAUDE.md'), join(b, 'CLAUDE.md'));
}
