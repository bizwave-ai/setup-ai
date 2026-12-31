import { type AppOptions, text as draw, type Frame, Input, Textarea, truncate } from 'tui';
import { spinner as inlineSpinner } from 'tui/prompt';
import {
  defaultLanguageFor,
  LANGUAGE_USES,
  type LanguageAnswers,
  type LanguageUse,
} from '../languages.ts';
import {
  type ActionHitbox,
  actions,
  BODY_TOP,
  fits,
  header,
  pressAction,
  scrolling,
  wrapped,
} from './layout.ts';
import { locale, t } from './locale.ts';
import {
  finishWith,
  record,
  setActivity,
  show,
  stageTitle,
  takeNotes,
  terminalStreams,
} from './session.ts';

export { cancelSession, stage, withSession } from './session.ts';

function line(prefix: string, value: string, error = false) {
  const text = `${prefix} ${value}`;
  if (!record(text)) (error ? console.error : console.log)(text);
}

export const intro = (title: string) => line('◆', title);

export const outro = (title: string) => {
  if (!finishWith(`✓ ${title}`)) line('✓', title);
};

export const cancel = (title: string) => {
  if (!finishWith(`× ${title}`)) line('×', title);
};

export const note = (content: string, title: string) => {
  if (!record(content, title, true)) console.log(`\n◆ ${title}\n${content}\n`);
};

export const log = {
  info: (s: string) => line(' ', s),
  message: (s: string) => line(' ', s),
  step: (s: string) => {
    setActivity(s);
    line('◇', s);
  },
  error: (s: string) => line('×', s, true),
  warn: (s: string) => line('!', s, true),
  success: (s: string) => line('✓', s),
};

export function spinner({ message }: { message: string }) {
  if (!setActivity(message)) return inlineSpinner({ message, ...terminalStreams });
  return {
    update: (next: string) => {
      setActivity(next);
    },
    stop: (ending?: string) => {
      setActivity();
      if (ending) log.success(ending);
    },
    fail: (ending: string) => {
      setActivity();
      log.error(ending);
    },
  };
}

type Label = string | (() => string);
const label = (value: Label) => (typeof value === 'string' ? value : value());

interface Select<T extends string> {
  context?: Label;
  message: Label;
  options: { label: Label; value: T; hint?: Label }[];
  initialValue?: T;
  /** A non-affirmative choice a user can make with Escape. */
  escapeValue?: T;
}

function promptHeader(f: Frame, heading: string) {
  const max = f.rect.columns - 4;
  const lines = wrapped(heading, max);
  header(f, stageTitle(), lines[0]);
  const extra = lines.slice(1, Math.max(2, Math.floor(f.rect.rows / 4)));
  for (const [i, line] of extra.entries()) draw(f, 2, 4 + i, line, f.theme.heading);
  return BODY_TOP + extra.length;
}

function showHelp(f: Frame, help: string) {
  draw(f, 2, f.rect.rows - 3, truncate(help, f.rect.columns - 4), f.theme.muted);
  draw(f, 2, f.rect.rows - 2, t('F1 szczegóły', 'F1 details'), f.theme.muted);
}

export function selectView<T extends string>(
  { message, options, initialValue, escapeValue }: Select<T>,
  contextSource: Label,
  finish: (value: T | null) => void,
): AppOptions {
  let index = Math.max(
    0,
    options.findIndex((o) => o.value === initialValue),
  );
  let first = 0;
  let y = BODY_TOP;
  let count = 0;
  let buttonWidth = 0;
  const scroll = scrolling();
  return {
    mouse: true,
    view(f) {
      if (!fits(f)) return;
      const context = label(contextSource);
      const bodyY = promptHeader(f, label(message));
      const available = f.rect.rows - bodyY - 3;
      const split = context && f.rect.columns >= 80;
      buttonWidth = split ? Math.floor(f.rect.columns * 0.42) : f.rect.columns - 4;
      const contextRows =
        context && !split
          ? Math.min(
              wrapped(context, f.rect.columns - 5).length,
              Math.max(2, available - options.length - 1),
            )
          : 0;
      if (split) {
        const x = buttonWidth + 6;
        for (let i = bodyY; i < bodyY + available; i++) draw(f, x - 3, i, '│', f.theme.border);
        scroll.draw(f, context, { x, y: bodyY, columns: f.rect.columns - x - 1, rows: available });
      } else if (contextRows) scroll.draw(f, context, { y: bodyY, rows: contextRows });
      y = bodyY + contextRows + Number(contextRows > 0);
      count = Math.max(1, f.rect.rows - y - 3);
      first = Math.max(0, Math.min(index, Math.max(index - count + 1, first)));
      for (const [i, option] of options.slice(first, first + count).entries()) {
        const focus = index === first + i;
        draw(
          f,
          2,
          y + i,
          truncate(
            `${focus ? '›' : ' '} [ ${label(option.label)} ]${option.hint ? `  ${label(option.hint)}` : ''}`,
            buttonWidth,
          ),
          focus ? { bold: true, inverse: true } : f.theme.primary,
        );
      }
      showHelp(
        f,
        context
          ? t('↑↓ wybór   Enter   PgUp/PgDn tekst', '↑↓ choice   Enter   PgUp/PgDn text')
          : escapeValue === undefined
            ? t('↑↓ wybór   Enter   Esc anuluj', '↑↓ choice   Enter   Esc cancel')
            : t('↑↓ wybór   Enter   Esc wstecz', '↑↓ choice   Enter   Esc back'),
      );
    },
    keys(key) {
      if (key.name === 'escape') {
        finish(escapeValue ?? null);
        return true;
      }
      if (key.ctrl || key.alt || key.event === 'release') return false;
      const mouse = key.mouse;
      if (
        contextSource &&
        (mouse || key.name === 'pageup' || key.name === 'pagedown') &&
        scroll.keys(key)
      )
        return true;
      if (
        mouse?.action === 'press' &&
        mouse.button === 'left' &&
        mouse.x >= 2 &&
        mouse.x < buttonWidth + 2 &&
        mouse.y >= y &&
        mouse.y < y + count
      ) {
        const chosen = options[first + mouse.y - y];
        if (chosen) finish(chosen.value);
        return true;
      }
      if (key.name === 'up' || key.name === 'down')
        index = (index + (key.name === 'up' ? -1 : 1) + options.length) % (options.length || 1);
      else if (key.name === 'home') index = 0;
      else if (key.name === 'end') index = Math.max(0, options.length - 1);
      else if (key.name === 'enter' && key.alone) finish(options[index]?.value ?? null);
      else return false;
      return true;
    },
  };
}

export function select<T extends string>(options: Select<T>) {
  const context = takeNotes();
  return show<T | null>((finish) => selectView(options, options.context ?? context, finish));
}

export async function confirm({
  message,
  initialValue = true,
}: {
  message: Label;
  initialValue?: boolean;
}) {
  const result = await select({
    message,
    options: [
      { label: () => t('Tak', 'Yes'), value: 'yes' },
      { label: () => t('Nie', 'No'), value: 'no' },
    ],
    initialValue: initialValue ? 'yes' : 'no',
  });
  return result === null ? null : result === 'yes';
}

/** Presents a plan or report with independent text scrolling and a pinned close action. */
export function details(content: Label, title: Label) {
  const scroll = scrolling();
  let buttons: ActionHitbox[] = [];
  return show<void>((finish) => ({
    mouse: true,
    view(f) {
      if (!fits(f)) return;
      const y = promptHeader(f, label(title));
      scroll.draw(f, label(content), { y, rows: f.rect.rows - y - 4 });
      draw(f, 2, f.rect.rows - 3, t('↑↓ PgUp/PgDn przewiń', '↑↓ PgUp/PgDn scroll'), f.theme.muted);
      buttons = actions(f, [
        { label: t('Zamknij', 'Close'), focused: true, onPress: () => finish() },
      ]);
    },
    keys(key) {
      if (pressAction(key, buttons)) return true;
      if (key.name === 'escape' || (key.name === 'enter' && key.alone)) {
        finish();
        return true;
      }
      return scroll.keys(key, true);
    },
  }));
}

interface Field {
  message: Label;
  placeholder?: Label;
  defaultValue?: string;
  initialValue?: string;
  validate?: (value: string) => string | undefined;
  multiline?: boolean;
}

export function input(
  options: Field,
  finish: (value: string | null) => void,
  context = '',
): AppOptions {
  let value = options.initialValue ?? '';
  let error = '';
  let setValue: ((text: string) => void) | undefined;
  const { message, multiline } = options;
  const scroll = scrolling();
  let buttons: ActionHitbox[] = [];
  const submit = (next: string) => {
    const answer = next || options.defaultValue || '';
    error = options.validate?.(answer) ?? '';
    if (!error) finish(answer);
  };
  return {
    mouse: true,
    view(f) {
      if (!fits(f)) return;
      const title = label(message);
      const placeholder = label(options.placeholder ?? '');
      const y = promptHeader(f, title);
      const columns = f.rect.columns - 4;
      const rows = multiline ? Math.max(3, f.rect.rows - y - 6) : 1;
      const props = {
        id: 'answer',
        autoFocus: true,
        tabIndex: -1,
        label: title,
        value,
        placeholder,
        onKey: (key: Parameters<NonNullable<AppOptions['keys']>>[0]) => {
          if (
            key.name !== 'tab' ||
            key.shift ||
            !placeholder.startsWith(value) ||
            value === placeholder
          )
            return false;
          setValue?.(placeholder);
          error = '';
          return true;
        },
        onValueChange: (next: string) => {
          value = next;
          error = '';
        },
        onSubmit: submit,
      };
      if (multiline) {
        Textarea.Root(f, { ...props, submitShortcut: 'mod+enter' }, (root) => {
          setValue = root.api.setValue;
          Textarea.Field(root, { x: 2, y, columns, rows });
        });
      } else {
        Input.Root(f, props, (root) => {
          setValue = root.api.setValue;
          Input.Field(root, { x: 2, y, columns, rows });
        });
        if (context) scroll.draw(f, context, { y: y + 2, rows: f.rect.rows - y - 6 });
      }
      draw(
        f,
        2,
        f.rect.rows - 3,
        truncate(
          error ||
            (placeholder ? t('Tab podpowiedź   ', 'Tab complete   ') : '') +
              (multiline
                ? t('F10 zapisz   Esc anuluj', 'F10 save   Esc cancel')
                : t('Enter zapisz   Esc anuluj', 'Enter save   Esc cancel')),
          columns,
        ),
        error ? f.theme.destructive : f.theme.muted,
      );
      buttons = actions(f, [{ label: t('Zapisz', 'Save'), onPress: () => submit(value) }]);
      if (!multiline && context) draw(f, 2, f.rect.rows - 2, 'PgUp/PgDn', f.theme.muted);
    },
    keys(key) {
      if (key.name === 'escape') finish(null);
      else if (key.name === 'f10') submit(value);
      else if (pressAction(key, buttons)) return true;
      else if (context) return scroll.keys(key);
      else return false;
      return true;
    },
  };
}

export function text(options: Field) {
  const context = takeNotes();
  return show<string | null>((finish) => input(options, finish, context));
}

const labels: Record<LanguageUse, string> = {
  conversation: 'Rozmowa',
  commits: 'Commity',
  pullRequests: 'Tytuły i opisy PR',
  code: 'Kod i komentarze',
  docs: 'Dokumentacja',
  pages: 'Strony i raporty',
};

export function languageGrid(
  languages: string[],
  finish: (answer: LanguageAnswers | null) => void,
): AppOptions {
  let at = 0;
  const uses = Object.fromEntries(
    LANGUAGE_USES.map(({ key }) => [key, defaultLanguageFor(key, languages)]),
  ) as LanguageAnswers['uses'];
  let buttons: ActionHitbox[] = [];
  const save = () => finish({ languages, uses });
  function move(direction: 1 | -1) {
    const row = LANGUAGE_USES[at];
    if (!row) return;
    const i = languages.indexOf(uses[row.key]);
    uses[row.key] =
      languages[(i + direction + languages.length) % languages.length] ?? uses[row.key];
  }
  return {
    mouse: true,
    view(f) {
      if (!fits(f)) return;
      const w = f.rect.columns;
      const col = Math.min(38, Math.floor(w * 0.56));
      const names = new Intl.DisplayNames([locale], { type: 'language' });
      header(f, stageTitle(), t('Języki', 'Languages'));
      LANGUAGE_USES.forEach(({ key, label: english }, i) => {
        const style = i === at ? { bold: true, inverse: true } : undefined;
        draw(
          f,
          2,
          i + BODY_TOP,
          truncate(`${i === at ? '› ' : '  '}${t(labels[key], english)}`, col - 2),
          style,
        );
        draw(
          f,
          col,
          i + BODY_TOP,
          truncate(`‹  ${names.of(uses[key]) ?? uses[key]}  ›`, w - col - 1),
          style,
        );
      });
      draw(
        f,
        2,
        f.rect.rows - 3,
        truncate(
          t('↑↓ wiersz   ←→ / Tab język   Enter', '↑↓ row   ←→ / Tab language   Enter'),
          w - 4,
        ),
        f.theme.muted,
      );
      buttons = actions(f, [
        { label: t('Zapisz', 'Save'), focused: at === LANGUAGE_USES.length, onPress: save },
      ]);
    },
    keys(key, f) {
      const n = LANGUAGE_USES.length + 1;
      const mouse = key.mouse;
      if (pressAction(key, buttons)) return true;
      if (mouse?.action === 'press' && mouse.button === 'left') {
        if (mouse.y >= BODY_TOP && mouse.y < BODY_TOP + LANGUAGE_USES.length) {
          at = mouse.y - BODY_TOP;
          const col = Math.min(38, Math.floor(f.rect.columns * 0.56));
          if (mouse.x >= col) move(mouse.x - col < 3 ? -1 : 1);
        } else return false;
      } else if (key.name === 'up' || key.name === 'down')
        at = (at + (key.name === 'up' ? -1 : 1) + n) % n;
      else if (key.name === 'end') at = n - 1;
      else if (key.name === 'home') at = 0;
      else if (key.name === 'left' || key.name === 'right' || key.name === 'tab')
        move(key.name === 'left' || key.shift ? -1 : 1);
      else if (key.name === 'enter' && key.alone) save();
      else if (key.name === 'escape') finish(null);
      else return false;
      return true;
    },
  };
}

export function assignLanguages(languages: string[]) {
  return show<LanguageAnswers | null>((finish) => languageGrid(languages, finish));
}
