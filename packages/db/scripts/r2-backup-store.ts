// The R2 adapter for the backup store port (design D5). It is the only file that
// imports Bun, so the unit tests, which run under Node, never load it. Its
// settings arrive as arguments, as the runtime password does in
// ensure-runtime-role.ts, so this module never reads the environment (design D3).
import type { BackupStore } from "../src/backup-store.ts";

/** The bucket and the bucket-scoped key that reach it (design D5, D8). */
export interface R2Settings {
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  readonly endpoint: string;
  readonly bucket: string;
}

/** Builds the port on Bun's S3 client, pointed at R2's S3-compatible endpoint. */
export function createR2BackupStore(settings: R2Settings): BackupStore {
  const client = new Bun.S3Client(settings);
  return {
    async put(key, path) {
      await client.write(key, Bun.file(path));
    },
    async list(prefix) {
      const listing = await client.list({ prefix });
      return (listing.contents ?? []).map((object) => object.key);
    },
    async get(key, path) {
      await Bun.write(path, client.file(key));
    },
  };
}
