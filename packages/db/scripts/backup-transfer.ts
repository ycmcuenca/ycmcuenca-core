// Moves one backup to and from object storage (design D5, D10). The storage is
// passed in as the port, so these functions never load Bun and the command line
// decides which adapter runs.
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { readManifest } from "../src/backup-manifest.ts";
import {
  assertFresh,
  backupFileNames,
  backupKeys,
  backupPrefix,
  backupStamp,
  newestComplete,
} from "../src/backup-selection.ts";
import type { BackupStore } from "../src/backup-store.ts";

/**
 * Uploads the backup in `directory` under a folder stamped with its creation
 * time. The manifest goes last, so an upload that fails earlier leaves a folder
 * that no restore will choose (spec "Interrupted upload"). Returns the stamp.
 */
export async function uploadBackup(
  store: BackupStore,
  directory: string,
): Promise<string> {
  const manifest = readManifest(
    await readFile(join(directory, backupFileNames.manifest), "utf8"),
  );
  const stamp = backupStamp(new Date(manifest.createdAt));
  const keys = backupKeys(stamp);

  await store.put(keys.dump, join(directory, backupFileNames.dump));
  await store.put(keys.export, join(directory, backupFileNames.export));
  await store.put(keys.manifest, join(directory, backupFileNames.manifest));
  return stamp;
}

/**
 * Downloads the newest complete backup into `directory`. The manifest comes
 * first, so a backup that is too old is refused before the large files move.
 */
export async function fetchNewestBackup(
  store: BackupStore,
  directory: string,
  now: Date,
): Promise<void> {
  const keys = backupKeys(newestComplete(await store.list(backupPrefix)));
  await mkdir(directory, { recursive: true });

  const manifestPath = join(directory, backupFileNames.manifest);
  await store.get(keys.manifest, manifestPath);
  const manifest = readManifest(await readFile(manifestPath, "utf8"));
  assertFresh(new Date(manifest.createdAt), now);

  await store.get(keys.dump, join(directory, backupFileNames.dump));
  await store.get(keys.export, join(directory, backupFileNames.export));
}
