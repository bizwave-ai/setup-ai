import { x } from 'tinyexec';
import type { Command } from './catalog/types.ts';

export interface ExecOptions {
  cwd?: string;
  signal?: AbortSignal;
  onLine?: (line: string) => void;
}

/** Runs a command, streams its stdout and stderr lines, and throws on a non-zero exit. */
export async function exec({ cmd, args }: Command, options: ExecOptions = {}): Promise<string[]> {
  const proc = x(cmd, args, {
    throwOnError: true,
    nodeOptions: { cwd: options.cwd },
    ...(options.signal ? { signal: options.signal } : {}),
  });
  const lines: string[] = [];
  for await (const line of proc) {
    lines.push(line);
    options.onLine?.(line);
  }
  return lines;
}

/** Runs a command quietly and returns its stdout. */
export async function capture({ cmd, args }: Command, cwd?: string): Promise<string> {
  const { stdout } = await x(cmd, args, { throwOnError: true, nodeOptions: { cwd } });
  return stdout;
}
