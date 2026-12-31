import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { NonZeroExitError } from 'tinyexec';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { answersDir } from './answers.ts';
import { capture } from './exec.ts';
import {
  claudeInterviewer,
  claudeInterviewStatus,
  type Interviewer,
  type InterviewUi,
  interview,
  MAX_QUESTIONS,
  type Review,
  type Turn,
} from './interview.ts';

function scripted(turns: Turn[]) {
  const sent: [string, string | undefined][] = [];
  const claude: Interviewer = async (message, sessionId) => {
    sent.push([message, sessionId]);
    const turn = turns.shift();
    if (!turn) throw new Error('script ran out');
    return { sessionId: 's1', turn };
  };
  return { claude, sent };
}

function ui(answers: string[], reviews: Review[]): InterviewUi {
  return {
    ask: vi.fn(async () => answers.shift() ?? ''),
    review: vi.fn(async (): Promise<Review> => reviews.shift() ?? { action: 'accept' }),
    thinking: (work) => work,
  };
}

const ask = (question: string): Turn => ({ status: 'ask', question });
const done = (section: string): Turn => ({ status: 'done', section });

describe('interview', () => {
  it('relays answers in one session and returns the accepted section', async () => {
    const { claude, sent } = scripted([ask('Role?'), ask('Stack?'), done('## About me')]);

    const section = await interview(claude, ui(['backend dev', ''], []));

    expect(section).toBe('## About me');
    expect(sent).toEqual([
      ['Start the interview.', undefined],
      ['backend dev', 's1'],
      ['(The user skipped this question.)', 's1'],
    ]);
  });

  it('sends feedback and shows the revised section', async () => {
    const { claude, sent } = scripted([done('v1'), done('v2')]);

    const section = await interview(
      claude,
      ui([], [{ action: 'revise', feedback: 'shorter' }, { action: 'accept' }]),
    );

    expect(section).toBe('v2');
    expect(sent.at(-1)).toEqual(['Revise the section: shorter', 's1']);
  });

  it('keeps asking when Claude says done without a section', async () => {
    const { claude, sent } = scripted([{ status: 'done' }, done('## About me')]);
    const answers = ui(['backend dev'], []);

    const section = await interview(claude, answers);

    expect(section).toBe('## About me');
    expect(answers.ask).toHaveBeenCalledWith('Anything else?', undefined);
    expect(sent.at(-1)).toEqual(['backend dev', 's1']);
  });

  it('returns nothing when the user skips the section', async () => {
    const { claude } = scripted([done('v1')]);

    expect(await interview(claude, ui([], [{ action: 'skip' }]))).toBeUndefined();
  });

  it('asks for the section once the questions run out, then gives up', async () => {
    const { claude, sent } = scripted(
      Array.from({ length: MAX_QUESTIONS + 2 }, () => ask('More?')),
    );

    await expect(interview(claude, ui([], []))).rejects.toThrow('did not finish');
    expect(sent.at(-1)?.[0]).toContain('No more questions');
  });
});

describe('answersDir', () => {
  it('sits beside the profile, or in the config home without one', () => {
    expect(answersDir('/dots/setup-ai.json')).toBe('/dots');
    expect(answersDir(undefined, { XDG_CONFIG_HOME: '/xdg' })).toBe('/xdg/setup-ai');
  });
});

const NESTED = 'Claude Code cannot be launched inside another Claude Code session';

/** Asks one question, then writes the section, but refuses a nested launch or a changed call. */
const TURNS = `
const args = process.argv.slice(2);
const value = (flag) => args[args.indexOf(flag) + 1];
const answer = (turn) => console.log(JSON.stringify({ session_id: 's1', structured_output: turn }));
const refuse = (problem) => {
  console.error(problem);
  process.exitCode = 2;
};
let stdin = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => (stdin += chunk));
process.stdin.on('end', () => {
  const tmp = require('node:fs').realpathSync(require('node:os').tmpdir());
  const schema = JSON.parse(value('--json-schema') ?? 'null');
  if (process.env.CLAUDECODE) {
    console.log(JSON.stringify({ is_error: true, result: '${NESTED}' }));
    process.exitCode = 1;
  } else if (process.cwd() !== tmp) {
    refuse('cwd ' + process.cwd());
  } else if (!value('--system-prompt') || !schema.properties?.status) {
    refuse('argv');
  } else if (args.includes('--resume')) {
    if (value('--resume') === 's1' && stdin === 'Backend developer') {
      answer({ status: 'done', section: '## About me' });
    } else {
      refuse('resume ' + value('--resume') + ' / ' + stdin);
    }
  } else if (stdin === 'Start the interview.') {
    answer({ status: 'ask', question: 'Role?' });
  } else {
    refuse('stdin ' + stdin);
  }
});
`;

/** Reads its prompt, writes the given output and exits with `code`. */
const failsWith = (stdout: string, stderr = '', code = 1) => `
process.stdin.resume();
process.stdin.on('end', () => {
  process.stdout.write(${JSON.stringify(stdout)});
  process.stderr.write(${JSON.stringify(stderr)});
  process.exitCode = ${code};
});
`;

const KILLED = `
process.stdin.resume();
process.stdin.on('end', () => process.kill(process.pid, 'SIGKILL'));
`;

const fixtureDirs: string[] = [];
afterAll(async () => {
  await Promise.all(fixtureDirs.map((dir) => rm(dir, { recursive: true, force: true })));
});

/** Puts a `claude` that runs `source` first on the PATH it returns. */
async function claudeOnPath(source: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'setup-ai-interview-'));
  fixtureDirs.push(dir);
  const script = join(dir, 'claude');
  await writeFile(script, `#!/usr/bin/env node\n${source}\n`);
  await chmod(script, 0o755);
  return `${dir}${delimiter}${process.env.PATH}`;
}

describe.skipIf(process.platform === 'win32')('claudeInterviewer', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('strips CLAUDECODE, inherited or passed, without touching the caller’s environment', async () => {
    const PATH = await claudeOnPath(TURNS);
    const asked = { sessionId: 's1', turn: { status: 'ask', question: 'Role?' } };
    // The stand-in refuses the marker, so the turns below show that it did not arrive.
    await expect(
      capture({ cmd: 'claude', args: [] }, { env: { PATH, CLAUDECODE: '1' }, stdin: '' }),
    ).rejects.toBeInstanceOf(NonZeroExitError);

    vi.stubEnv('CLAUDECODE', '1');
    const claude = claudeInterviewer({ PATH });
    expect(await claude('Start the interview.')).toEqual(asked);
    expect(await claude('Backend developer', 's1')).toEqual({
      sessionId: 's1',
      turn: { status: 'done', section: '## About me' },
    });
    expect(process.env.CLAUDECODE).toBe('1');

    const given = Object.freeze({ PATH, CLAUDECODE: '1' });
    expect(await claudeInterviewer(given)('Start the interview.')).toEqual(asked);
    expect(given.CLAUDECODE).toBe('1');
  });

  it.each([
    {
      reason: 'a hint on stderr, without its colors',
      stdout: '',
      stderr: '\x1b[31mNot logged in: run claude auth login\x1b[0m\n',
      message: 'claude interview exited with status 1: Not logged in: run claude auth login',
    },
    {
      reason: 'the result of an error envelope',
      stdout: '{"is_error":true,"result":"Invalid API key"}',
      stderr: '',
      message: 'claude interview exited with status 1: Invalid API key',
    },
    {
      reason: 'nothing from malformed stdout',
      stdout: 'SENTINEL {"broken"',
      stderr: '',
      message: 'claude interview exited with status 1',
    },
    {
      reason: 'nothing from a non-error envelope',
      stdout: '{"is_error":false,"result":"SENTINEL"}',
      stderr: '',
      message: 'claude interview exited with status 1',
    },
    {
      reason: 'the first 600 characters of a long hint',
      stdout: '',
      stderr: 'x'.repeat(700),
      message: `claude interview exited with status 1: ${'x'.repeat(600)}…`,
    },
  ])('fails with $reason', async ({ stdout, stderr, message }) => {
    const claude = claudeInterviewer({ PATH: await claudeOnPath(failsWith(stdout, stderr)) });

    // The command carries the whole system prompt and schema, so only Claude's own reason shows.
    await expect(claude('Start the interview.')).rejects.toMatchObject({
      message,
      cause: expect.any(NonZeroExitError),
    });
  });

  it('names the signal when claude was killed', async () => {
    const claude = claudeInterviewer({ PATH: await claudeOnPath(KILLED) });

    await expect(claude('Start the interview.')).rejects.toMatchObject({
      message: 'claude interview was killed by SIGKILL',
    });
  });

  it('leaves a missing claude to the caller', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'setup-ai-interview-'));
    fixtureDirs.push(dir);

    await expect(claudeInterviewer({ PATH: dir })('Start the interview.')).rejects.toMatchObject({
      code: 'ENOENT',
    });
  });

  it('cancels a turn that exceeds its time limit', async () => {
    const PATH = await claudeOnPath('setInterval(() => {}, 1_000)');
    const claude = claudeInterviewer({ PATH }, undefined, { timeout: 100 });
    await expect(claude('Start')).rejects.toMatchObject({ name: 'TimeoutError' });
  });

  it('redacts known credential values in subprocess errors', async () => {
    const token = 'sk-ant-dummy-example-01234';
    const PATH = await claudeOnPath(failsWith('', `Rejected ${token}`));
    const claude = claudeInterviewer({ PATH, CLAUDE_CODE_OAUTH_TOKEN: token });
    await expect(claude('Start')).rejects.toMatchObject({
      message: 'claude interview exited with status 1: Rejected [redacted]',
    });
  });

  it.each([
    { name: 'a token of any shape set in the environment', token: 'plain-0123', known: true },
    {
      name: 'an Anthropic token missing from the environment',
      token: 'sk-ant-dummy',
      known: false,
    },
  ])('redacts $name', async ({ token, known }) => {
    const PATH = await claudeOnPath(failsWith('', `Rejected ${token}`));
    const claude = claudeInterviewer({ PATH, ...(known ? { SERVICE_TOKEN: token } : {}) });

    await expect(claude('Start')).rejects.toMatchObject({
      message: 'claude interview exited with status 1: Rejected [redacted]',
    });
  });
});

describe.skipIf(process.platform === 'win32')('Claude interview authentication status', () => {
  it('checks status inside the chosen config environment without sending a model prompt', async () => {
    const PATH = await claudeOnPath(`
      if (process.argv.slice(2).join(' ') !== 'auth status --json') process.exit(2);
      if (process.env.CLAUDECODE) process.exit(2);
      console.log(JSON.stringify({ loggedIn: process.env.CLAUDE_CONFIG_DIR === '/selected-instance' }));
    `);
    await expect(
      claudeInterviewStatus({ PATH, CLAUDECODE: '1', CLAUDE_CONFIG_DIR: '/selected-instance' }),
    ).resolves.toBe('ready');
  });

  it('recognizes a logged-out status returned with exit code 1', async () => {
    const PATH = await claudeOnPath('console.log(\'{"loggedIn":false}\'); process.exitCode = 1;');
    await expect(claudeInterviewStatus({ PATH })).resolves.toBe('login-required');
    await expect(
      claudeInterviewStatus({ PATH, CLAUDE_CODE_OAUTH_TOKEN: 'synthetic' }),
    ).resolves.toBe('unknown');
  });

  it('reports an absent command and an unknown legacy status separately', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'setup-ai-interview-'));
    fixtureDirs.push(dir);
    await expect(claudeInterviewStatus({ PATH: dir })).resolves.toBe('missing-cli');
    const PATH = await claudeOnPath('console.error("Unknown subcommand"); process.exitCode = 2;');
    await expect(claudeInterviewStatus({ PATH })).resolves.toBe('unknown');
  });
});
