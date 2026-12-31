import { type AppOptions, text as draw, truncate } from 'tui';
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
import { t } from './locale.ts';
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
  return {
    mouse: true,
    view(f) {
      const w = f.rect.columns;
      const { available, left, columns } = evalGridLayout(w);
      let x = 2 + left;
      if (f.rect.rows < 15 || w < 40) {
        draw(
          f,
          2,
          5,
          truncate(t('Powiększ terminal do 40 × 15', 'Resize terminal to 40 × 15'), available),
          f.theme.warning,
        );
        return;
      }
      header(
        f,
        stageTitle(),
        `Evals · ${scope === 'project' ? t('Projekt', 'Project') : t('Globalnie', 'Global')}`,
      );
      for (const [i, field] of EVAL_FIELDS.entries()) {
        const width = columns[i] ?? 1;
        draw(
          f,
          x,
          5,
          truncate(
            field === 'weekly' && width >= 11 ? t('Tydzień %', 'Weekly %') : fieldLabel(field),
            width - 1,
          ),
          f.theme.heading,
        );
        x += width;
      }
      for (const [i, agent] of agents.entries()) {
        x = 2 + left;
        const row = rows[agent];
        const label = `${at.row === i ? '›' : ' '} ${AGENT_LABELS[agent]}`;
        draw(
          f,
          2,
          GRID_TOP + i,
          truncate(label, left - 1),
          at.row === i ? f.theme.primary : f.theme.muted,
        );
        for (const [j, field] of EVAL_FIELDS.entries()) {
          const width = columns[j] ?? 1;
          const cell = row.skip ? '×' : row[field].split('\n')[0] || '—';
          const selected = at.row === i && at.column === j;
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
      for (const [i, button] of buttons.entries()) {
        const slot = Math.floor(available / 2);
        draw(
          f,
          2 + (i % 2) * slot,
          BUTTONS_TOP + Math.floor(i / 2),
          truncate(`[ ${buttonLabel(button)} ]`, slot - 1),
          at.row === agents.length + i ? { inverse: true, bold: true } : f.theme.primary,
        );
      }
      const source = agents[at.lastAgentRow];
      const copyHelp =
        buttons.includes('copy') && at.row === agents.length + buttons.indexOf('copy') && source
          ? t(`Kopiuj z ${AGENT_LABELS[source]}`, `Copy from ${AGENT_LABELS[source]}`)
          : '';
      draw(
        f,
        2,
        9,
        truncate(
          (draft !== undefined && !validEvalLimit(draft) ? limitHint() : '') ||
            notice ||
            (agents[at.row] && [1, 2].includes(at.column)
              ? t('Wpisz 0–100 · Tab zatwierdza', 'Type 0–100 · Tab saves')
              : '') ||
            copyHelp ||
            t('Pusty wiersz używa domyślnych zasad.', 'An empty row uses the default rules.'),
          available,
        ),
        f.theme.info,
      );
      draw(
        f,
        2,
        f.rect.rows - 2,
        truncate(
          t('↑↓ wiersz  ←→/Tab pole  Enter wybierz', '↑↓ row  ←→/Tab field  Enter select'),
          available,
        ),
        f.theme.muted,
      );
    },
    keys(key, f) {
      const { name, shift, mouse } = key;
      if (key.event === 'release') return false;
      const agent = agents[at.row];
      const field = EVAL_FIELDS[at.column];
      if (agent && (field === 'fiveHour' || field === 'weekly')) {
        if (name === 'char' && !key.ctrl && !key.alt && /^[0-9.,%]+$/.test(key.text)) {
          draft = (draft ?? '') + key.text;
          return true;
        }
        if (name === 'backspace' || name === 'delete') {
          draft = name === 'delete' ? '' : (draft ?? rows[agent][field]).slice(0, -1);
          return true;
        }
        if (draft !== undefined) {
          if (name === 'escape') {
            draft = undefined;
            return true;
          }
          if (
            name === 'mouse'
              ? mouse?.action !== 'press'
              : !['enter', 'tab', 'up', 'down', 'left', 'right', 'home', 'end'].includes(name)
          )
            return false;
          if (!validEvalLimit(draft)) return true;
          rows[agent] = { ...rows[agent], [field]: draft, skip: false };
          draft = undefined;
          onEdit?.();
          if (name === 'enter') return true;
        }
      }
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
      else if (name === 'mouse' && mouse?.action === 'press' && mouse.button === 'left') {
        const width = f.rect.columns - 4;
        const row = mouse.y - GRID_TOP;
        if (row >= 0 && row < agents.length) {
          const { left, limit, outer } = evalGridLayout(f.rect.columns);
          const x = mouse.x - 2 - left;
          at.row = row;
          at.column = x < outer ? 0 : x < outer + limit ? 1 : x < outer + 2 * limit ? 2 : 3;
          if (x >= 0 && (at.column === 0 || at.column === 3)) activate();
        } else if (mouse.y === BUTTONS_TOP || mouse.y === BUTTONS_TOP + 1) {
          const index = (mouse.y - BUTTONS_TOP) * 2 + Number(mouse.x >= 2 + Math.floor(width / 2));
          if (buttons[index]) {
            at.row = agents.length + index;
            activate();
          }
        }
      } else return false;
      if (at.row < agents.length) at.lastAgentRow = at.row;
      return true;
    },
  };
}

export async function askEvals(
  agents: readonly Agent[],
  scope: Scope,
  {
    initial = {},
    interviewClaude,
  }: {
    initial?: EvalDrafts;
    interviewClaude?: (draft: string) => Promise<EvalInterviewChoice>;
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
      const answers: EvalDrafts = Object.fromEntries(
        agents.map((agent) => [agent, renderEvalRow(rows[agent])]),
      );
      const preview = await evalSection(agents, answers);
      p.note(
        preview ?? t('Zasady Evals zostały pominięte.', 'Evals rules were skipped.'),
        t('Podgląd instrukcji Evals', 'Evals instructions preview'),
      );
      if (
        answered(
          await p.confirm({ message: () => t('Użyć tych zasad Evals?', 'Use these Evals rules?') }),
        )
      )
        return answers;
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
      const result = await interviewClaude(renderEvalRow(rows.claude) ?? rows.claude.notes);
      if (result.action === 'accept') rows.claude = newEvalRow(evalBody(result.body));
      if (result.action === 'edit') {
        const value = await p.text({
          message: () => t('Instrukcje Evals dla Claude', 'Claude Evals instructions'),
          multiline: true,
          initialValue: evalBody(result.draft),
        });
        if (value !== null) rows.claude = newEvalRow(evalBody(value));
      }
      if (result.action === 'default') rows.claude = newEvalRow();
      if (result.action === 'skip') rows.claude = { ...rows.claude, skip: true };
      beforeCopy = undefined;
    } else if (typeof action === 'object') {
      const { agent, field } = action;
      const percent = field === 'fiveHour' || field === 'weekly';
      const value = await p.text({
        message: () => `${AGENT_LABELS[agent]} · ${fieldLabel(field)}`,
        placeholder: percent ? '70' : undefined,
        initialValue: rows[agent][field],
        multiline: field === 'notes',
        validate: percent
          ? (input) => (validEvalLimit(input) ? undefined : limitHint())
          : undefined,
      });
      if (value !== null) {
        rows[agent] = { ...rows[agent], [field]: value.trim(), skip: false };
        beforeCopy = undefined;
      }
    }
  }
}
