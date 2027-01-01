import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { ALL_AGENTS, RULE_IDS } from './catalog/catalog.ts';
import type {
  Agent,
  CategoryId,
  Item,
  McpItem,
  McpServer,
  PluginItem,
  SkillItem,
} from './catalog/types.ts';
import {
  CATEGORY_IDS,
  isCategoryId,
  type PlacementOptions,
  validatePlacement,
} from './selection.ts';

/** A user's own selections and items, kept outside this repo. */
export interface Profile extends PlacementOptions {
  only?: CategoryId[];
  rules?: string[];
  global?: CategoryId[];
  instances?: string[];
  embedding?: string;
  items: Item[];
}

interface ProfileFile {
  agents?: unknown;
  scope?: unknown;
  globalItems?: unknown;
  projectItems?: unknown;
  only?: unknown;
  rules?: unknown;
  global?: unknown;
  instances?: unknown;
  embedding?: unknown;
  mcpServers?: unknown;
  skills?: unknown;
  plugins?: unknown;
}

function fail(path: string, message: string): never {
  throw new Error(`${path}: ${message}`);
}

function strings(path: string, key: string, value: unknown): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || !value.every((v) => typeof v === 'string')) {
    fail(path, `${key} must be a list of strings`);
  }
  return value;
}

function text(path: string, key: string, value: unknown): string | undefined {
  if (value !== undefined && typeof value !== 'string') fail(path, `${key} must be a string`);
  return value;
}

function categories(path: string, key: string, value: unknown): CategoryId[] | undefined {
  const ids = strings(path, key, value);
  const unknown = ids?.filter((id) => !isCategoryId(id)) ?? [];
  if (unknown.length > 0) {
    fail(path, `unknown ${key} ${unknown.join(', ')}; choose from ${CATEGORY_IDS.join(', ')}`);
  }
  return ids as CategoryId[] | undefined;
}

function list(path: string, key: string, value: unknown): Record<string, unknown>[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || !value.every((v) => v && typeof v === 'object')) {
    fail(path, `${key} must be a list of objects`);
  }
  return value;
}

function checkHeaders(path: string, server: string, headers: unknown): void {
  if (headers === undefined) return;
  if (!headers || typeof headers !== 'object' || Array.isArray(headers)) {
    fail(path, `MCP server ${server}: headers must be an object`);
  }
  for (const [header, spec] of Object.entries(headers)) {
    const { env, prefix } = (spec ?? {}) as { env?: unknown; prefix?: unknown };
    if (typeof env !== 'string' || (prefix !== undefined && typeof prefix !== 'string')) {
      fail(path, `MCP server ${server}: header ${header} needs an env variable name`);
    }
  }
}

function agentList(
  path: string,
  what: string,
  value: unknown,
  fallback: readonly Agent[] = ALL_AGENTS,
): readonly Agent[] {
  const names = strings(path, `${what}: agents`, value);
  if (!names) return fallback;
  const unknown = names.filter((name) => !(ALL_AGENTS as readonly string[]).includes(name));
  if (unknown.length > 0) {
    fail(
      path,
      `${what}: unknown agents ${unknown.join(', ')}; choose from ${ALL_AGENTS.join(', ')}`,
    );
  }
  return names as Agent[];
}

const personal = { category: 'personal', scopes: ['global'] } as const;

export function parseProfile(raw: string, path: string): Profile {
  let data: ProfileFile;
  try {
    data = JSON.parse(raw) as ProfileFile;
  } catch (error) {
    throw new Error(`${path} is not valid JSON`, { cause: error });
  }

  const servers: McpItem[] = list(path, 'mcpServers', data.mcpServers).map((server) => {
    if (typeof server.name !== 'string' || typeof server.url !== 'string') {
      fail(path, 'every MCP server needs a name and a url');
    }
    checkHeaders(path, server.name, server.headers);
    const { agents, ...spec } = server;
    return {
      ...personal,
      kind: 'mcp',
      scopes: ['global', 'project'],
      id: `mcp-${server.name}`,
      label: `MCP server ${server.name}`,
      agents: agentList(path, `MCP server ${server.name}`, agents),
      server: spec as unknown as McpServer,
    };
  });

  const skills: SkillItem[] = list(path, 'skills', data.skills).map((skill) => {
    if (typeof skill.source !== 'string' || typeof skill.name !== 'string') {
      fail(path, 'every skill needs a source and a name');
    }
    return {
      ...personal,
      kind: 'skill',
      scopes: ['global', 'project'],
      id: `skill-${skill.name}`,
      label: `Skill ${skill.name} (${skill.source})`,
      agents: agentList(path, `skill ${skill.name}`, skill.agents),
      source: skill.source,
      skill: skill.name,
    };
  });

  const plugins: PluginItem[] = list(path, 'plugins', data.plugins).map((entry) => {
    const { name, source } = (entry.marketplace ?? {}) as { name?: unknown; source?: unknown };
    if (
      typeof entry.plugin !== 'string' ||
      typeof name !== 'string' ||
      typeof source !== 'string'
    ) {
      fail(path, 'every plugin needs a plugin name and a marketplace with a name and a source');
    }
    const id = `${entry.plugin}@${name}`;
    const agents = agentList(path, `plugin ${id}`, entry.agents, ['claude', 'omp']);
    if (agents.includes('codex')) {
      fail(path, `plugin ${id}: Codex plugins are not supported; leave codex out of agents`);
    }
    return {
      ...personal,
      kind: 'plugin',
      id: `plugin-${id}`,
      label: `Plugin ${id}`,
      agents,
      plugin: entry.plugin,
      marketplace: { name, source },
    };
  });

  const rules = strings(path, 'rules', data.rules);
  const unknown = rules?.filter((id) => !RULE_IDS.includes(id)) ?? [];
  if (unknown.length > 0) {
    fail(path, `unknown rules ${unknown.join(', ')}; choose from ${RULE_IDS.join(', ')}`);
  }
  const items = [...servers, ...skills, ...plugins];
  const placement: PlacementOptions = {
    agents: data.agents === undefined ? undefined : agentList(path, 'profile', data.agents),
    scope: text(path, 'scope', data.scope) as PlacementOptions['scope'],
    globalItems: strings(path, 'globalItems', data.globalItems),
    projectItems: strings(path, 'projectItems', data.projectItems),
  };
  validatePlacement(placement, items, path);

  return {
    ...placement,
    only: categories(path, 'only', data.only),
    rules,
    global: categories(path, 'global', data.global),
    instances: strings(path, 'instances', data.instances),
    embedding: text(path, 'embedding', data.embedding),
    items,
  };
}

export async function loadProfile(path: string): Promise<Profile> {
  return parseProfile(await readFile(path, 'utf8'), resolve(path));
}
