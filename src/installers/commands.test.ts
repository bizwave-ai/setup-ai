import { access, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InstallerItem, PluginItem } from '../catalog/types.ts';
import { capture, exec } from '../exec.ts';
import { resolveTarget, type Target } from '../target.ts';
import { ExternalInstaller } from './external.ts';
import { PluginInstaller } from './plugin.ts';

vi.mock('../exec.ts', () => ({ exec: vi.fn(async () => []), capture: vi.fn() }));

const plugin: PluginItem = {
  kind: 'plugin',
  id: 'fd3',
  category: 'engineering-plugins',
  label: 'fd3',
  scopes: ['project', 'global'],
  plugin: 'fd3',
  marketplace: { name: 'cc-toolkit', source: 'grixu/cc-toolkit' },
};

const cbm: InstallerItem = {
  kind: 'installer',
  id: 'cbm',
  category: 'code-graph',
  label: 'CBM',
  scopes: ['global'],
  detect: { cmd: 'cbm', args: ['--version'] },
  install: { cmd: 'cbm', args: ['install', '-y'] },
};

const log = () => {};
const global = resolveTarget('global', '/proj', { CLAUDE_CONFIG_DIR: '/cfg' });
const ran = () => vi.mocked(exec).mock.calls.map(([command]) => command.args.join(' '));

function listing(marketplaces: object[], plugins: object[]) {
  vi.mocked(capture).mockImplementation(async ({ args }) =>
    JSON.stringify(args.includes('marketplace') ? marketplaces : plugins),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('PluginInstaller', () => {
  it('adds the marketplace and installs the plugin with the user scope', async () => {
    listing([], []);

    await new PluginInstaller().install(plugin, global, { log });

    expect(ran()).toEqual([
      'plugin marketplace add grixu/cc-toolkit --scope user',
      'plugin install fd3@cc-toolkit --scope user',
    ]);
  });

  it('skips steps that are already done', async () => {
    listing([{ name: 'cc-toolkit' }], [{ id: 'fd3@cc-toolkit', scope: 'user' }]);

    await new PluginInstaller().install(plugin, global, { log });

    expect(exec).not.toHaveBeenCalled();
  });

  it('installs for this project even when another project has the plugin', async () => {
    listing(
      [{ name: 'cc-toolkit' }],
      [{ id: 'fd3@cc-toolkit', scope: 'project', projectPath: '/other' }],
    );

    await new PluginInstaller().install(plugin, resolveTarget('project', '/proj'), { log });

    expect(ran()).toEqual([
      'plugin marketplace add grixu/cc-toolkit --scope project',
      'plugin install fd3@cc-toolkit --scope project',
    ]);
  });
});

describe('ExternalInstaller', () => {
  it('runs the installer when the tool is present', async () => {
    vi.mocked(capture).mockResolvedValue('cbm 1.0\n');

    await new ExternalInstaller().install(cbm, global, { log });

    expect(ran()).toEqual(['install -y']);
  });

  describe('with an MCP server and obsolete files', () => {
    let dir: string;
    let target: Target;
    const patched = {
      ...cbm,
      obsolete: ['hooks/old-gate'],
      mcpServer: { name: 'cbm', fields: { alwaysLoad: true } },
    };
    const writeState = (entry: object) =>
      writeFile(target.userState, JSON.stringify({ mcpServers: { cbm: entry } }));
    const addJson = (entry: object) => `mcp add-json -s user cbm ${JSON.stringify(entry)}`;

    beforeEach(async () => {
      dir = await mkdtemp(join(tmpdir(), 'setup-ai-'));
      target = resolveTarget('global', '/proj', { CLAUDE_CONFIG_DIR: dir });
      await mkdir(join(dir, 'hooks'));
      await writeFile(join(dir, 'hooks/old-gate'), '');
      vi.mocked(capture).mockResolvedValue('cbm 1.0');
      vi.mocked(exec).mockResolvedValue([]);
    });

    afterEach(() => rm(dir, { recursive: true, force: true }));

    it('runs the installer, removes obsolete files and sets the fields', async () => {
      vi.mocked(exec).mockImplementation(async ({ args }) => {
        if (args[0] === 'install') await writeState({ command: '/bin/cbm', args: [] });
        return [];
      });

      await new ExternalInstaller().install(patched, target, { log });

      await expect(access(join(dir, 'hooks/old-gate'))).rejects.toThrow();
      expect(ran()).toEqual([
        'install -y',
        'mcp remove -s user cbm',
        addJson({ type: 'stdio', command: '/bin/cbm', args: [], alwaysLoad: true }),
      ]);
    });

    it('skips the installer when the MCP server is registered', async () => {
      await writeState({ type: 'stdio', command: '/bin/cbm', args: [] });

      await new ExternalInstaller().install(patched, target, { log });

      expect(ran()).toEqual([
        'mcp remove -s user cbm',
        addJson({ type: 'stdio', command: '/bin/cbm', args: [], alwaysLoad: true }),
      ]);
    });

    it('changes nothing when the MCP server already has the fields', async () => {
      await writeState({ type: 'stdio', command: '/bin/cbm', args: [], alwaysLoad: true });

      await new ExternalInstaller().install(patched, target, { log });

      expect(exec).not.toHaveBeenCalled();
    });

    it('restores the original entry when re-registering fails', async () => {
      const original = { type: 'stdio', command: '/bin/cbm', args: [] };
      await writeState(original);
      vi.mocked(exec).mockImplementation(async ({ args }) => {
        if (args.includes('add-json') && args.at(-1)?.includes('alwaysLoad')) {
          throw new Error('rejected');
        }
        return [];
      });

      await expect(new ExternalInstaller().install(patched, target, { log })).rejects.toThrow(
        'rejected',
      );
      expect(ran().at(-1)).toBe(addJson(original));
    });

    it('fails when the installer did not register the MCP server', async () => {
      await expect(new ExternalInstaller().install(patched, target, { log })).rejects.toThrow(
        'MCP server cbm is not registered',
      );
    });
  });

  it('explains a missing tool instead of running its installer', async () => {
    vi.mocked(capture).mockRejectedValue(new Error('ENOENT'));

    await expect(new ExternalInstaller().install(cbm, global, { log })).rejects.toThrow(
      'cbm is not on PATH',
    );
    expect(exec).not.toHaveBeenCalled();
  });
});
