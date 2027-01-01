import { spawnSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { opFunctionsScript } from './one-password.ts';
import { PAYLOAD_DIR } from './target.ts';

type Check = (cmd: string) => { blocked: boolean };
let dir: string;
let dangerous: Check;
let secrets: Check;
let checkTool: (
  tool: string,
  input: { pattern?: string; path?: string; glob?: string; command?: string },
) => {
  blocked: boolean;
};

// The hooks are CommonJS, which this repo's "type": "module" would break, so they load from outside.
async function load(name: string, as = name) {
  const script = join(dir, as);
  await copyFile(new URL(`hooks/${name}`, PAYLOAD_DIR), script);
  return createRequire(script)(script);
}

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'setup-ai-hooks-'));
  dangerous = (await load('block-dangerous-commands.js')).checkCommand;
  const protectSecrets = await load('protect-secrets.js');
  secrets = protectSecrets.checkBashCommand;
  checkTool = protectSecrets.check;
});

afterAll(() => rm(dir, { recursive: true, force: true }));

describe('block-dangerous-commands', () => {
  it.each([
    'rm -rf ~',
    '/bin/rm -rf ~',
    '\\rm -rf ~',
    'sudo -E rm -rf /',
    'FOO=1 rm -rf ~',
    'env FOO=1 rm -rf ~',
    'timeout 5 rm -rf ~',
    'xargs -0 rm -rf /',
    'bash -lc "rm -rf ~"',
    'eval rm -rf ~',
    '! rm -rf ~',
    'if true; then rm -rf $HOME; fi',
  ])('blocks %s', (cmd) => {
    expect(dangerous(cmd).blocked).toBe(true);
  });

  it.each([
    'docker run --rm -it node',
    'git rm -rf .',
    'pnpm rm left-pad',
    'rm -rf ./build',
    'rm -f a < /dev/null',
  ])('allows %s', (cmd) => {
    expect(dangerous(cmd).blocked).toBe(false);
  });

  // A hook that times out lets the command run, so matching must stay linear in its length.
  it('checks a long run of numeric arguments quickly', () => {
    const start = performance.now();
    dangerous(`time ${Array(12).fill('1234567890').join(' ')}`);
    expect(performance.now() - start).toBeLessThan(50);
  });
});

describe('protect-secrets', () => {
  it.each([
    "op item get x --reveal --format json > /dev/stderr | jq '.fields[].label'",
    "op item get x --format json > /tmp/out | jq '.fields[].label'",
    'op item get x --format json | jq \'.fields[] | select(.label=="password")\'',
    'find . -name .env -execdir cat {} \\;',
    "find . -name '*.pem' -execdir cat {} +",
    'find ~/.ssh -name id_ed25519 | xargs cat',
    'gcloud secrets versions access latest --secret=db',
    'gcloud secrets versions access latest --secret=db 2>&1 >/dev/null | head',
    'kubectl get secret db -o json',
    'aws secretsmanager get-secret-value --secret-id db',
    'vault kv get secret/db',
    'T=$(gcloud secrets versions access latest --secret=db | head -1)',
    "T=$(gcloud secrets versions access latest --secret=db | jq -r '.KEY' > /tmp/out)",
    "T=$(gcloud secrets versions access latest --secret=db 2>/dev/null | jq -r 'stderr')",
    "T=$(gcloud secrets versions access latest --secret=db 2>/dev/null | jq -r '.a | debug')",
    'gcloud --project p secrets versions access latest --secret=db',
    'kubectl -n prod get secret db -o json',
    'kubectl get secret db -o=json',
    'kubectl get secret db --output yaml',
    "kubectl get secret db -o jsonpath='{.data}'",
    'aws --region eu-west-1 secretsmanager get-secret-value --secret-id db',
    'vault read secret/db',
    "op --account acme.1password.com read 'op://a/b/c'",
    'op --account acme.1password.com item get x',
    'op run --no-masking -- env',
    'op --account acme.1password.com run --no-masking -- env',
    "op item get x --format json | jq '{title, notesPlain}'",
    "op item get x --format json | jq '.vault, .fields'",
  ])('blocks %s', (cmd) => {
    expect(secrets(cmd).blocked).toBe(true);
  });

  it('treats the service-account commands setup-ai wrote like op', async () => {
    const xdg = join(dir, 'xdg');
    await mkdir(join(xdg, 'setup-ai'), { recursive: true });
    await writeFile(
      join(xdg, 'setup-ai', 'op-functions.sh'),
      opFunctionsScript({ accounts: [], serviceAccounts: [{ name: 'opa', vault: 'Agentic' }] }),
    );
    vi.stubEnv('XDG_CONFIG_HOME', xdg);
    const withOpa: Check = (await load('protect-secrets.js', 'protect-secrets-opa.js'))
      .checkBashCommand;
    vi.unstubAllEnvs();

    expect(withOpa("opa read 'op://Agentic/x/credential'").blocked).toBe(true);
    expect(withOpa('opa run --no-masking -- env').blocked).toBe(true);
    expect(withOpa("T=$(opa read 'op://Agentic/x/credential' 2>/dev/null)").blocked).toBe(false);
    expect(withOpa("opa item get x 2>/dev/null | jq '.fields[] | {label, type}'").blocked).toBe(
      false,
    );
    expect(withOpa('opal read notes.txt').blocked).toBe(false);
  });

  it.each([
    "op item get x --format json 2>/dev/null | jq '.fields[] | {label, type}'",
    'find . -name "*.log" -exec rm {} \\;',
    'grep -r location src',
    'T=$(gcloud secrets versions access latest --secret=db 2>/dev/null)',
    "T=$(gcloud secrets versions access latest --secret=env 2>/dev/null | jq -r '.API_KEY')",
    'gcloud secrets list',
    'kubectl get secrets',
    'kubectl -n prod get secret db',
    'T=$(gcloud --project p secrets versions access latest --secret=db 2>/dev/null)',
    'T=$(gcloud secrets versions access latest --secret=env 2>/dev/null | jq -r \'.data["db-url"]\')',
    "T=$(op --account acme.1password.com read 'op://a/b/c' 2>/dev/null)",
    "op --account acme.1password.com item get x --format json | jq '.fields[] | {label, type}'",
    'op --account acme.1password.com run -- env',
    "op item get x --format json | jq '{title, category, vault: .vault.name}'",
    "op item get x --format json 2>/dev/null | jq -r '.title'",
  ])('allows %s', (cmd) => {
    expect(secrets(cmd).blocked).toBe(false);
  });

  it.each([
    { pattern: 'KEY', glob: '.env*' },
    { pattern: 'KEY', path: '/repo/.env' },
    { pattern: 'BEGIN', glob: '**/*.pem' },
    { pattern: 'BEGIN', glob: '*.{pem,key}' },
    { pattern: 'KEY', glob: '{.env,.envrc}' },
    { pattern: 'PRIVATE', path: '/home/u/.ssh' },
    { pattern: 'aws_secret', path: '/home/u/.aws/' },
    { pattern: 'PRIVATE', path: '/home/u/.ssh/keys' },
    { pattern: 'PRIVATE', glob: '.ssh/**' },
  ])('blocks a Grep search through secret files: %o', (input) => {
    expect(checkTool('Grep', input).blocked).toBe(true);
  });

  it.each([
    { pattern: 'TODO', path: '/repo/src' },
    { pattern: 'KEY', glob: '**/*.ts' },
    { pattern: 'KEY', glob: '*.{ts,tsx}' },
    { pattern: 'KEY', glob: '!**/*.pem' },
  ])('allows a Grep search through other files: %o', (input) => {
    expect(checkTool('Grep', input).blocked).toBe(false);
  });

  it.each([
    '*** Update File: .env',
    '  *** Add File: .env',
    '*** Delete File: .env',
    '*** Update File: notes.txt\n*** Move to: .env',
    '*** Update File: src/a.ts\n@@\n-a\n+b\n*** Update File: .env',
  ])('blocks a patch of a secret file: %j', (lines) => {
    const command = `*** Begin Patch\n${lines}\n*** End Patch`;
    expect(checkTool('apply_patch', { command }).blocked).toBe(true);
  });

  it('ignores an invalid project command name and still guards the valid ones', async () => {
    const project = join(dir, 'project');
    const hook = join(project, '.claude/hooks/protect-secrets.js');
    await mkdir(join(project, '.claude/hooks'), { recursive: true });
    await mkdir(join(project, '.agents'));
    await copyFile(new URL('hooks/protect-secrets.js', PAYLOAD_DIR), hook);
    await writeFile(join(project, '.agents/1password-commands.json'), '["opp", "("]');

    const { stdout } = spawnSync(process.execPath, [hook], {
      env: { HOME: dir },
      encoding: 'utf8',
      input: JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'opp read op://a/b/c' } }),
    });

    expect(JSON.parse(stdout).hookSpecificOutput.permissionDecision).toBe('deny');
  });

  it.each(['project directory variable', 'subdirectory of the project'])(
    'guards project 1Password commands from a global hook, found by the %s',
    async (source) => {
      const home = await mkdtemp(join(dir, 'home-'));
      const project = await mkdtemp(join(dir, 'team-'));
      const hook = join(home, '.claude/hooks/protect-secrets.js');
      await mkdir(join(home, '.claude/hooks'), { recursive: true });
      await mkdir(join(project, '.agents'));
      await mkdir(join(project, 'packages/app'), { recursive: true });
      await copyFile(new URL('hooks/protect-secrets.js', PAYLOAD_DIR), hook);
      await writeFile(join(project, '.agents/1password-commands.json'), '["opteam"]');
      const byVariable = source === 'project directory variable';

      const { stdout } = spawnSync(process.execPath, [hook], {
        cwd: byVariable ? home : join(project, 'packages/app'),
        env: { HOME: home, ...(byVariable ? { CLAUDE_PROJECT_DIR: project } : {}) },
        encoding: 'utf8',
        input: JSON.stringify({
          tool_name: 'Bash',
          tool_input: { command: 'opteam read op://a/b/c' },
        }),
      });

      expect(JSON.parse(stdout).hookSpecificOutput?.permissionDecision).toBe('deny');
    },
  );
});
