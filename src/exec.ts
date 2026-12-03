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

/** Runs a command, streams its stdout and stderr lines, and throws on a non-zero exit. */
export async function exec(command: Command, options: ExecOptions = {}): Promise<string[]> {
  const { signal } = options;
  signal?.throwIfAborted();
  const abortGroup = options.detached && process.platform !== 'win32' && signal;
  const proc = spawnCommand(command, abortGroup ? { ...options, signal: undefined } : options);
  const pid = proc.pid;
  // A detached repair's package manager can keep running after its parent exits.
  const listener =
    abortGroup && pid !== undefined
      ? addAbortListener(abortGroup, () => {
          try {
            process.kill(-pid, 'SIGTERM');
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'ESRCH') {
              options.onLine?.(`Could not stop process group ${pid}: ${String(error)}`);
            }
          }
        })
      : undefined;
  try {
    const lines: string[] = [];
    for await (const line of proc) {
      lines.push(line);
      options.onLine?.(line);
    }
    return lines;
  } finally {
    listener?.[Symbol.dispose]();
    signal?.throwIfAborted();
  }
}

/** Runs a command quietly and returns its stdout. */
export async function capture(
  command: Command,
  options: Pick<ExecOptions, 'cwd' | 'env' | 'signal' | 'stdin' | 'nodePath'> = {},
): Promise<string> {
  const proc = spawnCommand(command, options);
  proc.process?.stdout?.setEncoding('utf8');
  proc.process?.stderr?.setEncoding('utf8');
  const { stdout } = await proc;
  return stdout;
}

function spawnCommand({ cmd, args }: Command, options: ExecOptions) {
  return x(cmd, args, {
    throwOnError: true,
    nodePath: options.nodePath,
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
