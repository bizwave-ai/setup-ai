import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { InstallerItem, PluginItem } from '../catalog/types.ts';
import { capture, exec } from '../exec.ts';
import { resolveTarget } from '../target.ts';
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

  it('skips the installer when the tool is already set up', async () => {
    vi.mocked(capture).mockResolvedValue('ok');

    await new ExternalInstaller().install(
      { ...cbm, installed: { cmd: 'cbm', args: ['status'] } },
      global,
      { log },
    );

    expect(exec).not.toHaveBeenCalled();
  });

  it('runs the installer when the set-up probe fails', async () => {
    vi.mocked(capture).mockImplementation(async ({ args }) => {
      if (args[0] === 'status') throw new Error('not configured');
      return 'cbm 1.0';
    });

    await new ExternalInstaller().install(
      { ...cbm, installed: { cmd: 'cbm', args: ['status'] } },
      global,
      { log },
    );

    expect(ran()).toEqual(['install -y']);
  });

  it('explains a missing tool instead of running its installer', async () => {
    vi.mocked(capture).mockRejectedValue(new Error('ENOENT'));

    await expect(new ExternalInstaller().install(cbm, global, { log })).rejects.toThrow(
      'cbm is not on PATH',
    );
    expect(exec).not.toHaveBeenCalled();
  });
});
