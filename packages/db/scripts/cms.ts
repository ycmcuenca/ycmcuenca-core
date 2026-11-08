// The command line for exports, backups and restore checks (design D10), run as
// `bun run cms <command> <path>`. This file reads the environment and nothing
// else reads it: each module below takes its settings as arguments. No command
// prints a connection string or a storage credential, and failures name the
// step that failed.
import { join } from "node:path";
import { Client } from "pg";
import { backupFileNames } from "../src/backup-selection.ts";
import { parseCommand, type CmsCommand } from "../src/cms-cli.ts";
import { countTables, createBackup, writeExport } from "./backup.ts";
import { fetchNewestBackup, uploadBackup } from "./backup-transfer.ts";
import { isMain, requireEnvironment } from "./main.ts";
import { createR2BackupStore, type R2Settings } from "./r2-backup-store.ts";
import { restoreCheck } from "./restore-check.ts";
import { runDump, runRestore } from "./postgres-client.ts";

async function main(): Promise<void> {
  const command = parseCommand(process.argv.slice(2));
  await run(command);
}

async function run(command: CmsCommand): Promise<void> {
  switch (command.name) {
    case "export":
      return exportTo(command.path);
    case "backup":
      return backupTo(command.path);
    case "backup-upload":
      return uploadFrom(command.path);
    case "backup-fetch":
      return fetchInto(command.path);
    case "restore-check":
      return checkRestore(command.path);
  }
}

/** Writes every table as NDJSON, inside one read-only snapshot (design D9). */
async function exportTo(file: string): Promise<void> {
  await withClient(requireEnvironment("DATABASE_URL"), async (client) => {
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    await writeExport(client, file);
    await client.query("COMMIT");
  });
  console.log(`Exported to ${file}.`);
}

/** Writes the dump, the export and the manifest into `directory` (design D3). */
async function backupTo(directory: string): Promise<void> {
  const manifest = await withClient(
    requireEnvironment("DATABASE_URL"),
    (client) =>
      createBackup(client, {
        directory,
        dump: (snapshotId) =>
          runDump(join(directory, backupFileNames.dump), snapshotId),
      }),
  );
  console.log(`Backup written to ${directory} at ${manifest.createdAt}.`);
}

async function uploadFrom(directory: string): Promise<void> {
  const stamp = await uploadBackup(
    createR2BackupStore(readR2Settings()),
    directory,
  );
  console.log(`Uploaded the backup stamped ${stamp}.`);
}

async function fetchInto(directory: string): Promise<void> {
  await fetchNewestBackup(
    createR2BackupStore(readR2Settings()),
    directory,
    new Date(),
  );
  console.log(`Fetched the newest complete backup into ${directory}.`);
}

/** Restores into DATABASE_URL, which `--clean` overwrites (design D10). */
async function checkRestore(directory: string): Promise<void> {
  const connectionString = requireEnvironment("DATABASE_URL");
  await restoreCheck({
    directory,
    restore: runRestore,
    countRestored: () => withClient(connectionString, countTables),
  });
  console.log("Restore check passed: hashes match and row counts agree.");
}

function readR2Settings(): R2Settings {
  return {
    accessKeyId: requireEnvironment("R2_BACKUP_ACCESS_KEY_ID"),
    secretAccessKey: requireEnvironment("R2_BACKUP_SECRET_ACCESS_KEY"),
    endpoint: requireEnvironment("R2_BACKUP_ENDPOINT"),
    bucket: requireEnvironment("R2_BACKUP_BUCKET"),
  };
}

/** Connects, runs `use`, and always closes the connection. */
async function withClient<T>(
  connectionString: string,
  use: (client: Client) => Promise<T>,
): Promise<T> {
  const client = new Client({ connectionString });
  await client.connect();
  try {
    return await use(client);
  } finally {
    await client.end();
  }
}

if (isMain(import.meta.url)) {
  await main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
