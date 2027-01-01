import { existsSync } from 'node:fs';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { answerFiles, commitAnswerDraft, createAnswerDraft } from './answers.ts';
import type { Agent, FilesItem } from './catalog/types.ts';
import { withAnswers, withPersonalSection, withProjectAnswers } from './configure-answers.ts';
import { claudeInterviewStatus } from './interview.ts';
import type { RunOptions } from './run.ts';
import { type PlannedItem, resolveItems } from './selection.ts';
import { findConfigDirs, globalTarget } from './target.ts';
import { askEvals } from './ui/evals.ts';
import * as p from './ui/prompts.ts';

vi.mock('./ui/prompts.ts', () => ({
  select: vi.fn(),
  text: vi.fn(),
  cancel: vi.fn(),
  note: vi.fn(),
  spinner: () => ({ stop: vi.fn() }),
  log: { info: vi.fn(), warn: vi.fn(), success: vi.fn() },
}));

vi.mock('./ui/evals.ts', () => ({ askEvals: vi.fn() }));
vi.mock('./interview.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./interview.ts')>()),
  claudeInterviewStatus: vi.fn(),
}));

let dir: string;
beforeEach(async () => {
  vi.resetAllMocks();
  dir = await mkdtemp(join(tmpdir(), 'setup-ai-answer-draft-'));
});
afterEach(() => rm(dir, { recursive: true, force: true }));

function options(): RunOptions {
  return { interactive: true, dryRun: false, projectDir: dir, env: { HOME: dir } };
}

function personal(path: string): PlannedItem[] {
  const agent = findConfigDirs({ HOME: dir })[0];
  if (!agent) throw new Error('test config not found');
  const item: FilesItem = {
    kind: 'files',
    id: 'personal-section',
    category: 'personal',
    label: 'Personal instructions',
    scopes: ['global'],
    files: [],
    claudeMd: [path],
  };
  return [{ item, target: globalTarget(agent, dir), forced: false }];
}

it('keeps global Evals answers in memory until approval and remembers them on re-entry', async () => {
  const flags = options();
  const env = flags.env ?? {};
  const files = answerFiles(join(dir, 'answers'));
  const draft = createAnswerDraft();
  const configs = findConfigDirs(env, ['codex', 'claude']);
  const planned = resolveItems(
    {
      agents: ['claude', 'codex'],
      categories: [],
      global: [],
      globalItems: ['evals'],
      projectItems: [],
    },
    dir,
    env,
  );
  vi.mocked(askEvals).mockResolvedValueOnce({ claude: '', codex: 'Use the Eval Lab account.' });
  const prepare = () => withAnswers(planned, flags, files, configs, env, 'darwin', draft);

  const first = await prepare();
  expect(await readdir(dir)).toEqual([]);
  expect(draft.writes.size).toBe(2);

  draft.writes.clear();
  expect(await prepare()).toEqual(first);
  expect(askEvals).toHaveBeenCalledTimes(1);
  await commitAnswerDraft(draft, new Set());
  expect(await readFile(join(dir, 'answers', 'evals-codex.md'), 'utf8')).toContain(
    'Use the Eval Lab account.',
  );
});

it('gives an agent added later its default Evals rules instead of the account saved for Claude', async () => {
  const env = { HOME: dir };
  const files = answerFiles(join(dir, 'answers'));
  const prepare = (agents: Agent[], interactive: boolean, draft = createAnswerDraft()) =>
    withAnswers(
      resolveItems(
        { agents, categories: [], global: [], globalItems: ['evals'], projectItems: [] },
        dir,
        env,
      ),
      { ...options(), interactive },
      files,
      findConfigDirs(env, agents),
      env,
      'darwin',
      draft,
    );
  const draft = createAnswerDraft();
  vi.mocked(askEvals).mockResolvedValueOnce({ claude: 'Use the Claude Lab account.' });
  await prepare(['claude'], true, draft);
  await commitAnswerDraft(draft, new Set());

  const planned = JSON.stringify(await prepare(['claude', 'codex'], false));

  expect(planned.split('Claude Lab account')).toHaveLength(2);
});

it('offloads no personal interview after selecting a manual fallback for a logged-out config', async () => {
  const files = answerFiles(join(dir, 'answers'));
  const draft = createAnswerDraft();
  vi.mocked(claudeInterviewStatus).mockResolvedValueOnce('login-required');
  vi.mocked(p.select).mockResolvedValueOnce('edit');
  vi.mocked(p.text).mockResolvedValueOnce('Prefer short status updates.\n\nExplain failures.');
  const result = await withPersonalSection(
    personal(files.personal),
    options(),
    files.personal,
    draft,
  );
  expect(existsSync(files.personal)).toBe(false);
  expect(claudeInterviewStatus).toHaveBeenCalledWith(
    { HOME: dir, CLAUDE_CONFIG_DIR: undefined },
    undefined,
  );
  expect(result[0]?.item).toMatchObject({
    claudeMd: [
      { id: 'personal', text: '## About me\n\nPrefer short status updates.\n\nExplain failures.' },
    ],
  });
  expect(draft.writes.get(files.personal)).toContain('Prefer short status updates.');
});

it('offers the answers already given when the Claude interview fails midway', async () => {
  const path = answerFiles(join(dir, 'answers')).personal;
  const draft = createAnswerDraft();
  vi.mocked(p.select).mockResolvedValueOnce('interview').mockResolvedValueOnce('edit');
  vi.mocked(p.text)
    .mockResolvedValueOnce('Backend developer')
    .mockResolvedValueOnce('Work on backend code.');
  const interviewer = vi
    .fn()
    .mockResolvedValueOnce({
      sessionId: 's1',
      turn: { status: 'ask', question: `${'Long question. '.repeat(30)}Your role?` },
    })
    .mockRejectedValueOnce(new Error('Claude unavailable'));
  await withPersonalSection(personal(path), { ...options(), interviewer }, path, draft);
  expect(p.note).toHaveBeenCalledWith(expect.stringContaining('Your role?'), 'Claude question');
  expect(p.text).toHaveBeenLastCalledWith(
    expect.objectContaining({
      multiline: true,
      initialValue: '- Backend developer',
    }),
  );
  expect(draft.writes.get(path)).toContain('Work on backend code.');
  expect(existsSync(path)).toBe(false);
});

it('keeps shared Evals answers independent of the global draft and omits the skipped agent', async () => {
  const draft = createAnswerDraft();
  draft.global.evals.claude = 'Private global instructions';
  const env = { HOME: dir };
  const planned = resolveItems(
    {
      scope: 'project',
      agents: ['claude', 'omp'],
      categories: [],
      global: [],
      projectItems: ['evals'],
    },
    dir,
    env,
  );
  vi.mocked(askEvals).mockResolvedValueOnce({
    claude: null,
    omp: 'Run evals in the project account.',
  });
  const first = await withProjectAnswers(planned, draft);
  expect(await withProjectAnswers(planned, draft)).toEqual(first);
  expect(draft.writes.size).toBe(0);
  expect(askEvals).toHaveBeenCalledTimes(1);
  const output = JSON.stringify(first);
  expect(output).toContain('oh-my-pi only');
  expect(output).not.toContain('Claude Code only');
  expect(output).not.toContain('Private global instructions');
});

it('does not probe Claude or stage files for a dry run', async () => {
  const files = answerFiles(join(dir, 'answers'));
  const draft = createAnswerDraft();
  await withPersonalSection(
    personal(files.personal),
    { ...options(), dryRun: true },
    files.personal,
    draft,
  );
  expect(claudeInterviewStatus).not.toHaveBeenCalled();
  expect(draft.writes.size).toBe(0);
});
