/**
 * Runs Claude Code PreToolUse hook scripts in oh-my-pi, which loads only TypeScript hooks.
 * The scripts are listed in `claude-hooks.json` beside `hooks/`, in Claude's settings format.
 * A hook that crashes or prints something unreadable blocks the call: a guard that fails open
 * protects nothing.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

interface HookGroup {
  matcher?: string;
  hooks: { command: string; timeout?: number }[];
}

interface ToolCall {
  toolName: string;
  input: Record<string, unknown>;
}

interface HookApi {
  on(
    event: 'tool_call',
    handler: (event: ToolCall, ctx: { cwd: string }) => { block: true; reason: string } | undefined,
  ): void;
}

const CONFIG = fileURLToPath(new URL('../../claude-hooks.json', import.meta.url));

const CLAUDE_TOOLS: Readonly<Record<string, string>> = {
  bash: 'Bash',
  read: 'Read',
  edit: 'Edit',
  write: 'Write',
  grep: 'Grep',
};

function claudeInput(tool: string, input: Record<string, unknown>): Record<string, unknown> {
  if (tool === 'Bash') return { command: input.command };
  if (tool === 'Grep') return input;
  return { ...input, file_path: input.path };
}

function matches(matcher: string | undefined, tool: string): boolean {
  return !matcher || matcher === '*' || new RegExp(`^(?:${matcher})$`).test(tool);
}

/** The reason a hook gave for blocking, or undefined when it let the call through. */
export function blockReason(status: number | null, stdout: string, stderr: string): string | undefined {
  if (status === 2) return stderr.trim() || 'blocked by a hook';
  if (status !== 0) throw new Error(`hook failed (${status ?? 'killed'}): ${stderr.trim()}`);
  const output = stdout.trim() ? JSON.parse(stdout) : {};
  const specific = output.hookSpecificOutput;
  if (specific?.permissionDecision === 'deny') {
    return specific.permissionDecisionReason || 'blocked by a hook';
  }
  if (output.decision === 'block') return output.reason || 'blocked by a hook';
  return undefined;
}

/** cmd.exe does not expand the POSIX `$OMP_HOOK_DIR`, so Windows gets the directory itself. */
export function hookCommand(command: string, dir: string, platform = process.platform): string {
  return platform === 'win32' ? command.replaceAll('$OMP_HOOK_DIR', () => dir) : command;
}

export function preToolUse(
  groups: readonly HookGroup[],
  call: ToolCall,
  cwd: string,
): { block: true; reason: string } | undefined {
  const tool = CLAUDE_TOOLS[call.toolName];
  if (!tool) return undefined;
  const input = JSON.stringify({
    hook_event_name: 'PreToolUse',
    tool_name: tool,
    tool_input: claudeInput(tool, call.input),
    cwd,
  });
  const dir = dirname(CONFIG);
  for (const group of groups) {
    if (!matches(group.matcher, tool)) continue;
    for (const hook of group.hooks) {
      const result = spawnSync(hookCommand(hook.command, dir), {
        shell: true,
        env: { ...process.env, OMP_HOOK_DIR: dir },
        cwd,
        input,
        encoding: 'utf8',
        timeout: (hook.timeout ?? 60) * 1000,
      });
      const reason = blockReason(result.status, result.stdout, result.stderr);
      if (reason) return { block: true, reason };
    }
  }
  return undefined;
}

export default function claudeHooks(pi: HookApi): void {
  pi.on('tool_call', (event, ctx) => {
    const groups: HookGroup[] = JSON.parse(readFileSync(CONFIG, 'utf8')).hooks?.PreToolUse ?? [];
    return preToolUse(groups, event, ctx.cwd);
  });
}
