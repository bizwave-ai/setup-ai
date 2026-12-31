import { stripVTControlCharacters } from 'node:util';
import { BROWSER_RUNTIME } from './dependencies.ts';
import { messageOf } from './errors.ts';
import type { Log } from './installers/types.ts';
import type { PlannedItem } from './selection.ts';
import { filesDir, sharesInstructions } from './target.ts';
import { t } from './ui/locale.ts';

const MAX_DETAIL_LINES = 100;

type Status = 'installed' | 'available' | 'failed' | 'blocked' | 'interrupted';

export interface Result {
  status: Status;
  reason?: string;
  details: string[];
}

export type Results = Map<PlannedItem, Result>;

export function isComplete(result?: Result) {
  return result?.status === 'installed' || result?.status === 'available';
}

export function cleanDiagnostic(text: string) {
  let message = stripVTControlCharacters(text);
  for (const [name, value] of Object.entries(process.env)) {
    if (value && /(?:TOKEN|PASSWORD|SECRET|API_KEY)$/.test(name))
      message = message.replaceAll(value, '[redacted]');
  }
  return message.replace(/(Bearer\s+)[^\s"']+/gi, '$1[redacted]');
}

function forSameReaders(entry: PlannedItem, provider: PlannedItem) {
  const { target } = entry;
  if (provider.item.id === BROWSER_RUNTIME) return true;
  if (target.scope !== provider.target.scope) return false;
  if (target.scope === 'project') {
    if (entry.target.projectDocument?.shared) return true;
    return target.agent === provider.target.agent;
  }
  if (target.agent !== provider.target.agent) return false;
  if (target.agent === 'claude' && entry.item.id === 'web-search-rule')
    return sharesInstructions(provider.target.dir, target.dir);
  return filesDir(provider.target.dir) === target.dir;
}

export function operationId({ item, target }: PlannedItem) {
  return JSON.stringify([item.id, target.scope, target.agent, target.dir, target.name]);
}

interface Attempt {
  blockers?: ReadonlyMap<PlannedItem, string>;
  signal: AbortSignal;
  run: (entry: PlannedItem, successfulPlugins: ReadonlySet<string>, log: Log) => Promise<void>;
  start: (entry: PlannedItem) => void;
  failed: (entry: PlannedItem, reason: string) => void;
  log: (message: string) => void;
}

/** Preserve completed operations across retries. A rule can be shared by several CCS instances. */
export async function execute(planned: readonly PlannedItem[], results: Results, attempt: Attempt) {
  const visited = new Set<PlannedItem>();
  const visiting = new Set<PlannedItem>();

  async function visit(entry: PlannedItem): Promise<void> {
    if (visited.has(entry) || isComplete(results.get(entry))) return;
    if (visiting.has(entry)) throw new Error(`Dependency cycle: ${entry.item.id}`);
    visiting.add(entry);
    const { successfulPlugins, missing } = await visitProviders(entry, planned, results, visit);
    visiting.delete(entry);
    visited.add(entry);

    if (attempt.signal.aborted) {
      results.set(entry, { status: 'interrupted', details: [] });
      return;
    }
    const block = attempt.blockers?.get(entry);
    if (missing.length || block) {
      const reason = block ?? t('Zablokowano przez ', 'Blocked by ') + missing.join(', ');
      results.set(entry, { status: 'blocked', reason, details: [] });
      attempt.failed(entry, reason);
      return;
    }
    await runAttempt(entry, successfulPlugins, results, attempt);
  }

  for (const entry of planned) await visit(entry);
}

/** Runs what an entry depends on first, and tells which required items did not complete. */
async function visitProviders(
  entry: PlannedItem,
  planned: readonly PlannedItem[],
  results: Results,
  visit: (provider: PlannedItem) => Promise<void>,
) {
  const required = new Set((entry.requiredItems ?? []).map(({ id }) => id));
  const coverage = entry.item.kind === 'files' ? (entry.item.coveredByPlugin ?? []) : [];
  const successfulPlugins = new Set<string>();
  const missing: string[] = [];
  for (const id of new Set([...required, ...coverage.map(({ plugin }) => plugin)])) {
    const providers = planned.filter(
      (p) =>
        p.item.id === id &&
        forSameReaders(entry, p) &&
        (id !== 'test-writing' || p.target.agent === 'claude'),
    );
    for (const provider of providers) await visit(provider);
    if (providers.length && providers.every((p) => isComplete(results.get(p)))) {
      if (providers[0]?.item.kind === 'plugin') successfulPlugins.add(id);
    } else if (required.has(id)) missing.push(id);
  }
  return { successfulPlugins, missing };
}

async function runAttempt(
  entry: PlannedItem,
  successfulPlugins: ReadonlySet<string>,
  results: Results,
  attempt: Attempt,
) {
  const details: string[] = [];
  attempt.start(entry);
  try {
    let changed = false;
    let available = false;
    await attempt.run(entry, successfulPlugins, (line, outcome) => {
      if (outcome === 'unchanged') available = true;
      else if (outcome !== 'info') changed = true;
      const safe = cleanDiagnostic(line);
      details.push(safe);
      if (details.length > MAX_DETAIL_LINES) details.shift();
      attempt.log(safe);
    });

    results.set(entry, { status: available && !changed ? 'available' : 'installed', details });
  } catch (error) {
    const reason = cleanDiagnostic(messageOf(error));
    results.set(entry, {
      status: attempt.signal.aborted ? 'interrupted' : 'failed',
      reason,
      details,
    });
    attempt.failed(entry, reason);
  }
}

/** Evaluate each dependency against the original readers, before removing any provider. */
export function credentialExclusions(
  planned: readonly PlannedItem[],
  skipped: ReadonlySet<PlannedItem>,
  deferred: ReadonlySet<PlannedItem>,
) {
  const excluded = new Set(skipped);
  for (const entry of planned) {
    if (entry.item.id !== 'claude-no-web-fetch') continue;
    if ([...deferred].some((p) => p.item.id === 'firecrawl' && forSameReaders(entry, p)))
      excluded.add(entry);
  }
  for (const provider of excluded) {
    for (const entry of planned) {
      if (
        entry.requiredItems?.some((req) => req.id === provider.item.id) &&
        forSameReaders(entry, provider)
      )
        excluded.add(entry);
    }
  }
  return excluded;
}
