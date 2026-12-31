import { type AppOptions, text, truncate } from 'tui';
import { ALL_AGENTS } from '../catalog/catalog.ts';
import type { Scope } from '../catalog/types.ts';
import { AGENT_LABELS, type Selection, selectedAgents } from '../selection.ts';
import { type Context, catalog, choices, describe, type Group } from './catalog.ts';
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
import { draw, geometry, type Line, show } from './screen.ts';
import { cancelSession } from './session.ts';

type Entry = Group['entries'][number];
type Direction = 'left' | 'right' | 'tab';

const CHECKBOX_END = 8;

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
  const { selection, env } = context;
  const agents = new Set(selectedAgents(selection, env));
  let mixed = selection.scope !== 'project';
  let stage: 'agents' | 'scope' | 'instances' | 'catalog' = 'agents';
  let at = 0;
  let chosenScopeIndex = Number(mixed);
  let expanded = false;
  let notice = '';
  let configs: ReturnType<typeof choices>['configs'] = [];
  let instances = new Set<string>();
  let knownInstances = new Set<string>();
  let model: ReturnType<typeof catalog> | undefined;
  let signature = '';
  const path: { group: Group; index: number }[] = [];
  let undo: (() => void) | undefined;
  let buttons: ActionHitbox[] = [];
  let details = scrolling();
  const allEntries = () => model?.groups.flatMap((g) => g.entries) ?? [];
  const severalClaudeProfiles = () => configs.filter((c) => c.agent === 'claude').length > 1;
  function base(): Selection {
    return {
      ...selection,
      agents: [...agents],
      scope: mixed ? 'global-and-project' : 'project',
      instances: undefined,
    };
  }
  function updateInstances() {
    configs = choices(context, base()).configs;
    instances = new Set(
      configs
        .filter(({ name }) =>
          knownInstances.has(name)
            ? instances.has(name)
            : !selection.instances || selection.instances.includes(name),
        )
        .map(({ name }) => name),
    );
    knownInstances = new Set(configs.map(({ name }) => name));
  }
  function open() {
    const answer = { ...base(), instances: mixed ? [...instances] : undefined };
    const key = JSON.stringify([answer.agents, answer.scope, answer.instances]);
    if (!model || key !== signature) {
      const previous = model?.result();
      const preferences = new Map(allEntries().map((entry) => [entry.id, entry.preferred]));
      model = catalog(context, {
        ...answer,
        globalItems: previous?.globalItems ?? answer.globalItems,
        projectItems: previous?.projectItems ?? answer.projectItems,
      });
      const current = model.result();
      const omitted = [
        ...(previous?.globalItems ?? []).filter((id) => !current.globalItems.includes(id)),
        ...(previous?.projectItems ?? []).filter((id) => !current.projectItems.includes(id)),
      ];
      for (const entry of allEntries()) {
        const scope = preferences.get(entry.id);
        if (!entry.scope && scope && entry.targets[scope]) entry.preferred = scope;
      }
      notice = [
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
      signature = key;
      undo = undefined;
    }
    at = 0;
    stage = 'catalog';
  }
  const current = () => path.at(-1)?.group;
  const groups = () => (current() ? current()?.children : model?.groups);
  function back() {
    const last = path.pop();
    if (last) {
      at = last.index;
      return;
    }
    at = 0;
    if (stage === 'agents') return finish(null);
    if (stage === 'catalog' && mixed && severalClaudeProfiles()) stage = 'instances';
    else if (stage === 'catalog' || stage === 'instances') {
      stage = 'scope';
      at = chosenScopeIndex;
    } else stage = 'agents';
  }
  function lines(): Line[] {
    if (stage === 'agents') {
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
        mark: mark(agents.has(a)),
        title: `${{ claude: '✳', codex: '⬡', omp: 'π' }[a]}  ${AGENT_LABELS[a]}`,
        badge: '',
        detail: details[a],
      }));
    }
    if (stage === 'scope')
      return [
        {
          title: t('Tylko projekt', 'Project only'),
          mark: mark(chosenScopeIndex === 0),
          badge: './',
          detail: t(
            'Instrukcje i ustawienia pozostają w repozytorium. Pluginy korzystają też z rejestru i pamięci podręcznej użytkownika.',
            'Keep instructions and settings in the repository. Plugins also use the user registry and cache.',
          ),
          extra: [context.projectDir],
        },
        {
          title: t('Globalnie i w projekcie', 'Global and project'),
          mark: mark(chosenScopeIndex === 1),
          badge: '~/ + ./',
          detail: t(
            'Wybierasz zakres osobno dla każdej pozycji. Ustawienia globalne działają także w innych projektach.',
            'Choose the scope for each item. Global settings also apply in other projects.',
          ),
          extra: [context.projectDir],
        },
      ];
    if (stage === 'instances')
      return configs
        .filter((c) => c.agent === 'claude')
        .map((c) => ({
          mark: mark(instances.has(c.name)),
          title: c.name,
          detail: c.dir,
          badge: '',
        }));
    return groups()?.map(folder) ?? current()?.entries.map(leaf) ?? [];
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
  function next() {
    if (stage === 'agents') {
      if (!agents.size) {
        notice = t('Wybierz przynajmniej jednego agenta.', 'Choose at least one agent.');
        return;
      }
      stage = 'scope';
      at = chosenScopeIndex;
      return;
    }
    if (stage === 'scope') {
      mixed = chosenScopeIndex === 1;
      updateInstances();
      if (mixed && severalClaudeProfiles()) {
        stage = 'instances';
        at = 0;
      } else open();
      return;
    }
    if (stage === 'instances') open();
    else if (model) finish(model.result());
  }
  function enterRow() {
    const group = stage === 'catalog' && groups()?.[at];
    if (group) {
      path.push({ group, index: at });
      at = 0;
    } else toggle();
  }
  function undoSelection() {
    undo?.();
    undo = undefined;
    at = Math.min(at, lines().length);
    notice = t('Cofnięto zmianę wyboru.', 'Selection change undone.');
  }
  function toggle(direction?: Direction) {
    if (stage === 'agents') {
      if (direction) return;
      const agent = ALL_AGENTS[at];
      if (agent && !agents.delete(agent)) agents.add(agent);
    } else if (stage === 'instances') {
      if (direction) return;
      const config = configs.filter((c) => c.agent === 'claude')[at];
      if (config && !instances.delete(config.name)) instances.add(config.name);
    } else if (stage === 'scope') {
      if (!direction && at < 2) chosenScopeIndex = at;
    } else if (model) {
      const entry = current()?.entries[at];
      const group = groups()?.[at];
      if ((!group && !entry) || (group && direction)) return;
      const scope = requestedScope(direction, entry?.preferred);
      if (scope && entry && !entry.targets[scope]) {
        notice = entry.targets.project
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
      const before = allEntries().map((entry) => ({
        entry,
        scope: entry.scope,
        preferred: entry.preferred,
      }));
      if (scope && entry && !entry.scope) entry.preferred = scope;
      else notice = model.assign(group?.entries ?? (entry ? [entry] : []), scope);
      if (
        before.some(
          ({ entry, scope, preferred }) => entry.scope !== scope || entry.preferred !== preferred,
        )
      ) {
        undo = () => {
          for (const { entry, scope, preferred } of before) {
            entry.scope = scope;
            entry.preferred = preferred;
          }
        };
      }
    }
  }
  function controls(length: number) {
    const ordered = [
      { label: t('Dalej', 'Next'), onPress: next, primary: true },
      { label: stage === 'agents' ? t('Anuluj', 'Cancel') : t('Wstecz', 'Back'), onPress: back },
      ...(stage === 'catalog' && undo
        ? [{ label: t('Cofnij', 'Undo'), onPress: undoSelection }]
        : []),
    ];
    return ordered.map((button, i) => ({ ...button, focused: at === length + i }));
  }
  if (startAtCatalog) {
    updateInstances();
    open();
  }

  return {
    mouse: true,
    view(f) {
      const catalogPage = stage === 'catalog';
      const title = {
        agents: t('Wybierz agentów', 'Choose agents'),
        scope: t('Gdzie instalujemy?', 'Where to install?'),
        instances: t('Profile Claude Code', 'Claude Code profiles'),
        catalog: t('Katalog', 'Catalog'),
      }[stage];
      const rows = lines();
      const count = catalogPage ? model?.result() : undefined;
      const totals = count
        ? `${t('Projekt', 'Project')} ${count.projectItems.length}${mixed ? ` · ${t('Globalnie', 'Global')} ${count.globalItems.length}` : ''}`
        : '';
      const progress = stage === 'agents' ? '1/8' : catalogPage ? '3/8' : '2/8';
      const heading = [title, ...path.map((p) => t(...p.group.titles))].join('  /  ');
      const selected = rows[Math.min(at, rows.length - 1)];
      if (expanded && selected) {
        if (!fits(f)) return;
        header(f, progress, selected.title);
        details.draw(
          f,
          [selected.detail, ...(selected.extra ?? []), ...(notice ? [notice] : [])].join('\n\n'),
          { y: BODY_TOP, rows: f.rect.rows - BODY_TOP - 4 },
        );
        text(
          f,
          2,
          f.rect.rows - 3,
          truncate(t('↑↓ PgUp/PgDn przewiń', '↑↓ PgUp/PgDn scroll'), f.rect.columns - 4),
          f.theme.muted,
        );
        buttons = actions(f, [
          {
            label: t('Wstecz', 'Back'),
            focused: true,
            onPress: () => {
              expanded = false;
            },
          },
        ]);
        return;
      }
      const leafPage = catalogPage && !groups();
      buttons = draw(f, {
        lines: rows,
        heading,
        trail: [progress, totals].filter(Boolean).join('  /  '),
        index: at,
        notice,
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
        buttons: controls(rows.length),
      });
    },
    keys(key, f) {
      if (key.ctrl || key.alt || key.event === 'release') return false;
      if (key.name === 'f2') {
        switchLocale();
        return true;
      }
      if (key.name === 'char' && key.text === '?') {
        expanded = !expanded;
        if (expanded) details = scrolling();
        return true;
      }
      if (f.rect.columns < 40 || f.rect.rows < 15) {
        if (key.name === 'escape') {
          back();
          return true;
        }
        return false;
      }
      const m = key.mouse;
      if (pressAction(key, buttons)) return true;
      if (expanded) {
        if (key.name === 'escape' || key.name === 'enter') expanded = false;
        else details.keys(key, true);
        return true;
      }
      const rows = lines();
      const { width, start, count } = geometry(f, at, rows.length);
      if (m && (m.action === 'move' || m.action === 'press')) {
        const index = start + m.y - 5;
        if (m.x < 2 || m.x >= width + 2 || m.y < 5 || m.y >= 5 + count || !rows[index])
          return false;
        at = index;
        if (m.action === 'press' && m.button === 'left') {
          notice = '';
          if (m.x < CHECKBOX_END) toggle();
          else enterRow();
        }
        return true;
      }
      const name =
        m?.action === 'scroll-down' ? 'down' : m?.action === 'scroll-up' ? 'up' : key.name;
      if (name === 'escape' || name === 'backspace') {
        notice = '';
        back();
        return true;
      }
      const footer = controls(rows.length);
      const total = rows.length + footer.length;
      const button = footer[at - rows.length];
      if (name === 'up' || name === 'down') at = (at + (name === 'down' ? 1 : -1) + total) % total;
      else if (name === 'home') at = 0;
      else if (name === 'end') {
        if (key.event !== 'repeat') next();
      } else if (name === 'enter' && key.alone) {
        notice = '';
        if (button) button.onPress();
        else enterRow();
      } else if (name === 'char' && key.text === ' ') {
        notice = '';
        if (!button) toggle();
      } else if (
        !button &&
        stage === 'catalog' &&
        (name === 'left' || name === 'right' || name === 'tab')
      ) {
        if (!groups()) {
          notice = '';
          toggle(name);
        }
      } else return false;
      return true;
    },
  };
}

export async function pick(context: Context, options?: { startAtCatalog?: boolean }) {
  const result = await show<Selection | null>((finish) => wizard(context, finish, options));
  if (result === null) cancelSession(t('Anulowano.', 'Cancelled.'));
  return result;
}
