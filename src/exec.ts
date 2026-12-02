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
}

/** Runs a command, streams its stdout and stderr lines, and throws on a non-zero exit. */
export async function exec({ cmd, args }: Command, options: ExecOptions = {}): Promise<string[]> {
  const proc = x(cmd, args, {
    throwOnError: true,
    nodeOptions: { cwd: options.cwd, env: options.env },
    ...(options.signal ? { signal: options.signal } : {}),
    ...(options.stdin === undefined ? {} : { stdin: options.stdin }),
  });
  const lines: string[] = [];
  for await (const line of proc) {
    lines.push(line);
    options.onLine?.(line);
  }
  return lines;
}

/** Runs a command quietly and returns its stdout. */
export async function capture(
  { cmd, args }: Command,
  options: Pick<ExecOptions, 'cwd' | 'env' | 'signal' | 'stdin'> = {},
): Promise<string> {
  const proc = x(cmd, args, {
    throwOnError: true,
    nodeOptions: { cwd: options.cwd, env: options.env },
    ...(options.signal ? { signal: options.signal } : {}),
    ...(options.stdin === undefined ? {} : { stdin: options.stdin }),
  });
  proc.process?.stdout?.setEncoding('utf8');
  proc.process?.stderr?.setEncoding('utf8');
  const { stdout } = await proc;
  return stdout;
}
