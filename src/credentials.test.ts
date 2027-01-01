import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, assert, beforeEach, expect, it, vi } from 'vitest';
import { credentialChoices } from './credentials.ts';
import type * as Exec from './exec.ts';
import { capture, exec } from './exec.ts';
import { installItem } from './installers/index.ts';
import { readOpp } from './opp.ts';
import { mcpFindings, requirements } from './requirements.ts';
import { type PlannedItem, resolveItems } from './selection.ts';
import { firecrawlState } from './test-fixtures.ts';
import * as p from './ui/prompts.ts';

vi.mock('./exec.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof Exec>()),
  capture: vi.fn(),
  exec: vi.fn(),
}));
vi.mock('./ui/prompts.ts', () => ({ select: vi.fn(), text: vi.fn() }));

const reference = 'op://fixture/firecrawl/credential';
const sentinel = 'test-credential-sentinel';
let home: string;
let project: string;
const options = () => ({
  interactive: true,
  dryRun: false,
  env: { HOME: home, SETUP_AI_FIRECRAWL_REF: reference },
});
const plan = (globalItems = ['firecrawl'], projectItems: string[] = []) =>
  resolveItems(
    {
      categories: [],
      global: [],
      agents: ['claude', 'codex', 'omp'],
      globalItems,
      projectItems,
    },
    project,
    { HOME: home },
  );
const claude = () => plan().filter((e) => e.item.id === 'firecrawl' && e.target.agent === 'claude');
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'setup-ai-secrets-'));
  project = join(home, 'project');
  await mkdir(project);
  vi.stubEnv('FIRECRAWL_API_KEY', undefined);
  vi.stubEnv('CONTEXT7_API_KEY', undefined);
  vi.mocked(capture).mockResolvedValue(`${sentinel}\n`);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.resetAllMocks();
  await rm(home, { recursive: true, force: true });
});

it('distinguishes runtime targets, optional keys and compatible profiles without reading opp', async () => {
  const work = join(home, '.ccs/instances/work');
  await mkdir(work, { recursive: true });
  await writeFile(join(work, '.claude.json'), firecrawlState(`Bearer ${sentinel}`));
  const planned = plan(['firecrawl', 'context7']);
  const findings = await mcpFindings(planned);
  expect(findings.filter((f) => f.blocking)).toMatchObject([
    {
      profile: 'default',
      agent: 'claude',
      scope: 'global',
      server: 'firecrawl',
      missing: ['FIRECRAWL_API_KEY'],
    },
  ]);
  expect(findings.find((f) => f.profile === 'work' && f.server === 'firecrawl')).toMatchObject({
    registered: true,
    blocking: false,
  });
  expect(JSON.stringify(findings)).not.toContain(sentinel);
  const dry = await credentialChoices(planned, { ...options(), dryRun: true });
  expect([...dry.deferred].map((e) => e.target.agent)).toEqual(['codex', 'omp']);
  expect([...dry.references.keys()].map((e) => e.target.name)).toEqual(['default']);
  expect(await credentialChoices(planned, { ...options(), interactive: false })).toEqual(dry);
  expect(capture).not.toHaveBeenCalled();
  expect(p.select).not.toHaveBeenCalled();
});

it('keeps global settings visible when deferring a project key', async () => {
  const settings = join(home, '.claude/settings.json');
  await mkdir(join(home, '.claude'));
  const text = '{"env":{"CLAUDE_CODE_DISABLE_WEB_FETCH":"1"}}';
  await writeFile(settings, text);
  vi.mocked(p.select).mockResolvedValue('runtime');
  const decision = await credentialChoices(plan([], ['firecrawl']), options());
  expect(decision.deferred.size).toBe(3);
  expect(decision.references.size).toBe(0);
  expect(decision.notes.join()).toContain('WebFetch is already disabled');
  expect(await readFile(settings, 'utf8')).toBe(text);
  expect(p.select).toHaveBeenCalledTimes(3);
  for (const [view] of vi.mocked(p.select).mock.calls)
    expect(view.options.map((o) => o.value)).toEqual(['runtime', 'skip', 'back', 'cancel']);
});

async function opReference(entries: PlannedItem[]) {
  const [entry] = entries;
  assert(entry);
  vi.mocked(p.select).mockResolvedValue('opp');
  vi.mocked(p.text).mockResolvedValue(reference);
  const { references } = await credentialChoices(entries, options());
  return { entry, references };
}

it('discloses that Claude stores the key in plaintext, without showing or reading it', async () => {
  const entries = claude();
  const { references } = await opReference(entries);

  const viaOpp = (await requirements(entries, options().env, references)).join();
  vi.stubEnv('FIRECRAWL_API_KEY', sentinel);
  const viaEnv = (await requirements(entries, options().env)).join();

  for (const notices of [viaOpp, viaEnv]) {
    expect(notices).toContain('plaintext');
    expect(notices).not.toContain(sentinel);
  }
  expect(capture).not.toHaveBeenCalled();
});

it('reads the requested key at registration and passes it only on stdin', async () => {
  const { entry, references } = await opReference(claude());
  const log = vi.fn();

  await installItem(
    entry.item,
    entry.target,
    { log, oppReferences: references.get(entry) },
    process.platform,
  );

  expect(capture).toHaveBeenCalledWith(
    { cmd: 'opp', args: ['read', reference] },
    expect.anything(),
  );
  const call = vi.mocked(exec).mock.calls[0];
  assert(call?.[1]?.stdin);
  const [command, { stdin, ...other }] = call;
  expect(JSON.parse(stdin).headers.Authorization).toBe(`Bearer ${sentinel}`);
  expect(
    JSON.stringify([command, other, log.mock.calls, process.env.FIRECRAWL_API_KEY]),
  ).not.toContain(sentinel);
});

it('hides what the Claude CLI printed when registering a key from opp fails', async () => {
  const { entry, references } = await opReference(claude());
  vi.mocked(exec).mockRejectedValue(new Error(`CLI echoed ${sentinel}`));

  const install = installItem(
    entry.item,
    entry.target,
    { log: vi.fn(), oppReferences: references.get(entry) },
    process.platform,
  );

  await expect(install).rejects.toThrow(
    /^Failed to register firecrawl with Claude. Check the CLI and permissions\.$/,
  );
});

it('never stores an opp value through a profile linked into the project', async () => {
  const [entry] = claude();
  assert(entry);
  const file = join(project, 'config.json');
  await writeFile(file, '{}');
  await symlink(file, entry.target.mcpConfig);
  await expect(
    installItem(
      entry.item,
      entry.target,
      { log: vi.fn(), oppReferences: new Map([['FIRECRAWL_API_KEY', reference]]) },
      process.platform,
    ),
  ).rejects.toThrow(/outside the project/);
  expect(capture).not.toHaveBeenCalled();
});

it('lets the user skip malformed registrations without reading credentials', async () => {
  const entries = claude();
  assert(entries[0]);
  await writeFile(entries[0].target.mcpConfig, '{');
  vi.mocked(p.select).mockResolvedValue('skip');
  expect([...(await credentialChoices(entries, options())).skipped]).toEqual(entries);
  expect(vi.mocked(p.select).mock.calls[0]?.[0].options.map((o) => o.value)).toEqual([
    'skip',
    'back',
    'cancel',
  ]);
});

it('rejects an invalid reference without running opp', async () => {
  await expect(readOpp('invalid')).rejects.toThrow(/UUID/);
  expect(capture).not.toHaveBeenCalled();
});

it.each([
  { name: 'an empty', output: '  \n' },
  { name: 'a multiline', output: 'first\nsecond\n' },
])('rejects $name key', async ({ output }) => {
  vi.mocked(capture).mockResolvedValueOnce(output);

  await expect(readOpp(reference)).rejects.toThrow('empty or multiline');
});

it('hides what opp printed when it fails', async () => {
  vi.mocked(capture).mockRejectedValueOnce(new Error(sentinel));

  await expect(readOpp(reference)).rejects.toThrow(
    /^Could not read the key. Check the opp executable on PATH, item UUID, vault and authorization\.$/,
  );
});

it('says that opp timed out', async () => {
  const expired = new DOMException(sentinel, 'TimeoutError');
  vi.spyOn(AbortSignal, 'timeout').mockReturnValue(AbortSignal.abort(expired));
  vi.mocked(capture).mockImplementationOnce(async (_, options) => {
    options?.signal?.throwIfAborted();
    return sentinel;
  });

  await expect(readOpp(reference)).rejects.toThrow(/Timed out/);
});

it('binds distinct references to each required header of one custom server', async () => {
  const [entry] = claude();
  assert(entry?.item.kind === 'mcp');
  vi.stubEnv('SECOND_TEST_KEY', undefined);
  entry.item = {
    ...entry.item,
    id: 'mcp-custom',
    server: {
      name: 'custom',
      url: 'https://example.test',
      headers: { One: { env: 'FIRECRAWL_API_KEY' }, Two: { env: 'SECOND_TEST_KEY' } },
    },
  };
  vi.mocked(p.select).mockResolvedValue('opp');
  vi.mocked(p.text)
    .mockResolvedValueOnce(reference)
    .mockResolvedValueOnce('op://fixture/custom/second');
  vi.mocked(capture).mockResolvedValueOnce('first').mockResolvedValueOnce('second');
  const { references } = await credentialChoices([entry], options());
  expect(capture).not.toHaveBeenCalled();
  await installItem(
    entry.item,
    entry.target,
    { log: vi.fn(), oppReferences: references.get(entry) },
    process.platform,
  );
  expect(JSON.parse(vi.mocked(exec).mock.calls[0]?.[1]?.stdin ?? '{}').headers).toEqual({
    One: 'first',
    Two: 'second',
  });
});

it('asks for an item UUID and reads a single concealed field after confirmation', async () => {
  const uuid = 'abcdefghijklmnopqrstuvwxyz';
  const entries = claude();
  const [entry] = entries;
  assert(entry);
  vi.mocked(p.select).mockResolvedValue('opp');
  vi.mocked(p.text).mockResolvedValue(` ${uuid} `);
  const { references } = await credentialChoices(entries, options());
  const field = vi.mocked(p.text).mock.calls[0]?.[0];
  expect(field?.initialValue).toBeUndefined();
  expect(field?.validate?.(uuid)).toBeUndefined();
  expect(field?.validate?.('fc-api-key')).toContain('UUID');
  expect(references.get(entry)?.get('FIRECRAWL_API_KEY')).toBe(uuid);
  expect(capture).not.toHaveBeenCalled();
  const secret = { type: 'CONCEALED', value: sentinel };
  vi.mocked(capture)
    .mockResolvedValueOnce(JSON.stringify([secret]))
    .mockResolvedValueOnce(JSON.stringify([secret, secret]));
  expect(await readOpp(uuid)).toBe(sentinel);
  expect(capture).toHaveBeenCalledWith(
    {
      cmd: 'opp',
      args: ['item', 'get', uuid, '--fields', 'type=concealed', '--format', 'json', '--reveal'],
    },
    expect.anything(),
  );
  await expect(readOpp(uuid)).rejects.toThrow(/one nonempty concealed field/);
});
