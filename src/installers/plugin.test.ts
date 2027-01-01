import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PluginItem } from '../catalog/types.ts';
import { capture, exec } from '../exec.ts';
import type { Target } from '../target.ts';
import { PluginInstaller } from './plugin.ts';

vi.mock('../exec.ts', () => ({ capture: vi.fn(async () => '[]'), exec: vi.fn() }));
const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const item: PluginItem = {
  id: 'example',
  category: 'engineering-plugins',
  label: 'Example',
  kind: 'plugin',
  scopes: ['project'],
  plugin: 'example',
  marketplace: { name: 'market', source: 'owner/repo' },
};

async function fixture() {
  // writeFileAtomic tracks backups by real path, and macOS links tmpdir() to /private/var.
  const root = await realpath(await mkdtemp(join(tmpdir(), 'setup-ai-plugin-')));
  roots.push(root);
  const dir = join(root, '.claude');
  await mkdir(dir);
  const target: Target = {
    agent: 'claude',
    scope: 'project',
    strictProject: true,
    projectDir: root,
    dir,
    mcpConfig: join(root, 'unused'),
    env: {},
  };
  return { target, path: join(dir, 'settings.json') };
}

describe('strict project plugin declaration', () => {
  it('preserves settings and installs before the first session', async () => {
    const { target, path } = await fixture();
    await writeFile(
      path,
      JSON.stringify({ model: 'opus', enabledPlugins: { 'other@market': true } }),
    );
    const installer = new PluginInstaller();
    expect(installer.plan(item, target)).toEqual([
      {
        type: 'merge-settings',
        path,
        entries: ['example@market'],
      },
      expect.objectContaining({
        type: 'run',
        cmd: 'claude',
        args: ['plugin', 'marketplace', 'add', 'owner/repo', '--scope', 'project'],
      }),
      expect.objectContaining({
        type: 'run',
        cmd: 'claude',
        args: ['plugin', 'install', 'example@market', '--scope', 'project'],
      }),
    ]);

    const backups = new Set<string>();
    await installer.install(item, target, { log: () => {}, backups });
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({
      model: 'opus',
      enabledPlugins: { 'other@market': true, 'example@market': true },
      extraKnownMarketplaces: { market: { source: { source: 'github', repo: 'owner/repo' } } },
    });
    expect(exec).toHaveBeenCalledWith(
      { cmd: 'claude', args: ['plugin', 'install', 'example@market', '--scope', 'project'] },
      expect.anything(),
    );
    expect(backups.has(`${path}.bak-setup-ai`)).toBe(true);

    const once = await readFile(path, 'utf8');
    await installer.install(item, target, { log: () => {}, backups });
    expect(await readFile(path, 'utf8')).toBe(once);
  });

  it('leaves settings untouched when the marketplace source conflicts', async () => {
    const { target, path } = await fixture();
    const original = JSON.stringify({
      extraKnownMarketplaces: {
        market: { source: { source: 'github', repo: 'different/repo' } },
      },
    });
    await writeFile(path, original);
    await expect(new PluginInstaller().install(item, target, { log: () => {} })).rejects.toThrow(
      'different source',
    );
    expect(await readFile(path, 'utf8')).toBe(original);
  });
});

it('does not count disabled plugins as working providers of test rules', async () => {
  const { target } = await fixture();
  vi.mocked(capture)
    .mockResolvedValueOnce('[{"name":"market"}]')
    .mockResolvedValueOnce('[{"id":"test-writing@market","scope":"user","enabled":false}]');
  await expect(
    new PluginInstaller().install(
      { ...item, id: 'test-writing', plugin: 'test-writing' },
      { ...target, scope: 'global' },
      { log: () => {} },
    ),
  ).rejects.toThrow('is disabled');
});
