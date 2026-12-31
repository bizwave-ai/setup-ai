import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { stripVTControlCharacters } from 'node:util';
import { NonZeroExitError } from 'tinyexec';
import { capture } from './exec.ts';
import { PAYLOAD_DIR } from './target.ts';

export interface Turn {
  status: 'ask' | 'done';
  question?: string;
  hint?: string;
  section?: string;
}

const TURN_SCHEMA = {
  type: 'object',
  properties: {
    status: { type: 'string', enum: ['ask', 'done'] },
    question: { type: 'string' },
    hint: { type: 'string' },
    section: { type: 'string' },
  },
  required: ['status'],
} as const;

/** Sends one message to the interviewer, continuing `sessionId` when given. */
export type Interviewer = (
  message: string,
  sessionId?: string,
) => Promise<{ sessionId: string; turn: Turn }>;

export type Review =
  | { action: 'accept' }
  | { action: 'revise'; feedback: string }
  | { action: 'skip' };

export interface InterviewUi {
  ask(question: string, hint?: string): Promise<string>;
  review(section: string): Promise<Review>;
  /** Wraps each wait for Claude, e.g. in a spinner. */
  thinking<T>(work: Promise<T>): Promise<T>;
}

/** Five topics plus a follow-up each. */
export const MAX_QUESTIONS = 10;

const AUTH_TIMEOUT = 5_000;
const TURN_TIMEOUT = 120_000;

export type ClaudeInterviewStatus = 'ready' | 'missing-cli' | 'login-required' | 'unknown';

function claudeEnv(env: NodeJS.ProcessEnv | undefined): NodeJS.ProcessEnv {
  // A session marks itself with CLAUDECODE, and `claude -p` refuses to start inside one.
  return { ...(env ?? process.env), CLAUDECODE: undefined };
}

function withTimeout(timeout: number, signal?: AbortSignal) {
  const timer = AbortSignal.timeout(timeout);
  return signal ? AbortSignal.any([signal, timer]) : timer;
}

/** Reads local authentication status without sending a prompt or printing account details. */
export async function claudeInterviewStatus(
  env?: NodeJS.ProcessEnv,
  signal?: AbortSignal,
): Promise<ClaudeInterviewStatus> {
  signal?.throwIfAborted();
  const childEnv = claudeEnv(env);
  let output: string;
  try {
    output = await capture(
      { cmd: 'claude', args: ['auth', 'status', '--json'] },
      { cwd: tmpdir(), env: childEnv, signal: withTimeout(AUTH_TIMEOUT, signal) },
    );
  } catch (error) {
    signal?.throwIfAborted();
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 'missing-cli';
    if (!(error instanceof NonZeroExitError)) return 'unknown';
    output = error.output?.stdout ?? '';
  }
  signal?.throwIfAborted();
  try {
    const { loggedIn } = JSON.parse(output) as { loggedIn?: unknown };
    if (loggedIn === true) return 'ready';
    // Older versions may miss credentials supplied directly through the environment.
    const credentialInEnv =
      childEnv.CLAUDE_CODE_OAUTH_TOKEN ||
      childEnv.ANTHROPIC_API_KEY ||
      childEnv.ANTHROPIC_AUTH_TOKEN ||
      childEnv.CLAUDE_CODE_USE_BEDROCK ||
      childEnv.CLAUDE_CODE_USE_VERTEX ||
      childEnv.CLAUDE_CODE_USE_FOUNDRY;
    if (loggedIn === false && !credentialInEnv) return 'login-required';
  } catch {
    // Older versions may lack the status command or its JSON output.
  }
  return 'unknown';
}

/** `prompt` is the system prompt's path inside `payload/`. */
export function claudeInterviewer(
  env?: NodeJS.ProcessEnv,
  prompt = 'setup-ai/interview.md',
  options: { signal?: AbortSignal; timeout?: number } = {},
): Interviewer {
  const systemPrompt = readFile(new URL(prompt, PAYLOAD_DIR), 'utf8');
  const childEnv = claudeEnv(env);
  return async (message, sessionId) => {
    const args = [
      '-p',
      '--system-prompt',
      await systemPrompt,
      '--tools',
      '',
      '--strict-mcp-config',
      '--output-format',
      'json',
      '--json-schema',
      JSON.stringify(TURN_SCHEMA),
      ...(sessionId ? ['--resume', sessionId] : []),
    ];
    let stdout: string;
    const signal = withTimeout(options.timeout ?? TURN_TIMEOUT, options.signal);
    signal.throwIfAborted();
    try {
      // A neutral cwd keeps the project's CLAUDE.md out of the interview; answers go on stdin.
      stdout = await capture(
        { cmd: 'claude', args },
        { cwd: tmpdir(), env: childEnv, stdin: message, signal },
      );
    } catch (error) {
      options.signal?.throwIfAborted();
      signal.throwIfAborted();
      // tinyexec's own message quotes the whole command, the system prompt and schema included.
      if (error instanceof NonZeroExitError) throw interviewFailure(error, childEnv);
      throw error;
    }
    signal.throwIfAborted();
    let out: {
      session_id: string;
      is_error?: boolean;
      result?: string;
      structured_output?: Turn;
    };
    try {
      out = JSON.parse(stdout);
    } catch {
      throw new Error('claude returned invalid JSON');
    }
    if (
      !out ||
      out.is_error ||
      typeof out.session_id !== 'string' ||
      (out.structured_output?.status !== 'ask' && out.structured_output?.status !== 'done')
    ) {
      throw new Error(
        `claude did not answer: ${cleanDetail(out?.result, childEnv) || 'no structured output'}`,
      );
    }
    return { sessionId: out.session_id, turn: out.structured_output };
  };
}

/** How much of Claude's reason reaches the user. */
const DETAIL_LIMIT = 600;

/** Says why `claude` failed, in Claude's words where it gave any, and keeps tinyexec's error as cause. */
function interviewFailure(error: NonZeroExitError, env: NodeJS.ProcessEnv): Error {
  const reason =
    error.signalCode === null
      ? `claude interview exited with status ${error.exitCode}`
      : `claude interview was killed by ${error.signalCode}`;
  const detail = cleanDetail(
    error.output?.stderr?.trim() || errorResult(error.output?.stdout),
    env,
  );
  return new Error(detail ? `${reason}: ${detail}` : reason, { cause: error });
}

/** Remove credentials before a CLI error reaches the TUI or a terminal log. */
function cleanDetail(raw: unknown, env: NodeJS.ProcessEnv): string {
  if (typeof raw !== 'string') return '';
  let detail = stripVTControlCharacters(raw).trim();
  for (const [name, value] of Object.entries(env)) {
    if (value && /(?:TOKEN|KEY|SECRET|PASSWORD)/i.test(name)) {
      detail = detail.replaceAll(value, '[redacted]');
    }
  }
  detail = detail.replace(/sk-ant-[\w-]+/g, '[redacted]');
  return detail.length > DETAIL_LIMIT ? `${detail.slice(0, DETAIL_LIMIT)}…` : detail;
}

/** The message of a `--output-format json` failure; any other stdout is no reason to show. */
function errorResult(stdout: string | undefined): string {
  try {
    const out = JSON.parse(stdout ?? '') as { is_error?: unknown; result?: unknown } | null;
    return out?.is_error === true && typeof out.result === 'string'
      ? stripVTControlCharacters(out.result).trim()
      : '';
  } catch {
    return '';
  }
}

/** Runs the interview and returns the accepted section, or undefined when the user skips it. */
export async function interview(claude: Interviewer, ui: InterviewUi): Promise<string | undefined> {
  let { sessionId, turn } = await ui.thinking(claude('Start the interview.'));
  let asked = 0;
  for (;;) {
    let message: string;
    if (turn.status === 'done' && turn.section) {
      const verdict = await ui.review(turn.section);
      if (verdict.action === 'accept') return turn.section;
      if (verdict.action === 'skip') return undefined;
      message = `Revise the section: ${verdict.feedback}`;
    } else if (asked >= MAX_QUESTIONS) {
      if (asked > MAX_QUESTIONS) throw new Error('the interview did not finish the section');
      asked++;
      message = 'No more questions: write the section now from the answers so far.';
    } else {
      asked++;
      const answer = (await ui.ask(turn.question ?? 'Anything else?', turn.hint)).trim();
      message = answer || '(The user skipped this question.)';
    }
    ({ sessionId, turn } = await ui.thinking(claude(message, sessionId)));
  }
}
