import { parse, stringify } from 'smol-toml';

type Table = Record<string, unknown>;

const isHeader = (line: string) => /^\s*\[/.test(line);

/**
 * Puts `table` at `[parent.name]` in a TOML document by editing only that table's lines, so the
 * user's comments and the rest of their formatting survive. A table written some other way
 * (dotted keys, an inline table) cannot be cut out safely, so it is an error to fix by hand.
 */
export function upsertTable(doc: string, parent: string, name: string, table: Table): string {
  const block = stringify({ [parent]: { [name]: table } });
  const lines = doc.split('\n');
  const own = `${parent}.${name}`;
  const start = lines.findIndex((line) => line.trim() === `[${own}]`);

  if (start === -1) {
    if ((parse(doc)[parent] as Table | undefined)?.[name] !== undefined) {
      throw new Error(`[${own}] is not written as its own table; edit it by hand`);
    }
    const head = doc.trimEnd();
    return `${head}${head ? '\n\n' : ''}${block}`;
  }

  let stop = start + 1;
  while (
    stop < lines.length &&
    !(isHeader(lines[stop] ?? '') && !(lines[stop] ?? '').trim().startsWith(`[${own}.`))
  ) {
    stop++;
  }
  // Comments right above the next header belong to it.
  while (stop > start + 1 && /^\s*(#.*)?$/.test(lines[stop - 1] ?? '')) stop--;
  return [...lines.slice(0, start), block.trimEnd(), ...lines.slice(stop)].join('\n');
}

export function tableAt(doc: string, parent: string, name: string): Table | undefined {
  return (parse(doc)[parent] as Table | undefined)?.[name] as Table | undefined;
}
