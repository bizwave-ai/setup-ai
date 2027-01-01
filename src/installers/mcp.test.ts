import { existsSync } from 'node:fs';
import { link, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { McpItem } from '../catalog/types.ts';
import { exec } from '../exec.ts';
import { BACKUP_SUFFIX, removeInstallBackups } from '../fs.ts';
import { globalTarget, resolveTarget, type Target } from '../target.ts';
import { McpInstaller } from './mcp.ts';

vi.mock('../exec.ts', () => ({ exec: vi.fn(async () => []) }));

const item: McpItem = {
  kind: 'mcp',
  id: 'firecrawl',
  category: 'mcp-servers',
  label: 'firecrawl',
  scopes: ['global'],
  server: {
    name: 'firecrawl',
    url: 'https://mcp.example/mcp',
    headers: { Authorization: { env: 'TEST_FC_KEY', prefix: 'Bearer ' } },
  },
};

const installer = new McpInstaller();
const log = () => {};
const ran = () =>
  vi.mocked(exec).mock.calls.map(([command, options]) => ({
    args: command.args.join(' '),
    stdin: options?.stdin,
    config: options?.env?.CLAUDE_CONFIG_DIR,
  }));
let dir: string;
let target: Target;
const writeState = (servers: object) =>
  writeFile(target.mcpConfig, JSON.stringify({ mcpServers: servers }));

beforeEach(async () => {
  vi.clearAllMocks();
  dir = await mkdtemp(join(tmpdir(), 'setup-ai-mcp-'));
  const project = join(dir, 'project');
  await mkdir(project);
  target = resolveTarget('global', project, { CLAUDE_CONFIG_DIR: dir, HOME: '/no-home' });
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true });
});

describe('McpInstaller', () => {
  it('names the secret variables in the plan, not their values', () => {
    vi.stubEnv('TEST_FC_KEY', 'fc-secret');

    expect(installer.plan(item, target)).toEqual([
      {
        type: 'register-mcp-server',
        path: target.mcpConfig,
        name: 'firecrawl',
        url: 'https://mcp.example/mcp',
        secretVars: ['TEST_FC_KEY'],
      },
    ]);
  });

  it('keeps global environment keys out of a profile inside the checkout', async () => {
    vi.stubEnv('TEST_FC_KEY', 'fc-secret');
    const nested = resolveTarget('global', target.projectDir, {
      CLAUDE_CONFIG_DIR: join(target.projectDir, '.claude'),
      HOME: dir,
    });
    await expect(installer.install(item, nested, { log })).rejects.toThrow('outside the project');
    expect(exec).not.toHaveBeenCalled();
  });

  it('registers the server through stdin in the target config dir', async () => {
    vi.stubEnv('TEST_FC_KEY', 'fc-secret');

    await installer.install(item, target, { log });

    expect(ran()).toEqual([
      {
        args: 'mcp add-json -s user firecrawl -',
        stdin: JSON.stringify({
          type: 'http',
          url: 'https://mcp.example/mcp',
          headers: { Authorization: 'Bearer fc-secret' },
        }),
        config: dir,
      },
    ]);
  });

  it('changes nothing when the same server is registered', async () => {
    vi.stubEnv('TEST_FC_KEY', 'fc-secret');
    await writeState({
      firecrawl: {
        type: 'http',
        url: 'https://mcp.example/mcp',
        headers: { Authorization: 'Bearer fc-secret' },
      },
    });

    await installer.install(item, target, { log });

    expect(exec).not.toHaveBeenCalled();
  });

  it('replaces a changed key and keeps fields the user added', async () => {
    vi.stubEnv('TEST_FC_KEY', 'fc-new');
    await writeState({
      firecrawl: {
        type: 'http',
        url: 'https://mcp.example/mcp',
        headers: { Authorization: 'Bearer fc-old' },
        alwaysLoad: true,
      },
    });

    await installer.install(item, target, { log });

    expect(ran().map(({ args }) => args)).toEqual([
      'mcp remove -s user firecrawl',
      'mcp add-json -s user firecrawl -',
    ]);
    expect(JSON.parse(ran()[1]?.stdin ?? '{}')).toMatchObject({
      alwaysLoad: true,
      headers: { Authorization: 'Bearer fc-new' },
    });
  });

  it('keeps a registered server when its key is not set', async () => {
    await writeState({
      firecrawl: {
        type: 'http',
        url: 'https://mcp.example/mcp',
        headers: { Authorization: 'Bearer stored-key' },
      },
    });

    await installer.install(item, target, { log });

    expect(exec).not.toHaveBeenCalled();
  });

  it('does not trust an unauthenticated registration on the correct URL', async () => {
    await writeState({ firecrawl: { type: 'http', url: item.server.url } });
    await expect(installer.install(item, target, { log })).rejects.toThrow('set $TEST_FC_KEY');
    expect(exec).not.toHaveBeenCalled();
  });

  it.each([
    // biome-ignore lint/suspicious/noTemplateCurlyInString: a literal reference Claude never expands here
    { name: 'an unexpanded variable', authorization: 'Bearer ${TEST_FC_KEY}' },
    { name: 'an empty key', authorization: 'Bearer ' },
  ])('does not trust a registration that holds $name', async ({ authorization }) => {
    await writeState({
      firecrawl: { type: 'http', url: item.server.url, headers: { Authorization: authorization } },
    });

    await expect(installer.install(item, target, { log })).rejects.toThrow('set $TEST_FC_KEY');
  });

  it('keeps the key out of a config file hard-linked into the project', async () => {
    vi.stubEnv('TEST_FC_KEY', 'fc-secret');
    await writeState({});
    await link(target.mcpConfig, join(target.projectDir, 'claude.json'));

    await expect(installer.install(item, target, { log })).rejects.toThrow('outside the project');
    expect(exec).not.toHaveBeenCalled();
  });

  it('registers a server with a key when run from the home directory', async () => {
    vi.stubEnv('TEST_FC_KEY', 'fc-secret');
    vi.stubEnv('HOME', dir);
    vi.stubEnv('USERPROFILE', dir);

    await installer.install(item, resolveTarget('global', dir, { HOME: dir }), { log });

    expect(ran().map(({ args }) => args)).toEqual(['mcp add-json -s user firecrawl -']);
  });

  it('keeps the original registration for recovery when replacing a server fails', async () => {
    vi.stubEnv('TEST_FC_KEY', 'new-key');
    await writeState({
      firecrawl: {
        type: 'http',
        url: item.server.url,
        headers: { Authorization: 'Bearer original-key' },
      },
    });
    const old = await readFile(target.mcpConfig, 'utf8');
    const backups = new Set<string>();
    vi.mocked(exec).mockResolvedValueOnce([]).mockRejectedValueOnce(new Error('offline'));
    await expect(installer.install(item, target, { log, backups })).rejects.toThrow('offline');
    expect(await readFile(target.mcpConfig + BACKUP_SUFFIX, 'utf8')).toEqual(old);
    expect(backups.size).toBe(1);
  });

  it('keeps the fields the user added when a retry follows a failed replacement', async () => {
    vi.stubEnv('TEST_FC_KEY', 'new-key');
    await writeState({
      firecrawl: { type: 'http', url: 'https://old.example/mcp', alwaysLoad: true },
    });
    vi.mocked(exec).mockResolvedValueOnce([]).mockRejectedValueOnce(new Error('offline'));
    await expect(installer.install(item, target, { log })).rejects.toThrow('offline');
    await writeState({});

    await installer.install(item, target, { log });

    expect(JSON.parse(ran().at(-1)?.stdin ?? '{}')).toEqual({
      type: 'http',
      url: item.server.url,
      headers: { Authorization: 'Bearer new-key' },
      alwaysLoad: true,
    });
  });

  it('asks for the missing key when the server moved to another URL', async () => {
    await writeState({ firecrawl: { type: 'http', url: 'https://old.example/mcp' } });

    await expect(installer.install(item, target, { log })).rejects.toThrow(
      'set $TEST_FC_KEY to register firecrawl',
    );
  });

  it('asks for the missing key of a new server', async () => {
    await expect(installer.install(item, target, { log })).rejects.toThrow(
      'set $TEST_FC_KEY to register firecrawl',
    );
  });

  it('leaves out an optional header without its variable', async () => {
    const open: McpItem = {
      ...item,
      server: { ...item.server, headers: { Key: { env: 'TEST_UNSET_KEY', optional: true } } },
    };

    await installer.install(open, target, { log });

    expect(ran()[0]?.stdin).toBe(JSON.stringify({ type: 'http', url: 'https://mcp.example/mcp' }));
  });
});

describe('McpInstaller for Codex and oh-my-pi', () => {
  const agentTarget = (agent: 'codex' | 'omp', file: string) =>
    globalTarget({ agent, name: agent, dir, env: {}, mcpConfig: join(dir, file) }, '/proj');

  it('writes a Codex table that names the variable, keeping the rest of config.toml', async () => {
    vi.stubEnv('TEST_FC_KEY', 'fc-secret');
    const codex = agentTarget('codex', 'config.toml');
    const seeded = '# mine\nmodel = "gpt-5"\n';
    await writeFile(codex.mcpConfig, seeded);
    const lines: string[] = [];

    await installer.install(item, codex, { log: (line) => lines.push(line) });
    const backups = new Set<string>();
    await installer.install(item, codex, { log: (line) => lines.push(line), backups });

    const toml = await readFile(codex.mcpConfig, 'utf8');
    expect(toml).toBe(
      '# mine\nmodel = "gpt-5"\n\n[mcp_servers.firecrawl]\nurl = "https://mcp.example/mcp"\nbearer_token_env_var = "TEST_FC_KEY"\n',
    );
    expect(toml).not.toContain('fc-secret');
    expect(lines.at(-1)).toBe('firecrawl is already registered');
    expect(exec).not.toHaveBeenCalled();

    const backup = codex.mcpConfig + BACKUP_SUFFIX;
    expect(await readFile(backup, 'utf8')).toBe(seeded);
    expect(await removeInstallBackups(backups)).toEqual([]);
    expect(existsSync(backup)).toBe(false);
    expect(await readFile(codex.mcpConfig, 'utf8')).toBe(toml);
  });

  it('writes an oh-my-pi server that expands the variable at start-up, even when unset now', async () => {
    const omp = agentTarget('omp', 'mcp.json');
    await writeFile(omp.mcpConfig, '{}\n');
    const lines: string[] = [];

    await installer.install(item, omp, { log: (line) => lines.push(line) });
    const backups = new Set<string>();
    await installer.install(item, omp, { log: (line) => lines.push(line), backups });
    const config = await readFile(omp.mcpConfig, 'utf8');

    expect(JSON.parse(config)).toEqual({
      mcpServers: {
        firecrawl: {
          type: 'http',
          url: 'https://mcp.example/mcp',
          // biome-ignore lint/suspicious/noTemplateCurlyInString: oh-my-pi expands ${VAR} itself
          headers: { Authorization: 'Bearer ${TEST_FC_KEY}' },
        },
      },
    });
    expect(lines.at(-1)).toMatch(/^oh-my-pi reads \$TEST_FC_KEY when it starts/);

    const backup = omp.mcpConfig + BACKUP_SUFFIX;
    expect(await readFile(backup, 'utf8')).toBe('{}\n');
    expect(await removeInstallBackups(backups)).toEqual([]);
    expect(existsSync(backup)).toBe(false);
    expect(await readFile(omp.mcpConfig, 'utf8')).toBe(config);
  });
});
