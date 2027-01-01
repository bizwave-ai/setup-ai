import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import {
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  readlink,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CategoryId } from './catalog/types.ts';
import type * as Exec from './exec.ts';
import type * as Fs from './fs.ts';
import { BACKUP_SUFFIX, removeInstallBackups } from './fs.ts';
import { parseProfile } from './profile.ts';
import { type ModelFlags, type RunOptions, run } from './run.ts';
import { CATEGORY_IDS, type PlannedItem, placementChoices, resolveItems } from './selection.ts';
import { findConfigDirs, PAYLOAD_DIR } from './target.ts';
import { askEvals } from './ui/evals.ts';
import * as p from './ui/prompts.ts';
import { pick } from './ui/wizard.ts';

vi.mock('./ui/evals.ts', () => ({ askEvals: vi.fn(async () => ({})) }));
vi.mock('./ui/wizard.ts', () => ({ pick: vi.fn() }));
function answerWizard(
  agents: import('./catalog/types.ts').Agent[],
  projectItems: string[],
  globalItems?: string[],
) {
  vi.mocked(pick).mockImplementationOnce(async ({ selection }) => ({
    ...selection,
    agents,
    scope: globalItems ? 'global-and-project' : 'project',
    globalItems: globalItems ?? [],
    projectItems,
  }));
}
function wizardContext() {
  const context = vi.mocked(pick).mock.lastCall?.[0];
  if (!context) throw new Error('wizard not called');
  return context;
}

vi.mock('./ui/prompts.ts', () => ({
  withSession: async (run: (s: AbortSignal) => Promise<unknown>) =>
    run(new AbortController().signal),
  stage: vi.fn(),
  details: vi.fn(),
  intro: vi.fn(),
  outro: vi.fn(),
  note: vi.fn(),
  cancel: vi.fn(),

  select: vi.fn(async ({ initialValue }) => initialValue),
  confirm: vi.fn(),
  text: vi.fn(),
  log: {
    success: vi.fn(),
    info: vi.fn(),
    step: vi.fn(),
    message: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}));

vi.mock('./exec.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof Exec>()),
  exec: vi.fn(async () => []),
  capture: vi.fn(async ({ cmd, args }) =>
    cmd === 'omp' ? (args.includes('marketplace') ? '' : '{"marketplace":[]}') : '[]',
  ),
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

    expect(pick).not.toHaveBeenCalled();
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
    ).toEqual([
      'zvec-grep',
      'context7',
      'firecrawl',
      'web-search-rule',
      'agent-browser-runtime',
      'statusline',
    ]);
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

  it('sends tool call hygiene and the event logger global unless told otherwise', async () => {
    const only: readonly CategoryId[] = ['tool-call-hygiene', 'event-logger'];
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

    expect(ids(recommended)).toEqual(['tool-call-hygiene', 'event-logger']);
    expect(dirs(recommended)).toEqual(['/cfg', '/cfg']);
    expect(ids(local)).toEqual(ids(recommended));
    expect(dirs(local)).toEqual(['/proj/.claude', '/proj/.claude']);
  });

  it('selects project output style when global defaults are cleared', async () => {
    const planned = await run({
      interactive: false,
      dryRun: true,
      only: ['output-style'],
      global: [],
      projectDir: '/proj',
      env,
    });

    expect(planned.map(({ item, target }) => [item.id, target.dir])).toEqual([
      ['attention-kind', '/proj/.claude'],
    ]);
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

  it('skips an exact item this platform does not support instead of failing', async () => {
    const planned = await run({
      interactive: false,
      dryRun: true,
      globalItems: ['git-worktrees'],
      projectItems: [],
      projectDir: '/proj',
      env,
      machine: { ...small, platform: 'win32' },
    });
    expect(planned).toEqual([]);
    expect(p.log.info).toHaveBeenCalledWith(expect.stringContaining('Git worktrees (wt)'));
  });

  it('lets the wizard split rule siblings and remove only the globally checked leaves', async () => {
    answerWizard(['claude', 'codex'], ['plan-first', 'tests'], ['context7', 'comments']);

    const projectDir = await mkdtemp(join(tmpdir(), 'setup-ai-wizard-'));
    const planned = await run({
      interactive: true,
      dryRun: true,
      projectDir,
      env,
      machine: small,
    }).finally(() => rm(projectDir, { recursive: true, force: true }));

    expect(planned.map(({ item, target }) => [item.id, target.scope])).toEqual([
      ['engineering-rules', 'global'],
      ['engineering-rules', 'global'],
      ['test-writing', 'project'],
      ['tests', 'project'],
      ['plan-first', 'project'],
      ['context7', 'global'],
      ['context7', 'global'],
    ]);
    expect(planned.map(({ forced }) => forced)).toEqual([
      false,
      false,
      false,
      false,
      false,
      false,
      false,
    ]);
    expect(planned[0]?.item).toMatchObject({ files: ['rules/comments.md'] });
    expect(planned[3]?.item).toMatchObject({ files: ['rules/tests.md'] });
    expect(planned[3]?.target.projectDocument?.path).toBe(join(projectDir, 'AGENTS.md'));
    expect(p.details).toHaveBeenCalledWith(
      expect.stringContaining('add to ./CLAUDE.md: @AGENTS.md'),
      'Plan',
    );
    const c = wizardContext();
    const projectRows = placementChoices({
      ...c,
      selection: {
        ...c.selection,
        agents: ['claude', 'codex'],
        globalItems: ['context7', 'comments'],
      },
    }).rows('project');
    const offered = projectRows.map((r) => r.value);
    const checked = projectRows.filter((r) => r.checked).map((r) => r.value);
    expect(checked).toContain('tests');
    expect(checked).not.toContain('comments');
    expect(checked).not.toContain('context7');
    expect(offered).not.toContain('zvec-grep');
    expect(offered).not.toContain('stop-sound');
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

  it('uses separate global eval files for each agent', async () => {
    for (const agent of ['claude', 'codex', 'omp']) {
      await writeFile(
        join(dir, agent === 'claude' ? 'evals.md' : `evals-${agent}.md`),
        `## Running evals\n\n${agent} account`,
      );
    }
    const planned = await run({
      interactive: false,
      dryRun: true,
      agents: ['claude', 'codex', 'omp'],
      globalItems: ['evals'],
      projectItems: [],
      answersDir: dir,
      projectDir: '/proj',
      env: { HOME: dir },
    });
    expect(planned).toHaveLength(3);
    for (const entry of planned)
      expect(sectionsOf([entry], 'engineering-rules')).toEqual([
        { id: 'evals', text: `## Running evals\n\n${entry.target.agent} account` },
      ]);
  });

  it('uses the shared eval file for an agent that has none of its own yet', async () => {
    await writeFile(join(dir, 'evals.md'), '## Running evals\n\nshared account');

    const planned = await run({
      interactive: false,
      dryRun: true,
      agents: ['codex'],
      globalItems: ['evals'],
      projectItems: [],
      answersDir: dir,
      projectDir: '/proj',
      env: { HOME: dir },
    });

    expect(sectionsOf(planned, 'engineering-rules')).toEqual([
      { id: 'evals', text: '## Running evals\n\nshared account' },
    ]);
  });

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
      global: ['engineering-rules'],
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

  it('keeps the catalog rules in a project install, whose CLAUDE.md the team shares', async () => {
    await writeFile(join(dir, 'evals.md'), '## Running evals\n\n- Run evals on acme\n');

    const planned = await run({
      interactive: false,
      dryRun: true,
      only: ['engineering-rules'],
      rules: ['evals'],
      answersDir: dir,
      projectDir: '/proj',
      env,
    });

    const rules = planned.filter(({ item }) => item.id === 'engineering-rules');
    expect(rules.map(({ target }) => target.scope)).toEqual(['project']);
    expect(sectionsOf(planned, 'engineering-rules')).toEqual(['claude-md/evals.md']);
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

  const settingsOf = (planned: PlannedItem[], id: string) => {
    const item = planned.find((entry) => entry.item.id === id)?.item;
    return item?.kind === 'files' ? item.settings : undefined;
  };

  const planModels = (models?: ModelFlags) =>
    run({
      interactive: false,
      dryRun: true,
      only: ['claude-settings'],
      global: ['claude-settings'],
      answersDir: dir,
      projectDir: '/proj',
      env,
      models,
    });

  it('sets the saved models beside the catalog subagent limits', async () => {
    await writeFile(
      join(dir, 'models.json'),
      JSON.stringify({ model: 'opus', subagentModel: 'haiku', effort: { opus: 'high' } }),
    );

    const planned = await planModels();

    expect(settingsOf(planned, 'claude-models')).toEqual({
      env: {
        CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS: '40',
        CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH: '5',
        CLAUDE_CODE_SUBAGENT_MODEL: 'haiku',
      },
      model: 'opus',
      modelSettings: { 'claude-opus-5-6': { effortLevel: 'high' } },
    });
  });

  it('lets flags override the saved models and keeps the saved effort of other models', async () => {
    await writeFile(
      join(dir, 'models.json'),
      JSON.stringify({ model: 'sonnet', effort: { sonnet: 'high' } }),
    );

    const planned = await planModels({ model: 'opus', effort: 'low' });

    expect(settingsOf(planned, 'claude-models')).toMatchObject({
      model: 'opus',
      modelSettings: {
        'claude-opus-5-6': { effortLevel: 'low' },
        'claude-sonnet-5-6': { effortLevel: 'high' },
      },
    });
  });

  it('leaves the model keys out without saved models or flags', async () => {
    const planned = await planModels();

    expect(settingsOf(planned, 'claude-models')).toEqual({
      env: {
        CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS: '40',
        CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH: '5',
      },
    });
  });

  it('offers no Claude Code settings to a project-only install', async () => {
    const planned = await run({
      interactive: false,
      dryRun: true,
      scope: 'project',
      only: ['claude-settings'],
      answersDir: dir,
      projectDir: '/proj',
      env,
    });

    expect(planned.filter(({ item }) => item.category === 'claude-settings')).toEqual([]);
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
    vi.unstubAllEnvs();
    process.exitCode = undefined;
    await rm(root, { recursive: true, force: true });
  });

  it('fails unattended global registration without writing the rule or disabling WebFetch', async () => {
    vi.stubEnv('FIRECRAWL_API_KEY', undefined);
    await install({
      agents: ['claude'],
      globalItems: ['firecrawl', 'claude-no-web-fetch'],
      projectItems: [],
    });
    expect(process.exitCode).toBe(1);
    expect(existsSync(join(root, 'home', '.claude'))).toBe(false);
    const report = vi.mocked(p.note).mock.lastCall?.[0];
    expect(report).toContain('FIRECRAWL_API_KEY');
    expect(report).toContain('Blocked · 2');
  });

  it('defers a project key without changing the existing WebFetch fallback', async () => {
    vi.stubEnv('FIRECRAWL_API_KEY', undefined);
    const file = join(claude, 'settings.json');
    const original = '{"env":{"CLAUDE_CODE_DISABLE_WEB_FETCH":"0"}}';
    await writeFile(file, original);
    const planned = await install({
      agents: ['claude', 'codex', 'omp'],
      globalItems: [],
      projectItems: ['firecrawl', 'claude-no-web-fetch'],
    });
    expect(planned.filter((e) => e.item.id === 'firecrawl')).toHaveLength(3);
    expect(planned.some((e) => e.item.id === 'claude-no-web-fetch')).toBe(false);
    expect(await readFile(file, 'utf8')).toBe(original);
    expect(vi.mocked(p.note).mock.lastCall?.[0]).toContain(
      'Set FIRECRAWL_API_KEY before launching',
    );
    expect(await readFile(join(root, 'project', '.mcp.json'), 'utf8')).toContain(
      'FIRECRAWL_API_KEY',
    );
    expect(process.exitCode).not.toBe(1);
  });

  it('removes changes from review when an unselected profile shares the search rule without coverage', async () => {
    const home = join(root, 'home');
    const work = join(home, '.ccs/instances/work');
    await mkdir(work, { recursive: true });
    await mkdir(join(home, '.claude'));
    const shared = join(home, '.claude/CLAUDE.md');
    await writeFile(shared, '');
    await symlink(shared, join(work, 'CLAUDE.md'));
    answerWizard(['claude'], [], ['firecrawl', 'claude-no-web-fetch']);
    const planned = await install({ interactive: true, dryRun: true, instances: ['default'] });
    expect(planned.map((e) => e.item.id)).toEqual(['firecrawl']);
    const review = vi.mocked(p.details).mock.lastCall?.[0];
    const text = typeof review === 'function' ? review() : review;
    expect(text).toContain('work');
    expect(text).not.toContain('WebFetch will be disabled');
  });

  it('lets the user return to the catalog and cancel without writing the draft', async () => {
    answerWizard(['claude'], [], ['language']);
    answerWizard(['claude'], [], ['language']);
    vi.mocked(p.confirm).mockResolvedValueOnce(true);
    vi.mocked(p.text).mockResolvedValueOnce('Polish');
    vi.mocked(p.select).mockResolvedValueOnce('back').mockResolvedValueOnce('cancel');
    const answersDir = join(root, 'answers');
    await install({ interactive: true, answersDir });
    expect(existsSync(answersDir)).toBe(false);
    expect(existsSync(join(root, 'home', '.claude', 'CLAUDE.md'))).toBe(false);
    expect(vi.mocked(pick).mock.lastCall?.[1]).toEqual({ startAtCatalog: true });
  });

  it('retries failed writes in the same session and keeps the original until success', async () => {
    const settings = join(claude, 'settings.json');
    await writeFile(settings, '{ invalid');
    await writeFile(join(claude, 'CLAUDE.md'), 'Before\n');
    answerWizard(['claude'], ['how-i-work', 'security-hooks']);
    vi.mocked(p.select)
      .mockResolvedValueOnce('install')
      .mockImplementationOnce(async () => {
        expect(await readFile(backup('CLAUDE.md'), 'utf8')).toBe('Before\n');
        await writeFile(settings, '{}');
        return 'retry';
      })
      .mockResolvedValueOnce('finish');
    await install({ interactive: true });
    expect(
      vi.mocked(p.log.step).mock.calls.filter(([s]) => s.includes('Engineering rules')),
    ).toHaveLength(1);
    expect(existsSync(backup('CLAUDE.md'))).toBe(false);
    expect(process.exitCode).not.toBe(1);
    expect(p.outro).toHaveBeenLastCalledWith('Done.');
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
        answerWizard(['claude', 'codex', 'omp'], [], ['how-i-work']);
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
    await install({ only: ['security-hooks', 'engineering-rules'] });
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
      `Could not remove backup ${leftover} — EACCES: permission denied`,
    );
    expect(process.exitCode).toBe(1);
    expect(p.cancel).toHaveBeenLastCalledWith('Installed, but could not remove some backups.');
  });

  it.each(['1password-rule', 'security-hooks', 'ai-docs', 'code-index'])(
    'checks project boundaries for %s in mixed mode',
    async (id) => {
      await rm(claude, { recursive: true });
      await symlink(root, claude);
      await expect(
        install({
          agents: ['claude'],
          scope: 'global-and-project',
          globalItems: [],
          projectItems: [id],
        }),
      ).rejects.toThrow('Project write escapes');
      expect(existsSync(join(root, 'CLAUDE.md'))).toBe(false);
    },
  );

  it('rejects mixed-scope test rules that would write outside the project', async () => {
    await symlink(root, join(root, 'project', '.agents'));
    await expect(
      install({
        agents: ['claude', 'codex'],
        scope: 'global-and-project',
        globalItems: [],
        projectItems: ['tests'],
      }),
    ).rejects.toThrow('Project write escapes');
    expect(existsSync(join(root, 'rules/tests.md'))).toBe(false);
  });

  it('reports a draft write failure and retries it without repeating completed installs', async () => {
    const answersDir = join(root, 'answers');
    await writeFile(answersDir, 'blocked');
    answerWizard(['claude'], ['ai-docs'], ['language']);
    vi.mocked(p.confirm).mockResolvedValueOnce(true);
    vi.mocked(p.text).mockResolvedValueOnce('Polish');
    vi.mocked(p.select)
      .mockResolvedValueOnce('install')
      .mockImplementationOnce(async ({ context }) => {
        expect(typeof context === 'function' && context()).toContain('Save answers to');
        expect(existsSync(join(root, 'project', '.ai', 'plans'))).toBe(true);
        await rm(answersDir);
        return 'retry';
      })
      .mockResolvedValueOnce('finish');
    await install({ interactive: true, answersDir });
    expect(existsSync(join(answersDir, 'languages.json'))).toBe(true);
    expect(
      vi.mocked(p.log.step).mock.calls.filter(([line]) => line.includes('AI documentation')),
    ).toHaveLength(1);
    expect(process.exitCode).not.toBe(1);
  });

  it('removes the backup next to the file a symlink points to and keeps the link', async () => {
    const shared = join(root, 'project', 'shared');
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
    expect(p.cancel).toHaveBeenLastCalledWith(
      expect.stringContaining(
        'Done with errors in: AI documentation (.ai/ directory) (project), Block dangerous commands, protect secrets',
      ),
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
    const cleanCommand = join(home, '.local/bin/wt-clean');
    expect(worktrees.filter(({ commandCopies }) => commandCopies)).toHaveLength(1);
    expect(worktrees.find(({ commandCopies }) => commandCopies)?.commandCopies).toMatchObject([
      { path: command },
      { path: cleanCommand },
    ]);
    expect((await lstat(command)).mode & 0o777).toBe(0o755);
    expect((await lstat(cleanCommand)).mode & 0o777).toBe(0o755);
    const executable = await readFile(command);
    const cleanExecutable = await readFile(cleanCommand);
    const docs = ['.claude/CLAUDE.md', '.codex/AGENTS.md', '.omp/agent/AGENTS.md'].map((path) =>
      join(home, path),
    );
    const before = await Promise.all(docs.map((path) => readFile(path, 'utf8')));
    for (const doc of before) expect(doc).toContain('<!-- setup-ai:git-worktrees -->');
    await install();
    expect(await readFile(command)).toEqual(executable);
    expect(await readFile(cleanCommand)).toEqual(cleanExecutable);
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
    expect(await readFile(join(project, 'AGENTS.md'), 'utf8')).toContain('setup-ai:git-worktrees');
    expect(await readFile(join(project, 'CLAUDE.md'), 'utf8')).toContain('\n@AGENTS.md\n');
    expect(existsSync(command)).toBe(true);
    expect(existsSync(join(home, '.codex/AGENTS.md'))).toBe(false);
  });

  it('keeps a wt-clean the user installed themselves and sets up the rest', async () => {
    const cleanCommand = join(home, '.local/bin/wt-clean');
    await mkdir(join(home, '.local/bin'), { recursive: true });
    await writeFile(cleanCommand, '#!/bin/sh\necho mine\n');

    await install();

    expect(await readFile(cleanCommand, 'utf8')).toBe('#!/bin/sh\necho mine\n');
    expect(existsSync(command)).toBe(true);
    expect(await readFile(join(home, '.claude/CLAUDE.md'), 'utf8')).toContain(
      'setup-ai:git-worktrees',
    );
    expect(process.exitCode).not.toBe(1);
  });

  it('does not write either half during a dry run', async () => {
    const planned = await install({ dryRun: true });
    expect(
      planned.some(({ commandCopies }) => commandCopies?.some(({ path }) => path === command)),
    ).toBe(true);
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
    expect(planned.map(({ item }) => item.id)).toEqual(['test-writing', 'tests', 'context-rules']);
    expect(planned[1]?.item).toMatchObject({
      files: ['rules/tests.md'],
      claudeMd: ['claude-md/tests.md'],
    });
    expect(planned[2]?.item).toMatchObject({ claudeMd: ['claude-md/save-context.md'] });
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

    it('puts the output style in every config dir that has its own output-styles', async () => {
      const shared = join(home, '.claude');
      await mkdir(join(shared, 'output-styles'));
      await symlink(
        join(shared, 'output-styles'),
        join(home, '.ccs/instances/personal/output-styles'),
      );

      const planned = resolveItems(
        { categories: ['output-style'], global: CATEGORY_IDS },
        '/proj',
        { HOME: home },
      );

      expect(planned.map(({ target }) => target.dir)).toEqual([
        shared,
        join(home, '.ccs/instances/solo'),
        join(home, '.ccs/instances/work'),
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

      expect(planned.filter(([id]) => id === 'code-review')).toEqual([
        ['code-review', 'codex'],
        ['code-review', 'omp'],
      ]);
      expect(planned.filter(([id]) => id === 'security-hooks' || id === '1password-rule')).toEqual([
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

    it('gives oh-my-pi both profile and catalog plugins', async () => {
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

      expect(ids).toContainEqual(['plugin-p@m', 'omp']);
      expect(ids).toContainEqual(['fd3', 'omp']);
    });

    it('leaves out Codex and oh-my-pi when their dirs are missing', () => {
      const agents = findConfigDirs({ HOME: home, CODEX_HOME: join(home, 'none') }).map(
        ({ agent }) => agent,
      );

      expect(agents).toEqual(['claude', 'claude', 'claude', 'claude']);
    });
  });
});

describe('strict project setup', () => {
  let home: string;
  let project: string;

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'setup-ai-project-only-'));
    project = join(home, 'project');
    await mkdir(project);
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await rm(home, { recursive: true, force: true });
  });

  const setup = (options: Partial<RunOptions> = {}) =>
    run({
      interactive: false,
      dryRun: false,
      scope: 'project',
      agents: ['codex'],
      projectItems: ['tests'],
      projectDir: project,
      env: { HOME: home },
      machine: small,
      ...options,
    });

  it.each(['codex', 'omp'] as const)(
    'sets up scoped rules on a fresh machine for %s',
    async (agent) => {
      const preview = await setup({ agents: [agent], dryRun: true });
      expect(await readdir(project)).toEqual([]);
      expect(await setup({ agents: [agent] })).toEqual(preview);

      const doc = await readFile(join(project, 'AGENTS.md'), 'utf8');
      expect(doc).toContain('<!-- setup-ai:tests -->');
      expect(doc).toContain('`.agents/rules/tests.md`');
      expect(await readFile(join(project, '.agents/rules/tests.md'), 'utf8')).toContain(
        'description:',
      );
      const claude = join(project, 'CLAUDE.md');
      const importDoc = await readFile(claude, 'utf8');
      expect((await lstat(claude)).isFile()).toBe(true);
      expect(importDoc).toContain('\n@AGENTS.md\n');

      await setup({ agents: [agent] });
      expect(await readFile(join(project, 'AGENTS.md'), 'utf8')).toBe(doc);
      expect(await readFile(claude, 'utf8')).toBe(importDoc);
      expect(await readdir(project)).toEqual(['.agents', 'AGENTS.md', 'CLAUDE.md']);
      expect(await readdir(home)).toEqual(['project']);
    },
  );

  it('asks about shared project rules without reading or writing personal settings', async () => {
    await writeFile(join(home, 'languages.json'), 'invalid personal answers');
    answerWizard(['codex'], ['language', 'evals', '1password-rule', 'ai-docs']);
    vi.mocked(p.confirm).mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    vi.mocked(askEvals).mockResolvedValueOnce({ codex: 'Run evals locally' });
    vi.mocked(p.text).mockResolvedValueOnce('Polish');
    await setup({ interactive: true, answersDir: home });
    const doc = await readFile(join(project, 'AGENTS.md'), 'utf8');
    expect(doc).toContain('Polish');
    expect(doc).not.toContain('team.1password.com');
    expect(doc).toContain('Run evals locally');
    expect(await readdir(join(project, '.ai'))).toEqual(['plans', 'specs']);
    expect(await readdir(home)).toEqual(['languages.json', 'project']);
    expect(await readFile(join(home, 'languages.json'), 'utf8')).toBe('invalid personal answers');
    const c = wizardContext();
    const picker = placementChoices({
      ...c,
      selection: { ...c.selection, agents: ['codex'], scope: 'project' },
    }).rows('project');
    expect(picker.find((o) => o.value === 'security-hooks')?.consumers).toEqual(['codex']);
    expect(picker.some((o) => o.value === 'code-review')).toBe(false);
  });

  it.skipIf(process.platform === 'win32')(
    'protects project 1Password wrappers for all agents without shell setup',
    async () => {
      answerWizard(['claude', 'codex', 'omp'], ['security-hooks', '1password-rule']);
      vi.mocked(p.confirm).mockResolvedValueOnce(true).mockResolvedValueOnce(false);
      vi.mocked(p.text).mockResolvedValueOnce('opp');
      await setup({ interactive: true });
      expect(
        JSON.parse(await readFile(join(project, '.agents/1password-commands.json'), 'utf8')),
      ).toEqual(['opp']);
      const doc = await readFile(join(project, 'AGENTS.md'), 'utf8');
      const example = doc.split('```bash')[1]?.split('```')[0];
      expect(example).toContain('opp item get');
      expect(example).toContain('.value');
      for (const agent of ['claude', 'codex', 'omp']) {
        const check = (command: string) => {
          const result = spawnSync(
            process.execPath,
            [join(project, `.${agent}`, 'hooks/protect-secrets.js')],
            {
              cwd: home,
              env: { HOME: home },
              encoding: 'utf8',
              input: JSON.stringify({ tool_name: 'Bash', tool_input: { command } }),
            },
          );
          expect(result.status).toBe(0);
          return JSON.parse(result.stdout).hookSpecificOutput?.permissionDecision;
        };
        expect(check('opp item get fake --fields password --reveal')).toBe('deny');
        expect(check('op read op://fake')).toBe('deny');
        expect(check(example ?? '')).toBeUndefined();
      }
    },
  );

  it('keeps earlier 1Password commands guarded when a later run names others', async () => {
    const path = join(project, '.agents/1password-commands.json');
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, '["opa","opp"]\n');
    answerWizard(['claude'], ['security-hooks', '1password-rule']);
    vi.mocked(p.confirm).mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    vi.mocked(p.text).mockResolvedValueOnce('opteam');

    await setup({ interactive: true });

    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual(['opa', 'opp', 'opteam']);
  });

  it('preserves existing project Evals during a quiet run and prefills the next interview', async () => {
    const path = join(project, 'AGENTS.md');
    const custom = 'Keep my original notes.';
    await writeFile(
      path,
      `<!-- setup-ai:evals -->\n## Running evals\n\n### Codex only\n\n${custom}\n<!-- /setup-ai:evals -->\n`,
    );
    await setup({ agents: ['codex'], projectItems: ['evals'] });
    expect(await readFile(path, 'utf8')).toContain(custom);
    answerWizard(['codex'], ['evals']);
    vi.mocked(askEvals).mockResolvedValueOnce({ codex: custom });
    await setup({ interactive: true });
    expect(askEvals).toHaveBeenLastCalledWith(['codex'], 'project', { initial: { codex: custom } });
  });

  it('keeps the language and 1Password answers of the project during a quiet run', async () => {
    const path = join(project, 'AGENTS.md');
    await writeFile(
      path,
      '<!-- setup-ai:language -->\n## Language\n\nTeam language.\n<!-- /setup-ai:language -->\n\n' +
        '<!-- setup-ai:1password -->\n## 1Password\n\nTeam vault.\n<!-- /setup-ai:1password -->\n',
    );
    const before = await readFile(path, 'utf8');

    await setup({ projectItems: ['language', '1password-rule'] });

    expect(await readFile(path, 'utf8')).toBe(before);
  });

  it('scopes eval answers and SDLC in a shared project', async () => {
    answerWizard(['claude', 'codex', 'omp'], ['evals', 'ai-sdlc']);
    vi.mocked(askEvals).mockResolvedValueOnce({
      claude: 'Subscription only',
      codex: 'Local account',
      omp: '',
    });
    await setup({ interactive: true });
    const doc = await readFile(join(project, 'AGENTS.md'), 'utf8');
    expect(doc).toContain('### Claude Code only\n\nSubscription only');
    expect(doc).toContain('### Codex only\n\nLocal account');
    expect(doc).toContain('### oh-my-pi only\n\n- Before running evals with oh-my-pi');
    expect(doc).toContain('Codex skips this section');
  });

  it('installs AI SDLC and native eval defaults for oh-my-pi alone', async () => {
    await setup({ agents: ['omp'], projectItems: ['ai-sdlc', 'evals'] });
    const doc = await readFile(join(project, 'AGENTS.md'), 'utf8');
    expect(doc).toContain('fd3:build-spec');
    expect(doc).toContain('Before running evals with oh-my-pi');
    expect(doc).not.toContain('CLAUDE_CODE_OAUTH_TOKEN');
  });

  it('checks .ai directories before writing instructions', async () => {
    const outside = join(home, 'outside');
    await mkdir(outside);
    await symlink(outside, join(project, '.ai'));
    await expect(setup({ projectItems: ['ai-docs'] })).rejects.toThrow('Project write escapes');
    expect(await readdir(project)).toEqual(['.ai']);
    expect(await readdir(outside)).toEqual([]);
  });

  it('runs Codex project hooks with ESM and checks patch destinations', async () => {
    await writeFile(join(project, 'package.json'), '{"type":"module"}');
    await setup({ projectItems: ['security-hooks'] });
    const config = JSON.parse(await readFile(join(project, '.codex/hooks.json'), 'utf8'));
    const command = config.hooks.PreToolUse.find((group: { matcher: string }) =>
      group.matcher.includes('Edit'),
    ).hooks[0].command;
    const result = spawnSync(command, {
      cwd: project,
      shell: true,
      env: { ...process.env, HOME: home },
      encoding: 'utf8',
      input: JSON.stringify({
        tool_name: 'apply_patch',
        tool_input: { command: '*** Begin Patch\n*** Update File: .env\n*** End Patch' },
      }),
    });
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout).hookSpecificOutput.permissionDecision).toBe('deny');
  });

  it('finds the Codex hooks of a project below the Git root', async () => {
    const nested = join(project, 'packages/$app');
    await mkdir(nested, { recursive: true });
    spawnSync('git', ['init', project]);
    await setup({ projectItems: ['security-hooks'], projectDir: nested });
    const config = JSON.parse(await readFile(join(nested, '.codex/hooks.json'), 'utf8'));

    const result = spawnSync(config.hooks.PreToolUse[0].hooks[0].command, {
      cwd: nested,
      shell: true,
      env: { ...process.env, HOME: home },
      encoding: 'utf8',
      input: JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'cat .env; rm -rf ~' } }),
    });

    expect(result.stderr).toBe('');
    expect(JSON.parse(result.stdout).hookSpecificOutput.permissionDecision).toBe('deny');
  });

  it('shares tool hygiene and installs native hooks', async () => {
    await setup({
      agents: ['claude', 'omp'],
      projectItems: ['tests', 'test-writing', 'tool-call-hygiene', 'security-hooks'],
    });
    const doc = await readFile(join(project, 'AGENTS.md'), 'utf8');
    expect(doc).toContain('setup-ai:tool-hygiene');
    expect(doc).toContain('### oh-my-pi only');
    expect(doc).toContain('### Claude Code only');
    expect(doc).not.toContain('### Codex only');
    expect(existsSync(join(project, '.omp/hooks/pre/claude-hooks.ts'))).toBe(true);
    expect(await readFile(join(project, '.claude/settings.json'), 'utf8')).toContain(
      'protect-secrets.js',
    );
    expect(existsSync(join(project, '.claude/rules/tests.md'))).toBe(false);
    expect(existsSync(join(project, '.agents/rules/tests.md'))).toBe(true);
    expect(existsSync(join(project, '.claude/CLAUDE.md'))).toBe(false);
    expect(await readdir(home)).toEqual(['project']);
  });

  it('declares a Claude plugin without triggering global code search or personal installs', async () => {
    const personalPath = join(home, 'personal.md');
    await writeFile(personalPath, 'personal');
    const personal = parseProfile(
      JSON.stringify({
        mcpServers: [{ name: 'custom', url: 'https://example.com' }],
        skills: [{ name: 'custom', source: 'owner/repo' }],
      }),
      '/profile.json',
    ).items;
    const planned = await setup({
      agents: ['claude'],
      projectItems: ['code-index'],
      embedding: 'invalid-model',
      personal,
      answersDir: home,
    });
    expect(planned.map(({ item }) => item.id)).toEqual(['code-index']);
    expect(
      JSON.parse(await readFile(join(project, '.claude/settings.json'), 'utf8')),
    ).toMatchObject({
      extraKnownMarketplaces: {
        'cc-toolkit': { source: { source: 'github', repo: 'grixu/cc-toolkit' } },
      },
      enabledPlugins: { 'code-index@cc-toolkit': true },
    });
    expect(await readdir(project)).toEqual(['.claude']);
    expect(await readdir(home)).toEqual(['personal.md', 'project']);
    expect(await readFile(personalPath, 'utf8')).toBe('personal');
  });

  it('writes project MCP references and matching rules without saving the API key', async () => {
    vi.stubEnv('FIRECRAWL_API_KEY', 'fc-test-only');
    await writeFile(
      join(project, '.mcp.json'),
      JSON.stringify({ mcpServers: { linear: { url: 'https://example.com' } } }),
    );
    const options = {
      agents: ['claude', 'codex', 'omp'],
      projectItems: ['context7', 'firecrawl', 'claude-no-web-fetch'],
    } as const;
    await setup(options);
    await setup(options);
    for (const path of ['.mcp.json', '.codex/config.toml', '.omp/mcp.json']) {
      const doc = await readFile(join(project, path), 'utf8');
      expect(doc).toContain('FIRECRAWL_API_KEY');
      expect(doc).not.toContain('fc-test-only');
      expect(doc).toContain('context7');
    }
    expect(await readFile(join(project, '.mcp.json'), 'utf8')).toContain('linear');
    expect(await readFile(join(project, 'AGENTS.md'), 'utf8')).toContain('firecrawl');
    expect(await readFile(join(project, '.claude/settings.json'), 'utf8')).toContain(
      'CLAUDE_CODE_DISABLE_WEB_FETCH',
    );
    expect(await readdir(home)).toEqual(['project']);
  });

  it('rejects a project MCP file pointing outside the repository', async () => {
    const outside = join(home, 'outside');
    await writeFile(outside, '{}');
    await symlink(outside, join(project, '.mcp.json'));
    await expect(setup({ agents: ['claude'], projectItems: ['context7'] })).rejects.toThrow(
      'Project write escapes',
    );
    expect(await readFile(outside, 'utf8')).toBe('{}');
  });

  it('rejects explicit unsupported placements instead of moving them', async () => {
    await expect(setup({ projectItems: ['git-worktrees'] })).rejects.toThrow(
      'wt and wt-clean go to ~/.local/bin',
    );
    await expect(setup({ projectItems: ['fd3'] })).rejects.toThrow('not available for project');
    await expect(
      setup({ scope: 'global-and-project', globalItems: [], projectItems: ['statusline'] }),
    ).rejects.toThrow('not available for project');
    expect(await readdir(project)).toEqual([]);
  });

  it('preflights all write destinations before creating any files', async () => {
    const outside = join(home, 'outside');
    await mkdir(outside);
    await symlink(outside, join(project, '.claude'));
    await expect(
      setup({ agents: ['claude', 'omp'], projectItems: ['tests', 'security-hooks'] }),
    ).rejects.toThrow('Project write escapes');
    expect(await readdir(project)).toEqual(['.claude']);
    expect(await readdir(outside)).toEqual([]);
  });

  it('keeps Claude-only tests in their native document and never creates one for hooks alone', async () => {
    await setup({ agents: ['claude', 'omp'], projectItems: ['security-hooks'] });
    expect(await readdir(project)).toEqual(['.claude', '.omp']);
    expect(existsSync(join(project, '.claude/CLAUDE.md'))).toBe(false);
    await setup({ agents: ['claude'] });
    expect(await readFile(join(project, '.claude/CLAUDE.md'), 'utf8')).toContain('setup-ai:tests');
    expect(existsSync(join(project, 'CLAUDE.md'))).toBe(false);
  });

  it('adds one import without replacing either existing document or mistaking a code sample for an import', async () => {
    const claude = join(project, 'CLAUDE.md');
    const agents = join(project, 'AGENTS.md');
    const original = 'Claude-specific notes\n\n```markdown\n@AGENTS.md\n```\n';
    await writeFile(claude, original);
    await writeFile(agents, 'Shared notes\n');

    await setup({ dryRun: true });
    expect(await readFile(claude, 'utf8')).toBe(original);
    expect(await readFile(agents, 'utf8')).toBe('Shared notes\n');

    await setup();
    const updated = await readFile(claude, 'utf8');
    expect(updated).toBe(
      `${original}\n<!-- setup-ai:shared-project-instructions -->\n@AGENTS.md\n<!-- /setup-ai:shared-project-instructions -->\n`,
    );
    expect(await readFile(agents, 'utf8')).toMatch(/^Shared notes\n[\s\S]+setup-ai:tests/);
    await writeFile(claude + BACKUP_SUFFIX, original);
    await setup();
    expect(await readFile(claude, 'utf8')).toBe(updated);
    expect(existsSync(claude + BACKUP_SUFFIX)).toBe(false);
  });

  it('leaves an existing import and Claude-specific text untouched', async () => {
    const claude = join(project, 'CLAUDE.md');
    const original = '@./AGENTS.md\r\n\r\nClaude-specific notes\r\n';
    await writeFile(claude, original);
    await setup();
    expect(await readFile(claude, 'utf8')).toBe(original);
    expect(await readFile(join(project, 'AGENTS.md'), 'utf8')).toContain('setup-ai:tests');
  });

  it.each([
    ['CLAUDE.md', './AGENTS.md', 'AGENTS.md'],
    ['AGENTS.md', 'CLAUDE.md', 'CLAUDE.md'],
  ])('keeps the existing %s link to %s', async (linkName, to, destination) => {
    const link = join(project, linkName);
    await symlink(to, link);
    await setup({ dryRun: true });
    expect(existsSync(join(project, destination))).toBe(false);
    await setup();
    expect(await readlink(link)).toBe(to);
    expect(await readFile(link, 'utf8')).toContain('setup-ai:tests');
    expect(await readFile(link, 'utf8')).not.toContain('@AGENTS.md');
  });

  it('refuses an unsafe root path before any project-only writes', async () => {
    const outside = join(home, 'outside.md');
    await writeFile(outside, 'outside');
    await symlink(outside, join(project, 'CLAUDE.md'));
    for (const dryRun of [true, false]) {
      await expect(
        setup({
          dryRun,
          agents: ['claude', 'omp'],
          projectItems: ['code-index', 'plan-first'],
        }),
      ).rejects.toThrow(/CLAUDE\.md/);
    }
    expect(await readdir(project)).toEqual(['CLAUDE.md']);
    expect(await readFile(outside, 'utf8')).toBe('outside');
  });

  it('continues with global installs when a root document cannot be used in mixed scope', async () => {
    await mkdir(join(project, 'AGENTS.md'));
    const planned = await setup({
      scope: 'global-and-project',
      globalItems: ['comments'],
    });
    expect(planned.map(({ target }) => target.scope)).toEqual(['global']);
    expect(await readFile(join(home, '.codex', 'AGENTS.md'), 'utf8')).toContain(
      'setup-ai:comments',
    );
    expect(await readdir(project)).toEqual(['AGENTS.md']);
    expect(p.log.info).toHaveBeenCalledWith(expect.stringContaining('Skipping shared project'));
  });
});
