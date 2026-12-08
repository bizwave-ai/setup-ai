import { readFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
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

/** Where answers are kept, so later runs and other machines reuse them without asking. */
export function answersDir(
  configPath: string | undefined,
  env: NodeJS.ProcessEnv = process.env,
): string {
  if (configPath) return dirname(configPath);
  return join(env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'setup-ai');
}

/** `prompt` is the system prompt's path inside `payload/`. */
export function claudeInterviewer(
  env?: NodeJS.ProcessEnv,
  prompt = 'setup-ai/interview.md',
): Interviewer {
  const systemPrompt = readFile(new URL(prompt, PAYLOAD_DIR), 'utf8');
  // A session marks itself with CLAUDECODE, and `claude -p` refuses to start inside one.
  const childEnv = { ...env, CLAUDECODE: undefined };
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
    // A neutral cwd keeps the project's CLAUDE.md out of the interview; answers go on stdin.
    let stdout: string;
    try {
      stdout = await capture(
        { cmd: 'claude', args },
        { cwd: tmpdir(), env: childEnv, stdin: message },
      );
    } catch (error) {
      // tinyexec's own message quotes the whole command, the system prompt and schema included.
      if (error instanceof NonZeroExitError) throw interviewFailure(error);
      throw error;
    }
    const out = JSON.parse(stdout) as {
      session_id: string;
      is_error?: boolean;
      result?: string;
      structured_output?: Turn;
    };
    if (out.is_error || !out.structured_output) {
      throw new Error(`claude did not answer: ${out.result ?? 'no structured output'}`);
    }
    return { sessionId: out.session_id, turn: out.structured_output };
  };
}

/** How much of Claude's reason reaches the user. */
const DETAIL_LIMIT = 600;

/** Says why `claude` failed, in Claude's words where it gave any, and keeps tinyexec's error as cause. */
function interviewFailure(error: NonZeroExitError): Error {
  const reason =
    error.signalCode === null
      ? `claude interview exited with status ${error.exitCode}`
      : `claude interview was killed by ${error.signalCode}`;
  const detail = interviewFailureDetail(error);
  return new Error(detail ? `${reason}: ${detail}` : reason, { cause: error });
}

/** stderr first, else the `result` of an error envelope on stdout; plain text, capped. */
function interviewFailureDetail(error: NonZeroExitError): string {
  const stderr = stripVTControlCharacters(error.output?.stderr ?? '').trim();
  const detail = stderr || errorResult(error.output?.stdout);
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
