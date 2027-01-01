import { capture, withTimeout } from './exec.ts';
import { t } from './ui/locale.ts';

const OPP_TIMEOUT_MS = 60_000;

export const isItemId = (value: string) => /^[a-z2-7]{26}$/i.test(value);

function concealedValue(raw: string): string {
  const parsed = JSON.parse(raw);
  const fields = Array.isArray(parsed) ? parsed : [parsed];
  if (fields.length !== 1 || fields[0]?.type !== 'CONCEALED' || typeof fields[0].value !== 'string')
    return '';
  return fields[0].value.trim();
}

export function referenceError(value: string) {
  if (isItemId(value)) return;
  if (!/^op:\/\/[^/\r\n]+\/[^/\r\n]+\/[^/\r\n]+(?:\/[^/\r\n]+)?$/.test(value))
    return t('Wklej UUID wpisu (26 znaków).', 'Paste the 26-character item UUID.');
}

/** No shell or profile loading. Discard child diagnostics that might echo the secret. */
export async function readOpp(reference: string, signal?: AbortSignal) {
  const invalid = referenceError(reference);
  if (invalid) throw new Error(invalid);
  const byId = isItemId(reference);
  const args = byId
    ? ['item', 'get', reference, '--fields', 'type=concealed', '--format', 'json', '--reveal']
    : ['read', reference];
  let value: string;
  try {
    value = (
      await capture(
        { cmd: 'opp', args },
        { nodePath: false, signal: withTimeout(OPP_TIMEOUT_MS, signal) },
      )
    ).trim();
    if (byId) value = concealedValue(value);
  } catch (error) {
    signal?.throwIfAborted();
    throw new Error(
      error instanceof Error && error.name === 'TimeoutError'
        ? t('Przekroczono czas odczytu opp.', 'Timed out waiting for opp.')
        : t(
            'Nie udało się odczytać klucza. Sprawdź program opp w PATH, UUID, sejf i autoryzację.',
            'Could not read the key. Check the opp executable on PATH, item UUID, vault and authorization.',
          ),
    );
  }
  if (byId && !value)
    throw new Error(
      t(
        'Wpis musi mieć jedno niepuste ukryte pole. Aby wskazać pole, wklej op://sejf/wpis/pole zamiast UUID.',
        'Expected one nonempty concealed field. To select a field, paste op://vault/item/field instead of the UUID.',
      ),
    );
  if (!value || /[\r\n]/.test(value))
    throw new Error(
      t('opp zwrócił pusty lub wielowierszowy klucz.', 'opp returned an empty or multiline key.'),
    );
  return value;
}
