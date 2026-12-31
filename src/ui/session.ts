import { stripVTControlCharacters } from 'node:util';
import { type AppOptions, type Frame, type Key, runApp, text, truncate } from 'tui';
import {
  type ActionHitbox,
  actions,
  BODY_TOP,
  fits,
  header,
  pressAction,
  scrolling,
} from './layout.ts';
import { switchLocale, t } from './locale.ts';
import { drawProgress, type InstallProgress } from './progress.ts';

export const terminalStreams = { input: process.stdin, output: process.stdout };

type StageLabel = string | (() => string);

interface Scene {
  options: AppOptions;
  cancel: (reason: unknown) => void;
}
interface Message {
  content: string;
  title?: string;
}
const MAX_LOG_ENTRIES = 1000;

class TerminalSession {
  readonly controller = new AbortController();
  app: ReturnType<typeof runApp>;
  private suspended = false;
  private scene?: Scene;
  private activity?: string;
  installation?: InstallProgress;
  private stage?: { label: StageLabel; step?: number };
  finalMessage?: string;
  private transcript: Message[] = [];
  private pendingNotes: Message[] = [];
  private detail = false;
  private detailActions: ActionHitbox[] = [];
  private readonly activityScroll = scrolling(true);
  private readonly detailScroll = scrolling(true);
  private completion?: Promise<unknown>;

  constructor() {
    this.app = this.start();
  }

  private start() {
    const app = runApp({
      ...terminalStreams,
      mouse: true,
      view: (f) => this.render(f),
      keys: (key, f) => this.handle(key, f),
      onSignal: async () => {
        this.abort();
        await this.completion?.catch(() => undefined);
      },
    });
    app.done();
    return app;
  }

  async withPlainTerminal<T>(fn: () => Promise<T>): Promise<T> {
    this.app.stop();
    await this.app.done();
    this.suspended = true;
    try {
      return await fn();
    } finally {
      this.suspended = false;
      this.app = this.start();
    }
  }

  abort() {
    this.controller.abort();
    this.scene?.cancel(this.controller.signal.reason);
    this.scene = undefined;
    process.exitCode = 130;
    this.app.redraw();
  }

  run<T>(fn: (signal: AbortSignal) => Promise<T>) {
    const task = Promise.resolve().then(() => fn(this.controller.signal));
    this.completion = task;
    return task;
  }

  show<T>(create: (finish: (value: T) => void) => AppOptions): Promise<T> {
    this.controller.signal.throwIfAborted();
    if (this.scene) throw new Error('A terminal screen is already active');
    return new Promise((resolve, reject) => {
      const finish = (value: T) => {
        this.scene = undefined;
        this.app.redraw();
        resolve(value);
      };
      this.scene = { options: create(finish), cancel: reject };
      this.detail = false;
      this.app.redraw();
    });
  }

  setStage(label: StageLabel, step?: number) {
    this.installation = undefined;
    this.stage = { label, step };
    this.activity = undefined;
    this.app.redraw();
  }

  title() {
    if (!this.stage) return t('Konfiguracja', 'Configuration');
    const { label, step } = this.stage;
    const name = typeof label === 'string' ? label : label();
    return step ? `${step}/8   ${name}` : name;
  }

  record(message: Message, note: boolean) {
    this.transcript.push(message);
    if (this.transcript.length > MAX_LOG_ENTRIES) this.transcript.shift();
    if (note) this.pendingNotes.push(message);
    if (this.suspended) console.log(formatMessage(message));
    this.app.redraw();
  }

  takeNotes() {
    return this.pendingNotes.splice(0).map(formatMessage).join('\n\n');
  }

  progress(activity?: string) {
    this.activity = activity;
    this.app.redraw();
  }

  private render(f: Frame) {
    if (!this.detail && this.scene) {
      try {
        this.scene.options.view(f);
      } catch (error) {
        this.failScene(error);
      }
      return;
    }
    if (!fits(f)) return;
    if (!this.detail && this.installation) return drawProgress(f, this.title(), this.installation);
    const title = this.detail
      ? t('Szczegóły', 'Details')
      : this.activity || this.transcript.at(-1)?.title || this.title();
    header(f, this.title(), title);
    const log = this.transcript.map(formatMessage).join('\n');
    const scroll = this.detail ? this.detailScroll : this.activityScroll;
    scroll.draw(f, log, { y: BODY_TOP, rows: f.rect.rows - BODY_TOP - 4 });
    text(
      f,
      2,
      f.rect.rows - 3,
      truncate(t('↑↓ PgUp/PgDn przewiń', '↑↓ PgUp/PgDn scroll'), f.rect.columns - 4),
      f.theme.muted,
    );
    if (this.detail) {
      this.detailActions = actions(f, [
        {
          label: t('Wstecz', 'Back'),
          focused: true,
          onPress: () => {
            this.detail = false;
          },
        },
      ]);
    } else text(f, 2, f.rect.rows - 2, t('Ctrl+C  przerwij', 'Ctrl+C  interrupt'), f.theme.muted);
  }

  private failScene(error: unknown) {
    this.scene?.cancel(error);
    this.scene = undefined;
    this.app.redraw();
  }

  private handle(key: Key, f: Frame) {
    if (key.ctrl && key.base === 'c') {
      this.abort();
      return true;
    }
    if (f.rect.columns < 40 || f.rect.rows < 15) return true;
    if (key.name === 'f2') {
      switchLocale();
      return true;
    }
    if (key.name === 'f1' || (this.detail && ['escape', 'enter'].includes(key.name))) {
      this.detail = !this.detail;
      return true;
    }
    if (this.detail) {
      if (!pressAction(key, this.detailActions)) this.detailScroll.keys(key, true);
      return true;
    }
    if (!this.scene) return this.activityScroll.keys(key, true);
    try {
      return this.scene.options.keys?.(key, f) ?? false;
    } catch (error) {
      this.failScene(error);
      return true;
    }
  }
}

function formatMessage({ title, content }: Message) {
  return title ? `${title}\n${content}` : content;
}

function visible(value: string) {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: logs must not emit terminal controls
  return stripVTControlCharacters(value).replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '');
}

let session: TerminalSession | undefined;

export async function withSession<T>(run: (signal: AbortSignal) => Promise<T>): Promise<T> {
  if (session) return run(session.controller.signal);
  const current = new TerminalSession();
  session = current;
  try {
    return await current.run(run);
  } catch (error) {
    if (!current.controller.signal.aborted) throw error;
  } finally {
    current.app.stop();
    await current.app.done();
    session = undefined;
    if (current.finalMessage) console.log(current.finalMessage);
  }
  process.exit(130);
}

/** Hands the terminal to a command that prompts on it, such as sudo, then draws the screen again. */
export async function withPlainTerminal<T>(run: () => Promise<T>): Promise<T> {
  return session ? session.withPlainTerminal(run) : run();
}

export function record(content: string, title?: string, note = false) {
  if (!session) return false;
  session.record({ content: visible(content), title: title && visible(title) }, note);
  return true;
}

export function takeNotes() {
  return session?.takeNotes() ?? '';
}

export function installProgress(progress: InstallProgress) {
  if (!session) return;
  session.installation = progress;
  session.app.redraw();
}

export function setActivity(message?: string) {
  if (!session) return false;
  session.progress(message && visible(message));
  return true;
}

export function stage(label: StageLabel, step?: number) {
  session?.setStage(label, step);
}

export function finishWith(message: string) {
  if (!session) return false;
  session.finalMessage = visible(message);
  session.record({ content: session.finalMessage }, false);
  return true;
}

export function cancelSession(message: string): never {
  const title = `× ${message}`;
  if (!session) {
    console.error(title);
    process.exit(130);
  }
  finishWith(title);
  session.abort();
  throw session.controller.signal.reason;
}

export function stageTitle() {
  return session?.title() ?? t('Konfiguracja', 'Configuration');
}

export async function show<T>(create: (finish: (value: T) => void) => AppOptions): Promise<T> {
  if (session) return session.show(create);
  let answer: T | undefined;
  let answered = false;
  const app = runApp({
    ...create((value) => {
      answer = value;
      answered = true;
      app.stop();
    }),
    ...terminalStreams,
  });
  const status = await app.done();
  if (status !== 0 || !answered) process.exit(status || 130);
  return answer as T;
}
