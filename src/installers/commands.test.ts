import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { InstallerItem, PluginItem, SkillItem } from '../catalog/types.ts';
import { capture, exec } from '../exec.ts';
import { BACKUP_SUFFIX } from '../fs.ts';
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

  it('installs for this project even with a user installation', async () => {
    ompListing('  cc-toolkit  grixu/cc-toolkit', [{ id: 'fd3@cc-toolkit', scope: 'user' }]);
    await new PluginInstaller().install(
      plugin,
      { ...omp, scope: 'project', strictProject: true },
      { log },
    );
    expect(recordedArgs(exec)).toEqual(['plugin install --scope project fd3@cc-toolkit']);
  });

  it('skips what omp already has, since it fails on a repeat', async () => {
    ompListing('Configured Marketplaces:\n\n  cc-toolkit  grixu/cc-toolkit\n', [
      { id: 'fd3@cc-toolkit', scope: 'user' },
    ]);

    await new PluginInstaller().install(plugin, omp, { log });

    expect(exec).not.toHaveBeenCalled();
  });
});

describe('PluginInstaller for Codex', () => {
  const codeReview = { ...plugin, plugin: 'code-review' };
  const codex = { ...global, agent: 'codex' as const };

  it('uses Codex marketplace commands for user-scoped code-review', async () => {
    vi.mocked(capture).mockResolvedValue('{"marketplaces":[]}');

    await new PluginInstaller().install(codeReview, codex, { log });

    expect(recordedArgs(exec)).toEqual([
      'plugin marketplace add grixu/cc-toolkit',
      'plugin add code-review@cc-toolkit',
    ]);
  });

  it('does not add a marketplace Codex already has', async () => {
    vi.mocked(capture).mockResolvedValue('{"marketplaces":[{"name":"cc-toolkit"}]}');

    await new PluginInstaller().install(codeReview, codex, { log });

    expect(recordedArgs(exec)).toEqual(['plugin add code-review@cc-toolkit']);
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

  it.each([
    { agent: 'claude', dir: '.claude', backend: 'claude-code' },
    { agent: 'codex', dir: '.agents', backend: 'codex' },
    { agent: 'omp', dir: '.agents', backend: 'codex' },
  ] as const)('installs a project skill for $agent in $dir', async ({ agent, dir, backend }) => {
    const root = await mkdtemp(join(tmpdir(), 'setup-ai-project-skill-'));
    const target = { ...resolveTarget('project', root), agent, dir: join(root, dir) };
    const installed = join(target.dir, 'skills', skill.skill);
    const installer = new SkillInstaller();

    try {
      vi.mocked(capture).mockImplementationOnce(async () => {
        await mkdir(installed, { recursive: true });
        await writeFile(join(installed, 'SKILL.md'), '# Skill');
        await writeFile(join(root, 'skills-lock.json'), 'fixture');
        return '';
      });
      const plan = installer.plan(skill, target);
      expect(plan).toContainEqual({ type: 'write-file', path: join(root, 'skills-lock.json') });
      expect(plan).toContainEqual({ type: 'write-file', path: join(installed, 'SKILL.md') });
      await installer.install(skill, target, { log });
      await installer.install(skill, target, { log });
      expect(recordedArgs(capture)).toEqual([
        `dlx skills@1.13.1 add blader/humanizer -a ${backend} -s humanizer -y --no-config --no-gitignore --copy`,
      ]);
      expect(await readFile(join(root, 'skills-lock.json'), 'utf8')).toBe('fixture');
      expect(capture).toHaveBeenCalledWith(
        expect.objectContaining({ cmd: 'pnpm' }),
        expect.objectContaining({ cwd: root }),
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('backs up the project lockfile before the skills CLI changes it', async () => {
    const root = await mkdtemp(join(tmpdir(), 'setup-ai-project-skill-'));
    const target = resolveTarget('project', root);
    const lockfile = join(await realpath(root), 'skills-lock.json');
    const backups = new Set<string>();
    await writeFile(lockfile, 'original');
    vi.mocked(capture).mockImplementationOnce(async () => {
      const installed = join(target.dir, 'skills', skill.skill);
      await mkdir(installed, { recursive: true });
      await writeFile(join(installed, 'SKILL.md'), '# Skill');
      await writeFile(lockfile, 'changed');
      return '';
    });

    try {
      await new SkillInstaller().install(skill, target, { log, backups });

      expect(await readFile(lockfile + BACKUP_SUFFIX, 'utf8')).toBe('original');
      expect([...backups]).toEqual([lockfile + BACKUP_SUFFIX]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('fails when the skills CLI ends without creating the project skill', async () => {
    const root = await mkdtemp(join(tmpdir(), 'setup-ai-project-skill-'));
    vi.mocked(capture).mockResolvedValueOnce('');

    try {
      const install = new SkillInstaller().install(skill, resolveTarget('project', root), { log });

      await expect(install).rejects.toThrow('did not install humanizer');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it.each([
    ['My Skill: PDF', 'my-skill-pdf'],
    ['.hidden_skill-', 'hidden_skill'],
    ['日本語 スキル', '日本語-スキル'],
    ['!!!', 'unnamed-skill'],
  ])('expects the skill %s in the directory the skills CLI creates', (name, dir) => {
    const target = resolveTarget('project', '/proj');

    expect(new SkillInstaller().plan({ ...skill, skill: name }, target)).toContainEqual({
      type: 'write-file',
      path: join(target.dir, 'skills', dir, 'SKILL.md'),
    });
  });

  it.skipIf(process.platform === 'win32')(
    'rejects project skill writes across directory symlinks',
    async () => {
      const root = await mkdtemp(join(tmpdir(), 'setup-ai-project-skill-'));
      try {
        const project = join(root, 'project');
        await mkdir(project);
        await symlink(root, join(project, '.claude'));
        const target = resolveTarget('project', project);
        await expect(new SkillInstaller().install(skill, target, { log })).rejects.toThrow(
          'Project write escapes',
        );
        expect(capture).not.toHaveBeenCalled();
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    },
  );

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
