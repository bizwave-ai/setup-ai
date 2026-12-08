import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ShellInitItem } from '../catalog/types.ts';
import { resolveTarget } from '../target.ts';
import { ShellInitInstaller, upsertSourceLine } from './shell-init.ts';

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'setup-ai-shell-'));
});

afterEach(() => rm(root, { recursive: true, force: true }));

const item = (): ShellInitItem => ({
  kind: 'shell-init',
  id: 'op-functions',
  category: 'personal',
  label: '1Password commands',
  scopes: ['global'],
  script: join(root, 'op-functions.sh'),
  content: 'function opa {\n  op "$@"\n}\n',
  rcFile: join(root, '.zshrc'),
});

describe('upsertSourceLine', () => {
  it('appends one marked block after the user lines', () => {
    expect(upsertSourceLine('export A=1\n', '/s.sh')).toBe(
      'export A=1\n\n# >>> setup-ai >>>\n[ -f "/s.sh" ] && . "/s.sh"\n# <<< setup-ai <<<\n',
    );
  });

  it('replaces its block in place', () => {
    const once = upsertSourceLine('export A=1\n', '/old.sh');

    expect(upsertSourceLine(`${once}export B=2\n`, '/new.sh')).toBe(
      'export A=1\n\n# >>> setup-ai >>>\n[ -f "/new.sh" ] && . "/new.sh"\n# <<< setup-ai <<<\nexport B=2\n',
    );
  });
});

describe('ShellInitInstaller', () => {
  it('writes the script and sources it from the startup file, changing nothing on a second run', async () => {
    await writeFile(join(root, '.zshrc'), 'export A=1\n');
    const installer = new ShellInitInstaller();
    const target = resolveTarget('global', root, { CLAUDE_CONFIG_DIR: join(root, 'cfg') });
    const lines: string[] = [];

    await installer.install(item(), target, { log: () => {} });
    await installer.install(item(), target, { log: (line) => lines.push(line) });

    expect(await readFile(join(root, 'op-functions.sh'), 'utf8')).toBe(item().content);
    expect(await readFile(join(root, '.zshrc'), 'utf8')).toContain(
      `. "${join(root, 'op-functions.sh')}"`,
    );
    expect(lines.every((line) => line.startsWith('unchanged'))).toBe(true);
  });
});
