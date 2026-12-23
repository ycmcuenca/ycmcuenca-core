// The order of the transfers is what makes an interrupted or stale backup
// harmless (design D5; spec "Interrupted upload"). A fake store records it.
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fetchNewestBackup, uploadBackup } from "../scripts/backup-transfer.ts";
import type { BackupManifest } from "./backup-manifest.ts";
import { backupFileNames, backupKeys } from "./backup-selection.ts";
import type { BackupStore } from "./backup-store.ts";

const createdAt = "2026-11-07T18:17:00.000Z";
const keys = backupKeys("2026-11-07T18-17-00Z");

const manifest: BackupManifest = {
  createdAt,
  counts: { public: {}, drizzle: {} },
  files: {
    dump: { bytes: 1, sha256: "a".repeat(64) },
    export: { bytes: 1, sha256: "b".repeat(64) },
  },
};

let directory = "";

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "backup-transfer-"));
  await writeFile(
    join(directory, backupFileNames.manifest),
    JSON.stringify(manifest),
  );
});

afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

describe("uploadBackup", () => {
  it("uploads the manifest last", async () => {
    const { store, uploaded } = fakeStore();

    await uploadBackup(store, directory);

    expect(uploaded).toEqual([keys.dump, keys.export, keys.manifest]);
  });

  it.each([keys.dump, keys.export])(
    "uploads no manifest when %s fails",
    async (failingKey) => {
      const { store, uploaded } = fakeStore({ failingKey });

      await expect(uploadBackup(store, directory)).rejects.toThrow(
        "upload failed",
      );
      expect(uploaded).not.toContain(keys.manifest);
    },
  );
});

describe("fetchNewestBackup", () => {
  it("downloads the manifest, then the files of a fresh backup", async () => {
    const { store, downloaded } = fakeStore();

    await fetchNewestBackup(store, directory, hoursAfterCreation(1));

    expect(downloaded).toEqual([keys.manifest, keys.dump, keys.export]);
  });

  it("refuses a stale backup before downloading the dump and export", async () => {
    const { store, downloaded } = fakeStore();

    await expect(
      fetchNewestBackup(store, directory, hoursAfterCreation(49)),
    ).rejects.toThrow("49.0 hours old");
    expect(downloaded).toEqual([keys.manifest]);
  });
});

function hoursAfterCreation(hours: number): Date {
  return new Date(Date.parse(createdAt) + hours * 3_600_000);
}

function fakeStore({ failingKey }: { failingKey?: string } = {}) {
  const uploaded: string[] = [];
  const downloaded: string[] = [];
  const store: BackupStore = {
    async put(key) {
      if (key === failingKey) {
        throw new Error("upload failed");
      }
      uploaded.push(key);
    },
    async list() {
      return [keys.manifest];
    },
    async get(key, path) {
      downloaded.push(key);
      await writeFile(path, JSON.stringify(manifest));
    },
  };
  return { store, uploaded, downloaded };
}
