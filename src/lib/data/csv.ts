/** A row of a CSV file: the text in a named column, which must be there and not be empty. */
export type CsvRow = ((column: string) => string) & { line: string };

/** The rows under the heading. A cell in quotes may hold commas, not line breaks. `name` is for the messages. */
export function csvRows(csv: string, name: string): CsvRow[] {
  const [head = [], ...lines] = csv.trim().split(/\r?\n/).map(cells);
  return lines.map((row, i) => {
    const line = `line ${i + 2}`;
    if (row.length !== head.length)
      throw new Error(`${name} ${line}: ${row.length} columns, not ${head.length}`);
    const cell = (column: string) => {
      const value = row[head.indexOf(column)];
      if (!value) throw new Error(`${name} ${line}: no ${column}`);
      return value;
    };
    return Object.assign(cell, { line });
  });
}

const cells = (line: string): string[] =>
  [...`,${line}`.matchAll(/,(?:"((?:[^"]|"")*)"|([^,]*))/g)].map(
    ([, quoted, plain = ""]) => quoted?.replaceAll('""', '"') ?? plain,
  );
