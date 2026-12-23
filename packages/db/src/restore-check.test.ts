// The restore check trusts nothing it has not compared with the manifest (spec
// "The restore drill proves a backup can be restored").
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { restoreCheck } from "../scripts/restore-check.ts";
import {
  buildManifest,
  summarizeFile,
  type BackupManifest,
} from "./backup-manifest.ts";
import { backupFileNames } from "./backup-selection.ts";

const counts: BackupManifest["counts"] = {
  public: { entries: 2, revisions: 3 },
  drizzle: { __drizzle_migrations: 4 },
};

let directory = "";

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "restore-check-"));
  await writeBackup();
});

afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

describe("restoreCheck", () => {
  it("restores the dump when the files and counts match", async () => {
    const restore = vi.fn(async () => {});

    await restoreCheck({
      directory,
      restore,
      countRestored: async () => counts,
    });

    expect(restore).toHaveBeenCalledWith(join(directory, backupFileNames.dump));
  });

  it.each([backupFileNames.dump, backupFileNames.export])(
    "refuses a damaged %s before anything is restored",
    async (name) => {
      // The same size, so only the hash can tell.
      await writeFile(join(directory, name), "x".repeat(name.length));
      const restore = vi.fn(async () => {});

      await expect(
        restoreCheck({ directory, restore, countRestored: async () => counts }),
      ).rejects.toThrow(`${name} does not match the manifest`);
      expect(restore).not.toHaveBeenCalled();
    },
  );

  it("names the table whose restored row count differs", async () => {
    await expect(
      restoreCheck({
        directory,
        restore: async () => {},
        countRestored: async () => ({
          ...counts,
          public: { entries: 2, revisions: 1 },
        }),
      }),
    ).rejects.toThrow("public.revisions: manifest 3, restored 1");
  });
});

// Each file holds its own name, which is enough to hash.
async function writeBackup(): Promise<void> {
  const dump = join(directory, backupFileNames.dump);
  const exported = join(directory, backupFileNames.export);
  await writeFile(dump, backupFileNames.dump);
  await writeFile(exported, backupFileNames.export);
  const manifest = buildManifest({
    createdAt: "2026-11-07T18:17:00.000Z",
    counts,
    files: {
      dump: await summarizeFile(dump),
      export: await summarizeFile(exported),
    },
  });
  await writeFile(
    join(directory, backupFileNames.manifest),
    JSON.stringify(manifest),
  );
}
