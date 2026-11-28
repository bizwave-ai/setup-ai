import { isDeepStrictEqual } from 'node:util';
import type { McpItem } from '../catalog/types.ts';
import { exec } from '../exec.ts';
import { readIfExists } from '../fs.ts';
import type { Target } from '../target.ts';
import type { Change, InstallContext, Installer } from './types.ts';

async function registered(target: Target, name: string): Promise<object | undefined> {
  const raw = await readIfExists(target.mcpConfig);
  if (!raw) return undefined;
  return JSON.parse(raw.toString('utf8')).mcpServers?.[name];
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

export class McpInstaller implements Installer<McpItem> {
  plan(item: McpItem): Change[] {
    const { name, url, headers = {} } = item.server;
    const secretVars = Object.values(headers).map((header) => header.env);
    return [{ type: 'register-mcp-server', name, url, secretVars }];
  }

  async install(item: McpItem, target: Target, { log, signal }: InstallContext): Promise<void> {
    const { name, url } = item.server;
    const current = await registered(target, name);
    const { headers, missing } = headerValues(item);

    if (missing.length > 0) {
      const vars = missing.map((v) => `$${v}`).join(', ');
      if (current && (current as { url?: string }).url === url) {
        log(`${name} is already registered; set ${vars} to update its key`);
        return;
      }
      throw new Error(`set ${vars} to register ${name}`);
    }

    // Fields the user added, such as alwaysLoad, stay.
    const next = {
      ...current,
      type: 'http',
      url,
      ...(Object.keys(headers).length > 0 ? { headers } : {}),
    };
    if (current && isDeepStrictEqual(current, next)) {
      log(`${name} is already registered`);
      return;
    }

    const options = { cwd: target.projectDir, env: target.env, signal };
    if (current) {
      await exec({ cmd: 'claude', args: ['mcp', 'remove', '-s', 'user', name] }, options);
    }
    await exec(
      { cmd: 'claude', args: ['mcp', 'add-json', '-s', 'user', name, '-'] },
      { ...options, stdin: JSON.stringify(next) },
    );
    log(`${current ? 'updated' : 'registered'} ${name}`);
  }
}
