import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { InstallerItem, PluginItem, SkillItem } from '../catalog/types.ts';
import { capture, exec } from '../exec.ts';
import { resolveTarget } from '../target.ts';
import { ExternalInstaller } from './external.ts';
import { PluginInstaller } from './plugin.ts';
import { SkillInstaller } from './skill.ts';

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

const zg: InstallerItem = {
  kind: 'installer',
  id: 'zvec-grep',
  category: 'code-search',
  label: 'zvec-grep',
  scopes: ['global'],
  detect: { cmd: 'zg', args: ['--version'] },
  install: {
    cmd: 'pnpm',
    args: ['add', '-g', '@zvec/zvec-grep', '--allow-build=@zvec/zvec-grep'],
  },
};

const log = () => {};
const global = resolveTarget('global', '/proj', { CLAUDE_CONFIG_DIR: '/cfg' });
function recordedArgs(commandMock: typeof exec | typeof capture): string[] {
  return vi.mocked(commandMock).mock.calls.map(([command]) => command.args.join(' '));
}

function listing(marketplaces: object[], plugins: object[]) {
  vi.mocked(capture).mockImplementation(async ({ args }) =>
    JSON.stringify(args.includes('marketplace') ? marketplaces : plugins),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(capture).mockReset();
});

describe('PluginInstaller', () => {
  it('adds the marketplace and installs the plugin with the user scope', async () => {
    listing([], []);

    await new PluginInstaller().install(plugin, global, { log });

    expect(recordedArgs(exec)).toEqual([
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

    expect(recordedArgs(exec)).toEqual([
      'plugin marketplace add grixu/cc-toolkit --scope project',
      'plugin install fd3@cc-toolkit --scope project',
    ]);
  });
});

describe('PluginInstaller for oh-my-pi', () => {
  const omp = { ...global, agent: 'omp' as const, env: {} };
  const ompListing = (marketplaces: string, plugins: object[]) =>
    vi
      .mocked(capture)
      .mockImplementation(async ({ args }) =>
        args.includes('marketplace')
          ? marketplaces
          : JSON.stringify({ npm: [], marketplace: plugins }),
      );

  it('adds the marketplace and installs the plugin for the user', async () => {
    ompListing('No marketplaces configured\n', []);

    await new PluginInstaller().install(plugin, omp, { log });

    expect(vi.mocked(exec).mock.calls.map(([c]) => [c.cmd, ...c.args].join(' '))).toEqual([
      'omp plugin marketplace add grixu/cc-toolkit',
      'omp plugin install --scope user fd3@cc-toolkit',
    ]);
  });

  it('skips what omp already has, since it fails on a repeat', async () => {
    ompListing('Configured Marketplaces:\n\n  cc-toolkit  grixu/cc-toolkit\n', [
      { id: 'fd3@cc-toolkit', scope: 'user' },
    ]);

    await new PluginInstaller().install(plugin, omp, { log });

    expect(exec).not.toHaveBeenCalled();
  });
});

describe('ExternalInstaller', () => {
  it('installs a tool that is missing', async () => {
    vi.mocked(capture).mockRejectedValue(new Error('ENOENT'));

    await new ExternalInstaller().install(zg, global, { log });

    expect(recordedArgs(exec)).toEqual(['add -g @zvec/zvec-grep --allow-build=@zvec/zvec-grep']);
  });

  it('skips a tool that is already installed', async () => {
    vi.mocked(capture).mockResolvedValue('0.3.1\n');

    await new ExternalInstaller().install(zg, global, { log });

    expect(exec).not.toHaveBeenCalled();
  });

  it('configures an installed tool on every run', async () => {
    vi.mocked(capture).mockResolvedValue('0.3.1\n');
    const configured = {
      ...zg,
      postInstall: [{ cmd: 'zg', args: ['--config', 'model', 'set', 'm', '--default'] }],
    };

    await new ExternalInstaller().install(configured, global, { log });

    expect(recordedArgs(exec)).toEqual(['--config model set m --default']);
  });
});

describe('SkillInstaller', () => {
  const skill: SkillItem = {
    kind: 'skill',
    id: 'humanizer',
    category: 'conveniences',
    label: 'humanizer',
    scopes: ['global'],
    source: 'blader/humanizer',
    skill: 'humanizer',
  };

  it.each([
    {
      name: 'installs the skill for Claude Code globally without prompting',
      target: global,
      backend: 'claude-code',
    },
    {
      name: 'installs the skill for oh-my-pi using the Codex backend',
      target: { ...global, agent: 'omp' as const, dir: '/none' },
      backend: 'codex',
    },
  ])('$name', async ({ target, backend }) => {
    await new SkillInstaller().install(skill, target, { log });

    expect(recordedArgs(capture)).toEqual([
      `dlx skills add blader/humanizer -g -a ${backend} -s humanizer -y`,
    ]);
  });

  it('skips a skill that is already installed', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'setup-ai-skill-'));
    await mkdir(join(dir, 'skills', 'humanizer'), { recursive: true });

    try {
      await new SkillInstaller().install(skill, { ...global, dir }, { log });

      expect(exec).not.toHaveBeenCalled();
      expect(capture).not.toHaveBeenCalled();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
