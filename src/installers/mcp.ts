import { lstat, realpath } from 'node:fs/promises';
import { dirname, isAbsolute, relative, sep } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type { McpItem } from '../catalog/types.ts';
import { exec } from '../exec.ts';
import {
  BACKUP_SUFFIX,
  copyBackup,
  readIfExists,
  resolveLink,
  trackExistingBackup,
  writeFileAtomic,
} from '../fs.ts';
import { readOpp } from '../opp.ts';
import { isHomeDir, type Target } from '../target.ts';
import { tableAt, upsertTable } from '../toml.ts';
import { t } from '../ui/locale.ts';
import type { Change, InstallContext, Installer, Log } from './types.ts';

type Json = Record<string, unknown>;

async function readJson(path: string): Promise<Json | undefined> {
  const raw = await readIfExists(path);
  if (!raw) return undefined;
  try {
    const config = JSON.parse(raw.toString('utf8'));
    if (
      !config ||
      typeof config !== 'object' ||
      Array.isArray(config) ||
      ('mcpServers' in config &&
        (!config.mcpServers ||
          typeof config.mcpServers !== 'object' ||
          Array.isArray(config.mcpServers)))
    )
      throw new Error('Expected an MCP configuration object');
    return config as Json;
  } catch (error) {
    throw new Error(`${path} is not valid JSON; fix it and run again`, { cause: error });
  }
}

function compatibleClaudeServer(item: McpItem, existing?: Json, runtime = false) {
  if (existing?.url !== item.server.url || existing.type !== 'http') return false;
  const headers = existing.headers as Json | undefined;
  return Object.entries(item.server.headers ?? {}).every(([name, spec]) => {
    if (spec.optional) return true;
    const value = headers?.[name];
    const prefix = spec.prefix ?? '';
    return (
      typeof value === 'string' &&
      value.startsWith(prefix) &&
      (runtime || !value.includes('${')) &&
      value.slice(prefix.length).trim().length > 0
    );
  });
}

function headerValues(
  item: McpItem,
  resolved?: ReadonlyMap<string, string>,
): { headers: Record<string, string>; missing: string[] } {
  const headers: Record<string, string> = {};
  const missing: string[] = [];
  for (const [header, spec] of Object.entries(item.server.headers ?? {})) {
    const value = resolved?.get(spec.env) ?? process.env[spec.env]?.trim();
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

/** These agents read the key from the environment at start-up, so the file holds no secret. */
function remindOfVars(item: McpItem, agent: string, log: Log): void {
  const unset = wantedHeaders(item)
    .map(([, spec]) => spec.env)
    .filter((name) => !process.env[name]);
  if (unset.length > 0) {
    const vars = unset.map((name) => `$${name}`).join(', ');
    log(
      t(
        `Ustaw ${vars} przed uruchomieniem ${agent}.`,
        `${agent} reads ${vars} when it starts; set it in the environment ${agent} runs in`,
      ),
      'info',
    );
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

function jsonServer(item: McpItem): Json {
  const headers = Object.fromEntries(
    wantedHeaders(item).map(([header, spec]) => [header, `${spec.prefix ?? ''}\${${spec.env}}`]),
  );
  return {
    type: 'http',
    url: item.server.url,
    ...(Object.keys(headers).length > 0 ? { headers } : {}),
  };
}

async function backedUpServer(config: string, name: string): Promise<Json | undefined> {
  const backup = await readJson((await resolveLink(config)) + BACKUP_SUFFIX);
  return (backup?.mcpServers as Json | undefined)?.[name] as Json | undefined;
}

// The user may point CLAUDE_CONFIG_DIR at a checkout. Keep credential headers outside the project.
async function assertPrivateDestination(target: Target) {
  // A global-only invocation from the home directory has no project.
  if (isHomeDir(target.projectDir)) return;
  const project = await realpath(target.projectDir);
  let ancestor = target.mcpConfig;
  while (true) {
    try {
      const file = await lstat(ancestor);
      if (file.isFile() && file.nlink > 1) break;
      if (file.isSymbolicLink() && ancestor === target.mcpConfig) {
        // Claude can replace a link with a regular file during an atomic save.
        const parent = relative(project, await realpath(dirname(ancestor)));
        if (!isAbsolute(parent) && parent !== '..' && !parent.startsWith(`..${sep}`)) break;
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || dirname(ancestor) === ancestor)
        throw error;
      ancestor = dirname(ancestor);
      continue;
    }
    const path = relative(project, await realpath(ancestor));
    if (isAbsolute(path) || path === '..' || path.startsWith(`..${sep}`)) return;
    break;
  }
  throw new Error(
    t(
      'Wybierz prywatny katalog Claude poza projektem.',
      'Choose a private Claude directory outside the project.',
    ),
  );
}

/** Reads the missing keys through opp, unless the existing registration already works. */
async function resolveHeaders(
  item: McpItem,
  target: Target,
  existing: Json | undefined,
  { oppReferences, signal }: InstallContext,
) {
  const fromEnv = headerValues(item);
  if (!oppReferences || !fromEnv.missing.length || compatibleClaudeServer(item, existing))
    return fromEnv;

  await assertPrivateDestination(target);
  const resolved = new Map<string, string>();
  for (const variable of new Set(fromEnv.missing)) {
    const reference = oppReferences.get(variable);
    if (reference) resolved.set(variable, await readOpp(reference, signal));
  }
  return headerValues(item, resolved);
}

async function replaceRegistration(
  name: string,
  server: Json,
  target: Target,
  { oppReferences, signal }: InstallContext,
  registered: boolean,
) {
  const options = { cwd: target.projectDir, env: target.env, signal, nodePath: false };
  if (registered) {
    // The Claude CLI cannot replace a server atomically. Preserve the pre-run state.
    signal?.throwIfAborted();
    const path = await realpath(target.mcpConfig);
    await copyBackup(path, path + BACKUP_SUFFIX);
    await exec({ cmd: 'claude', args: ['mcp', 'remove', '-s', 'user', name] }, options);
  }

  try {
    await exec(
      { cmd: 'claude', args: ['mcp', 'add-json', '-s', 'user', name, '-'] },
      { ...options, stdin: JSON.stringify(server) },
    );
  } catch (error) {
    if (!oppReferences) throw error;
    signal?.throwIfAborted();
    throw new Error(
      t(
        `Nie udało się zarejestrować ${name} w Claude. Sprawdź CLI i uprawnienia.`,
        `Failed to register ${name} with Claude. Check the CLI and permissions.`,
      ),
    );
  }
}

export class McpInstaller implements Installer<McpItem> {
  plan(item: McpItem, target: Target): Change[] {
    const { name, url, headers = {} } = item.server;
    const secretVars = Object.values(headers).map((header) => header.env);
    return [{ type: 'register-mcp-server', path: target.mcpConfig, name, url, secretVars }];
  }

  install(item: McpItem, target: Target, ctx: InstallContext): Promise<void> {
    switch (target.agent) {
      case 'claude':
        if (target.scope === 'project') return this.installJson(item, target, ctx);
        return this.installClaude(item, target, ctx);
      case 'codex':
        return this.installCodex(item, target, ctx);
      case 'omp':
        return this.installJson(item, target, ctx);
    }
  }

  private async installClaude(item: McpItem, target: Target, ctx: InstallContext): Promise<void> {
    const { log, backups } = ctx;
    const { name, url } = item.server;
    const current = (await readJson(target.mcpConfig))?.mcpServers as Json | undefined;
    const existing = current?.[name] as Json | undefined;
    const { headers, missing } = await resolveHeaders(item, target, existing, ctx);
    await trackExistingBackup(target.mcpConfig, backups);

    if (missing.length > 0) {
      const vars = missing.map((v) => `$${v}`).join(', ');
      if (compatibleClaudeServer(item, existing)) {
        log(
          t(
            `Serwer ${name} już istnieje. Ustaw ${vars}, aby zaktualizować klucz.`,
            `${name} is already registered; set ${vars} to update its key`,
          ),
          'unchanged',
        );
        return;
      }
      throw new Error(
        t(`Ustaw ${vars}, aby zarejestrować ${name}.`, `set ${vars} to register ${name}`),
      );
    }

    // Fields the user added, such as alwaysLoad, stay, also when an earlier run stopped between
    // the removal and the new registration.
    const next = {
      ...(existing ?? (await backedUpServer(target.mcpConfig, name))),
      type: 'http',
      url,
      ...(Object.keys(headers).length > 0 ? { headers } : {}),
    };
    if (existing && isDeepStrictEqual(existing, next)) {
      log(
        t(`Serwer ${name} jest już zarejestrowany.`, `${name} is already registered`),
        'unchanged',
      );
      return;
    }

    if (Object.keys(headers).length) await assertPrivateDestination(target);
    await replaceRegistration(name, next, target, ctx, Boolean(existing));
    log(
      t(
        `${existing ? 'Zaktualizowano' : 'Zarejestrowano'} ${name}`,
        `${existing ? 'updated' : 'registered'} ${name}`,
      ),
    );
  }

  private async installCodex(item: McpItem, target: Target, { log, backups }: InstallContext) {
    const { name } = item.server;
    const doc = (await readIfExists(target.mcpConfig))?.toString('utf8') ?? '';
    const existing = tableAt(doc, 'mcp_servers', name);
    const next = { ...existing, ...codexTable(item) };
    // smol-toml builds prototype-less objects, which isDeepStrictEqual tells apart from plain ones.
    if (existing && JSON.stringify(existing) === JSON.stringify(next)) {
      await trackExistingBackup(target.mcpConfig, backups);
      log(
        t(`Serwer ${name} jest już zarejestrowany.`, `${name} is already registered`),
        'unchanged',
      );
    } else {
      await writeFileAtomic(
        target.mcpConfig,
        upsertTable(doc, 'mcp_servers', name, next),
        undefined,
        backups,
      );
      log(
        t(
          `${existing ? 'Zaktualizowano' : 'Zarejestrowano'} ${name} w ${target.mcpConfig}`,
          `${existing ? 'updated' : 'registered'} ${name} in ${target.mcpConfig}`,
        ),
      );
    }
    remindOfVars(item, 'Codex', log);
  }

  private async installJson(item: McpItem, target: Target, { log, backups }: InstallContext) {
    const { name } = item.server;
    const config = (await readJson(target.mcpConfig)) ?? {};
    const servers = (config.mcpServers ?? {}) as Json;
    const existing = servers[name] as Json | undefined;
    const next = { ...existing, ...jsonServer(item) };
    if (existing && isDeepStrictEqual(existing, next)) {
      await trackExistingBackup(target.mcpConfig, backups);
      log(
        t(`Serwer ${name} jest już zarejestrowany.`, `${name} is already registered`),
        'unchanged',
      );
    } else {
      const doc = { ...config, mcpServers: { ...servers, [name]: next } };
      await writeFileAtomic(
        target.mcpConfig,
        `${JSON.stringify(doc, null, 2)}\n`,
        undefined,
        backups,
      );
      log(
        t(
          `${existing ? 'Zaktualizowano' : 'Zarejestrowano'} ${name} w ${target.mcpConfig}`,
          `${existing ? 'updated' : 'registered'} ${name} in ${target.mcpConfig}`,
        ),
      );
    }
    remindOfVars(item, target.agent === 'claude' ? 'Claude Code' : 'oh-my-pi', log);
  }
}

/** Only return public metadata. The server config and resolved headers can contain secrets. */
export async function inspectMcp(item: McpItem, target: Target) {
  const { name, url } = item.server;
  const { missing } = headerValues(item);
  const existing =
    target.agent === 'codex'
      ? tableAt((await readIfExists(target.mcpConfig))?.toString('utf8') ?? '', 'mcp_servers', name)
      : (((await readJson(target.mcpConfig))?.mcpServers as Json | undefined)?.[name] as
          | Json
          | undefined);
  return {
    missing,
    registered:
      target.agent === 'codex'
        ? existing?.url === url &&
          Object.entries(codexTable(item)).every(
            ([key, value]) => JSON.stringify(existing[key]) === JSON.stringify(value),
          )
        : compatibleClaudeServer(
            item,
            existing,
            target.agent === 'omp' || target.scope === 'project',
          ),
    conflict: !!existing && existing.url !== url,
  };
}
