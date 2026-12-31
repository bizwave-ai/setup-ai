import { join } from 'node:path';
import { ALL_AGENTS } from './catalog/catalog.ts';
import type { ShellInitItem } from './catalog/types.ts';
import { homeOf, setupAiConfigDir } from './target.ts';

export interface OnePasswordAnswers {
  /** Sign-in addresses, such as `my.1password.com`. */
  accounts: string[];
  /** How the agent picks among the accounts, in the user's words. */
  choosing?: string;
  /** Shell commands that run `op` with a service-account token. */
  serviceAccounts: { name: string; vault?: string; account?: string }[];
}

/**
 * Lowercase only: the protect-secrets hook recognises no other command names, and opa and Opa
 * would share one token variable.
 */
const COMMAND_NAME = /^[a-z][a-z0-9_]*$/;

export function commandNameProblem(name: string, taken: readonly string[]): string | undefined {
  if (!COMMAND_NAME.test(name))
    return 'Use lowercase letters, digits and _, starting with a letter';
  if (name === 'op') return 'op is the 1Password CLI itself; pick another name, such as opa';
  if (taken.includes(name)) return `${name} is already taken`;
  return undefined;
}

export function tokenVariable(name: string): string {
  return `OP_SERVICE_ACCOUNT_TOKEN_${name.toUpperCase()}`;
}

export function opFunctionsItem(
  answers: OnePasswordAnswers,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): ShellInitItem | undefined {
  const rcFile = rcFileFor(env, platform);
  if (!rcFile || answers.serviceAccounts.length === 0) return undefined;
  const names = answers.serviceAccounts.map(({ name }) => name).join(', ');
  return {
    kind: 'shell-init',
    id: 'op-functions',
    category: 'personal',
    label: `1Password service-account commands (${names})`,
    scopes: ['global'],
    agents: ALL_AGENTS,
    platforms: ['darwin', 'linux'],
    script: opFunctionsPath(env),
    content: opFunctionsScript(answers),
    rcFile,
  };
}

/** The startup file of the user's shell, for zsh and bash; undefined for any other shell. */
function rcFileFor(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string | undefined {
  const shell = env.SHELL?.split('/').at(-1);
  if (shell === 'zsh') return join(env.ZDOTDIR || homeOf(env), '.zshrc');
  // macOS terminals start bash as a login shell, which reads .bash_profile and not .bashrc.
  if (shell === 'bash') {
    return join(homeOf(env), platform === 'darwin' ? '.bash_profile' : '.bashrc');
  }
  return undefined;
}

/** The protect-secrets hook reads the command names from this file, so it must stay put. */
function opFunctionsPath(env: NodeJS.ProcessEnv = process.env): string {
  return join(setupAiConfigDir(env), 'op-functions.sh');
}

export function opFunctionsScript({ serviceAccounts }: OnePasswordAnswers): string {
  return [
    '# Managed by setup-ai: 1Password commands that use a service-account token.',
    '# Export each OP_SERVICE_ACCOUNT_TOKEN_<NAME> before you start an agent.',
    '',
    ...serviceAccounts.map(shellFunction),
    '',
  ].join('\n');
}

/** `function name {` rather than `name() {`, which zsh rejects when an alias of that name exists. */
function shellFunction({ name, vault }: OnePasswordAnswers['serviceAccounts'][number]) {
  const token = tokenVariable(name);
  const addVault = vault
    ? [
        '  case "$1" in',
        '    item|document)',
        '      case " $* " in',
        '        *" --vault"*) ;;',
        `        *) [ "$2" = template ] || set -- "$@" --vault ${quote(vault)} ;;`,
        '      esac ;;',
        '  esac',
      ]
    : [];
  return [
    `function ${name} {`,
    `  if [ -z "\${${token}:-}" ]; then`,
    `    echo "${token} is not set" >&2`,
    '    return 1',
    '  fi',
    ...addVault,
    `  OP_SERVICE_ACCOUNT_TOKEN="$${token}" OP_FORMAT=json op "$@"`,
    '}',
  ].join('\n');
}

const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;

/** The catalog's 1Password rule with the user's accounts and commands added. */
export function onePasswordSection(
  base: string,
  { accounts, choosing, serviceAccounts }: OnePasswordAnswers,
) {
  const lines = [base.trim()];
  if (serviceAccounts.length > 0) {
    const commands = serviceAccounts
      .map(({ name, vault, account }) => {
        const where = [account, vault && `vault \`${vault}\``].filter(Boolean).join(', ');
        return `\`${name}\`${where ? ` (${where})` : ''}`;
      })
      .join(', ');
    const runs = serviceAccounts.length === 1 ? 'it runs' : 'they run';
    const withVault = serviceAccounts.filter(({ vault }) => vault).map(({ name }) => `\`${name}\``);
    const vaultNote =
      withVault.length === 0
        ? ''
        : ` ${withVault.join(', ')} ${withVault.length === 1 ? 'adds' : 'add'} the vault to \`item\`/\`document\` calls.`;
    lines.push(
      `- Reach for ${commands} first: ${runs} \`op\` on a service-account token, so no`,
      `  sign-in prompt stops you. Output is JSON.${vaultNote}`,
      `  For a single JSON field, capture the result before extracting its value. Stop if either step fails.`,
      '  ```bash',
      `  field=$(${serviceAccounts[0]?.name} item get ITEM_ID --fields label=notesPlain --reveal 2>/dev/null) &&`,
      '    T=$(jq -er \'.value | strings | select(length > 0)\' <<< "$field")',
      '  ```',
      `  Capture values the same way: \`T=$(${serviceAccounts[0]?.name} read 'op://…' 2>/dev/null)\``,
    );
  }
  if (accounts.length > 0) {
    const list = accounts.map((address) => `\`${address}\``).join(', ');
    const choiceHint = choosing ? ` Choose one this way: ${choosing.replace(/\.?$/, '.')}` : '';
    lines.push(
      `- Accounts: ${list}.${choiceHint}`,
      ...(accounts.length > 1
        ? ['  When an item is not in the first one you try, try the others.']
        : []),
      serviceAccounts.length > 0
        ? '- Only when no service-account command has the item, use plain `op` with\n  `--account <address>` on every call'
        : '- Pass `--account <address>` on every `op` call',
    );
  }
  return lines.join('\n');
}

export function parseOnePasswordAnswers(raw: string, path: string): OnePasswordAnswers {
  const data = JSON.parse(raw) as Partial<OnePasswordAnswers>;
  const valid =
    Array.isArray(data.accounts) &&
    data.accounts.every((address) => typeof address === 'string') &&
    Array.isArray(data.serviceAccounts) &&
    (data.choosing === undefined || typeof data.choosing === 'string');
  if (!valid) {
    throw new Error(
      `${path}: expected accounts as a list of addresses, an optional choosing text and a serviceAccounts list`,
    );
  }
  const answers = data as OnePasswordAnswers;
  for (const { name } of answers.serviceAccounts) {
    const problem = commandNameProblem(name, []);
    if (problem) throw new Error(`${path}: service account command ${name}: ${problem}`);
  }
  return answers;
}
