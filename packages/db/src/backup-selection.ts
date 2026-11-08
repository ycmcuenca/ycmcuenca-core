// Which backup a restore uses (design D5; spec "The drill notices when backups
// have stopped"). A backup is complete once its manifest exists, because the
// manifest is uploaded last. Everything here is pure: the caller passes the
// listed keys and the current time, so no store or clock is needed to test it.

/** The longest a backup may be before a restore refuses it (spec). */
const maximumAgeHours = 48;
const millisecondsPerHour = 3_600_000;

/** The folder every backup lives under in the bucket (design D5). */
export const backupPrefix = "dumps/";

/** The file names of one backup, the same in the bucket and on disk (design D5). */
export const backupFileNames = {
  dump: "database.dump",
  export: "export.ndjson",
  manifest: "manifest.json",
} as const;

/** The object keys of one backup, one per file (design D5). */
export interface BackupKeys {
  readonly dump: string;
  readonly export: string;
  readonly manifest: string;
}

/**
 * The stamp that names a backup's folder: its UTC time without fractions or
 * colons, so the names sort in time order as plain text.
 */
export function backupStamp(time: Date): string {
  return time
    .toISOString()
    .replace(/\.\d{3}Z$/, "Z")
    .replaceAll(":", "-");
}

/** The keys of the backup stamped `stamp` (design D5). */
export function backupKeys(stamp: string): BackupKeys {
  const folder = `${backupPrefix}${stamp}`;
  return {
    dump: `${folder}/${backupFileNames.dump}`,
    export: `${folder}/${backupFileNames.export}`,
    manifest: `${folder}/${backupFileNames.manifest}`,
  };
}

/**
 * The stamp of the newest complete backup among `keys`. Only a manifest makes a
 * backup complete: a folder without one is an interrupted upload, and a key
 * that is not in a backup folder is not a backup at all. Fails when none is
 * complete, so a restore never starts from nothing.
 */
export function newestComplete(keys: readonly string[]): string {
  const stamps = keys.flatMap(stampOfManifest).sort();
  const newest = stamps.at(-1);
  if (newest === undefined) {
    throw new Error("no backup exists: the bucket holds no complete backup.");
  }
  return newest;
}

/**
 * Refuses a backup created more than 48 hours before `now`, naming its age
 * (spec). Exactly 48 hours is still fresh.
 */
export function assertFresh(createdAt: Date, now: Date): void {
  const ageMilliseconds = now.getTime() - createdAt.getTime();
  if (ageMilliseconds > maximumAgeHours * millisecondsPerHour) {
    const ageHours = (ageMilliseconds / millisecondsPerHour).toFixed(1);
    throw new Error(
      `The newest backup is ${ageHours} hours old; the limit is ${maximumAgeHours} hours.`,
    );
  }
}

/** The stamp in a manifest key, or nothing for any other key. */
function stampOfManifest(key: string): string[] {
  const suffix = `/${backupFileNames.manifest}`;
  if (!key.startsWith(backupPrefix) || !key.endsWith(suffix)) {
    return [];
  }
  const stamp = key.slice(backupPrefix.length, key.length - suffix.length);
  return stamp === "" || stamp.includes("/") ? [] : [stamp];
}
