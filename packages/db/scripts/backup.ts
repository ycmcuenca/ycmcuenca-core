// The backup command (design D3): one read-only repeatable-read transaction
// holds the snapshot the dump, the export and the counts all use, so the three
// describe the same moment even while the app keeps writing. The manifest is
// written last, so its presence marks a complete backup (design D5).
import { mkdir, open, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Client } from "pg";
import {
  buildManifest,
  summarizeFile,
  type BackupManifest,
} from "../src/backup-manifest.ts";
import { exportTables } from "./export.ts";

/** The file names a backup directory holds (design D5). */
const dumpFileName = "database.dump";
const exportFileName = "export.ndjson";
const manifestFileName = "manifest.json";

/** The schemas whose row counts the manifest records (design D1, D3). */
type CountedSchema = "public" | "drizzle";

/** What `createBackup` needs from its caller. */
export interface BackupOptions {
  /** The directory the dump, export and manifest are written to. */
  readonly directory: string;
  /**
   * Writes the dump for `snapshotId` into `database.dump`. The command passes
   * `runDump`; a test passes a fake, so no container is needed.
   */
  readonly dump: (snapshotId: string) => Promise<void>;
}

/**
 * Writes a consistent backup into `directory`: `database.dump`,
 * `export.ndjson` and, last, `manifest.json` (design D3, D5). A failure before
 * the manifest leaves no manifest, so no restore can choose a partial backup.
 */
export async function createBackup(
  client: Client,
  { directory, dump }: BackupOptions,
): Promise<BackupManifest> {
  await mkdir(directory, { recursive: true });

  const exportPath = join(directory, exportFileName);
  const counts = await writeSnapshot(client, dump, exportPath);

  const manifest = buildManifest({
    createdAt: new Date().toISOString(),
    counts,
    files: {
      dump: await summarizeFile(join(directory, dumpFileName)),
      export: await summarizeFile(exportPath),
    },
  });
  await writeFile(
    join(directory, manifestFileName),
    `${JSON.stringify(manifest, null, 2)}\n`,
  );
  return manifest;
}

/**
 * Opens the snapshot transaction, runs the dump, writes the export and counts
 * the tables inside it, then commits. Any failure rolls back and propagates,
 * so the caller never reaches the manifest.
 */
async function writeSnapshot(
  client: Client,
  dump: (snapshotId: string) => Promise<void>,
  exportPath: string,
): Promise<BackupManifest["counts"]> {
  try {
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const snapshotId = await exportSnapshot(client);
    await dump(snapshotId);
    await writeExport(client, exportPath);
    const counts = await countTables(client);
    await client.query("COMMIT");
    return counts;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  }
}

async function exportSnapshot(client: Client): Promise<string> {
  const { rows } = await client.query<{ snapshot_id: string }>(
    "SELECT pg_export_snapshot() AS snapshot_id",
  );
  const snapshotId = rows[0]?.snapshot_id;
  if (snapshotId === undefined) {
    throw new Error("Postgres did not export a snapshot.");
  }
  return snapshotId;
}

/** Streams the export to disk, one NDJSON line at a time (design D9). */
export async function writeExport(client: Client, path: string): Promise<void> {
  const file = await open(path, "w");
  try {
    await exportTables(client, async (line) => {
      await file.write(`${line}\n`);
    });
  } finally {
    await file.close();
  }
}

/** Counts every table of every counted schema inside the snapshot. */
export async function countTables(
  client: Client,
): Promise<BackupManifest["counts"]> {
  return {
    public: await countSchema(client, "public"),
    drizzle: await countSchema(client, "drizzle"),
  };
}

async function countSchema(
  client: Client,
  schema: CountedSchema,
): Promise<Record<string, number>> {
  const { rows: tables } = await client.query<{
    table_name: string;
    qualified_name: string;
  }>(
    `SELECT c.relname AS table_name,
            format('%I.%I', n.nspname, c.relname) AS qualified_name
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = $1
        AND c.relkind IN ('r', 'p')
      ORDER BY c.relname`,
    [schema],
  );

  const counts: Record<string, number> = {};
  for (const table of tables) {
    const { rows } = await client.query<{ count: string }>(
      `SELECT count(*) AS count FROM ${table.qualified_name}`,
    );
    counts[table.table_name] = Number(rows[0]?.count ?? 0);
  }
  return counts;
}
