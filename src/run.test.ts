import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as p from '@clack/prompts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CategoryId } from './catalog/types.ts';
import type * as Fs from './fs.ts';
import { BACKUP_SUFFIX, removeInstallBackups } from './fs.ts';
import { parseProfile } from './profile.ts';
import { type RunOptions, run } from './run.ts';
import { CATEGORY_IDS, type PlannedItem, resolveItems, scopeChoices } from './selection.ts';
import { findConfigDirs, PAYLOAD_DIR } from './target.ts';

vi.mock('@clack/prompts', () => ({
  intro: vi.fn(),
  outro: vi.fn(),
  note: vi.fn(),
  cancel: vi.fn(),
  isCancel: vi.fn(() => false),
  multiselect: vi.fn(),
  confirm: vi.fn(),
  log: { info: vi.fn(), step: vi.fn(), message: vi.fn(), error: vi.fn() },
}));

vi.mock('./fs.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof Fs>();
  return { ...actual, removeInstallBackups: vi.fn(actual.removeInstallBackups) };
});

const env = { CLAUDE_CONFIG_DIR: '/cfg', HOME: '/no-home' };

const small = { platform: 'linux', arch: 'x64', cpus: 2, memoryGb: 4 } as const;
const isPosix = process.platform === 'linux' || process.platform === 'darwin';

describe('run', () => {
  it('plans the categories that are not opt-in without prompting when not interactive', async () => {
    const planned = await run({ interactive: false, dryRun: true, projectDir: '/proj', env });

    expect(p.multiselect).not.toHaveBeenCalled();
    const categories = new Set(planned.map(({ item }) => item.category));
    const optIns: readonly CategoryId[] = [
      'context-saving',
      'tool-call-hygiene',
      'output-style',
      'event-logger',
    ];
    for (const optIn of optIns) {
      expect(categories.has(optIn)).toBe(false);
    }
    expect(
      planned
        .filter(({ target, item }) => target.scope === 'global' && item.kind !== 'skill')
        .map(({ item }) => item.id),
    ).toEqual(['zvec-grep', 'context7', 'firecrawl', 'agent-browser-runtime', 'statusline']);
  });

  it('refuses project items in the home directory and names the categories to send global', async () => {
    process.exitCode = undefined;
    const planned = await run({
      interactive: false,
      dryRun: true,
      only: ['skills', 'security-hooks', 'process-flow'],
      projectDir: '/no-home',
      env,
    });

    expect(planned).toEqual([]);
    expect(p.cancel).toHaveBeenCalledWith(
      expect.stringContaining('--global process-flow,security-hooks'),
    );
    expect(process.exitCode).toBe(1);
    process.exitCode = undefined;
  });

  it('installs global-only items from the home directory', async () => {
    const planned = await run({
      interactive: false,
      dryRun: true,
      only: ['skills'],
      projectDir: '/no-home',
      env,
    });

    expect(planned.length).toBeGreaterThan(0);
  });

  it('skips macOS-only items on Linux and says so', async () => {
    const planned = await run({
      interactive: false,
      dryRun: true,
      only: ['conveniences'],
      projectDir: '/proj',
      env,
      machine: small,
    });

    expect(planned.map(({ item }) => item.id)).toEqual(['statusline']);
    expect(p.note).not.toHaveBeenCalledWith(expect.stringContaining('agent-browser'), 'Plan');
    expect(p.log.info).toHaveBeenCalledWith(
      'Skipped on linux: stop-sound: chime when Claude waits for you (darwin only)',
    );
  });

  it('sends tool call hygiene, output style and the event logger global unless told otherwise', async () => {
    const only: readonly CategoryId[] = ['tool-call-hygiene', 'output-style', 'event-logger'];
    const ids = (planned: readonly PlannedItem[]) => planned.map(({ item }) => item.id);
    const dirs = (planned: readonly PlannedItem[]) => planned.map(({ target }) => target.dir);

    const recommended = await run({
      interactive: false,
      dryRun: true,
      only,
      projectDir: '/proj',
      env,
    });
    const local = await run({
      interactive: false,
      dryRun: true,
      only,
      global: [],
      projectDir: '/proj',
      env,
    });

    expect(ids(recommended)).toEqual(['tool-call-hygiene', 'attention-kind', 'event-logger']);
    expect(dirs(recommended)).toEqual(['/cfg', '/cfg', '/cfg']);
    expect(ids(local)).toEqual(ids(recommended));
    expect(dirs(local)).toEqual(['/proj/.claude', '/proj/.claude', '/proj/.claude']);
  });

  it('installs context saving globally only', async () => {
    const planned = await run({
      interactive: false,
      dryRun: true,
      only: ['context-saving'],
      global: [],
      projectDir: '/proj',
      env,
    });

    expect(planned.map(({ item, target }) => [item.id, target.scope])).toEqual([
      ['context-rules', 'global'],
      ['fast-jev-compaction', 'global'],
    ]);
    expect(scopeChoices({ categories: ['context-saving'] })).toEqual([]);
  });

  it('narrows grouped rules without changing unrelated categories', async () => {
    const planned = await run({
      interactive: false,
      dryRun: true,
      only: ['engineering-rules', 'process-flow', 'security-hooks'],
      rules: ['comments', 'plan-first'],
      projectDir: '/proj',
      env,
      machine: small,
    });
    expect(planned.map(({ item }) => item.id)).toEqual([
      'engineering-rules',
      'plan-first',
      'security-hooks',
      '1password-rule',
    ]);
    expect(planned[0]?.item).toMatchObject({
      files: ['rules/comments.md'],
      claudeMd: ['claude-md/comments.md'],
    });
  });

  it('defaults to worktrees and honors an explicit empty rule selection', async () => {
    const options = {
      interactive: false,
      dryRun: true,
      only: ['engineering-rules'] as const,
      projectDir: '/proj',
      env,
      machine: small,
    };
    expect((await run(options)).some(({ item }) => item.id === 'git-worktrees')).toBe(true);
    expect(await run({ ...options, rules: [] })).toEqual([]);
  });

  it('reports an unsupported worktree even when nothing else is planned', async () => {
    const planned = await run({
      interactive: false,
      dryRun: true,
      only: ['engineering-rules'],
      rules: ['git-worktrees'],
      projectDir: '/proj',
      env,
      machine: { ...small, platform: 'win32' },
    });
    expect(planned).toEqual([]);
    expect(p.log.info).toHaveBeenCalledWith(expect.stringContaining('Git worktrees (wt)'));
  });

  it('does not ask for a scope when the only selected rule is unsupported', async () => {
    const prompts = vi.mocked(p.multiselect);
    prompts.mockClear();
    prompts.mockResolvedValueOnce(['engineering-rules']).mockResolvedValueOnce(['git-worktrees']);

    const planned = await run({
      interactive: true,
      dryRun: true,
      only: ['engineering-rules'],
      rules: ['git-worktrees'],
      projectDir: '/proj',
      env,
      machine: { ...small, platform: 'win32' },
    });

    expect(prompts).toHaveBeenCalledTimes(2);
    expect(planned).toEqual([]);
    expect(p.log.info).toHaveBeenCalledWith(expect.stringContaining('Skipped on win32'));
  });

  it('lets a grouped child selection enable a sibling category', async () => {
    vi.mocked(p.multiselect)
      .mockResolvedValueOnce(['engineering-rules'])
      .mockResolvedValueOnce(['comments', 'plan-first'])
      .mockResolvedValueOnce([]);
    const planned = await run({
      interactive: true,
      dryRun: true,
      only: ['engineering-rules'],
      rules: ['comments'],
      projectDir: '/proj',
      env,
      machine: small,
    });
    expect(planned.map(({ item }) => item.id)).toEqual(['engineering-rules', 'plan-first']);
    const calls = vi.mocked(p.multiselect).mock.calls;
    expect(calls.at(-3)?.[0].options).toHaveLength(10);
    const child = calls.at(-2)?.[0];
    expect(child?.initialValues).toEqual(['comments']);
    expect(child?.options).toContainEqual(expect.objectContaining({ value: 'plan-first' }));
  });
});

it('lets an explicit empty rules flag override a profile in the CLI', async () => {
  const root = await mkdtemp(join(tmpdir(), 'setup-ai-cli-rules-'));
  try {
    const project = join(root, 'project');
    const profile = join(root, 'profile.json');
    await mkdir(project);
    await writeFile(profile, JSON.stringify({ only: ['engineering-rules'], rules: ['comments'] }));
    const args = [
      fileURLToPath(new URL('./cli.ts', import.meta.url)),
      '--yes',
      '--dry-run',
      '--config',
      profile,
    ];
    const options = {
      cwd: project,
      encoding: 'utf8' as const,
      env: {
        ...process.env,
        HOME: root,
        CLAUDE_CONFIG_DIR: join(root, 'claude'),
        CODEX_HOME: join(root, 'codex'),
        PI_CODING_AGENT_DIR: join(root, 'omp'),
      },
    };

    const configured = spawnSync(process.execPath, args, options);
    const overridden = spawnSync(process.execPath, [...args, '--rules', ''], options);

    expect(configured.status, configured.stderr).toBe(0);
    expect(configured.stdout).toContain(join('rules', 'comments.md'));
    expect(overridden.status, overridden.stderr).toBe(0);
    expect(overridden.stdout).toContain('Nothing to set up.');
    expect(overridden.stdout).not.toContain(join('rules', 'comments.md'));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

describe('run with a personal section', () => {
  it('adds an existing personal.md without interviewing', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'setup-ai-personal-'));
    const personalPath = join(dir, 'personal.md');
    await writeFile(personalPath, '## About me\n');

    const planned = await run({
      interactive: false,
      dryRun: true,
      only: ['security-hooks'],
      answersDir: dir,
      projectDir: '/proj',
      env,
    });

    expect(planned.find(({ item }) => item.id === 'personal-section')?.item).toMatchObject({
      claudeMd: [personalPath],
    });
    await rm(dir, { recursive: true });
  });
});

describe('run with saved answers', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'setup-ai-answers-'));
  });

  afterEach(() => rm(dir, { recursive: true, force: true }));

  const sectionsOf = (planned: PlannedItem[], id: string) => {
    const item = planned.find((entry) => entry.item.id === id)?.item;
    return item?.kind === 'files' ? item.claudeMd : undefined;
  };

  it('writes the saved evals rules and languages in place of their catalog rules', async () => {
    await writeFile(join(dir, 'evals.md'), '## Running evals\n\n- Run evals on acme\n');
    const uses = { conversation: 'pl', commits: 'en', pullRequests: 'en', code: 'en' };
    await writeFile(
      join(dir, 'languages.json'),
      JSON.stringify({ languages: ['pl', 'en'], uses: { ...uses, docs: 'en', pages: 'pl' } }),
    );

    const planned = await run({
      interactive: false,
      dryRun: true,
      only: ['engineering-rules'],
      rules: ['language', 'evals'],
      answersDir: dir,
      projectDir: '/proj',
      env,
    });

    const [language, evals] = sectionsOf(planned, 'engineering-rules') ?? [];
    expect(evals).toEqual({ id: 'evals', text: '## Running evals\n\n- Run evals on acme' });
    expect(language).toMatchObject({ id: 'language' });
    expect(typeof language === 'object' && language.text).toContain(
      '| Conversation with me | Polish |',
    );
  });

  it('adds the 1Password commands to the rule and to the shell when the rule is selected', async () => {
    await writeFile(
      join(dir, '1password.json'),
      JSON.stringify({ accounts: [], serviceAccounts: [{ name: 'opa', vault: 'Agentic' }] }),
    );
    const shellEnv = { ...env, HOME: dir, SHELL: '/bin/zsh' };

    const planned = await run({
      interactive: false,
      dryRun: true,
      only: ['security-hooks'],
      global: ['security-hooks'],
      answersDir: dir,
      projectDir: '/proj',
      env: shellEnv,
    });

    const [rule] = sectionsOf(planned, '1password-rule') ?? [];
    expect(typeof rule === 'object' && rule.text).toContain('Reach for `opa` (vault `Agentic`)');
    expect(planned.filter(({ item }) => item.id === 'op-functions')).toHaveLength(isPosix ? 1 : 0);
  });

  it('leaves saved answers out when their rule is not selected', async () => {
    await writeFile(
      join(dir, '1password.json'),
      JSON.stringify({ accounts: [], serviceAccounts: [{ name: 'opa' }] }),
    );

    const planned = await run({
      interactive: false,
      dryRun: true,
      only: ['skills'],
      answersDir: dir,
      projectDir: '/proj',
      env: { ...env, SHELL: '/bin/zsh' },
    });

    expect(planned.some(({ item }) => item.id === 'op-functions')).toBe(false);
  });

  it('leaves the saved evals rules out when the evals rule is not selected', async () => {
    await writeFile(join(dir, 'evals.md'), '## Running evals\n\n- Run evals on acme\n');

    const planned = await run({
      interactive: false,
      dryRun: true,
      only: ['engineering-rules'],
      rules: ['pnpm'],
      answersDir: dir,
      projectDir: '/proj',
      env,
    });

    expect(sectionsOf(planned, 'engineering-rules')).toEqual(['claude-md/pnpm.md']);
  });
});

describe('run with code search', () => {
  const zvecPostInstall = (planned: Awaited<ReturnType<typeof run>>) => {
    const zg = planned.find(({ item }) => item.id === 'zvec-grep');
    return zg?.item.kind === 'installer' ? zg.item.postInstall : undefined;
  };

  it('sets the recommended model when none is given', async () => {
    const planned = await run({
      interactive: false,
      dryRun: true,
      only: ['code-search'],
      projectDir: '/proj',
      env,
      machine: small,
    });

    expect(zvecPostInstall(planned)?.[0]?.args).toContain('local/potion-multilingual-128m');
  });

  it('uses the given model', async () => {
    const planned = await run({
      interactive: false,
      dryRun: true,
      only: ['code-search'],
      embedding: 'local/qwen3-embedding-0.6b',
      projectDir: '/proj',
      env,
      machine: small,
    });

    expect(zvecPostInstall(planned)?.[0]?.args).toContain('local/qwen3-embedding-0.6b');
  });
});

describe('run with backups', () => {
  let root: string;
  let claude: string;

  const install = (options: Partial<RunOptions> = {}) =>
    run({
      interactive: false,
      dryRun: false,
      only: ['engineering-rules', 'security-hooks'],
      global: [],
      projectDir: join(root, 'project'),
      env: { HOME: join(root, 'home') },
      machine: small,
      ...options,
    });
  const backup = (file: string) => join(claude, file + BACKUP_SUFFIX);

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'setup-ai-run-'));
    claude = join(root, 'project/.claude');
    await mkdir(claude, { recursive: true });
    vi.mocked(p.log.step).mockClear();
    vi.mocked(p.outro).mockClear();
  });

  afterEach(async () => {
    process.exitCode = undefined;
    await rm(root, { recursive: true, force: true });
  });

  it.each([true, false])(
    'prints one heading for global rules (interactive: %s)',
    async (interactive) => {
      const home = join(root, 'home');
      const files = ['.claude/CLAUDE.md', '.codex/AGENTS.md', '.omp/agent/AGENTS.md'];
      for (const file of files) {
        await mkdir(dirname(join(home, file)), { recursive: true });
      }
      if (interactive) {
        vi.mocked(p.multiselect)
          .mockResolvedValueOnce(['engineering-rules'])
          .mockResolvedValueOnce(['how-i-work'])
          .mockResolvedValueOnce(['engineering-rules'])
          .mockResolvedValueOnce(['default', 'codex', 'omp']);
        vi.mocked(p.confirm).mockResolvedValueOnce(true);
      }

      await install({
        interactive,
        only: ['engineering-rules'],
        rules: ['how-i-work'],
        global: ['engineering-rules'],
        env: { HOME: home },
      });

      expect(vi.mocked(p.log.step).mock.calls).toEqual([['Engineering rules (global)']]);
      expect(p.outro).toHaveBeenLastCalledWith('Done.');
      for (const file of files) {
        expect(await readFile(join(home, file), 'utf8')).toContain('<!-- setup-ai:how-i-work -->');
      }
    },
  );

  it('removes the backups of the files it managed and leaves other backups alone', async () => {
    await writeFile(join(claude, 'CLAUDE.md'), 'My rules\n');
    await install({ only: ['security-hooks'] });
    const settings = join(claude, 'settings.json');
    const settingsBefore = await readFile(settings, 'utf8');
    for (const file of ['CLAUDE.md', 'settings.json', 'unrelated']) {
      await writeFile(backup(file), `old ${file}\n`);
    }

    const hook = join(claude, 'hooks/protect-secrets.js');
    await writeFile(hook, 'my own hook\n');

    await install();

    const doc = await readFile(join(claude, 'CLAUDE.md'), 'utf8');
    expect(doc).toMatch(/^My rules\n/);
    expect(doc).toContain('<!-- setup-ai:how-i-work -->');
    expect(doc).toContain('<!-- setup-ai:1password -->');
    expect(await readFile(settings, 'utf8')).toBe(settingsBefore);
    expect(await readFile(backup('unrelated'), 'utf8')).toBe('old unrelated\n');
    expect(existsSync(backup('CLAUDE.md'))).toBe(false);
    expect(existsSync(backup('settings.json'))).toBe(false);
    expect(existsSync(hook + BACKUP_SUFFIX)).toBe(false);
    expect(await readFile(hook, 'utf8')).not.toBe('my own hook\n');
    expect(p.outro).toHaveBeenLastCalledWith('Done.');
  });

  it('reports backups it could not remove without failing the install', async () => {
    const leftover = '/cfg/settings.json.bak-setup-ai';
    vi.mocked(removeInstallBackups).mockResolvedValueOnce([
      { path: leftover, error: new Error('EACCES: permission denied') },
    ]);

    await install();

    expect(p.log.error).toHaveBeenCalledWith(
      `Could not remove backup ${leftover}: EACCES: permission denied`,
    );
    expect(process.exitCode).toBe(1);
    expect(p.outro).toHaveBeenLastCalledWith('Installed, but could not remove some backups.');
  });

  it('removes the backup next to the file a symlink points to and keeps the link', async () => {
    const shared = join(root, 'shared');
    await mkdir(shared);
    await writeFile(join(shared, 'CLAUDE.md'), 'My rules\n');
    const link = join(claude, 'CLAUDE.md');
    await symlink(join(shared, 'CLAUDE.md'), link);
    await install();
    await writeFile(join(shared, `CLAUDE.md${BACKUP_SUFFIX}`), 'old\n');

    await install();

    expect((await lstat(link)).isSymbolicLink()).toBe(true);
    expect(await readFile(link, 'utf8')).toContain('<!-- setup-ai:how-i-work -->');
    expect(existsSync(join(shared, `CLAUDE.md${BACKUP_SUFFIX}`))).toBe(false);
    expect(existsSync(backup('CLAUDE.md'))).toBe(false);
  });

  it('keeps the original copy through a failed install and removes it after a successful retry', async () => {
    const claudeMd = join(claude, 'CLAUDE.md');
    const settings = join(claude, 'settings.json');
    await writeFile(claudeMd, 'My rules\n');
    await writeFile(settings, '{ broken');

    await install();

    expect(process.exitCode).toBe(1);
    expect(p.outro).toHaveBeenLastCalledWith(
      expect.stringContaining('Done with errors in: Block dangerous commands, protect secrets'),
    );
    expect(await readFile(backup('CLAUDE.md'), 'utf8')).toBe('My rules\n');
    const doc = await readFile(claudeMd, 'utf8');
    expect(doc).toContain('<!-- setup-ai:how-i-work -->');
    expect(doc).toContain('<!-- setup-ai:1password -->');

    await writeFile(settings, '{}');
    await install({ dryRun: true });
    expect(await readFile(backup('CLAUDE.md'), 'utf8')).toBe('My rules\n');

    process.exitCode = undefined;
    await install();

    expect(process.exitCode).toBeUndefined();
    expect(p.outro).toHaveBeenLastCalledWith('Done.');
    expect(await readFile(claudeMd, 'utf8')).toBe(doc);
    expect(existsSync(backup('CLAUDE.md'))).toBe(false);
    expect(existsSync(backup('settings.json'))).toBe(false);
  });

  it('keeps every copy when interrupted', async () => {
    const rule = join(claude, 'rules/comments.md');
    await mkdir(join(claude, 'rules'), { recursive: true });
    await writeFile(rule, 'my own rule\n');
    const claudeMd = join(claude, 'CLAUDE.md');
    await writeFile(claudeMd, 'My rules\n');
    const sentinel = new Error('exited');
    const exit = vi.spyOn(process, 'exit').mockImplementation(() => {
      throw sentinel;
    });
    const earlier = process.listeners('SIGINT');
    vi.mocked(p.log.message).mockImplementationOnce(() => {
      process.listeners('SIGINT').find((listener) => !earlier.includes(listener))?.('SIGINT');
    });

    try {
      await expect(install()).rejects.toBe(sentinel);
      expect(exit).toHaveBeenCalledWith(130);
    } finally {
      exit.mockRestore();
    }

    expect(vi.mocked(p.log.step).mock.calls.map(([title]) => title)).toEqual([
      'Engineering rules (project)',
    ]);
    expect(existsSync(join(claude, 'hooks/block-dangerous-commands.js'))).toBe(false);
    expect(await readFile(rule + BACKUP_SUFFIX, 'utf8')).toBe('my own rule\n');
    expect(await readFile(backup('CLAUDE.md'), 'utf8')).toBe('My rules\n');
  });
});

describe.skipIf(!isPosix)('worktree rule installation', () => {
  let root: string;
  let home: string;
  let project: string;
  let command: string;
  const oldCommand = '#!/usr/bin/env bash\n# Managed by setup-ai: wt\nexit 1\n';

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'setup-ai-wt-run-'));
    home = join(root, 'home');
    project = join(root, 'project');
    command = join(home, '.local/bin/wt');
    await mkdir(join(home, '.claude'), { recursive: true });
    await mkdir(join(home, '.ccs/instances/shared'), { recursive: true });
    await mkdir(join(home, '.codex'), { recursive: true });
    await mkdir(join(home, '.omp/agent'), { recursive: true });
    await mkdir(project);
    await writeFile(join(home, '.claude/settings.json'), '{}');
    await symlink(
      join(home, '.claude/settings.json'),
      join(home, '.ccs/instances/shared/settings.json'),
    );
  });

  afterEach(async () => {
    process.exitCode = undefined;
    await rm(root, { recursive: true, force: true });
  });

  const install = (options: Partial<RunOptions> = {}) =>
    run({
      interactive: false,
      dryRun: false,
      only: ['engineering-rules'],
      rules: ['git-worktrees'],
      global: ['engineering-rules'],
      projectDir: project,
      env: { HOME: home },
      machine: small,
      ...options,
    });

  it('installs one executable for all targets and is idempotent', async () => {
    const planned = await install();
    const worktrees = planned.filter(({ item }) => item.id === 'git-worktrees');
    expect(worktrees.map(({ target }) => target.agent)).toEqual(['claude', 'codex', 'omp']);
    expect(worktrees.filter(({ commandCopy }) => commandCopy)).toHaveLength(1);
    expect(worktrees.find(({ commandCopy }) => commandCopy)?.commandCopy).toMatchObject({
      path: command,
    });
    expect((await lstat(command)).mode & 0o777).toBe(0o755);
    const executable = await readFile(command);
    const docs = ['.claude/CLAUDE.md', '.codex/AGENTS.md', '.omp/agent/AGENTS.md'].map((path) =>
      join(home, path),
    );
    const before = await Promise.all(docs.map((path) => readFile(path, 'utf8')));
    for (const doc of before) expect(doc).toContain('<!-- setup-ai:git-worktrees -->');
    await install();
    expect(await readFile(command)).toEqual(executable);
    expect(await Promise.all(docs.map((path) => readFile(path, 'utf8')))).toEqual(before);
  });

  it.each([
    ['codex', '.codex/AGENTS.md', '.omp/agent/AGENTS.md'],
    ['omp', '.omp/agent/AGENTS.md', '.codex/AGENTS.md'],
  ])('installs for only %s when selected', async (instance, selected, excluded) => {
    await install({ instances: [instance] });
    expect(await readFile(join(home, selected), 'utf8')).toContain('setup-ai:git-worktrees');
    expect(existsSync(join(home, excluded))).toBe(false);
    expect(existsSync(join(home, '.claude/CLAUDE.md'))).toBe(false);
    expect(existsSync(command)).toBe(true);
  });

  it('installs a project instruction but still places the command in the home', async () => {
    await install({ global: [] });
    expect(await readFile(join(project, '.claude/CLAUDE.md'), 'utf8')).toContain(
      'setup-ai:git-worktrees',
    );
    expect(existsSync(command)).toBe(true);
    expect(existsSync(join(home, '.codex/AGENTS.md'))).toBe(false);
  });

  it('does not write either half during a dry run', async () => {
    const planned = await install({ dryRun: true });
    expect(planned.some(({ commandCopy }) => commandCopy?.path === command)).toBe(true);
    expect(existsSync(command)).toBe(false);
    expect(existsSync(join(home, '.claude/CLAUDE.md'))).toBe(false);
    expect(existsSync(join(home, '.codex/AGENTS.md'))).toBe(false);
    expect(existsSync(join(home, '.omp/agent/AGENTS.md'))).toBe(false);
  });

  it('preserves a conflicting command and skips all worktree instructions', async () => {
    await mkdir(dirname(command), { recursive: true });
    await writeFile(command, '#!/bin/sh\necho mine\n', { mode: 0o755 });
    await install({ rules: ['git-worktrees', 'comments'] });
    expect(await readFile(command, 'utf8')).toBe('#!/bin/sh\necho mine\n');
    for (const file of ['.claude/CLAUDE.md', '.codex/AGENTS.md', '.omp/agent/AGENTS.md']) {
      const doc = await readFile(join(home, file), 'utf8');
      expect(doc).not.toContain('setup-ai:git-worktrees');
      expect(doc).toContain('setup-ai:comments');
    }
    expect(process.exitCode).toBe(1);
    expect(p.log.error).toHaveBeenCalledWith(expect.stringContaining(command));
  });

  it('refuses a symlink even when it points to an older managed command', async () => {
    const referent = join(root, 'old-wt');
    await mkdir(dirname(command), { recursive: true });
    await writeFile(referent, oldCommand);
    await symlink(referent, command);

    await install();

    expect(process.exitCode).toBe(1);
    expect((await lstat(command)).isSymbolicLink()).toBe(true);
    expect(await readFile(referent, 'utf8')).toBe(oldCommand);
    for (const file of ['.claude/CLAUDE.md', '.codex/AGENTS.md', '.omp/agent/AGENTS.md']) {
      expect(existsSync(join(home, file))).toBe(false);
    }
  });

  it('replaces an older managed command and leaves it executable', async () => {
    await mkdir(dirname(command), { recursive: true });
    await writeFile(command, oldCommand);

    await install();

    expect(await readFile(command)).toEqual(await readFile(new URL('bin/wt', PAYLOAD_DIR)));
    expect((await lstat(command)).mode & 0o777).toBe(0o755);
    expect(await readFile(join(home, '.claude/CLAUDE.md'), 'utf8')).toContain(
      'setup-ai:git-worktrees',
    );
  });
});

describe('resolveItems', () => {
  it('intersects rules with categories without enabling disabled siblings', () => {
    const planned = resolveItems(
      {
        categories: ['engineering-rules', 'context-saving'],
        global: [],
        rules: ['tests', 'tests', 'plan-first', 'save-context'],
      },
      '/proj',
      env,
    );
    expect(planned.map(({ item }) => item.id)).toEqual(['engineering-rules', 'context-rules']);
    expect(planned[0]?.item).toMatchObject({
      files: ['rules/tests.md'],
      claudeMd: ['claude-md/tests.md'],
    });
    expect(planned[1]?.item).toMatchObject({ claudeMd: ['claude-md/save-context.md'] });
  });

  it('distinguishes no rule filter from an empty rule filter', () => {
    const base = { categories: ['process-flow'] as const, global: [] };
    expect(resolveItems(base, '/proj', env).map(({ item }) => item.id)).toEqual([
      'plannotator',
      'plan-first',
    ]);
    expect(resolveItems({ ...base, rules: [] }, '/proj', env)).toEqual([]);
    expect(
      resolveItems({ ...base, rules: ['plan-first'] }, '/proj', env).map(({ item }) => item.id),
    ).toEqual(['plan-first']);
  });

  it('sends the chosen categories global and keeps the rest in the project', () => {
    const planned = resolveItems(
      { categories: ['security-hooks', 'process-flow'], global: ['security-hooks'] },
      '/proj',
      env,
    );

    expect(planned.map(({ item, target }) => [item.id, target.dir])).toEqual([
      ['plannotator', '/proj/.claude'],
      ['plan-first', '/proj/.claude'],
      ['security-hooks', '/cfg'],
      ['1password-rule', '/cfg'],
    ]);
  });

  it('keeps a global-only item global and flags it', () => {
    const [zg] = resolveItems({ categories: ['code-search'], global: [] }, '/proj', env);

    expect(zg).toMatchObject({ item: { id: 'zvec-grep' }, forced: true });
    expect(zg?.target.scope).toBe('global');
  });

  describe('with ccs instances', () => {
    let home: string;

    beforeEach(async () => {
      home = await mkdtemp(join(tmpdir(), 'setup-ai-home-'));
      const shared = join(home, '.claude');
      await mkdir(shared);
      await writeFile(join(shared, 'settings.json'), '{}');
      for (const name of ['personal', 'work']) {
        const dir = join(home, '.ccs/instances', name);
        await mkdir(dir, { recursive: true });
        await symlink(join(shared, 'settings.json'), join(dir, 'settings.json'));
      }
      await mkdir(join(home, '.ccs/instances/solo'));
      await mkdir(join(home, '.ccs/instances/.locks'));
    });

    afterEach(() => rm(home, { recursive: true, force: true }));

    const plan = (instances?: string[]) =>
      resolveItems(
        { categories: ['security-hooks', 'engineering-plugins'], global: CATEGORY_IDS, instances },
        '/proj',
        { HOME: home },
      ).filter(({ item }) => item.id === 'security-hooks' || item.id === 'fd3');

    it('writes files once per real dir and installs plugins in every config dir', async () => {
      const real = await realpath(home);

      expect(
        plan().map(({ item, target }) => [item.id, target.name ?? target.dir, target.env]),
      ).toEqual([
        ['fd3', 'default', { CLAUDE_CONFIG_DIR: undefined }],
        ['fd3', 'personal', { CLAUDE_CONFIG_DIR: join(home, '.ccs/instances/personal') }],
        ['fd3', 'solo', { CLAUDE_CONFIG_DIR: join(home, '.ccs/instances/solo') }],
        ['fd3', 'work', { CLAUDE_CONFIG_DIR: join(home, '.ccs/instances/work') }],
        ['security-hooks', join(real, '.claude'), { CLAUDE_CONFIG_DIR: undefined }],
        [
          'security-hooks',
          join(home, '.ccs/instances/solo'),
          { CLAUDE_CONFIG_DIR: join(home, '.ccs/instances/solo') },
        ],
      ]);
    });

    it('limits global items to the chosen config dirs', () => {
      expect(plan(['work']).map(({ target }) => target.env.CLAUDE_CONFIG_DIR)).toEqual([
        join(home, '.ccs/instances/work'),
        join(home, '.ccs/instances/work'),
      ]);
    });

    it('rejects an unknown config dir', () => {
      expect(() => plan(['nope'])).toThrow('unknown config dir nope; found default, personal');
    });

    it('installs tools and skills once for the machine', () => {
      const ids = resolveItems(
        { categories: ['code-search', 'skills'], global: CATEGORY_IDS },
        '/proj',
        { HOME: home },
      )
        .filter(({ item }) => item.kind === 'installer' || item.kind === 'skill')
        .map(({ item }) => item.id);

      expect(ids).toContain('zvec-grep');
      expect(ids).toEqual([...new Set(ids)]);
    });

    it('skips files and the dir CLAUDE_CONFIG_DIR already names', async () => {
      await writeFile(join(home, '.ccs/instances/notes.txt'), '');

      const names = findConfigDirs({
        HOME: home,
        CLAUDE_CONFIG_DIR: join(home, '.ccs/instances/work'),
      }).map(({ name }) => name);

      expect(names).toEqual(['work', 'personal', 'solo']);
    });

    it('finds Codex and oh-my-pi after the Claude dirs, at their env overrides too', async () => {
      await mkdir(join(home, '.codex'));
      await mkdir(join(home, 'omp-dir'));

      const found = findConfigDirs({ HOME: home, PI_CODING_AGENT_DIR: join(home, 'omp-dir') })
        .slice(-2)
        .map(({ agent, dir, mcpConfig }) => [agent, dir, mcpConfig]);

      expect(found).toEqual([
        ['codex', join(home, '.codex'), join(home, '.codex/config.toml')],
        ['omp', join(home, 'omp-dir'), join(home, 'omp-dir/mcp.json')],
      ]);
    });

    it('sends Codex and oh-my-pi only the items marked for them', async () => {
      await mkdir(join(home, '.codex'));
      await mkdir(join(home, '.omp/agent'), { recursive: true });

      const planned = resolveItems(
        {
          categories: ['security-hooks', 'engineering-plugins', 'conveniences'],
          global: CATEGORY_IDS,
          instances: ['codex', 'omp'],
        },
        '/proj',
        { HOME: home },
      ).map(({ item, target }) => [item.id, target.agent]);

      expect(planned).toEqual([
        ['security-hooks', 'codex'],
        ['security-hooks', 'omp'],
        ['1password-rule', 'codex'],
        ['1password-rule', 'omp'],
      ]);
    });

    it('installs a skill once for Claude and once in ~/.agents for Codex and oh-my-pi', async () => {
      await mkdir(join(home, '.codex'));
      await mkdir(join(home, '.omp/agent'), { recursive: true });

      const targets = resolveItems({ categories: ['skills'], global: CATEGORY_IDS }, '/proj', {
        HOME: home,
      })
        .filter(({ item }) => item.id === 'humanizer')
        .map(({ target }) => [target.agent, target.dir, target.name]);

      expect(targets).toEqual([
        ['claude', join(home, '.claude'), 'default'],
        ['codex', join(home, '.agents'), 'codex, omp'],
      ]);
    });

    it('plans one browser runtime before the Claude and shared browser skills', async () => {
      await mkdir(join(home, '.codex'));
      await mkdir(join(home, '.omp/agent'), { recursive: true });

      const planned = await run({
        interactive: false,
        dryRun: true,
        only: ['skills'],
        projectDir: '/proj',
        env: { HOME: home },
        machine: small,
      });

      expect(
        planned
          .filter(({ item }) => item.id.startsWith('agent-browser'))
          .map(({ item, target }) => [item.id, target.scope, target.name]),
      ).toEqual([
        ['agent-browser-runtime', 'global', 'default'],
        ['agent-browser', 'global', 'default'],
        ['agent-browser', 'global', 'codex, omp'],
      ]);
      expect(p.note).toHaveBeenCalledWith(
        expect.stringContaining(
          'run agent-browser install --with-deps (only if Chromium cannot start because system libraries are missing; may require sudo)',
        ),
        'Plan',
      );
    });

    it.each([
      ['codex', '.codex', 'darwin'],
      ['omp', '.omp/agent', 'win32'],
    ] as const)(
      'plans the plain browser setup with only %s selected',
      async (agent, dir, platform) => {
        await mkdir(join(home, dir), { recursive: true });

        const planned = await run({
          interactive: false,
          dryRun: true,
          only: ['skills'],
          instances: [agent],
          projectDir: '/proj',
          env: { HOME: home },
          machine: { ...small, platform },
        });

        expect(
          planned
            .filter(({ item }) => item.id.startsWith('agent-browser'))
            .map(({ item, target }) => [item.id, target.name]),
        ).toEqual([
          ['agent-browser-runtime', agent],
          ['agent-browser', agent],
        ]);
        const note = vi.mocked(p.note).mock.lastCall?.[0];
        expect(
          note?.split('\n').filter((line) => line.startsWith('    run agent-browser ')),
        ).toEqual(['    run agent-browser install']);
      },
    );

    it('points the files of Codex and oh-my-pi, but not of Claude, at ~/.agents for their rules', async () => {
      await mkdir(join(home, '.codex'));
      await mkdir(join(home, '.omp/agent'), { recursive: true });

      const targets = resolveItems(
        { categories: ['engineering-rules'], global: CATEGORY_IDS },
        '/proj',
        { HOME: home },
      ).map(({ target }) => [target.agent, target.agentsDir]);

      expect(Object.fromEntries(targets)).toEqual({
        claude: undefined,
        codex: join(home, '.agents'),
        omp: join(home, '.agents'),
      });
    });

    it('gives oh-my-pi a profile plugin but none of the catalog plugins', async () => {
      await mkdir(join(home, '.omp/agent'), { recursive: true });
      const { items } = parseProfile(
        JSON.stringify({ plugins: [{ plugin: 'p', marketplace: { name: 'm', source: 'o/r' } }] }),
        '/profile.json',
      );

      const ids = resolveItems(
        {
          categories: ['engineering-plugins'],
          global: CATEGORY_IDS,
          instances: ['omp'],
          personal: items,
        },
        '/proj',
        { HOME: home },
      ).map(({ item, target }) => [item.id, target.agent]);

      expect(ids).toEqual([['plugin-p@m', 'omp']]);
    });

    it('leaves out Codex and oh-my-pi when their dirs are missing', () => {
      const agents = findConfigDirs({ HOME: home, CODEX_HOME: join(home, 'none') }).map(
        ({ agent }) => agent,
      );

      expect(agents).toEqual(['claude', 'claude', 'claude', 'claude']);
    });
  });
});

describe('scopeChoices', () => {
  it('offers categories with an item that supports both scopes on the selected platform', () => {
    const selection = { categories: ['code-search', 'conveniences'] as const };
    expect(scopeChoices(selection, 'linux')).toEqual(['code-search']);
    expect(scopeChoices(selection, 'darwin')).toEqual(['code-search', 'conveniences']);
  });

  it('uses the selected leaves to decide whether scope matters', () => {
    const categories: CategoryId[] = ['context-saving', 'tool-call-hygiene', 'process-flow'];
    expect(scopeChoices({ categories, rules: ['save-context'] })).toEqual([]);
    expect(scopeChoices({ categories, rules: ['tool-call-hygiene'] })).toEqual([
      'tool-call-hygiene',
    ]);
    expect(scopeChoices({ categories, rules: ['plan-first'] })).toEqual(['process-flow']);
    expect(scopeChoices({ categories, rules: [] })).toEqual([]);
  });
});
