import { readFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { exec } from './exec.ts';
import { PAYLOAD_DIR } from './target.ts';

export interface Turn {
  status: 'ask' | 'done';
  question?: string;
  hint?: string;
  section?: string;
}

export const TURN_SCHEMA = {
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

/** Where the section is kept, so later runs and other machines reuse it without an interview. */
export function personalSectionPath(
  configPath: string | undefined,
  env: NodeJS.ProcessEnv = process.env,
): string {
  if (configPath) return join(dirname(configPath), 'personal.md');
  return join(env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'setup-ai', 'personal.md');
}

export function claudeInterviewer(env?: NodeJS.ProcessEnv): Interviewer {
  const systemPrompt = readFile(new URL('setup-ai/interview.md', PAYLOAD_DIR), 'utf8');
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
    const lines = await exec({ cmd: 'claude', args }, { cwd: tmpdir(), env, stdin: message });
    const out = JSON.parse(lines.join('\n')) as {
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
