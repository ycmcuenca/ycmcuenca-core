// The restore check (design D10; spec "The restore drill proves a backup can be
// restored"). It confirms the hashes of the backup's files against its manifest,
// restores the dump, then compares the restored row counts. A bad hash fails
// before anything is restored, so a damaged file never reaches the database.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  compareCounts,
  readManifest,
  summarizeFile,
  type BackupManifest,
  type FileSummary,
} from "../src/backup-manifest.ts";
import { backupFileNames } from "../src/backup-selection.ts";

/** What `restoreCheck` needs from its caller. */
export interface RestoreCheckOptions {
  /** The directory that holds the backup's files and manifest. */
  readonly directory: string;
  /**
   * Restores the dump at `dumpPath` into the target database. The command
   * passes `runRestore`; the target is overwritten, so the caller names it.
   */
  readonly restore: (dumpPath: string) => Promise<void>;
  /** Counts the rows of the restored database, per table and schema. */
  readonly countRestored: () => Promise<BackupManifest["counts"]>;
}

/**
 * Checks the backup in `directory` and fails naming what differs: a file whose
 * size or hash differs from the manifest, or a table whose restored row count
 * differs from it.
 */
export async function restoreCheck({
  directory,
  restore,
  countRestored,
}: RestoreCheckOptions): Promise<void> {
  const manifest = readManifest(
    await readFile(join(directory, backupFileNames.manifest), "utf8"),
  );
  await confirmFile(directory, backupFileNames.dump, manifest.files.dump);
  await confirmFile(directory, backupFileNames.export, manifest.files.export);

  await restore(join(directory, backupFileNames.dump));

  const differences = compareCounts(manifest.counts, await countRestored());
  if (differences.length > 0) {
    throw new Error(
      `The restored row counts differ from the manifest: ${differences.join("; ")}`,
    );
  }
}

async function confirmFile(
  directory: string,
  name: string,
  expected: FileSummary,
): Promise<void> {
  const actual = await summarizeFile(join(directory, name));
  if (actual.bytes !== expected.bytes || actual.sha256 !== expected.sha256) {
    throw new Error(
      `${name} does not match the manifest; nothing was restored.`,
    );
  }
}
