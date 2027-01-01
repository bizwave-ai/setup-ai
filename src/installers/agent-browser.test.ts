import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ITEMS } from '../catalog/catalog.ts';
import { resolveTarget } from '../target.ts';
import { checkAgentBrowser } from './agent-browser.ts';
import { installItem } from './index.ts';

const runtime = ITEMS.find(({ id }) => id === 'agent-browser-runtime');
const skill = ITEMS.find(({ id }) => id === 'agent-browser');
if (!runtime || !skill) throw new Error('Expected the bundled Agent Browser items');
const library =
  'chrome: error while loading shared libraries: libnss3.so: cannot open shared object file';
const version = 'agent-browser --version';
const download = 'agent-browser install';
const doctor = 'agent-browser doctor --offline --json';
const repair = 'agent-browser install --with-deps';

const fixture = `#!${process.execPath}
const fs = require('node:fs');
const path = require('node:path');
const env = process.env;
const command = [path.basename(process.argv[1]), ...process.argv.slice(2)].join(' ');
const log = (entry) => fs.appendFileSync(env.FIXTURE_LOG, JSON.stringify(entry) + '\\n');
const doctor = ${JSON.stringify(doctor)};
const prior = fs.existsSync(env.FIXTURE_LOG) ? fs.readFileSync(env.FIXTURE_LOG, 'utf8') : '';
log({ command, cwd: process.cwd(), home: env.HOME, path: env.PATH,
  overrides: Object.keys(env).filter(key => key.startsWith('AGENT_BROWSER_')) });
const fail = (message) => { console.error(message); process.exit(1); };
const waitForAbort = () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
switch (command) {
  case 'pnpm add -g agent-browser':
    if (env.FIXTURE_FAIL === 'package') fail('global install denied');
    fs.copyFileSync(process.argv[1], path.join(path.dirname(process.argv[1]), 'agent-browser'));
    break;
  case ${JSON.stringify(version)}:
    if (env.FIXTURE_FAIL === 'detection') waitForAbort();
    console.log('agent-browser test version');
    break;
  case ${JSON.stringify(download)}:
    if (env.FIXTURE_FAIL === 'download') fail('browser download failed');
    if (env.FIXTURE_FAIL === 'spawn') fs.unlinkSync(process.argv[1]);
    break;
  case doctor: {
    const mode = env.FIXTURE_PROBE;
    if (mode === 'cancel') waitForAbort();
    else if (mode === 'signal') process.kill(process.pid, 'SIGTERM');
    else if (mode === 'unsupported') fail('unknown command doctor');
    else if (mode === 'malformed') console.log('{bad json');
    else {
      let checks = [{ id: 'launch.elapsed', status: mode === 'slow' ? 'warn' : 'pass' }];
      if (mode === 'unrelated') checks.push({ id: 'config.user', status: 'fail' });
      if (mode === 'skipped') checks = [{ id: 'launch.skipped.provider', status: 'info', message: 'Launch skipped' }];
      if (mode === 'absent') checks = [{ id: 'config.user', status: 'pass' }];
      if (mode === 'sandbox') checks = [{ id: 'launch.launch', status: 'fail', message: 'No usable sandbox', fix: 'Check the Chromium AppArmor profile' }];
      if (mode === 'network') checks = [{ id: 'launch.launch', status: 'fail', message: 'Network error' }];
      if (mode === 'missing' || (mode === 'repair' && !prior.includes(${JSON.stringify(repair)}))) {
        checks = [{ id: 'launch.launch', status: 'fail', message: ${JSON.stringify(library)} }];
      }
      console.log(JSON.stringify({ checks }));
      process.exitCode = Number(checks.some(check => check.status === 'fail'));
    }
    break;
  }
  case ${JSON.stringify(repair)}:
    if (env.FIXTURE_FAIL === 'credentials') {
      const session = Number(fs.readFileSync('/proc/self/stat', 'utf8').split(') ')[1].split(' ')[3]);
      if (session !== process.pid || fs.readlinkSync('/proc/self/fd/0') !== '/dev/null') {
        fail('repair can still prompt');
      }
      fail('sudo: a terminal is required to read the password');
    }
    if (env.FIXTURE_FAIL === 'repair-cancel') {
      const { spawn } = require('node:child_process');
      spawn(process.execPath, ['-e', \`
        require('node:fs').writeSync(1, 'repair worker ready\\\\n');
        // Watchdog so a cancellation regression cannot leave the fixture running.
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2000);
        console.log('repair worker was not stopped');
      \`], { stdio: 'inherit' });
      waitForAbort();
    }
    break;
  default:
    fail('Unexpected command: ' + command);
}
`;

interface Invocation {
  command: string;
  cwd: string;
  home: string;
  path: string;
  overrides: string[];
}

// The subprocess fixtures use POSIX shebangs; they exercise all three planned platforms.
describe.skipIf(process.platform === 'win32')('Agent Browser runtime', () => {
  let root: string;
  let home: string;
  let bin: string;
  let project: string;
  let trace: string;

  beforeEach(async () => {
    // The fixture logs process.cwd(), which macOS reports past the /var -> /private/var link.
    root = await realpath(await mkdtemp(join(tmpdir(), 'setup-ai-browser-')));
    home = join(root, 'home');
    bin = join(root, 'bin');
    project = join(root, 'project');
    trace = join(root, 'invocations');
    await mkdir(bin);
    for (const dir of [home, project]) {
      const local = join(dir, 'node_modules/.bin');
      await mkdir(local, { recursive: true });
      await writeFile(join(local, 'agent-browser'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    }
    for (const command of ['pnpm', 'agent-browser']) {
      await writeFile(join(bin, command), fixture, { mode: 0o755 });
    }
    vi.stubEnv('HOME', home);
    vi.stubEnv('PATH', bin);
    vi.stubEnv('CLAUDE_CONFIG_DIR', undefined);
    vi.stubEnv('CODEX_HOME', undefined);
    vi.stubEnv('PI_CODING_AGENT_DIR', undefined);
    vi.stubEnv('FIXTURE_LOG', trace);
    vi.stubEnv('FIXTURE_FAIL', undefined);
    vi.stubEnv('FIXTURE_PROBE', undefined);
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  });

  const invocations = async (): Promise<Invocation[]> =>
    (await readFile(trace, 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
  const commands = async () => (await invocations()).map(({ command }) => command);
  const target = () => resolveTarget('global', project);
  const install = (platform: NodeJS.Platform = 'linux', signal?: AbortSignal, log = vi.fn()) =>
    installItem(runtime, target(), { log, signal, interactive: false }, platform);

  it('probes for an existing browser without running the installer', async () => {
    expect(await checkAgentBrowser(process.env)).toBe(true);
    expect(await commands()).toEqual([version, doctor]);
  });

  it('rejects an existing CLI when Chromium does not launch', async () => {
    vi.stubEnv('FIXTURE_PROBE', 'missing');
    expect(await checkAgentBrowser(process.env)).toBe(false);
    expect(await commands()).toEqual([version, doctor]);
  });

  it('installs the missing global CLI before downloading Chromium, outside the project', async () => {
    await rm(join(bin, 'agent-browser'));

    await install();

    expect(await commands()).toEqual(['pnpm add -g agent-browser', download, doctor]);
    expect((await invocations()).map(({ cwd }) => cwd)).toEqual([home, home, home]);
  });

  it('provisions Chromium even when both the CLI and skill are already installed', async () => {
    await mkdir(join(target().dir, 'skills', skill.id), { recursive: true });

    await install();
    await installItem(skill, target(), { log: vi.fn() }, 'linux');

    expect(await commands()).toEqual([version, download, doctor]);
  });

  it.each(['slow', 'unrelated'])(
    'accepts a verified launch despite %s doctor findings',
    async (mode) => {
      vi.stubEnv('FIXTURE_PROBE', mode);
      await install();
      expect(await commands()).toEqual([version, download, doctor]);
    },
  );

  it('repairs missing libraries exactly once, then probes locally again', async () => {
    vi.stubEnv('FIXTURE_PROBE', 'repair');
    for (const key of ['PROVIDER', 'CDP', 'AUTO_CONNECT', 'EXECUTABLE_PATH', 'SESSION', 'CONFIG']) {
      vi.stubEnv(`AGENT_BROWSER_${key}`, 'not-for-doctor');
    }
    const log = vi.fn();
    await install('linux', undefined, log);

    expect(await commands()).toEqual([version, download, doctor, repair, doctor]);
    for (const probe of (await invocations()).filter(({ command }) => command === doctor)) {
      expect(probe).toMatchObject({ cwd: home, home, path: bin, overrides: [] });
    }
    expect(log).toHaveBeenCalledWith(expect.stringContaining(`${repair};`));
    expect(log).toHaveBeenCalledWith(expect.stringContaining('may require sudo'));
  });

  it('frees the terminal for the library repair only in an interactive run', async () => {
    vi.stubEnv('FIXTURE_PROBE', 'repair');
    const whileFree: string[][] = [];
    const withTerminal = async <T>(run: () => Promise<T>) => {
      const before = (await commands()).length;
      const result = await run();
      whileFree.push((await commands()).slice(before));
      return result;
    };

    await installItem(
      runtime,
      target(),
      { log: vi.fn(), interactive: true, withTerminal },
      'linux',
    );

    expect(whileFree).toEqual([[repair]]);
  });

  it.each([
    ['sandbox', 'No usable sandbox. Doctor suggests: Check the Chromium AppArmor profile'],
    ['malformed', 'did not return valid JSON'],
    ['skipped', 'Launch skipped'],
    ['network', 'Network error'],
    ['absent', 'did not verify Chromium launch'],
    ['unsupported', 'unknown command doctor'],
    ['signal', 'killed by the signal SIGTERM'],
  ])('does not repair when doctor reports %s', async (mode, reason) => {
    vi.stubEnv('FIXTURE_PROBE', mode);
    await expect(install()).rejects.toThrow(reason);
    expect(await commands()).toEqual([version, download, doctor]);
  });

  it('stops at a failed global package installation', async () => {
    await rm(join(bin, 'agent-browser'));
    vi.stubEnv('FIXTURE_FAIL', 'package');
    await expect(install()).rejects.toThrow('pnpm add -g agent-browser');
    expect(await commands()).toEqual(['pnpm add -g agent-browser']);
  });

  it('stops at a failed browser download', async () => {
    vi.stubEnv('FIXTURE_FAIL', 'download');
    await expect(install()).rejects.toThrow(download);
    expect(await commands()).toEqual([version, download]);
  });

  it('does not repair when doctor fails to spawn', async () => {
    vi.stubEnv('FIXTURE_FAIL', 'spawn');
    await expect(install()).rejects.toThrow('ENOENT');
    expect(await commands()).toEqual([version, download]);
  });

  it.each(['detection', 'doctor'])(
    'aborts during %s without starting another command',
    async (step) => {
      if (step === 'detection') vi.stubEnv('FIXTURE_FAIL', step);
      else vi.stubEnv('FIXTURE_PROBE', 'cancel');
      const expected = step === 'detection' ? [version] : [version, download, doctor];
      const abort = new AbortController();
      const pending = expect(install('linux', abort.signal)).rejects.toThrow('cancelled');
      try {
        await vi.waitFor(async () => expect(await commands()).toEqual(expected));
      } finally {
        abort.abort(new Error('cancelled'));
        await pending;
      }
      expect(await commands()).toEqual(expected);
    },
  );

  it('aborts the non-interactive repair and its worker without probing again', async () => {
    vi.stubEnv('FIXTURE_PROBE', 'repair');
    vi.stubEnv('FIXTURE_FAIL', 'repair-cancel');
    const abort = new AbortController();
    const log = vi.fn((line: string) => {
      if (line === 'repair worker ready') abort.abort(new Error('cancelled'));
    });
    await expect(install('linux', abort.signal, log)).rejects.toThrow('cancelled');
    expect(log).not.toHaveBeenCalledWith('repair worker was not stopped');
    expect(await commands()).toEqual([version, download, doctor, repair]);
  });

  it('reports the original library diagnostic if repair does not restore launch', async () => {
    vi.stubEnv('FIXTURE_PROBE', 'missing');
    await expect(install()).rejects.toThrow(`still cannot launch after ${repair}: ${library}`);
    expect(await commands()).toEqual([version, download, doctor, repair, doctor]);
  });

  it.each(['darwin', 'win32'] as const)('only installs the browser on %s', async (platform) => {
    vi.stubEnv('FIXTURE_PROBE', 'missing');
    await install(platform);
    expect(await commands()).toEqual([version, download]);
  });

  it.skipIf(process.platform !== 'linux')(
    'fails --yes without waiting for sudo credentials',
    async () => {
      vi.stubEnv('FIXTURE_PROBE', 'missing');
      vi.stubEnv('FIXTURE_FAIL', 'credentials');
      for (const item of ITEMS) {
        if (item.kind === 'skill' && item.category === 'skills') {
          await mkdir(join(target().dir, 'skills', item.skill), { recursive: true });
        }
      }
      const cli = fileURLToPath(new URL('../cli.ts', import.meta.url));
      const result = spawnSync(process.execPath, [cli, '--yes', '--only', 'skills'], {
        cwd: project,
        stdio: ['ignore', 'pipe', 'pipe'],
        encoding: 'utf8',
        timeout: 5000,
      });

      expect(result.status).toBe(1);
      const output = result.stdout + result.stderr;
      expect(output).toContain('sudo: a terminal is required to read the password');
      expect(output).toContain(`Run \`${repair}\` interactively as your normal user`);
      expect(output).toContain('Done with errors in: Agent Browser CLI and Chromium');
      expect(await commands()).toEqual([version, download, doctor, repair]);
    },
  );
});
