import { addAbortListener } from 'node:events';
import { x } from 'tinyexec';
import type { Command } from './catalog/types.ts';
import type { TargetEnv } from './target.ts';

export interface ExecOptions {
  cwd?: string;
  env?: TargetEnv;
  signal?: AbortSignal;
  /** Fed to the command, so secrets stay out of its arguments and the process list. */
  stdin?: string;
  onLine?: (line: string) => void;
  nodePath?: boolean;
  detached?: boolean;
  stdinMode?: 'inherit' | 'ignore';
}

const KILL_GRACE_MS = 500;

/** Runs a command, streams its stdout and stderr lines, and throws on a non-zero exit. */
export async function exec(command: Command, options: ExecOptions = {}): Promise<string[]> {
  return withProcess(command, options, async (proc) => {
    const lines: string[] = [];
    for await (const line of proc) {
      lines.push(line);
      options.onLine?.(line);
    }
    return lines;
  });
}

/** Runs a command quietly and returns its stdout. */
export async function capture(
  command: Command,
  options: Pick<ExecOptions, 'cwd' | 'env' | 'signal' | 'stdin' | 'nodePath'> = {},
): Promise<string> {
  return withProcess(command, options, async (proc) => {
    proc.process?.stdout?.setEncoding('utf8');
    proc.process?.stderr?.setEncoding('utf8');
    const { stdout } = await proc;
    return stdout;
  });
}

/** Package managers and CLIs may spawn children that outlive their parent on cancellation. */
async function withProcess<T>(
  command: Command,
  options: ExecOptions,
  consume: (proc: ReturnType<typeof spawnCommand>) => Promise<T>,
) {
  const { signal } = options;
  signal?.throwIfAborted();
  const group = signal && process.platform !== 'win32' && options.stdinMode !== 'inherit';
  const proc = spawnCommand(
    command,
    group ? { ...options, signal: undefined, detached: true } : options,
  );
  const pid = proc.pid;
  let escalation: NodeJS.Timeout | undefined;
  const listener =
    group && signal && pid !== undefined
      ? addAbortListener(signal, () => {
          const send = (name: NodeJS.Signals) => {
            try {
              process.kill(-pid, name);
            } catch (error) {
              if ((error as NodeJS.ErrnoException).code !== 'ESRCH')
                options.onLine?.(`Could not stop process group ${pid}: ${String(error)}`);
            }
          };
          send('SIGTERM');
          escalation = setTimeout(() => send('SIGKILL'), KILL_GRACE_MS);
        })
      : undefined;
  try {
    return await consume(proc);
  } finally {
    clearTimeout(escalation);
    listener?.[Symbol.dispose]();
    signal?.throwIfAborted();
  }
}

function spawnCommand({ cmd, args }: Command, options: ExecOptions) {
  return x(cmd, args, {
    throwOnError: true,
    // tinyexec otherwise prepends the real Node binary directory ahead of the fixture PATH.
    nodePath: process.env.SETUP_AI_FIXTURES === '1' ? false : options.nodePath,
    nodeOptions: {
      cwd: options.cwd,
      env: options.env,
      detached: options.detached,
      stdio: options.stdinMode ? [options.stdinMode, 'pipe', 'pipe'] : undefined,
    },
    ...(options.signal ? { signal: options.signal } : {}),
    ...(options.stdin === undefined ? {} : { stdin: options.stdin }),
  });
}
