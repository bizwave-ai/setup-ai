import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, resolve } from 'node:path';
import type {
  CategoryId,
  FilesItem,
  Item,
  McpItem,
  McpServer,
  SkillItem,
} from './catalog/types.ts';
import { CATEGORY_IDS, isCategoryId } from './selection.ts';

/** A user's own selections and items, kept outside this repo. */
export interface Profile {
  only?: CategoryId[];
  global?: CategoryId[];
  instances?: string[];
  embedding?: string;
  items: Item[];
}

interface ProfileFile {
  only?: unknown;
  global?: unknown;
  instances?: unknown;
  embedding?: unknown;
  claudeMd?: unknown;
  mcpServers?: unknown;
  skills?: unknown;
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

const personal = { category: 'personal', scopes: ['global'] } as const;

export function parseProfile(raw: string, path: string, home = homedir()): Profile {
  let data: ProfileFile;
  try {
    data = JSON.parse(raw) as ProfileFile;
  } catch (error) {
    throw new Error(`${path} is not valid JSON`, { cause: error });
  }
  const from = (file: string) => resolve(dirname(path), file.replace(/^~(?=\/|$)/, home));

  const fragments = strings(path, 'claudeMd', data.claudeMd) ?? [];
  const claudeMd: FilesItem[] = fragments.length
    ? [
        {
          ...personal,
          kind: 'files',
          id: 'personal-claude-md',
          label: `Your CLAUDE.md sections: ${fragments.map((f) => basename(f, '.md')).join(', ')}`,
          files: [],
          claudeMd: fragments.map(from),
        },
      ]
    : [];

  const servers: McpItem[] = list(path, 'mcpServers', data.mcpServers).map((server) => {
    if (typeof server.name !== 'string' || typeof server.url !== 'string') {
      fail(path, 'every MCP server needs a name and a url');
    }
    return {
      ...personal,
      kind: 'mcp',
      id: `mcp-${server.name}`,
      label: `MCP server ${server.name}`,
      server: server as unknown as McpServer,
    };
  });

  const skills: SkillItem[] = list(path, 'skills', data.skills).map((skill) => {
    if (typeof skill.source !== 'string' || typeof skill.name !== 'string') {
      fail(path, 'every skill needs a source and a name');
    }
    return {
      ...personal,
      kind: 'skill',
      id: `skill-${skill.name}`,
      label: `Skill ${skill.name} (${skill.source})`,
      source: skill.source,
      skill: skill.name,
    };
  });

  return {
    only: categories(path, 'only', data.only),
    global: categories(path, 'global', data.global),
    instances: strings(path, 'instances', data.instances),
    embedding: text(path, 'embedding', data.embedding),
    items: [...claudeMd, ...servers, ...skills],
  };
}

export async function loadProfile(path: string): Promise<Profile> {
  return parseProfile(await readFile(path, 'utf8'), resolve(path));
}
