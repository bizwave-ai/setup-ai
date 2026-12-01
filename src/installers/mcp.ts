import { isDeepStrictEqual } from 'node:util';
import type { McpItem } from '../catalog/types.ts';
import { exec } from '../exec.ts';
import { readIfExists, trackExistingBackup, writeFileAtomic } from '../fs.ts';
import type { Target } from '../target.ts';
import { tableAt, upsertTable } from '../toml.ts';
import type { Change, InstallContext, Installer } from './types.ts';

type Json = Record<string, unknown>;

async function readJson(path: string): Promise<Json | undefined> {
  const raw = await readIfExists(path);
  if (!raw) return undefined;
  try {
    return JSON.parse(raw.toString('utf8')) as Json;
  } catch (error) {
    throw new Error(`${path} is not valid JSON; fix it and run again`, { cause: error });
  }
}

function headerValues(item: McpItem): { headers: Record<string, string>; missing: string[] } {
  const headers: Record<string, string> = {};
  const missing: string[] = [];
  for (const [header, spec] of Object.entries(item.server.headers ?? {})) {
    const value = process.env[spec.env];
    if (value) headers[header] = `${spec.prefix ?? ''}${value}`;
    else if (!spec.optional) missing.push(spec.env);
  }
  return { headers, missing };
}

/** Headers whose variable is set, or required; an optional key left unset stays out. */
function wantedHeaders(item: McpItem) {
  return Object.entries(item.server.headers ?? {}).filter(
    ([, spec]) => !spec.optional || process.env[spec.env],
  );
}

/** Codex and oh-my-pi read the key from the environment at start-up, so the file holds no secret. */
function remindOfVars(item: McpItem, agent: string, log: (line: string) => void): void {
  const unset = wantedHeaders(item)
    .map(([, spec]) => spec.env)
    .filter((name) => !process.env[name]);
  if (unset.length > 0) {
    const vars = unset.map((name) => `$${name}`).join(', ');
    log(`${agent} reads ${vars} when it starts; set it in the environment ${agent} runs in`);
  }
}

function codexTable(item: McpItem): Json {
  const table: Json = { url: item.server.url };
  const envHeaders: Record<string, string> = {};
  for (const [header, spec] of wantedHeaders(item)) {
    if (header === 'Authorization' && spec.prefix === 'Bearer ') {
      table.bearer_token_env_var = spec.env;
    } else if (!spec.prefix) {
      envHeaders[header] = spec.env;
    } else {
      throw new Error(`Codex cannot prefix header ${header} with ${JSON.stringify(spec.prefix)}`);
    }
  }
  if (Object.keys(envHeaders).length > 0) table.env_http_headers = envHeaders;
  return table;
}

function ompServer(item: McpItem): Json {
  const headers = Object.fromEntries(
    wantedHeaders(item).map(([header, spec]) => [header, `${spec.prefix ?? ''}\${${spec.env}}`]),
  );
  return {
    type: 'http',
    url: item.server.url,
    ...(Object.keys(headers).length > 0 ? { headers } : {}),
  };
}

export class McpInstaller implements Installer<McpItem> {
  plan(item: McpItem): Change[] {
    const { name, url, headers = {} } = item.server;
    const secretVars = Object.values(headers).map((header) => header.env);
    return [{ type: 'register-mcp-server', name, url, secretVars }];
  }

  install(item: McpItem, target: Target, ctx: InstallContext): Promise<void> {
    switch (target.agent) {
      case 'claude':
        return this.installClaude(item, target, ctx);
      case 'codex':
        return this.installCodex(item, target, ctx);
      case 'omp':
        return this.installOmp(item, target, ctx);
    }
  }

  private async installClaude(
    item: McpItem,
    target: Target,
    { log, signal }: InstallContext,
  ): Promise<void> {
    const { name, url } = item.server;
    const current = (await readJson(target.mcpConfig))?.mcpServers as Json | undefined;
    const existing = current?.[name] as Json | undefined;
    const { headers, missing } = headerValues(item);

    if (missing.length > 0) {
      const vars = missing.map((v) => `$${v}`).join(', ');
      if (existing?.url === url) {
        log(`${name} is already registered; set ${vars} to update its key`);
        return;
      }
      throw new Error(`set ${vars} to register ${name}`);
    }

    // Fields the user added, such as alwaysLoad, stay.
    const next = {
      ...existing,
      type: 'http',
      url,
      ...(Object.keys(headers).length > 0 ? { headers } : {}),
    };
    if (existing && isDeepStrictEqual(existing, next)) {
      log(`${name} is already registered`);
      return;
    }

    const options = { cwd: target.projectDir, env: target.env, signal };
    if (existing) {
      await exec({ cmd: 'claude', args: ['mcp', 'remove', '-s', 'user', name] }, options);
    }
    await exec(
      { cmd: 'claude', args: ['mcp', 'add-json', '-s', 'user', name, '-'] },
      { ...options, stdin: JSON.stringify(next) },
    );
    log(`${existing ? 'updated' : 'registered'} ${name}`);
  }

  private async installCodex(item: McpItem, target: Target, { log, backups }: InstallContext) {
    const { name } = item.server;
    const doc = (await readIfExists(target.mcpConfig))?.toString('utf8') ?? '';
    const existing = tableAt(doc, 'mcp_servers', name);
    const next = { ...existing, ...codexTable(item) };
    // smol-toml builds prototype-less objects, which isDeepStrictEqual tells apart from plain ones.
    if (existing && JSON.stringify(existing) === JSON.stringify(next)) {
      await trackExistingBackup(target.mcpConfig, backups);
      log(`${name} is already registered`);
    } else {
      await writeFileAtomic(
        target.mcpConfig,
        upsertTable(doc, 'mcp_servers', name, next),
        undefined,
        backups,
      );
      log(`${existing ? 'updated' : 'registered'} ${name} in ${target.mcpConfig}`);
    }
    remindOfVars(item, 'Codex', log);
  }

  private async installOmp(item: McpItem, target: Target, { log, backups }: InstallContext) {
    const { name } = item.server;
    const config = (await readJson(target.mcpConfig)) ?? {};
    const servers = (config.mcpServers ?? {}) as Json;
    const existing = servers[name] as Json | undefined;
    const next = { ...existing, ...ompServer(item) };
    if (existing && isDeepStrictEqual(existing, next)) {
      await trackExistingBackup(target.mcpConfig, backups);
      log(`${name} is already registered`);
    } else {
      const doc = { ...config, mcpServers: { ...servers, [name]: next } };
      await writeFileAtomic(
        target.mcpConfig,
        `${JSON.stringify(doc, null, 2)}\n`,
        undefined,
        backups,
      );
      log(`${existing ? 'updated' : 'registered'} ${name} in ${target.mcpConfig}`);
    }
    remindOfVars(item, 'oh-my-pi', log);
  }
}
