import { spawnSync } from 'node:child_process';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  commandNameProblem,
  onePasswordSection,
  opFunctionsItem,
  opFunctionsScript,
} from './one-password.ts';

const base = '## 1Password\n\n- NEVER print anything from 1Password\n';

describe('onePasswordSection', () => {
  it('keeps the catalog rule when there is nothing to add', () => {
    expect(onePasswordSection(base, { accounts: [], serviceAccounts: [] })).toBe(base.trim());
  });

  it('sends the agent to the service-account commands first, then to accounts', () => {
    const section = onePasswordSection(base, {
      accounts: ['acme.1password.com', 'my.1password.com'],
      choosing: 'acme under ~/acme, mine elsewhere',
      serviceAccounts: [{ name: 'opa', vault: 'Agentic', account: 'acme.1password.com' }],
    });

    expect(section).toContain('Reach for `opa` (acme.1password.com, vault `Agentic`) first');
    expect(section).toContain("`T=$(opa read 'op://…' 2>/dev/null)`");
    expect(section).toContain(
      '- Accounts: `acme.1password.com`, `my.1password.com`. Choose one this way: acme under ~/acme, mine elsewhere.',
    );
    expect(section).toContain('Only when no service-account command has the item');
  });

  it('asks for --account on every call when there are accounts but no service account', () => {
    const section = onePasswordSection(base, {
      accounts: ['a.1password.com', 'b.1password.com'],
      serviceAccounts: [],
    });

    expect(section).toContain('- Accounts: `a.1password.com`, `b.1password.com`.\n');
    expect(section).toContain('Pass `--account <address>` on every `op` call');
  });

  it('promises the vault only for the commands that have one', () => {
    const section = onePasswordSection(base, {
      accounts: [],
      serviceAccounts: [{ name: 'opa', vault: 'Agentic' }, { name: 'opb' }],
    });

    expect(section).toContain('`opa` adds the vault to `item`/`document` calls.');
    expect(section).not.toContain('`opb` adds');
  });

  it('promises no vault when no command has one', () => {
    const section = onePasswordSection(base, { accounts: [], serviceAccounts: [{ name: 'opa' }] });

    expect(section).not.toContain('the vault');
  });
});

describe('commandNameProblem', () => {
  it.each(['op', 'Opa', '1op', 'op-a', 'opa'])('rejects %s', (name) => {
    expect(commandNameProblem(name, ['opa'])).toBeDefined();
  });

  it('accepts a lowercase name that is free', () => {
    expect(commandNameProblem('opp', ['opa'])).toBeUndefined();
  });
});

describe('opFunctionsItem', () => {
  const answers = { accounts: [], serviceAccounts: [{ name: 'opa' }] };

  it('is sourced from the startup file of zsh or bash', () => {
    expect(opFunctionsItem(answers, { SHELL: '/bin/zsh', HOME: '/h' })).toMatchObject({
      script: '/h/.config/setup-ai/op-functions.sh',
      rcFile: '/h/.zshrc',
    });
    expect(opFunctionsItem(answers, { SHELL: '/bin/bash', HOME: '/h' }, 'linux')?.rcFile).toBe(
      '/h/.bashrc',
    );
  });

  it('is sourced from .bash_profile for bash on macOS, whose terminals start login shells', () => {
    expect(opFunctionsItem(answers, { SHELL: '/bin/bash', HOME: '/h' }, 'darwin')?.rcFile).toBe(
      '/h/.bash_profile',
    );
  });

  it('is left out for other shells and without service accounts', () => {
    expect(opFunctionsItem(answers, { SHELL: '/usr/bin/fish', HOME: '/h' })).toBeUndefined();
    expect(
      opFunctionsItem({ accounts: [], serviceAccounts: [] }, { SHELL: '/bin/zsh', HOME: '/h' }),
    ).toBeUndefined();
  });
});

describe('opFunctionsScript in bash', () => {
  let dir: string;

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'setup-ai-op-'));
    const op = join(dir, 'op');
    await writeFile(
      op,
      '#!/bin/sh\n[ -n "$OP_SERVICE_ACCOUNT_TOKEN" ] && t=set || t=unset\necho "$t $OP_FORMAT $*"\n',
    );
    await chmod(op, 0o755);
    await writeFile(
      join(dir, 'fn.sh'),
      opFunctionsScript({ accounts: [], serviceAccounts: [{ name: 'opa', vault: "It's" }] }),
    );
  });

  afterAll(() => rm(dir, { recursive: true, force: true }));

  const run = (calls: string, token?: string) =>
    spawnSync('bash', ['-c', `. "${join(dir, 'fn.sh')}"; ${calls}`], {
      encoding: 'utf8',
      env: {
        PATH: `${dir}${delimiter}/usr/bin${delimiter}/bin`,
        ...(token ? { OP_SERVICE_ACCOUNT_TOKEN_OPA: token } : {}),
      },
    });

  it('runs op with the token and JSON output, adding the vault to item calls', () => {
    const result = run('opa item get x; opa item get x --vault Other; opa item template list', 't');

    expect(result.stdout).toBe(
      "set json item get x --vault It's\nset json item get x --vault Other\nset json item template list\n",
    );
  });

  it('refuses to run without its token', () => {
    const result = run('opa whoami');

    expect(result.status).toBe(1);
    expect(result.stderr).toBe('OP_SERVICE_ACCOUNT_TOKEN_OPA is not set\n');
  });
});
