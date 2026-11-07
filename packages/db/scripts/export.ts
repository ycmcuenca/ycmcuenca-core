// The export (design D9): every table in the application schema as NDJSON,
// one JSON object per line. The tables come from the catalog, so a table a
// later migration adds needs no change here. Rows are read with `to_jsonb` and
// never through `readStoredContent`, because a backup must not fail on data it
// exists to protect.
import type { Client } from "pg";

/** One exported line: the table's name and the row exactly as stored. */
interface ExportLine {
  readonly table: string;
  readonly row: unknown;
}

interface TableRow {
  /** The table's name as the catalog spells it. */
  readonly table_name: string;
  /** The same name quoted where needed, safe to interpolate into SQL. */
  readonly qualified_name: string;
}

/**
 * Writes one line per row of every table in `public`, each shaped
 * `{"table":…,"row":…}` (design D9). `write` decides where the line goes, so
 * the backup can stream it to a file while a test collects it in memory.
 */
export async function exportTables(
  client: Client,
  write: (line: string) => void | Promise<void>,
): Promise<void> {
  for (const table of await exportableTables(client)) {
    const { rows } = await client.query<{ row: unknown }>(
      `SELECT to_jsonb(t) AS row FROM ${table.qualified_name} t`,
    );
    for (const { row } of rows) {
      const line: ExportLine = { table: table.table_name, row };
      await write(JSON.stringify(line));
    }
  }
}

/**
 * The ordinary and partitioned tables in `public`, with names quoted by the
 * database's `format('%I')`, so a mixed-case name cannot break the query.
 */
async function exportableTables(client: Client): Promise<TableRow[]> {
  const { rows } = await client.query<TableRow>(
    `SELECT c.relname AS table_name,
            format('%I.%I', n.nspname, c.relname) AS qualified_name
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public'
        AND c.relkind IN ('r', 'p')
      ORDER BY c.relname`,
  );
  return rows;
}
