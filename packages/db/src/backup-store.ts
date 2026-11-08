// The storage port the backup upload and fetch depend on (design D5). The
// S3-compatible adapter lives in scripts/r2-backup-store.ts, the only file that
// imports Bun, so this port and the tests never load it.

/** Object storage for backups, one object per file (design D5). */
export interface BackupStore {
  /** Uploads the local file at `path` as the object `key`. */
  put(key: string, path: string): Promise<void>;
  /** Lists the keys that start with `prefix`. */
  list(prefix: string): Promise<string[]>;
  /** Downloads the object `key` into the local file at `path`. */
  get(key: string, path: string): Promise<void>;
}
