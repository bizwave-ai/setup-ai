import { join } from 'node:path';
import { readIfExists } from './fs.ts';

export const COLLEGIUM_PLUGIN = 'collegium@cc-toolkit';
export const BACKENDS = ['codex', 'omp'] as const;
export type Backend = (typeof BACKENDS)[number];
export type BackendValues = Partial<Record<Backend, boolean>>;

export interface CollegiumPlan {
  changes: BackendValues;
  pending: Partial<Record<Backend, boolean | 'later'>>;
}

export async function savedCollegium(dir: string): Promise<BackendValues> {
  const raw = await readIfExists(join(dir, 'settings.json'));
  const options = raw && JSON.parse(raw.toString()).pluginConfigs?.[COLLEGIUM_PLUGIN]?.options;
  const values: BackendValues = {};
  for (const key of BACKENDS) if (typeof options?.[key] === 'boolean') values[key] = options[key];
  return values;
}
