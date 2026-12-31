import type { WriteResult } from '../fs.ts';
import { t } from '../ui/locale.ts';
import type { Log } from './types.ts';

export function logWrite(log: Log, result: WriteResult, path: string, separator = ': ') {
  const pl = { created: 'utworzono', updated: 'zaktualizowano', unchanged: 'bez zmian' };
  log(t(pl[result], result) + separator + path, result === 'unchanged' ? 'unchanged' : undefined);
}

export function logRegistered(log: Log, name: string) {
  log(t(`Serwer ${name} jest już zarejestrowany.`, `${name} is already registered`), 'unchanged');
}

export function logRegistration(log: Log, name: string, replaced: boolean, path: string) {
  log(
    t(
      `${replaced ? 'Zaktualizowano' : 'Zarejestrowano'} ${name} w ${path}`,
      `${replaced ? 'updated' : 'registered'} ${name} in ${path}`,
    ),
  );
}
