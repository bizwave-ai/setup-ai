import type { AppOptions, Frame, Key } from 'tui';
import { ALL_AGENTS } from '../catalog/catalog.ts';
import type { Agent, Scope } from '../catalog/types.ts';
import { AGENT_LABELS, type Selection, selectedAgents } from '../selection.ts';
import { type Context, catalog, choices, describe, type Group } from './catalog.ts';
import {
  type ActionHitbox,
  actions,
  BODY_TOP,
  fits,
  header,
  largeEnough,
  pressAction,
  scrollHelp,
  scrolling,
} from './layout.ts';
import { scopeName, switchLocale, t } from './locale.ts';
import { draw, geometry, type Line } from './screen.ts';
import { cancelSession, show } from './session.ts';
import { stepProgress } from './steps.ts';

type Entry = Group['entries'][number];
type Direction = 'left' | 'right' | 'tab';

const CHECKBOX_END = 8;

export async function pick(context: Context, options?: { startAtCatalog?: boolean }) {
  const result = await show<Selection | null>((finish) => wizard(context, finish, options));
  if (result === null) cancelSession(t('Anulowano.', 'Cancelled.'));
  return result;
}

function requestedScope(
  direction: Direction | undefined,
  preferred: Scope | undefined,
): Scope | undefined {
  if (direction === 'tab') return preferred === 'project' ? 'global' : 'project';
  if (direction === 'left') return 'project';
  if (direction === 'right') return 'global';
  return undefined;
}

const mark = (checked: boolean) => (checked ? '[✓]' : '[ ]');
function folder(g: Group): Line {
  const n = g.entries.filter((e) => e.scope).length;
  const names = (g.children ?? []).map((child) => t(...child.titles));
  const items = g.entries.map((e) => describe(e).title);
  const warning = g.entries.some((e) => e.id === 'ai-sdlc')
    ? [
        t(
          'Reguła zezwala na push i otwarcie PR bez pytania.',
          'The rule authorizes pushing and opening PRs without asking.',
        ),
      ]
    : [];
  return {
    title: t(...g.titles),
    badge: `${n}/${items.length}  ›`,
    mark: n && n < items.length ? '[–]' : mark(n > 0),
    detail: (names.length ? names : items).join('  ·  '),
    extra: [
      ...warning,
      t(
        'Spacja przełącza całą grupę. Enter otwiera katalog.',
        'Space toggles the group. Enter opens it.',
      ),
    ],
  };
}

export function wizard(
  context: Context,
  finish: (selection: Selection | null) => void,
  { startAtCatalog = false } = {},
): AppOptions {
  const state = new WizardState(context, finish);
  if (startAtCatalog) state.openCatalog();
  return {
    mouse: true,
    view: (f) => state.view(f),
    keys: (key, f) => state.keys(key, f),
  };
}

type Stage = 'agents' | 'scope' | 'instances' | 'catalog';

class WizardState {
  private readonly context: Context;
  private readonly finish: (selection: Selection | null) => void;
  private readonly agents: Set<Agent>;
  private mixed: boolean;
  private stage: Stage = 'agents';
  private at = 0;
  private chosenScopeIndex: number;
  private expanded = false;
  private notice = '';
  private configs: ReturnType<typeof choices>['configs'] = [];
  private instances = new Set<string>();
  private knownInstances = new Set<string>();
  private model?: ReturnType<typeof catalog>;
  private signature = '';
  private readonly path: { group: Group; index: number }[] = [];
  private undo?: () => void;
  private buttons: ActionHitbox[] = [];
  private details = scrolling();

  constructor(context: Context, finish: (selection: Selection | null) => void) {
    this.context = context;
    this.finish = finish;
    this.agents = new Set(selectedAgents(context.selection, context.env));
    this.mixed = context.selection.scope !== 'project';
    this.chosenScopeIndex = Number(this.mixed);
  }

  openCatalog() {
    this.updateInstances();
    this.open();
  }

  view(f: Frame) {
    const rows = this.lines();
    const selected = rows[Math.min(this.at, rows.length - 1)];
    const progress = stepProgress(this.stage === 'instances' ? 'scope' : this.stage);
    if (this.expanded && selected) this.drawDetails(f, progress, selected);
    else this.drawPage(f, progress, rows);
  }

  keys(key: Key, f: Frame): boolean {
    if (key.ctrl || key.alt || key.event === 'release') return false;
    if (key.name === 'f2') {
      switchLocale();
      return true;
    }
    if (key.name === 'char' && key.text === '?') {
      this.expanded = !this.expanded;
      if (this.expanded) this.details = scrolling();
      return true;
    }
    if (!largeEnough(f)) {
      if (key.name !== 'escape') return false;
      this.back();
      return true;
    }
    if (pressAction(key, this.buttons)) return true;
    if (this.expanded) {
      if (key.name === 'escape' || key.name === 'enter') this.expanded = false;
      else this.details.keys(key, true);
      return true;
    }
    const { mouse } = key;
    if (mouse && (mouse.action === 'move' || mouse.action === 'press'))
      return this.pointAt(mouse, f);
    return this.pressKey(key);
  }

  private drawDetails(f: Frame, progress: string, selected: Line) {
    if (!fits(f)) return;
    header(f, progress, selected.title);
    this.details.draw(
      f,
      [selected.detail, ...(selected.extra ?? []), ...(this.notice ? [this.notice] : [])].join(
        '\n\n',
      ),
      { y: BODY_TOP, rows: f.rect.rows - BODY_TOP - 4 },
    );
    scrollHelp(f);
    this.buttons = actions(f, [
      {
        label: t('Wstecz', 'Back'),
        focused: true,
        onPress: () => {
          this.expanded = false;
        },
      },
    ]);
  }

  private drawPage(f: Frame, progress: string, rows: Line[]) {
    const catalogPage = this.stage === 'catalog';
    const title = {
      agents: t('Wybierz agentów', 'Choose agents'),
      scope: t('Gdzie instalujemy?', 'Where to install?'),
      instances: t('Profile Claude Code', 'Claude Code profiles'),
      catalog: t('Katalog', 'Catalog'),
    }[this.stage];
    const leafPage = catalogPage && !this.groups();
    this.buttons = draw(f, {
      lines: rows,
      heading: [title, ...this.path.map((p) => t(...p.group.titles))].join('  /  '),
      trail: [progress, catalogPage ? this.totals() : ''].filter(Boolean).join('  /  '),
      index: this.at,
      notice: this.notice,
      help: [
        leafPage
          ? t(
              '↑↓ wybór   Spacja zaznacz   ←→ / Tab zakres',
              '↑↓ choose   Space toggle   ←→ / Tab scope',
            )
          : t('↑↓ wybór   Spacja zaznacz', '↑↓ choose   Space toggle') +
            (catalogPage ? t('   Enter otwórz', '   Enter open') : ''),
        t('End Dalej   ? opis   Esc wstecz', 'End Next   ? info   Esc back'),
      ],
      buttons: this.controls(rows.length),
    });
  }

  private totals(): string {
    const count = this.model?.result();
    if (!count) return '';
    const project = `${scopeName('project')} ${count.projectItems.length}`;
    if (!this.mixed) return project;
    return `${project} · ${scopeName('global')} ${count.globalItems.length}`;
  }

  private controls(length: number) {
    const { stage } = this;
    const ordered = [
      { label: t('Dalej', 'Next'), onPress: () => this.next(), primary: true },
      {
        label: stage === 'agents' ? t('Anuluj', 'Cancel') : t('Wstecz', 'Back'),
        onPress: () => this.back(),
      },
      ...(stage === 'catalog' && this.undo
        ? [{ label: t('Cofnij', 'Undo'), onPress: () => this.undoSelection() }]
        : []),
    ];
    return ordered.map((button, i) => ({ ...button, focused: this.at === length + i }));
  }

  private lines(): Line[] {
    if (this.stage === 'agents') return this.agentLines();
    if (this.stage === 'scope') return this.scopeLines();
    if (this.stage === 'instances')
      return this.claudeProfiles().map((c) => ({
        mark: mark(this.instances.has(c.name)),
        title: c.name,
        detail: c.dir,
        badge: '',
      }));
    return this.groups()?.map(folder) ?? this.current()?.entries.map(leaf) ?? [];
  }

  private agentLines(): Line[] {
    const details = {
      claude: t(
        'Asystent Anthropic. Korzysta z CLAUDE.md, hooków i pluginów Claude Code.',
        'Anthropic’s coding agent. Uses CLAUDE.md, hooks and Claude Code plugins.',
      ),
      codex: t(
        'Asystent OpenAI. Czyta AGENTS.md. Plugin code-review jest dostępny tylko globalnie.',
        'OpenAI’s coding agent. Reads AGENTS.md. The code-review plugin is global only.',
      ),
      omp: t(
        'Oh My Pi korzysta z AGENTS.md. Obsługuje też wybrane pluginy Claude przez marketplace.',
        'Oh My Pi uses AGENTS.md. It also supports selected Claude plugins through the marketplace.',
      ),
    };
    return ALL_AGENTS.map((a) => ({
      mark: mark(this.agents.has(a)),
      title: `${{ claude: '✳', codex: '⬡', omp: 'π' }[a]}  ${AGENT_LABELS[a]}`,
      badge: '',
      detail: details[a],
    }));
  }

  private scopeLines(): Line[] {
    return [
      {
        title: t('Tylko projekt', 'Project only'),
        mark: mark(this.chosenScopeIndex === 0),
        badge: './',
        detail: t(
          'Instrukcje i ustawienia pozostają w repozytorium. Pluginy korzystają też z rejestru i pamięci podręcznej użytkownika.',
          'Keep instructions and settings in the repository. Plugins also use the user registry and cache.',
        ),
        extra: [this.context.projectDir],
      },
      {
        title: t('Globalnie i w projekcie', 'Global and project'),
        mark: mark(this.chosenScopeIndex === 1),
        badge: '~/ + ./',
        detail: t(
          'Wybierasz zakres osobno dla każdej pozycji. Ustawienia globalne działają także w innych projektach.',
          'Choose the scope for each item. Global settings also apply in other projects.',
        ),
        extra: [this.context.projectDir],
      },
    ];
  }

  private pointAt(mouse: NonNullable<Key['mouse']>, f: Frame): boolean {
    const rows = this.lines();
    const { width, start, count } = geometry(f, this.at, rows.length);
    const row = mouse.y - BODY_TOP;
    const outside = mouse.x < 2 || mouse.x >= width + 2 || row < 0 || row >= count;
    if (outside || !rows[start + row]) return false;

    this.at = start + row;
    if (mouse.action === 'press' && mouse.button === 'left') {
      this.notice = '';
      if (mouse.x < CHECKBOX_END) this.toggle();
      else this.enterRow();
    }
    return true;
  }

  private pressKey(key: Key): boolean {
    const scrolled = key.mouse?.action;
    const name = scrolled === 'scroll-down' ? 'down' : scrolled === 'scroll-up' ? 'up' : key.name;
    if (name === 'escape' || name === 'backspace') {
      this.notice = '';
      this.back();
      return true;
    }

    const { length } = this.lines();
    const footer = this.controls(length);
    const total = length + footer.length;
    const button = footer[this.at - length];
    if (name === 'up' || name === 'down')
      this.at = (this.at + (name === 'down' ? 1 : -1) + total) % total;
    else if (name === 'home') this.at = 0;
    else if (name === 'end') {
      if (key.event !== 'repeat') this.next();
    } else if (name === 'enter' && key.alone) {
      this.notice = '';
      if (button) button.onPress();
      else this.enterRow();
    } else if (name === 'char' && key.text === ' ') {
      this.notice = '';
      if (!button) this.toggle();
    } else if (
      !button &&
      this.stage === 'catalog' &&
      (name === 'left' || name === 'right' || name === 'tab')
    ) {
      if (!this.groups()) {
        this.notice = '';
        this.toggle(name);
      }
    } else return false;
    return true;
  }

  private next() {
    if (this.stage === 'agents') {
      if (!this.agents.size) {
        this.notice = t('Wybierz przynajmniej jednego agenta.', 'Choose at least one agent.');
        return;
      }
      this.stage = 'scope';
      this.at = this.chosenScopeIndex;
      return;
    }
    if (this.stage === 'scope') {
      this.mixed = this.chosenScopeIndex === 1;
      this.updateInstances();
      if (this.picksInstances()) {
        this.stage = 'instances';
        this.at = 0;
      } else this.open();
      return;
    }
    if (this.stage === 'instances') this.open();
    else if (this.model) this.finish(this.model.result());
  }

  private back() {
    const last = this.path.pop();
    if (last) {
      this.at = last.index;
      return;
    }
    this.at = 0;
    if (this.stage === 'agents') return this.finish(null);
    if (this.stage === 'catalog' && this.picksInstances()) this.stage = 'instances';
    else if (this.stage === 'catalog' || this.stage === 'instances') {
      this.stage = 'scope';
      this.at = this.chosenScopeIndex;
    } else this.stage = 'agents';
  }

  private enterRow() {
    const group = this.stage === 'catalog' && this.groups()?.[this.at];
    if (group) {
      this.path.push({ group, index: this.at });
      this.at = 0;
    } else this.toggle();
  }

  private toggle(direction?: Direction) {
    if (this.stage === 'catalog') return this.toggleCatalogRow(direction);
    if (direction) return;
    if (this.stage === 'agents') {
      const agent = ALL_AGENTS[this.at];
      if (agent && !this.agents.delete(agent)) this.agents.add(agent);
    } else if (this.stage === 'instances') {
      const config = this.claudeProfiles()[this.at];
      if (config && !this.instances.delete(config.name)) this.instances.add(config.name);
    } else if (this.at < 2) this.chosenScopeIndex = this.at;
  }

  private toggleCatalogRow(direction?: Direction) {
    if (!this.model) return;
    const entry = this.current()?.entries[this.at];
    const group = this.groups()?.[this.at];
    if ((!group && !entry) || (group && direction)) return;
    const scope = requestedScope(direction, entry?.preferred);
    if (scope && entry && !entry.targets[scope]) {
      this.notice = entry.targets.project
        ? t(
            'Pozycja jest dostępna tylko projektowo w tym wyborze.',
            'Only project scope is available with this selection.',
          )
        : t(
            'Pozycja jest dostępna tylko globalnie w tym wyborze.',
            'Only global scope is available with this selection.',
          );
      return;
    }

    const before = this.allEntries().map((entry) => ({
      entry,
      scope: entry.scope,
      preferred: entry.preferred,
    }));
    if (scope && entry && !entry.scope) entry.preferred = scope;
    else this.notice = this.model.assign(group?.entries ?? (entry ? [entry] : []), scope);

    const changed = before.some(
      ({ entry, scope, preferred }) => entry.scope !== scope || entry.preferred !== preferred,
    );
    if (changed)
      this.undo = () => {
        for (const { entry, scope, preferred } of before) {
          entry.scope = scope;
          entry.preferred = preferred;
        }
      };
  }

  private undoSelection() {
    this.undo?.();
    this.undo = undefined;
    this.at = Math.min(this.at, this.lines().length);
    this.notice = t('Cofnięto zmianę wyboru.', 'Selection change undone.');
  }

  private updateInstances() {
    const { selection } = this.context;
    this.configs = choices(this.context, this.base()).configs;
    this.instances = new Set(
      this.configs
        .filter(({ name }) =>
          this.knownInstances.has(name)
            ? this.instances.has(name)
            : !selection.instances || selection.instances.includes(name),
        )
        .map(({ name }) => name),
    );
    this.knownInstances = new Set(this.configs.map(({ name }) => name));
  }

  /** Rebuilds the catalog only when the agents, scope or profiles changed, so choices survive going back. */
  private open() {
    const answer = {
      ...this.base(),
      instances: this.mixed ? [...this.instances] : undefined,
    };
    const signature = JSON.stringify([answer.agents, answer.scope, answer.instances]);
    if (!this.model || signature !== this.signature) {
      this.rebuildCatalog(answer);
      this.signature = signature;
      this.undo = undefined;
    }
    this.at = 0;
    this.stage = 'catalog';
  }

  private rebuildCatalog(answer: Selection) {
    const previous = this.model?.result();
    const preferences = new Map(this.allEntries().map((entry) => [entry.id, entry.preferred]));
    const model = catalog(this.context, {
      ...answer,
      globalItems: previous?.globalItems ?? answer.globalItems,
      projectItems: previous?.projectItems ?? answer.projectItems,
    });
    this.model = model;
    const current = model.result();
    for (const entry of this.allEntries()) {
      const scope = preferences.get(entry.id);
      if (!entry.scope && scope && entry.targets[scope]) entry.preferred = scope;
    }

    const omitted = [
      ...(previous?.globalItems ?? []).filter((id) => !current.globalItems.includes(id)),
      ...(previous?.projectItems ?? []).filter((id) => !current.projectItems.includes(id)),
    ];
    this.notice = [
      model.initialNotice,
      omitted.length
        ? t(
            `Pominięto niedostępne wybory · ${omitted.join(', ')}`,
            `Unavailable choices omitted · ${omitted.join(', ')}`,
          )
        : '',
    ]
      .filter(Boolean)
      .join(' · ');
  }

  private base(): Selection {
    return {
      ...this.context.selection,
      agents: [...this.agents],
      scope: this.mixed ? 'global-and-project' : 'project',
      instances: undefined,
    };
  }

  private allEntries() {
    return this.model?.groups.flatMap((g) => g.entries) ?? [];
  }

  private claudeProfiles() {
    return this.configs.filter((c) => c.agent === 'claude');
  }

  private picksInstances() {
    return this.mixed && this.claudeProfiles().length > 1;
  }

  private current() {
    return this.path.at(-1)?.group;
  }

  private groups() {
    const group = this.current();
    return group ? group.children : this.model?.groups;
  }
}

function leaf(entry: Entry): Line {
  const row = describe(entry);
  return {
    ...row,
    mark: mark(Boolean(entry.scope)),
    badge: entry.scope
      ? row.badge
      : entry.preferred === 'project'
        ? t('(Projekt)', '(Project)')
        : t('(Globalnie)', '(Global)'),
  };
}
