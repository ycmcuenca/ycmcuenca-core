// Which backup a restore uses (design D5; spec "The drill notices when backups
// have stopped"). The listing comes from a fake store, so the rules run with no
// bucket and no clock.
import { describe, expect, it } from "vitest";
import {
  assertFresh,
  backupKeys,
  backupPrefix,
  newestComplete,
} from "./backup-selection.ts";
import type { BackupStore } from "./backup-store.ts";

const now = new Date("2026-11-08T18:17:00.000Z");

function fakeStoreWith(keys: readonly string[]): BackupStore {
  return {
    async put() {
      throw new Error("The selection tests never upload.");
    },
    async get() {
      throw new Error("The selection tests never download.");
    },
    async list(prefix) {
      return keys.filter((key) => key.startsWith(prefix));
    },
  };
}

function completeBackupKeys(stamp: string): string[] {
  const keys = backupKeys(stamp);
  return [keys.dump, keys.export, keys.manifest];
}

describe("newestComplete", () => {
  it("ignores a folder without a manifest and keys that are not backups", async () => {
    const store = fakeStoreWith([
      ...completeBackupKeys("2026-11-06T18-17-00Z"),
      "dumps/2026-11-07T18-17-00Z/database.dump",
      "dumps/2026-11-07T18-17-00Z/export.ndjson",
      "dumps/smoke.txt",
    ]);

    expect(newestComplete(await store.list(backupPrefix))).toBe(
      "2026-11-06T18-17-00Z",
    );
  });

  it("chooses the newest complete backup, whatever the listing order", async () => {
    const store = fakeStoreWith([
      ...completeBackupKeys("2026-11-06T18-17-00Z"),
      ...completeBackupKeys("2026-11-08T18-17-00Z"),
      ...completeBackupKeys("2026-11-07T18-17-00Z"),
    ]);

    expect(newestComplete(await store.list(backupPrefix))).toBe(
      "2026-11-08T18-17-00Z",
    );
  });

  it("fails naming that no backup exists when the bucket is empty", async () => {
    const listed = await fakeStoreWith([]).list(backupPrefix);

    expect(() => newestComplete(listed)).toThrow("no backup exists");
  });
});

describe("assertFresh", () => {
  it("accepts a backup exactly 48 hours old", () => {
    const createdAt = new Date(now.getTime() - 48 * 3_600_000);

    expect(() => assertFresh(createdAt, now)).not.toThrow();
  });

  it("refuses a backup 49 hours old and states its age", () => {
    const createdAt = new Date(now.getTime() - 49 * 3_600_000);

    expect(() => assertFresh(createdAt, now)).toThrow(
      "The newest backup is 49.0 hours old",
    );
  });
});
