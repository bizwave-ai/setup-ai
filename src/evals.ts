import { readFile } from 'node:fs/promises';
import type { Agent } from './catalog/types.ts';
import { AGENT_LABELS } from './selection.ts';
import { PAYLOAD_DIR } from './target.ts';

/** A null row explicitly skips the rule. Empty rules use the built-in default. */
export type EvalDrafts = Partial<Record<Agent, string | null>>;

export interface EvalRow {
  account: string;
  fiveHour: string;
  weekly: string;
  notes: string;
  skip?: boolean;
}

export function newEvalRow(notes = ''): EvalRow {
  return { account: '', fiveHour: '', weekly: '', notes };
}

export const EVAL_FIELDS = ['account', 'fiveHour', 'weekly', 'notes'] as const;
export type EvalField = (typeof EVAL_FIELDS)[number];

export function validEvalLimit(input: string): boolean {
  const value = input.trim();
  return value === '' || (/^\d+(?:[.,]\d+)?%?$/.test(value) && Number(bareLimit(value)) <= 100);
}

const bareLimit = (input: string) => input.trim().replace(/%$/, '').replace(',', '.');

export function renderEvalRow(row: EvalRow): string | null {
  if (row.skip) return null;
  const { account, fiveHour, weekly, notes } = row;
  const limits = [
    fiveHour && `- Stop at ${bareLimit(fiveHour)}% of the five-hour usage limit.`,
    weekly && `- Stop at ${bareLimit(weekly)}% of the weekly usage limit.`,
  ].filter(Boolean);
  return [
    account ? `- Run evals with the approved account ${account}.` : '',
    ...limits,
    notes.trim(),
  ]
    .filter(Boolean)
    .join('\n');
}

export function evalHeading(body: string): string {
  return `## Running evals\n\n${body.trim()}`;
}

export function evalBody(text: string): string {
  return text.replace(/^## Running evals\s*/, '').trim();
}

export function evalSection(agents: readonly Agent[]): Promise<string>;
export function evalSection(
  agents: readonly Agent[],
  answers: EvalDrafts,
): Promise<string | undefined>;
export async function evalSection(agents: readonly Agent[], answers: EvalDrafts = {}) {
  const rules = await Promise.all(
    agents
      .filter((agent) => answers[agent] !== null)
      .map(async (agent) => {
        const body = answers[agent] || (await defaultEvalRules(agent));
        return `### ${AGENT_LABELS[agent]} only\n\n${body}`;
      }),
  );
  return rules.length || !agents.length ? evalHeading(rules.join('\n\n')) : undefined;
}

export async function defaultEvalRules(agent: Agent): Promise<string> {
  const name = agent === 'claude' ? 'evals' : `evals-${agent}`;
  return evalBody(await readFile(new URL(`claude-md/${name}.md`, PAYLOAD_DIR), 'utf8'));
}

/** Read only our managed section, preserving free-form Markdown within each harness heading. */
export function projectEvalAnswers(document: string): EvalDrafts {
  const section = /<!-- setup-ai:evals -->([\s\S]*?)<!-- \/setup-ai:evals -->/.exec(document)?.[1];
  if (!section) return {};
  const answers: EvalDrafts = {};
  let current: Agent | undefined;
  const lines = section.split(/\r?\n/);
  const agents = Object.keys(AGENT_LABELS) as Agent[];
  for (const line of lines) {
    const agent = agents.find((a) => line === `### ${AGENT_LABELS[a]} only`);
    if (agent) {
      current = agent;
      continue;
    }
    if (current) answers[current] = `${answers[current] ?? ''}${line}\n`;
  }
  for (const agent of agents) if (answers[agent]) answers[agent] = answers[agent]?.trim();
  return answers;
}
