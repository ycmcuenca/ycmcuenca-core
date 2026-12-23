// What a Postgres client printed, made safe for a public workflow log: no row
// data, no connection string and no password.
import { passwordSpellings } from "./postgres-connection.ts";

const removedData = "[row data removed]";
const redacted = "[redacted]";

/**
 * Where the server or the client starts quoting rows. `pg_restore` prints
 * `DETAIL:` and `CONTEXT:`, `pg_dump` prints `detail:`. The values that follow
 * may span lines and look like anything, so nothing after this point is kept.
 * The three labels let through name a statement or introduce the server error.
 */
const rowDataStart =
  /^\s*(?:DETAIL|CONTEXT):|^pg_(?:dump|restore): detail: (?!Error message from server:|Query was:|Command was:)/;

/**
 * A value quoted by the error itself, as in
 * `invalid input syntax for type integer: "…"`. Quoted names of tables and
 * constraints follow other words, so they stay.
 */
const quotedValue = /(ERROR:\s+(?:.*?(?:: |\bvalue ))?)".*$/;

/** Removes row data, the connection string and its password from `text`. */
export function sanitizeDiagnostics(
  text: string,
  connectionString: string,
): string {
  let clean = withoutRowData(text);
  for (const secret of [
    connectionString,
    ...passwordSpellings(connectionString),
  ]) {
    clean = clean.split(secret).join(redacted);
  }
  return clean.replace(/postgres(?:ql)?:\/\/[^\s'"]+/g, redacted);
}

function withoutRowData(text: string): string {
  const kept: string[] = [];
  for (const line of text.split("\n")) {
    if (rowDataStart.test(line)) {
      kept.push(removedData);
      break;
    }
    if (quotedValue.test(line)) {
      kept.push(line.replace(quotedValue, `$1${removedData}`));
      break;
    }
    kept.push(line);
  }
  return kept.join("\n");
}
