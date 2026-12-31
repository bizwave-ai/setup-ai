import { type AppOptions, text as draw, type Frame, type Key, truncate } from 'tui';
import { answered } from '../answers.ts';
import type { Agent, Scope } from '../catalog/types.ts';
import {
  EVAL_FIELDS,
  type EvalDrafts,
  type EvalField,
  type EvalRow,
  evalBody,
  evalSection,
  newEvalRow,
  renderEvalRow,
  validEvalLimit,
} from '../evals.ts';
import { AGENT_LABELS } from '../selection.ts';
import { fits } from './layout.ts';
import { scopeName, t } from './locale.ts';
import * as p from './prompts.ts';
import { header, show } from './screen.ts';
import { stageTitle } from './session.ts';

export type EvalInterviewChoice =
  | { action: 'accept'; body: string }
  | { action: 'default' }
  | { action: 'skip' }
  | { action: 'edit'; draft: string };

type Button = 'copy' | 'undo' | 'claude' | 'continue';
type Cell = { row: number; column: number; lastAgentRow: number };
type GridAction = { agent: Agent; field: EvalField } | Button;

type Rows = Record<Agent, EvalRow>;

const GRID_TOP = 6;
const BUTTONS_TOP = 10;
const LEAVE_CELL_KEYS = ['enter', 'tab', 'up', 'down', 'left', 'right', 'home', 'end'];

function fieldLabel(field: EvalField) {
  switch (field) {
    case 'account':
      return t('Konto', 'Account');
    case 'fiveHour':
      return '5 h %';
    case 'weekly':
      return t('Tydz%', 'Wk %');
    case 'notes':
      return t('Uwagi', 'Notes');
  }
}

function buttonLabel(button: Button) {
  switch (button) {
    case 'copy':
      return t('Kopiuj wiersz', 'Copy row');
    case 'undo':
      return t('Cofnij kopię', 'Undo copy');
    case 'claude':
      return t('Wywiad Claude', 'Claude interview');
    case 'continue':
      return t('Przegląd', 'Review');
  }
}

const limitHint = () =>
  t('Procent od 0 do 100, np. 70 lub 0,7', 'Percentage from 0 to 100, e.g. 70 or 0.7');

function evalGridLayout(w: number) {
  const available = Math.max(1, w - 4);
  const left = Math.min(20, Math.floor(available / 3));
  const limit = Math.floor((available - left) / 4);
  const outer = Math.floor((available - left - 2 * limit) / 2);
  const columns = [outer, limit, limit, available - left - outer - 2 * limit];
  return { available, left, columns, limit, outer };
}

export function evalGrid(
  agents: readonly Agent[],
  rows: Rows,
  scope: Scope,
  at: Cell,
  buttons: readonly Button[],
  notice: string,
  finish: (action: GridAction | null) => void,
  onEdit?: () => void,
): AppOptions {
  let draft: string | undefined;

  function activate() {
    const agent = agents[at.row];
    const field = EVAL_FIELDS[at.column] ?? EVAL_FIELDS[0];
    finish(agent ? { agent, field } : (buttons[at.row - agents.length] ?? 'continue'));
  }

  /** Types into the selected limit. Undefined means the key is not an edit and moves the cursor. */
  function editLimit(key: Key): boolean | undefined {
    const { name, mouse } = key;
    const agent = agents[at.row];
    const field = EVAL_FIELDS[at.column];
    if (!agent || !(field === 'fiveHour' || field === 'weekly')) return undefined;
    if (name === 'char' && !key.ctrl && !key.alt && /^[0-9.,%]+$/.test(key.text)) {
      draft = (draft ?? '') + key.text;
      return true;
    }
    if (name === 'backspace' || name === 'delete') {
      draft = name === 'delete' ? '' : (draft ?? rows[agent][field]).slice(0, -1);
      return true;
    }
    if (draft === undefined) return undefined;
    if (name === 'escape') {
      draft = undefined;
      return true;
    }
    const leavesCell =
      name === 'mouse' ? mouse?.action === 'press' : LEAVE_CELL_KEYS.includes(name);
    if (!leavesCell) return false;
    if (!validEvalLimit(draft)) return true;
    rows[agent] = { ...rows[agent], [field]: draft, skip: false };
    draft = undefined;
    onEdit?.();
    return name === 'enter' ? true : undefined;
  }

  function clickCell(mouse: NonNullable<Key['mouse']>, columns: number) {
    const { available, left, limit, outer } = evalGridLayout(columns);
    const row = mouse.y - GRID_TOP;
    if (row >= 0 && row < agents.length) {
      const x = mouse.x - 2 - left;
      at.row = row;
      at.column = x < outer ? 0 : x < outer + limit ? 1 : x < outer + 2 * limit ? 2 : 3;
      if (x >= 0 && (at.column === 0 || at.column === 3)) activate();
    } else if (mouse.y === BUTTONS_TOP || mouse.y === BUTTONS_TOP + 1) {
      const rightHalf = Number(mouse.x >= 2 + Math.floor(available / 2));
      const index = (mouse.y - BUTTONS_TOP) * 2 + rightHalf;
      if (buttons[index]) {
        at.row = agents.length + index;
        activate();
      }
    }
  }

  return {
    mouse: true,
    view(f) {
      if (!fits(f)) return;
      header(f, stageTitle(), `Evals · ${scopeName(scope)}`);
      drawRows(f, agents, rows, at, draft);
      drawButtons(f, buttons, at.row - agents.length);
      drawHelp(f, gridHelp(agents, buttons, at, draft, notice));
    },
    keys(key, f) {
      const { name, shift, mouse } = key;
      if (key.event === 'release') return false;
      const edited = editLimit(key);
      if (edited !== undefined) return edited;

      const count = agents.length + buttons.length;
      if (name === 'up' || name === 'down') {
        at.row = (at.row + (name === 'up' ? -1 : 1) + count) % count;
      } else if (name === 'home') at.row = 0;
      else if (name === 'end') at.row = count - 1;
      else if (name === 'tab' || name === 'left' || name === 'right') {
        const dir = name === 'left' || (name === 'tab' && shift) ? -1 : 1;
        if (at.row >= agents.length) {
          const i = at.row - agents.length;
          at.row = agents.length + ((i + dir + buttons.length) % buttons.length);
        } else {
          at.column = (at.column + dir + EVAL_FIELDS.length) % EVAL_FIELDS.length;
        }
      } else if (name === 'enter' && key.alone) activate();
      else if (name === 'escape' && key.alone) finish(null);
      else if (name === 'mouse' && mouse?.action === 'press' && mouse.button === 'left')
        clickCell(mouse, f.rect.columns);
      else return false;
      if (at.row < agents.length) at.lastAgentRow = at.row;
      return true;
    },
  };
}

function drawRows(
  f: Frame,
  agents: readonly Agent[],
  rows: Rows,
  at: Cell,
  draft: string | undefined,
) {
  const { left, columns } = evalGridLayout(f.rect.columns);
  let x = 2 + left;
  for (const [i, field] of EVAL_FIELDS.entries()) {
    const width = columns[i] ?? 1;
    const label =
      field === 'weekly' && width >= 11 ? t('Tydzień %', 'Weekly %') : fieldLabel(field);
    draw(f, x, GRID_TOP - 1, truncate(label, width - 1), f.theme.heading);
    x += width;
  }

  for (const [i, agent] of agents.entries()) {
    const row = rows[agent];
    const active = at.row === i;
    const label = `${active ? '›' : ' '} ${AGENT_LABELS[agent]}`;
    draw(f, 2, GRID_TOP + i, truncate(label, left - 1), active ? f.theme.primary : f.theme.muted);
    x = 2 + left;
    for (const [j, field] of EVAL_FIELDS.entries()) {
      const width = columns[j] ?? 1;
      const cell = row.skip ? '×' : row[field].split('\n')[0] || '—';
      const selected = active && at.column === j;
      draw(
        f,
        x,
        GRID_TOP + i,
        truncate(selected ? (draft ?? cell).padEnd(width - 1) : cell, width - 1),
        selected ? { inverse: true, bold: true } : undefined,
      );
      x += width;
    }
  }
}

function drawButtons(f: Frame, buttons: readonly Button[], focused: number) {
  const slot = Math.floor(evalGridLayout(f.rect.columns).available / 2);
  for (const [i, button] of buttons.entries())
    draw(
      f,
      2 + (i % 2) * slot,
      BUTTONS_TOP + Math.floor(i / 2),
      truncate(`[ ${buttonLabel(button)} ]`, slot - 1),
      i === focused ? { inverse: true, bold: true } : f.theme.primary,
    );
}

function drawHelp(f: Frame, help: string) {
  const { available } = evalGridLayout(f.rect.columns);
  draw(f, 2, BUTTONS_TOP - 1, truncate(help, available), f.theme.info);
  const keys = t('↑↓ wiersz  ←→/Tab pole  Enter wybierz', '↑↓ row  ←→/Tab field  Enter select');
  draw(f, 2, f.rect.rows - 2, truncate(keys, available), f.theme.muted);
}

function gridHelp(
  agents: readonly Agent[],
  buttons: readonly Button[],
  at: Cell,
  draft: string | undefined,
  notice: string,
): string {
  if (draft !== undefined && !validEvalLimit(draft)) return limitHint();
  if (notice) return notice;
  if (agents[at.row] && [1, 2].includes(at.column))
    return t('Wpisz 0–100 · Tab zatwierdza', 'Type 0–100 · Tab saves');
  const source = agents[at.lastAgentRow];
  if (buttons[at.row - agents.length] === 'copy' && source)
    return t(`Kopiuj z ${AGENT_LABELS[source]}`, `Copy from ${AGENT_LABELS[source]}`);
  return t('Pusty wiersz używa domyślnych zasad.', 'An empty row uses the default rules.');
}

type ClaudeInterview = (draft: string) => Promise<EvalInterviewChoice>;

export async function askEvals(
  agents: readonly Agent[],
  scope: Scope,
  {
    initial = {},
    interviewClaude,
  }: {
    initial?: EvalDrafts;
    interviewClaude?: ClaudeInterview;
  } = {},
): Promise<EvalDrafts> {
  const rows: Rows = {
    claude: newEvalRow(),
    codex: newEvalRow(),
    omp: newEvalRow(),
  };
  for (const agent of agents) {
    rows[agent] = { ...newEvalRow(initial[agent] ?? ''), skip: initial[agent] === null };
  }
  const at = { row: 0, column: 0, lastAgentRow: 0 };
  let beforeCopy: Rows | undefined;
  let notice = '';
  for (;;) {
    const buttons: Button[] = [
      ...(agents.length > 1 ? ['copy' as const] : []),
      ...(beforeCopy ? ['undo' as const] : []),
      ...(interviewClaude ? ['claude' as const] : []),
      'continue',
    ];
    at.row = Math.min(at.row, agents.length + buttons.length - 1);
    const action = answered(
      await show<GridAction | null>((finish) =>
        evalGrid(agents, rows, scope, at, buttons, notice, finish, () => {
          beforeCopy = undefined;
        }),
      ),
    );
    notice = '';
    if (action === 'continue') {
      const answers = await reviewAnswers(agents, rows);
      if (answers) return answers;
    } else if (action === 'copy') {
      const activeAgent = agents[at.lastAgentRow];
      if (!activeAgent) continue;
      beforeCopy = { ...rows };
      for (const agent of agents) rows[agent] = { ...rows[activeAgent] };
      notice = t('Skopiowano aktywny wiersz.', 'Copied the active row.');
    } else if (action === 'undo' && beforeCopy) {
      Object.assign(rows, beforeCopy);
      beforeCopy = undefined;
      notice = t('Cofnięto kopiowanie.', 'Copy undone.');
    } else if (action === 'claude' && interviewClaude) {
      await applyInterview(rows, interviewClaude);
      beforeCopy = undefined;
    } else if (typeof action === 'object') {
      if (await editField(rows, action.agent, action.field)) beforeCopy = undefined;
    }
  }
}

async function reviewAnswers(
  agents: readonly Agent[],
  rows: Rows,
): Promise<EvalDrafts | undefined> {
  const answers: EvalDrafts = Object.fromEntries(
    agents.map((agent) => [agent, renderEvalRow(rows[agent])]),
  );
  const preview = await evalSection(agents, answers);
  p.note(
    preview ?? t('Zasady Evals zostały pominięte.', 'Evals rules were skipped.'),
    t('Podgląd instrukcji Evals', 'Evals instructions preview'),
  );
  const accepted = answered(
    await p.confirm({ message: () => t('Użyć tych zasad Evals?', 'Use these Evals rules?') }),
  );
  return accepted ? answers : undefined;
}

async function applyInterview(rows: Rows, interviewClaude: ClaudeInterview) {
  const result = await interviewClaude(renderEvalRow(rows.claude) ?? rows.claude.notes);
  switch (result.action) {
    case 'accept':
      rows.claude = newEvalRow(evalBody(result.body));
      break;
    case 'default':
      rows.claude = newEvalRow();
      break;
    case 'skip':
      rows.claude = { ...rows.claude, skip: true };
      break;
    case 'edit': {
      const value = await p.text({
        message: () => t('Instrukcje Evals dla Claude', 'Claude Evals instructions'),
        multiline: true,
        initialValue: evalBody(result.draft),
      });
      if (value !== null) rows.claude = newEvalRow(evalBody(value));
    }
  }
}

/** Returns whether the user confirmed a value. */
async function editField(rows: Rows, agent: Agent, field: EvalField): Promise<boolean> {
  const percent = field === 'fiveHour' || field === 'weekly';
  const value = await p.text({
    message: () => `${AGENT_LABELS[agent]} · ${fieldLabel(field)}`,
    placeholder: percent ? '70' : undefined,
    initialValue: rows[agent][field],
    multiline: field === 'notes',
    validate: percent ? (input) => (validEvalLimit(input) ? undefined : limitHint()) : undefined,
  });
  if (value === null) return false;
  rows[agent] = { ...rows[agent], [field]: value.trim(), skip: false };
  return true;
}
