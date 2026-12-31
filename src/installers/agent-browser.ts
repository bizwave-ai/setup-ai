import { homedir } from 'node:os';
import { NonZeroExitError } from 'tinyexec';
import type { InstallerItem } from '../catalog/types.ts';
import { messageOf } from '../errors.ts';
import { capture, type ExecOptions, exec } from '../exec.ts';
import { homeOf, type Target } from '../target.ts';
import { ExternalInstaller } from './external.ts';
import type { Change, InstallContext } from './types.ts';

const DOCTOR = { cmd: 'agent-browser', args: ['doctor', '--offline', '--json'] };
const REPAIR = { cmd: 'agent-browser', args: ['install', '--with-deps'] };
const REPAIR_COMMAND = [REPAIR.cmd, ...REPAIR.args].join(' ');
const PROBE_TIMEOUT_MS = 8000;
const MISSING_LIBRARY = /error while loading shared libraries:|cannot open shared object file/i;

interface LaunchFailure {
  message: string;
  missingLibrary: boolean;
}

export class AgentBrowserInstaller extends ExternalInstaller {
  readonly platform: NodeJS.Platform;

  constructor(platform: NodeJS.Platform) {
    super();
    this.platform = platform;
  }

  override plan(item: InstallerItem): Change[] {
    const changes = super.plan(item);
    if (this.platform === 'linux') {
      changes.push(
        { type: 'run', ...DOCTOR },
        {
          type: 'run',
          ...REPAIR,
          when: 'only if Chromium cannot start because system libraries are missing; may require sudo',
        },
      );
    }
    return changes;
  }

  protected override commandOptions() {
    return { cwd: homedir(), nodePath: false };
  }

  override async install(item: InstallerItem, target: Target, ctx: InstallContext): Promise<void> {
    await super.install(item, target, ctx);
    if (this.platform !== 'linux') return;

    const { interactive, log, signal, withTerminal = (run) => run() } = ctx;
    const options = { ...this.commandOptions(), signal };
    // tinyexec merges these overrides into the inherited environment.
    const env = Object.fromEntries(
      Object.keys(process.env)
        .filter((key) => key.startsWith('AGENT_BROWSER_'))
        .map((key) => [key, undefined]),
    );
    const probe = () => checkLaunch({ ...options, env });
    const failure = await probe();
    if (!failure) return;
    if (!failure.missingLibrary) throw new Error(failure.message);

    signal?.throwIfAborted();
    let lastLine = '';
    const repair = () => {
      log(`Running ${REPAIR_COMMAND}; installing Linux system libraries may require sudo.`);
      return exec(REPAIR, {
        ...options,
        // Sudo can open /dev/tty even with stdin closed unless the child has no controlling terminal.
        detached: !interactive,
        stdinMode: interactive ? 'inherit' : 'ignore',
        onLine: (line) => {
          if (line.trim()) lastLine = line;
          log(line);
        },
      });
    };
    try {
      await (interactive ? withTerminal(repair) : repair());
    } catch (error) {
      signal?.throwIfAborted();
      const detail = lastLine || messageOf(error);
      throw new Error(
        `Could not install Chromium system libraries: ${detail}. Run \`${REPAIR_COMMAND}\` interactively as your normal user, then rerun setup-ai.`,
        { cause: error },
      );
    }
    const remaining = await probe();
    if (remaining) {
      throw new Error(`Chromium still cannot launch after ${REPAIR_COMMAND}: ${remaining.message}`);
    }
  }
}

/**
 * Verify the tool already works without installing anything. Use the same offline,
 * local Chromium probe as the runtime installer.
 */
export async function checkAgentBrowser(
  env: NodeJS.ProcessEnv,
  signal?: AbortSignal,
): Promise<boolean> {
  const relevantEnv = { ...env };
  for (const key of new Set([...Object.keys(env), ...Object.keys(process.env)])) {
    if (key.startsWith('AGENT_BROWSER_')) relevantEnv[key] = undefined;
  }
  const options = {
    cwd: homeOf(env),
    env: relevantEnv,
    nodePath: false,
    signal: signal
      ? AbortSignal.any([signal, AbortSignal.timeout(PROBE_TIMEOUT_MS)])
      : AbortSignal.timeout(PROBE_TIMEOUT_MS),
  };
  try {
    await capture({ cmd: 'agent-browser', args: ['--version'] }, options);
    return !(await checkLaunch(options));
  } catch {
    signal?.throwIfAborted();
    return false;
  }
}

async function checkLaunch(
  options: Pick<ExecOptions, 'cwd' | 'env' | 'signal' | 'nodePath'>,
): Promise<LaunchFailure | undefined> {
  options.signal?.throwIfAborted();
  let stdout: string;
  let stderr: string | undefined;
  try {
    stdout = await capture(DOCTOR, options);
  } catch (error) {
    options.signal?.throwIfAborted();
    if (!(error instanceof NonZeroExitError)) throw error;
    stderr = error.output?.stderr.trim();
    if (error.exitCode !== 1 || error.signalCode !== null || !error.output) {
      throw stderr ? new Error(`${error.message}: ${stderr}`, { cause: error }) : error;
    }
    // Doctor's aggregate status includes checks unrelated to launching Chrome.
    stdout = error.output.stdout;
  }
  options.signal?.throwIfAborted();

  let report: { checks?: unknown } | null;
  try {
    report = JSON.parse(stdout);
  } catch (cause) {
    throw new Error(
      `agent-browser doctor did not return valid JSON${stderr ? `: ${stderr}` : ''}`,
      { cause },
    );
  }
  if (!Array.isArray(report?.checks)) {
    throw new Error('agent-browser doctor did not return a checks array');
  }
  let launch: { id?: unknown; status?: unknown; message?: unknown; fix?: unknown } | undefined;
  for (const check of report.checks) {
    if (typeof check?.id !== 'string' || !check.id.startsWith('launch.')) continue;
    if (check.id === 'launch.elapsed' && (check.status === 'pass' || check.status === 'warn')) {
      return;
    }
    if (!launch || (launch.status !== 'fail' && check.status === 'fail')) launch = check;
  }
  const message =
    typeof launch?.message === 'string'
      ? launch.message
      : 'agent-browser doctor did not verify Chromium launch';
  return {
    message:
      typeof launch?.fix === 'string' && launch.fix
        ? `${message}. Doctor suggests: ${launch.fix}`
        : message,
    missingLibrary:
      launch?.id === 'launch.launch' && launch.status === 'fail' && MISSING_LIBRARY.test(message),
  };
}
