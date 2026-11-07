// The backup manifest (design D3, D5): what a completed backup holds, so a
// restore can prove it is complete. The manifest is written last, so a backup
// without one is incomplete and ignored. It records the time, the row count of
// every table the dump holds, and the size and SHA-256 hash of each file.
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { z } from "zod";

/** The size and SHA-256 hash of one backup file. */
const fileSummary = z.object({
  bytes: z.number().int().nonnegative(),
  sha256: z
    .string()
    .regex(/^[0-9a-f]{64}$/, "must be a lowercase SHA-256 hash"),
});

/** Row counts per table name, for one schema. */
const tableCounts = z.record(z.string(), z.number().int().nonnegative());

/**
 * The manifest's contract. `counts` covers both schemas, so a restored
 * database proves the journal came back too, not just the app's tables.
 */
export const backupManifest = z.object({
  createdAt: z.iso.datetime(),
  counts: z.object({
    public: tableCounts,
    drizzle: tableCounts,
  }),
  files: z.object({
    dump: fileSummary,
    export: fileSummary,
  }),
});

/** A validated backup manifest. */
export type BackupManifest = z.infer<typeof backupManifest>;

/** One backup file's measured size and hash. */
export type FileSummary = z.infer<typeof fileSummary>;

/**
 * Validates the manifest `createBackup` measured. Building the manifest through
 * the schema means an invalid one is never written in the first place.
 */
export function buildManifest(input: BackupManifest): BackupManifest {
  return backupManifest.parse(input);
}

/**
 * Reads a manifest from the JSON text `backup-fetch` downloaded. A bad
 * manifest fails loudly and never half-reads, so no restore starts from it.
 */
export function readManifest(text: string): BackupManifest {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    throw new Error("The backup manifest is not valid JSON.", { cause: error });
  }
  const result = backupManifest.safeParse(value);
  if (!result.success) {
    throw new Error(
      `The backup manifest is invalid: ${z.prettifyError(result.error)}`,
    );
  }
  return result.data;
}

/**
 * The tables whose row count differs between a manifest and a restored
 * database, each named with both counts. An empty list means they agree, so
 * the restore drill can fail naming exactly the table that is wrong.
 */
export function compareCounts(
  expected: BackupManifest["counts"],
  actual: BackupManifest["counts"],
): string[] {
  const differences: string[] = [];
  for (const schema of ["public", "drizzle"] as const) {
    for (const table of tablesOf(expected[schema], actual[schema])) {
      const wanted = expected[schema][table];
      const found = actual[schema][table];
      if (wanted !== found) {
        differences.push(
          `${schema}.${table}: manifest ${describeCount(wanted)}, restored ${describeCount(found)}`,
        );
      }
    }
  }
  return differences;
}

/**
 * The size and SHA-256 hash of a backup file, computed over one stream read so
 * a large dump is never loaded into memory.
 */
export async function summarizeFile(path: string): Promise<FileSummary> {
  const hash = createHash("sha256");
  let bytes = 0;
  for await (const chunk of createReadStream(path)) {
    const buffer = chunk as Buffer;
    bytes += buffer.length;
    hash.update(buffer);
  }
  return { bytes, sha256: hash.digest("hex") };
}

// Every table named on either side, sorted, so a table only one side holds is
// reported too.
function tablesOf(
  expected: Readonly<Record<string, number>>,
  actual: Readonly<Record<string, number>>,
): string[] {
  return [
    ...new Set([...Object.keys(expected), ...Object.keys(actual)]),
  ].sort();
}

function describeCount(count: number | undefined): string {
  return count === undefined ? "none" : String(count);
}
