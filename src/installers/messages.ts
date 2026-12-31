import type { WriteResult } from '../fs.ts';
import { t } from '../ui/locale.ts';
import type { Log } from './types.ts';

export function logWrite(log: Log, result: WriteResult, path: string, separator = ': ') {
  const pl = { created: 'utworzono', updated: 'zaktualizowano', unchanged: 'bez zmian' };
  log(t(pl[result], result) + separator + path, result === 'unchanged' ? 'unchanged' : undefined);
}
