import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { run } from './run.ts';

vi.mock('./ui/prompts.ts', () => ({
  intro: vi.fn(),
  outro: vi.fn(),
  note: vi.fn(),
  cancel: vi.fn(),
  isCancel: vi.fn(() => false),
  log: { info: vi.fn(), step: vi.fn(), message: vi.fn(), error: vi.fn() },
}));

const supported = process.platform === 'linux' || process.platform === 'darwin';

describe.skipIf(!supported)('installed wt', () => {
  let root: string;
  let home: string;
  let repo: string;
  let remote: string;
  let wt: string;
  let env: NodeJS.ProcessEnv;

  function command(file: string, args: string[], cwd = repo, extra: NodeJS.ProcessEnv = {}) {
    return spawnSync(file, args, { cwd, env: { ...env, ...extra }, encoding: 'utf8' });
  }

  function git(...args: string[]) {
    const result = command('git', args);
    if (result.status !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
    return result.stdout.trim();
  }

  function execute(args: string[], cwd = repo, extra: NodeJS.ProcessEnv = {}) {
    return command(wt, args, cwd, extra);
  }

  beforeEach(async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), 'setup-ai-wt-')));
    home = join(root, 'home');
    repo = join(root, 'repo');
    remote = join(root, 'remote.git');
    const bin = join(root, 'bin');
    await mkdir(home, { recursive: true });
    await mkdir(bin);
    env = {
      HOME: home,
      PATH: `${bin}:${process.env.PATH}`,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: join(root, 'gitconfig'),
      GIT_TERMINAL_PROMPT: '0',
      PNPM_LOG: join(root, 'pnpm.log'),
    };
    await writeFile(join(bin, 'pnpm'), '#!/bin/sh\nprintf "%s|%s\\n" "$PWD" "$*" >> "$PNPM_LOG"\n');
    await writeFile(join(bin, 'zg'), '#!/bin/sh\necho "index configured"\n');
    await chmod(join(bin, 'pnpm'), 0o755);
    await chmod(join(bin, 'zg'), 0o755);
    let result = command('git', ['init', '--bare', '--initial-branch=main', remote], root);
    if (result.status !== 0) throw new Error(result.stderr);
    result = command('git', ['clone', remote, repo], root);
    if (result.status !== 0) throw new Error(result.stderr);
    git('config', 'user.name', 'Test User');
    git('config', 'user.email', 'test@example.invalid');
    await writeFile(join(repo, 'tracked.txt'), 'main\n');
    git('add', 'tracked.txt');
    git('commit', '-m', 'initial');
    git('push', '-u', 'origin', 'main');
    await run({
      interactive: false,
      dryRun: false,
      only: ['engineering-rules'],
      rules: ['git-worktrees'],
      global: ['engineering-rules'],
      projectDir: repo,
      env,
      machine: { platform: process.platform, arch: 'x64', cpus: 2, memoryGb: 4 },
    });
    wt = join(home, '.local/bin/wt');
    expect(existsSync(wt)).toBe(true);
  });

  afterEach(async () => {
    process.exitCode = undefined;
    await rm(root, { recursive: true, force: true });
  });

  it('creates a sibling from a subdirectory, copies local seeds and index, and installs on opt-in', async () => {
    await mkdir(join(repo, '.claude'), { recursive: true });
    await mkdir(join(repo, '.zvec-grep'));
    await mkdir(join(repo, 'nested'));
    await writeFile(join(repo, 'CLAUDE.local.md'), 'local rules\n');
    await writeFile(join(repo, '.claude/settings.local.json'), '{"local":true}\n');
    await writeFile(join(repo, '.zgignore'), 'ignored\n');
    await writeFile(join(repo, '.zvec-grep/index'), 'index data\n');
    await writeFile(join(repo, 'package.json'), '{}\n');
    git('add', 'package.json');
    git('commit', '-m', 'add package');
    git('push');

    const result = execute(['feature-login'], join(repo, 'nested'), { WT_INSTALL: '1' });
    expect(result.status, result.stderr).toBe(0);
    const sibling = join(root, 'repo-feature-login');
    expect(command('git', ['branch', '--show-current'], sibling).stdout.trim()).toBe(
      'feat/feature-login',
    );
    expect(command('git', ['rev-parse', 'HEAD'], sibling).stdout.trim()).toBe(
      git('rev-parse', 'origin/main'),
    );
    for (const file of [
      'CLAUDE.local.md',
      '.claude/settings.local.json',
      '.zgignore',
      '.zvec-grep/index',
    ]) {
      expect(await readFile(join(sibling, file), 'utf8')).toBe(
        await readFile(join(repo, file), 'utf8'),
      );
    }
    expect(await readFile(join(root, 'pnpm.log'), 'utf8')).toBe(`${sibling}|install\n`);
  });

  it('skips dependency installation without opt-in even when a manifest exists', async () => {
    await writeFile(join(repo, 'package.json'), '{}\n');
    git('add', 'package.json');
    git('commit', '-m', 'add package');
    git('push');

    const result = execute(['review']);

    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain('Skipping pnpm install');
    expect(existsSync(join(root, 'pnpm.log'))).toBe(false);
  });

  it('flattens directory names but keeps slash-containing branches intact', () => {
    const result = execute(['fix/api/login']);
    expect(result.status, result.stderr).toBe(0);
    expect(
      command('git', ['branch', '--show-current'], join(root, 'repo-fix-api-login')).stdout.trim(),
    ).toBe('fix/api/login');
  });

  it('tracks a remote branch and uses an existing local branch', () => {
    git('push', 'origin', 'main:refs/heads/pr-42');
    const remoteResult = execute(['review', '--branch', 'pr-42']);
    expect(remoteResult.status, remoteResult.stderr).toBe(0);
    const sibling = join(root, 'repo-review');
    expect(
      command('git', ['rev-parse', '--abbrev-ref', '@{upstream}'], sibling).stdout.trim(),
    ).toBe('origin/pr-42');
    git('branch', 'local-branch');
    const localResult = execute(['local', '--branch', 'local-branch']);
    expect(localResult.status, localResult.stderr).toBe(0);
    expect(
      command('git', ['branch', '--show-current'], join(root, 'repo-local')).stdout.trim(),
    ).toBe('local-branch');
  });

  it('uses the remote default branch even when origin/HEAD still points to main', async () => {
    git('checkout', '-b', 'stable');
    await writeFile(join(repo, 'stable.txt'), 'stable\n');
    git('add', 'stable.txt');
    git('commit', '-m', 'stable');
    const baseCommit = git('rev-parse', 'HEAD');
    git('push', 'origin', 'stable');
    git('checkout', 'main');
    git('--git-dir', remote, 'symbolic-ref', 'HEAD', 'refs/heads/stable');
    git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main');

    const result = execute(['default-base']);

    expect(result.status, result.stderr).toBe(0);
    expect(
      command('git', ['rev-parse', 'HEAD'], join(root, 'repo-default-base')).stdout.trim(),
    ).toBe(baseCommit);
  });

  it('uses the overridden base ref with a single-branch fetch refspec', async () => {
    git('checkout', '-b', 'develop');
    await writeFile(join(repo, 'develop.txt'), 'develop\n');
    git('add', 'develop.txt');
    git('commit', '-m', 'develop');
    const baseCommit = git('rev-parse', 'HEAD');
    git('push', 'origin', 'develop');
    git('checkout', 'main');
    git('config', 'remote.origin.fetch', '+refs/heads/main:refs/remotes/origin/main');
    git('update-ref', '-d', 'refs/remotes/origin/develop');
    const result = execute(['base-check', '--base', 'origin/develop']);
    expect(result.status, result.stderr).toBe(0);
    expect(command('git', ['rev-parse', 'HEAD'], join(root, 'repo-base-check')).stdout.trim()).toBe(
      baseCommit,
    );
  });

  it('cuts a new branch from a local base ref without fetching it', async () => {
    git('checkout', '-b', 'feat/login');
    await writeFile(join(repo, 'login.txt'), 'login\n');
    git('add', 'login.txt');
    git('commit', '-m', 'login');
    const baseCommit = git('rev-parse', 'HEAD');
    git('checkout', 'main');

    const result = execute(['stacked', '--base', 'feat/login']);

    expect(result.status, result.stderr).toBe(0);
    const sibling = join(root, 'repo-stacked');
    expect(command('git', ['branch', '--show-current'], sibling).stdout.trim()).toBe(
      'feat/stacked',
    );
    expect(command('git', ['rev-parse', 'HEAD'], sibling).stdout.trim()).toBe(baseCommit);
  });

  it('ignores the base for an existing branch and says so', () => {
    git('checkout', '-b', 'feat/existing');
    git('commit', '--allow-empty', '-m', 'existing work');
    const existingCommit = git('rev-parse', 'HEAD');
    git('checkout', 'main');

    const result = execute(['existing', '--base', 'origin/main']);

    expect(result.status, result.stderr).toBe(0);
    const sibling = join(root, 'repo-existing');
    expect(command('git', ['branch', '--show-current'], sibling).stdout.trim()).toBe(
      'feat/existing',
    );
    expect(command('git', ['rev-parse', 'HEAD'], sibling).stdout.trim()).toBe(existingCommit);
    expect(result.stderr).toContain(
      'branch feat/existing already exists, ignoring --base origin/main',
    );
  });

  it.each([
    { args: ['review', 'pr-42'], message: 'use --branch pr-42' },
    { args: ['review', '--force'], message: 'unknown option: --force' },
    { args: ['review', '-b', 'main'], message: 'unknown option: -b' },
    { args: ['review', '--base'], message: '--base needs a ref' },
  ])('rejects $args', ({ args, message }) => {
    const result = execute(args);

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain(message);
    expect(existsSync(join(root, 'repo-review'))).toBe(false);
  });

  it('seeds from the main checkout when run inside a linked worktree', async () => {
    const linked = join(root, 'repo-linked');
    git('worktree', 'add', '-b', 'linked', linked);
    await mkdir(join(repo, '.zvec-grep'));
    await writeFile(join(repo, '.zvec-grep/index'), 'main index\n');
    await writeFile(join(repo, 'CLAUDE.local.md'), 'main rules\n');
    await writeFile(join(linked, 'CLAUDE.local.md'), 'stale rules\n');

    const result = execute(['from-linked'], linked);

    expect(result.status, result.stderr).toBe(0);
    const sibling = join(root, 'repo-from-linked');
    expect(await readFile(join(sibling, 'CLAUDE.local.md'), 'utf8')).toBe('main rules\n');
    expect(await readFile(join(sibling, '.zvec-grep/index'), 'utf8')).toBe('main index\n');
  });

  it('prefers the index of the linked worktree it runs in', async () => {
    const linked = join(root, 'repo-linked');
    git('worktree', 'add', '-b', 'linked', linked);
    for (const [checkout, index] of [
      [repo, 'main index\n'],
      [linked, 'linked index\n'],
    ] as const) {
      await mkdir(join(checkout, '.zvec-grep'));
      await writeFile(join(checkout, '.zvec-grep/index'), index);
    }

    const result = execute(['from-linked'], linked);

    expect(result.status, result.stderr).toBe(0);
    expect(await readFile(join(root, 'repo-from-linked/.zvec-grep/index'), 'utf8')).toBe(
      'linked index\n',
    );
  });

  it('copies local files from the current worktree of a bare repository', async () => {
    const linked = join(root, 'bare-main');
    git('--git-dir', remote, 'worktree', 'add', linked, 'main');
    await writeFile(join(linked, 'CLAUDE.local.md'), 'local rules\n');

    const result = execute(['from-bare', '--base', 'main'], linked);

    expect(result.status, result.stderr).toBe(0);
    expect(await readFile(join(root, 'remote.git-from-bare/CLAUDE.local.md'), 'utf8')).toBe(
      'local rules\n',
    );
  });

  it('cuts from a base when the repository has no origin', () => {
    git('remote', 'rename', 'origin', 'upstream');

    const result = execute(['no-origin', '--base', 'upstream/main']);

    expect(result.status, result.stderr).toBe(0);
    expect(
      command('git', ['branch', '--show-current'], join(root, 'repo-no-origin')).stdout.trim(),
    ).toBe('feat/no-origin');
  });

  it('asks for a base when the repository has no origin', () => {
    git('remote', 'rename', 'origin', 'upstream');

    const result = execute(['no-origin']);

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('pass --base <ref>');
  });

  it('creates a worktree from a rewritten remote base without moving the local branch', () => {
    const previousBase = git('rev-parse', 'origin/main');
    const publisher = join(root, 'publisher');
    git('clone', remote, publisher);
    git('-C', publisher, 'config', 'user.name', 'Test User');
    git('-C', publisher, 'config', 'user.email', 'test@example.invalid');
    git('-C', publisher, 'commit', '--amend', '-m', 'rewrite base');
    const rewrittenBase = git('-C', publisher, 'rev-parse', 'HEAD');
    git('-C', publisher, 'push', '--force-with-lease', 'origin', 'main');
    expect(git('rev-parse', 'origin/main')).toBe(previousBase);

    const result = execute(['rewritten-base']);

    expect(result.status, result.stderr).toBe(0);
    expect(git('-C', join(root, 'repo-rewritten-base'), 'rev-parse', 'HEAD')).toBe(rewrittenBase);
    expect(git('rev-parse', 'origin/main')).toBe(rewrittenBase);
    expect(git('rev-parse', 'main')).toBe(previousBase);
  });

  it('uses legacy porcelain output when Git lacks NUL-delimited records', async () => {
    const legacyRepo = join(root, 'repo "legacy"');
    const clone = command('git', ['clone', remote, legacyRepo], root);
    expect(clone.status, clone.stderr).toBe(0);
    const linked = join(root, 'linked');
    const added = command('git', ['worktree', 'add', '-b', 'linked', linked], legacyRepo);
    expect(added.status, added.stderr).toBe(0);
    const realGit = command('sh', ['-c', 'command -v git']).stdout.trim();
    const shim = join(root, 'bin', 'git');
    await writeFile(
      shim,
      `#!/bin/sh
case "$*" in
  'worktree list --porcelain -z') exit 129 ;;
  'worktree list --porcelain') printf 'worktree %s\\n\\n' "$LEGACY_REPO"; exit ;;
esac
exec "$REAL_GIT" "$@"
`,
      { mode: 0o755 },
    );

    const result = execute(['legacy'], linked, { REAL_GIT: realGit, LEGACY_REPO: legacyRepo });

    expect(result.status, result.stderr).toBe(0);
    expect(existsSync(join(root, 'repo "legacy"-legacy', 'tracked.txt'))).toBe(true);
  });

  it('skips missing seeds, index, and dependencies', () => {
    const result = execute(['empty']);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain('not configured for this repository, skipped');
    expect(result.stdout).toContain('No package.json, skipping pnpm install');
    expect(existsSync(join(root, 'repo-empty/.zvec-grep'))).toBe(false);
    expect(existsSync(join(root, 'pnpm.log'))).toBe(false);
  });

  it.each([
    { status: 'unconfigured', body: 'echo "index not configured"' },
    { status: 'failed', body: 'exit 1' },
  ])('does not copy an existing index when status is $status', async ({ body }) => {
    await mkdir(join(repo, '.zvec-grep'));
    await writeFile(join(repo, '.zvec-grep', 'index'), 'not usable\n');
    await writeFile(join(root, 'bin', 'zg'), `#!/bin/sh\n${body}\n`);

    const result = execute(['bad-index']);

    expect(result.status, result.stderr).toBe(0);
    expect(existsSync(join(root, 'repo-bad-index', '.zvec-grep'))).toBe(false);
    expect(result.stdout).toContain('not configured for this repository, skipped');
  });

  it('warns and completes when an index is configured but its guard is missing', async () => {
    await writeFile(
      join(home, '.claude.json'),
      JSON.stringify({
        projects: {
          [repo]: { mcpServers: { zvec_grep: { env: { ZVEC_GREP_EMBEDDING: 'test-model' } } } },
        },
      }),
    );
    const result = execute(['no-guard']);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain('index-guard.sh was not found');
    expect(existsSync(join(root, 'repo-no-guard'))).toBe(true);
  });

  it.each([
    { args: '', expected: [] },
    { args: '--scope local', expected: ['--scope', 'local'] },
  ])('rebuilds with index args "$args" and no embedding model', async ({ args, expected }) => {
    const checkout = join(root, 'separate');
    const gitDir = join(root, 'metadata', 'separate.git');
    await mkdir(join(root, 'metadata'));
    const clone = command('git', ['clone', '--separate-git-dir', gitDir, remote, checkout], root);
    expect(clone.status, clone.stderr).toBe(0);
    await writeFile(
      join(home, '.claude.json'),
      JSON.stringify({
        projects: {
          [checkout]: { mcpServers: { zvec_grep: { env: { ZG_INDEX_ARGS: args } } } },
        },
      }),
    );
    const guard = join(root, 'index-guard');
    const record = join(root, 'guard-args');
    await writeFile(guard, '#!/bin/sh\nprintf "%s\\n" "$@" > "$GUARD_RECORD"\n', { mode: 0o755 });

    const result = execute(['index'], checkout, { WT_INDEX_GUARD: guard, GUARD_RECORD: record });

    expect(result.status, result.stderr).toBe(0);
    await vi.waitFor(async () => {
      expect((await readFile(record, 'utf8')).split('\n')).toEqual([
        join(root, 'separate-index'),
        ...expected,
        '',
      ]);
    });
  });

  it.each([
    { source: 'plugin cache', path: 'cache/cc-toolkit/code-index/1.2.3/scripts' },
    {
      source: 'marketplace checkout',
      path: 'marketplaces/cc-toolkit/plugins/code-index/scripts',
    },
  ])('finds the index guard in the $source of the config directory', async ({ path }) => {
    const config = join(root, 'custom Claude');
    const scripts = join(config, 'plugins', path);
    await mkdir(scripts, { recursive: true });
    await writeFile(
      join(config, '.claude.json'),
      JSON.stringify({
        projects: {
          [repo]: { mcpServers: { zvec_grep: { env: { ZVEC_GREP_EMBEDDING: 'test-model' } } } },
        },
      }),
    );
    const record = join(root, 'custom-guard-args');
    await writeFile(
      join(scripts, 'index-guard.sh'),
      '#!/bin/sh\nprintf "%s\\n" "$@" > "$GUARD_RECORD"\n',
      { mode: 0o755 },
    );

    const result = execute(['custom-guard'], repo, {
      CLAUDE_CONFIG_DIR: config,
      GUARD_RECORD: record,
    });

    expect(result.status, result.stderr).toBe(0);
    await vi.waitFor(async () => {
      expect(await readFile(record, 'utf8')).toBe(
        `${join(root, 'repo-custom-guard')}\n--embedding\ntest-model\n`,
      );
    });
  });

  it.each(['symlinked parent', 'tracked destination'] as const)(
    'refuses a %s before copying local seeds',
    async (conflict) => {
      git('checkout', '-b', 'seed-conflict');
      const outside = join(root, 'outside');
      const seedPath = '.claude/settings.local.json';
      if (conflict === 'symlinked parent') {
        await mkdir(outside);
        await symlink(outside, join(repo, '.claude'));
        git('add', '.claude');
      } else {
        await mkdir(join(repo, '.claude'));
        await writeFile(join(repo, seedPath), 'tracked settings\n');
        git('add', seedPath);
      }
      git('commit', '-m', 'add seed conflict');
      git('checkout', 'main');
      await mkdir(join(repo, '.claude'), { recursive: true });
      await writeFile(join(repo, 'CLAUDE.local.md'), 'local rules\n');
      await writeFile(join(repo, seedPath), 'local settings\n');

      const result = execute(['conflict', '--branch', 'seed-conflict']);
      const sibling = join(root, 'repo-conflict');

      expect(result.status).toBe(1);
      expect(existsSync(join(sibling, 'CLAUDE.local.md'))).toBe(false);
      if (conflict === 'symlinked parent') {
        expect(result.stderr).toContain('refusing to seed through a symlink');
        expect(existsSync(join(outside, 'settings.local.json'))).toBe(false);
      } else {
        expect(result.stderr).toContain('refusing to overwrite a seed destination');
        expect(await readFile(join(sibling, seedPath), 'utf8')).toBe('tracked settings\n');
      }
    },
  );

  it.each([
    { name: 'missing', args: [] },
    { name: 'empty', args: [''] },
  ])('rejects a $name worktree name', ({ args }) => {
    const missing = execute(args);
    expect(missing.status).not.toBe(0);
    expect(missing.stderr).toContain('usage:');
  });

  it('leaves an existing destination untouched', async () => {
    const destination = join(root, 'repo-taken');
    await mkdir(destination);
    await writeFile(join(destination, 'keep'), 'untouched');

    const taken = execute(['taken']);

    expect(taken.status).not.toBe(0);
    expect(await readFile(join(destination, 'keep'), 'utf8')).toBe('untouched');
  });

  it('installs a wt-clean that reports a directory without repositories', async () => {
    const empty = join(root, 'empty');
    await mkdir(empty);

    const result = command(join(home, '.local/bin/wt-clean'), [], empty);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('no repositories below this directory');
  });

  it('leaves no worktree when the remote query fails', () => {
    git('remote', 'set-url', 'origin', join(root, 'missing.git'));

    const failed = execute(['unreachable']);

    expect(failed.status).not.toBe(0);
    expect(failed.stderr).toContain('failed to query remote');
    expect(existsSync(join(root, 'repo-unreachable'))).toBe(false);
  });
});
