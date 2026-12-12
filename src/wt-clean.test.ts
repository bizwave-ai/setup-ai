import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const WT_CLEAN = fileURLToPath(new URL('../payload/bin/wt-clean', import.meta.url));

// Curses needs a terminal, and each key must wait until its prompt is on screen.
const TERMINAL = `
import os, pty, sys
keys, answers, command = sys.argv[1], sys.argv[2].split(), sys.argv[3:]
pid, terminal = pty.fork()
if pid == 0:
    os.execvp(command[0], command)
steps = [(b"q quit", keys)] + [(b"[y/N]", answer + "\\n") for answer in answers]
seen = b""
while True:
    try:
        chunk = os.read(terminal, 4096)
    except OSError:
        break
    if not chunk:
        break
    sys.stdout.buffer.write(chunk)
    seen += chunk
    if steps and steps[0][0] in seen:
        os.write(terminal, steps.pop(0)[1].encode())
        seen = b""
sys.exit(os.waitstatus_to_exitcode(os.waitpid(pid, 0)[1]))
`;

const DOCKER = `#!/usr/bin/env python3
import json, os, sys
state_path = os.environ["DOCKER_STATE"]
if not os.path.exists(state_path):
    sys.exit(1)
state = json.load(open(state_path))
args = sys.argv[1:]
label = next((a.split("=", 1)[1] for a in args if a.startswith("label=")), "")
project = label.partition("=")[2]
if args[0] == "ps":
    for c in state["containers"]:
        if project in ("", c["project"]):
            print(c["id"], c["project"], c["directory"], sep="\\t")
elif args[0] == "rm":
    state["containers"] = [c for c in state["containers"] if c["id"] not in args]
elif args[:2] == ["volume", "ls"]:
    for v in state["volumes"]:
        if project in ("", v["project"]):
            print(v["name"] if "--quiet" in args else v["project"])
elif args[:2] == ["volume", "rm"]:
    if state.get("volumesInUse"):
        sys.exit("volume is in use")
    state["volumes"] = [v for v in state["volumes"] if v["name"] not in args]
json.dump(state, open(state_path, "w"))
`;

type DockerState = {
  containers: { id: string; project: string; directory: string }[];
  volumes: { name: string; project: string }[];
  volumesInUse?: boolean;
};

const supported = process.platform === 'linux' || process.platform === 'darwin';

describe.skipIf(!supported)('wt-clean', () => {
  let root: string;
  let repo: string;
  let env: NodeJS.ProcessEnv;

  function git(args: string[], cwd = repo) {
    const result = spawnSync('git', args, { cwd, env, encoding: 'utf8' });
    if (result.status !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
    return result.stdout;
  }

  function addWorktree(path: string) {
    const worktree = join(root, path);
    git(['worktree', 'add', '-b', path, worktree]);
    return worktree;
  }

  function clean({ remove, answers = [] }: { remove: string[]; answers?: ('y' | 'n')[] }) {
    const listed = git(['worktree', 'list', '--porcelain'])
      .split('\n')
      .filter((line) => line.startsWith('worktree '))
      .slice(1)
      .map((line) => line.slice('worktree '.length));
    const keys = listed.map((path) => (remove.includes(path) ? ' ' : 'j')).join('');

    return spawnSync('python3', ['-c', TERMINAL, `${keys}\n`, answers.join(' '), WT_CLEAN], {
      cwd: repo,
      env,
      encoding: 'utf8',
      timeout: 20_000,
    });
  }

  async function useDocker(state: DockerState) {
    await writeFile(join(root, 'docker.json'), JSON.stringify(state));
  }

  async function dockerState(): Promise<DockerState> {
    return JSON.parse(await readFile(join(root, 'docker.json'), 'utf8'));
  }

  beforeEach(async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), 'setup-ai-wt-clean-')));
    repo = join(root, 'app');
    const bin = join(root, 'bin');
    await mkdir(repo);
    await mkdir(bin);
    await writeFile(join(bin, 'docker'), DOCKER, { mode: 0o755 });
    env = {
      HOME: root,
      PATH: `${bin}:${process.env.PATH}`,
      TERM: 'xterm',
      LINES: '40',
      COLUMNS: '200',
      DOCKER_STATE: join(root, 'docker.json'),
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: join(root, 'gitconfig'),
    };
    await writeFile(
      join(root, 'gitconfig'),
      '[user]\nname = Test User\nemail = test@example.invalid\n[protocol "file"]\nallow = always\n',
    );
    git(['init', '-b', 'main']);
    git(['commit', '--allow-empty', '-m', 'initial']);
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('removes a picked worktree with its logs and collegium directory', async () => {
    const picked = addWorktree('app-one');
    const kept = addWorktree('app-two');
    await writeFile(`${picked}.build.log`, '');
    await mkdir(`${picked}.collegium`);

    const result = clean({ remove: [picked] });

    expect(result.status, result.stdout).toBe(0);
    expect(existsSync(picked)).toBe(false);
    expect(existsSync(`${picked}.build.log`)).toBe(false);
    expect(existsSync(`${picked}.collegium`)).toBe(false);
    expect(existsSync(kept)).toBe(true);
  });

  it('keeps a modified worktree and its logs when its removal is declined', async () => {
    const modified = addWorktree('app-modified');
    await writeFile(join(modified, 'wip'), 'wip');
    await writeFile(`${modified}.build.log`, '');

    const result = clean({ remove: [modified], answers: ['n'] });

    expect(result.status, result.stdout).toBe(0);
    expect(await readFile(join(modified, 'wip'), 'utf8')).toBe('wip');
    expect(existsSync(`${modified}.build.log`)).toBe(true);
  });

  it('keeps the logs of a worktree Git fails to remove', async () => {
    const broken = addWorktree('app-broken');
    await writeFile(`${broken}.build.log`, '');
    await writeFile(join(broken, '.git'), 'gitdir: /missing\n');

    const result = clean({ remove: [broken] });

    expect(result.status, result.stdout).toBe(1);
    expect(existsSync(broken)).toBe(true);
    expect(existsSync(`${broken}.build.log`)).toBe(true);
  });

  it('keeps the .worktrees directory while it holds a nested worktree', async () => {
    const picked = addWorktree('app.worktrees/one');
    const nested = addWorktree('app.worktrees/feat/two');
    await writeFile(join(nested, 'wip'), 'wip');

    const result = clean({ remove: [picked] });

    expect(result.status, result.stdout).toBe(0);
    expect(existsSync(picked)).toBe(false);
    expect(await readFile(join(nested, 'wip'), 'utf8')).toBe('wip');
  });

  it('removes the .worktrees directory with its last worktree', async () => {
    const last = addWorktree('app.worktrees/last');
    await writeFile(join(root, 'app.worktrees/baseline.log'), '');

    const result = clean({ remove: [last] });

    expect(result.status, result.stdout).toBe(0);
    expect(existsSync(join(root, 'app.worktrees'))).toBe(false);
  });

  it('keeps the logs of a worktree whose name extends the removed one', async () => {
    const picked = addWorktree('app-1');
    const longer = addWorktree('app-1.2');
    await writeFile(`${longer}.build.log`, '');

    const result = clean({ remove: [picked] });

    expect(result.status, result.stdout).toBe(0);
    expect(existsSync(`${longer}.build.log`)).toBe(true);
  });

  it('removes a locked worktree whose directory is missing once confirmed', async () => {
    const unmounted = addWorktree('app-unmounted');
    git(['worktree', 'lock', unmounted]);
    await rename(unmounted, join(root, 'elsewhere'));

    const result = clean({ remove: [unmounted], answers: ['y'] });

    expect(result.status, result.stdout).toBe(0);
    expect(git(['worktree', 'list'])).not.toContain('app-unmounted');
  });

  it('removes a worktree with initialized submodules once confirmed', async () => {
    const library = join(root, 'library');
    await mkdir(library);
    git(['init', '-b', 'main'], library);
    git(['commit', '--allow-empty', '-m', 'initial'], library);
    git(['submodule', 'add', library, 'library']);
    git(['commit', '-m', 'add library']);
    const picked = addWorktree('app-submodule');
    git(['submodule', 'update', '--init'], picked);

    const result = clean({ remove: [picked], answers: ['y'] });

    expect(result.status, result.stdout).toBe(0);
    expect(existsSync(picked)).toBe(false);
  });

  it('removes the containers and volumes of a Compose project only the worktree uses', async () => {
    const picked = addWorktree('app-login');
    await useDocker({
      containers: [{ id: 'web', project: 'app-login', directory: join(picked, 'docker') }],
      volumes: [{ name: 'app-login_db', project: 'app-login' }],
    });

    const result = clean({ remove: [picked] });

    expect(result.status, result.stdout).toBe(0);
    expect(await dockerState()).toEqual({ containers: [], volumes: [] });
  });

  it('fails when Docker cannot remove the volumes of a removed worktree', async () => {
    const picked = addWorktree('app-login');
    await useDocker({
      containers: [{ id: 'web', project: 'app-login', directory: picked }],
      volumes: [{ name: 'app-login_db', project: 'app-login' }],
      volumesInUse: true,
    });

    const result = clean({ remove: [picked] });

    expect(result.status, result.stdout).toBe(1);
    expect(existsSync(picked)).toBe(false);
    expect(result.stdout).toContain('volume is in use');
  });

  it('works on a terminal without colors', () => {
    const picked = addWorktree('app-one');
    env.TERM = 'vt100';

    const result = clean({ remove: [picked] });

    expect(result.status, result.stdout).toBe(0);
    expect(existsSync(picked)).toBe(false);
  });

  it('names the terminal as the problem when it cannot show the list', () => {
    const picked = addWorktree('app-one');
    env.TERM = 'dumb';

    const result = clean({ remove: [picked] });

    expect(result.status, result.stdout).toBe(1);
    expect(result.stdout).toContain('needs an interactive terminal');
    expect(existsSync(picked)).toBe(true);
  });

  it('keeps the volumes of a Compose project the main checkout also runs', async () => {
    const picked = addWorktree('app-login');
    const main = { id: 'main-web', project: 'shared', directory: repo };
    const volumes = [{ name: 'shared_db', project: 'shared' }];
    await useDocker({
      containers: [main, { id: 'login-web', project: 'shared', directory: picked }],
      volumes,
    });

    const result = clean({ remove: [picked] });

    expect(result.status, result.stdout).toBe(0);
    expect(await dockerState()).toEqual({ containers: [main], volumes });
  });

  it.each([
    { project: 'shared', containers: 1, why: 'named in the compose file' },
    { project: 'app-login', containers: 0, why: 'matched by directory name alone' },
  ])('keeps the volumes of a Compose project $why when declined', async (example) => {
    const picked = addWorktree('app-login');
    const volumes = [{ name: 'db', project: example.project }];
    const container = { id: 'web', project: example.project, directory: picked };
    await useDocker({ containers: [container].slice(0, example.containers), volumes });

    const result = clean({ remove: [picked], answers: ['n'] });

    expect(result.status, result.stdout).toBe(0);
    expect(await dockerState()).toEqual({ containers: [], volumes });
  });
});
