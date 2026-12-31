import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ITEMS } from './catalog/catalog.ts';
import { collegiumActions, configureCollegium } from './collegium.ts';
import { capture, exec } from './exec.ts';
import { installItem, planItem } from './installers/index.ts';
import type { PlannedItem } from './selection.ts';
import { resolveTarget } from './target.ts';
import { select } from './ui/prompts.ts';

vi.mock('./exec.ts', () => ({ capture: vi.fn(), exec: vi.fn() }));
vi.mock('./ui/prompts.ts', () => ({
  select: vi.fn(),
  cancelSession: () => {
    throw new Error('cancelled');
  },
}));
let home: string;
let env: NodeJS.ProcessEnv;
let entry: PlannedItem;
const id = 'collegium@cc-toolkit';
const item = ITEMS.find((i) => i.id === 'collegium');
const ctx = { log: vi.fn() };
const plan = () => JSON.stringify(planItem(entry.item, entry.target, process.platform));
const save = async (options: Record<string, boolean>) =>
  writeFile(
    join(home, '.claude', 'settings.json'),
    JSON.stringify({ pluginConfigs: { [id]: { options } } }),
  );

beforeEach(async () => {
  if (!item) throw new Error('missing Collegium');
  vi.resetAllMocks();
  home = await mkdtemp(join(tmpdir(), 'setup-ai-collegium-'));
  env = { HOME: home, PATH: home };
  await mkdir(join(home, '.claude'));
  for (const name of ['codex', 'omp'])
    await writeFile(join(home, name + (process.platform === 'win32' ? '.EXE' : '')), '', {
      mode: 0o755,
    });
  entry = { item, target: resolveTarget('global', join(home, 'project'), env), forced: false };
  vi.mocked(capture).mockImplementation(async ({ args }) => {
    if (args[0] === '--version') return '2.1.358 (Claude Code)';
    if (args.includes('--help')) return '--config <key=value>';
    if (args.includes('marketplace')) return '[{"name":"cc-toolkit"}]';
    return JSON.stringify([{ id, scope: 'user', enabled: true }]);
  });
});
afterEach(async () => rm(home, { recursive: true, force: true }));

it.each([
  ['off', 'off'],
  ['on', 'off'],
  ['off', 'on'],
  ['on', 'on'],
] as const)('configures only after consent for codex %s and omp %s', async (codex, omp) => {
  const options = { codex: codex === 'on', omp: omp === 'on' };
  vi.mocked(select).mockResolvedValueOnce(codex).mockResolvedValueOnce(omp);

  await configureCollegium([entry], env, true);

  expect(select).toHaveBeenCalledTimes(2);
  expect(select).toHaveBeenCalledWith(expect.objectContaining({ initialValue: 'keep' }));
  expect(exec).not.toHaveBeenCalled();
  expect(plan()).toContain(`codex=${options.codex}`);
  expect(plan()).toContain(`omp=${options.omp}`);

  vi.mocked(exec).mockImplementationOnce(async () => {
    await save(options);
    return [];
  });
  await installItem(entry.item, entry.target, ctx, process.platform);

  expect(exec).toHaveBeenCalledWith(
    {
      cmd: 'claude',
      args: [
        'plugin',
        'install',
        id,
        '--scope',
        'user',
        '--config',
        `codex=${options.codex}`,
        '--config',
        `omp=${options.omp}`,
      ],
    },
    expect.anything(),
  );
  expect(collegiumActions([entry])).toEqual([]);

  await configureCollegium([entry], env, false, { collegiumCodex: codex, collegiumOmp: omp });
  await installItem(entry.item, entry.target, ctx, process.platform);

  expect(exec).toHaveBeenCalledTimes(1);
});

it('preserves preferences and leaves unset options for manual setup by default', async () => {
  await save({ codex: true });

  await configureCollegium([entry], env, false);

  expect(plan()).not.toContain('--config');
  expect(collegiumActions([entry]).join()).toContain('/plugin configure collegium@cc-toolkit');
});

it('changes only the backend a flag names', async () => {
  await save({ codex: true });

  await configureCollegium([entry], env, false, { collegiumOmp: 'off' });

  expect(plan()).toContain('omp=false');
  expect(plan()).not.toContain('codex=');
});

it('keeps project choices manual because --config writes user settings', async () => {
  entry.target = resolveTarget('project', join(home, 'project'), env);

  await configureCollegium([entry], env, false, { collegiumCodex: 'on', collegiumOmp: 'off' });

  expect(plan()).not.toContain('--config');
  expect(collegiumActions([entry]).join()).toContain('codex=true, omp=false');
});

it('reports missing backend, unsupported CLI and restricted mods', async () => {
  await writeFile(join(home, '.claude', 'settings.json'), '{"disableAllHooks":true}');
  vi.mocked(capture).mockResolvedValueOnce('2.1.100').mockResolvedValueOnce('no support');
  const notes = await configureCollegium([entry], { ...env, PATH: '' }, false, {
    collegiumCodex: 'on',
  });

  for (const part of ['mods', '2.1.327', '--config', 'PATH', '/plugin configure'])
    expect(notes.join()).toContain(part);
  expect(plan()).not.toContain('--config');
});

it.each([
  { version: '2.1.326', supported: false },
  { version: '2.1.327', supported: true },
  { version: '2.2.0', supported: true },
])('configures backends with Claude Code $version: $supported', async ({ version, supported }) => {
  vi.mocked(capture).mockResolvedValueOnce(`${version} (Claude Code)`);

  await configureCollegium([entry], env, false, { collegiumCodex: 'on' });

  expect(plan().includes('codex=true')).toBe(supported);
});

it('asks for manual setup when the CLI accepts the choices but does not save them', async () => {
  await configureCollegium([entry], env, false, { collegiumCodex: 'on' });
  vi.mocked(exec).mockResolvedValueOnce([]);

  await installItem(entry.item, entry.target, ctx, process.platform);

  expect(collegiumActions([entry]).join()).toContain('codex=true');
});

it('keeps installation successful when CLI rejects configuration', async () => {
  await configureCollegium([entry], env, false, { collegiumCodex: 'on', collegiumOmp: 'on' });
  vi.mocked(exec).mockRejectedValueOnce(new Error('unsupported setting'));
  await installItem(entry.item, entry.target, ctx, process.platform);
  expect(collegiumActions([entry]).join()).toContain('/plugin configure collegium@cc-toolkit');
});

it('cancels without saving either answer', async () => {
  vi.mocked(select).mockResolvedValueOnce('on').mockResolvedValueOnce(null);
  await expect(configureCollegium([entry], env, true)).rejects.toThrow('cancelled');
  expect(entry.item).toBe(item);
  expect(exec).not.toHaveBeenCalled();
});

it('does not ask for consent without Collegium', async () => {
  expect(await configureCollegium([], env, true)).toEqual([]);
  expect(select).not.toHaveBeenCalled();
  expect(capture).not.toHaveBeenCalled();
});

it('applies the supported backend even when the other is missing', async () => {
  await rm(join(home, `omp${process.platform === 'win32' ? '.EXE' : ''}`));
  await configureCollegium([entry], env, false, { collegiumCodex: 'on', collegiumOmp: 'on' });
  expect(plan()).toContain('codex=true');
  expect(plan()).not.toContain('omp=true');
  expect(collegiumActions([entry]).join()).toContain('omp=true');
});

it('keeps delegation manual when an unselected profile reads this profile’s settings', async () => {
  await save({ codex: false });
  const work = join(home, '.ccs/instances/work');
  await mkdir(work, { recursive: true });
  await symlink(join(home, '.claude/settings.json'), join(work, 'settings.json'));
  await configureCollegium([entry], env, false, { collegiumCodex: 'on' });
  expect(plan()).not.toContain('--config');
  expect(collegiumActions([entry]).join()).toContain('codex=true');
});
