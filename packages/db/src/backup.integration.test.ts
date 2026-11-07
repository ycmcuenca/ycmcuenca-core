// The export and the backup against a real database (spec "The export command
// writes every table as NDJSON", "A backup captures one consistent moment",
// design D3, D9). The dump itself is faked, so Docker is not needed; the
// snapshot, the export and the counts run as `cms_backup`, the role the real
// command uses (design D1).
import { createHash } from "node:crypto";
import { access, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Client } from "pg";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createBackup } from "../scripts/backup.ts";
import { exportTables } from "../scripts/export.ts";
import { backupRole } from "../scripts/runtime-role.ts";
import { readManifest } from "./backup-manifest.ts";
import type { BackupManifest } from "./backup-manifest.ts";
import { createEntry } from "./index.ts";
import {
  articleInput,
  asRuntimeRole,
  truncateEntries,
  withMigratorClient,
} from "./test-helpers.ts";

/** One NDJSON line of the export: the table's name and the stored row. */
interface ExportedLine {
  readonly table: string;
  readonly row: Record<string, unknown>;
}

// The table this suite creates and drops, so the shared test database is left
// as the migration made it.
const addedTable = "backup_added_table";

let directory = "";

beforeEach(async () => {
  await truncateEntries();
  await withMigratorClient((client) =>
    client.query(`DROP TABLE IF EXISTS ${addedTable}`),
  );
  directory = await mkdtemp(join(tmpdir(), "content-store-backup-"));
});

afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

describe("exportTables", () => {
  it("writes one line per row, each naming its table", async () => {
    await createStoredEntry("first");
    await createStoredEntry("second");

    const lines = await collectExport();

    expect(lines.filter((line) => line.table === "entries")).toHaveLength(2);
    expect(lines.filter((line) => line.table === "revisions")).toHaveLength(2);
    for (const line of lines) {
      expect(line.row).toHaveProperty("id");
    }
    expect(
      lines
        .filter((line) => line.table === "entries")
        .map((line) => line.row.slug)
        .sort(),
    ).toEqual(["first", "second"]);
  });

  it("exports a revision of an unknown schema version unchanged", async () => {
    const entry = await createStoredEntry("unknown-version");
    const revisionId = await insertUnknownRevision(entry.id);
    const stored = await storedRevision(revisionId);

    const lines = await collectExport();

    const exported = lines.find(
      (line) => line.table === "revisions" && line.row.id === revisionId,
    );
    expect(exported?.row).toEqual(stored);
    expect(exported?.row.schema_v).toBe(99);
  });
});

describe("createBackup", () => {
  it("writes a manifest whose file records match the files", async () => {
    await createStoredEntry("manifest");

    const manifest = await backupWithFakeDump();

    const dump = await readFile(join(directory, "database.dump"));
    const exported = await readFile(join(directory, "export.ndjson"));
    expect(manifest.files.dump.bytes).toBe(dump.length);
    expect(manifest.files.export.bytes).toBe(exported.length);
    expect(manifest.files.export.sha256).toBe(
      createHash("sha256").update(exported).digest("hex"),
    );
    expect(manifest.counts.public).toEqual({ entries: 1, revisions: 1 });
    expect(manifest.counts.drizzle.__drizzle_migrations).toBeGreaterThan(0);
  });

  it("leaves out a row written while the dump runs", async () => {
    await createStoredEntry("before-dump");

    const manifest = await withBackupClient((client) =>
      createBackup(client, {
        directory,
        dump: async () => {
          await writeFakeDump();
          await createStoredEntry("during-dump");
        },
      }),
    );

    const lines = await readExport();
    expect(lines.some((line) => line.row.slug === "during-dump")).toBe(false);
    expect(manifest.counts.public).toEqual({ entries: 1, revisions: 1 });
  });

  it("writes no manifest when the dump fails", async () => {
    await expect(
      withBackupClient((client) =>
        createBackup(client, {
          directory,
          dump: async () => {
            throw new Error("the fake dump failed");
          },
        }),
      ),
    ).rejects.toThrow("the fake dump failed");

    await expect(access(join(directory, "manifest.json"))).rejects.toThrow();
  });

  it("includes a table the migrator adds later", async () => {
    await withMigratorClient(async (client) => {
      await client.query(`CREATE TABLE ${addedTable} (id integer)`);
      await client.query(`INSERT INTO ${addedTable} (id) VALUES (7)`);
    });

    try {
      const manifest = await backupWithFakeDump();
      const lines = await readExport();

      expect(lines).toContainEqual({ table: addedTable, row: { id: 7 } });
      expect(manifest.counts.public[addedTable]).toBe(1);
    } finally {
      await withMigratorClient((client) =>
        client.query(`DROP TABLE ${addedTable}`),
      );
    }
  });
});

/** Runs `work` on a connection as `cms_backup`, the backup command's role. */
async function withBackupClient<T>(
  work: (client: Client) => Promise<T>,
): Promise<T> {
  return withMigratorClient(async (client) => {
    await client.query(`SET ROLE ${backupRole}`);
    return work(client);
  });
}

/** Runs the export as `cms_backup` and returns its parsed lines. */
async function collectExport(): Promise<ExportedLine[]> {
  const lines: string[] = [];
  await withBackupClient((client) =>
    exportTables(client, (line) => {
      lines.push(line);
    }),
  );
  return lines.map((line) => JSON.parse(line) as ExportedLine);
}

async function readExport(): Promise<ExportedLine[]> {
  const text = await readFile(join(directory, "export.ndjson"), "utf8");
  return text
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line) as ExportedLine);
}

async function readBackupManifest(): Promise<BackupManifest> {
  return readManifest(await readFile(join(directory, "manifest.json"), "utf8"));
}

/** A fake dump that writes the file `createBackup` later hashes. */
async function writeFakeDump(): Promise<void> {
  await writeFile(
    join(directory, "database.dump"),
    "a fake dump for the integration test\n",
  );
}

async function backupWithFakeDump(): Promise<BackupManifest> {
  await withBackupClient((client) =>
    createBackup(client, { directory, dump: writeFakeDump }),
  );
  return readBackupManifest();
}

/** Stores one entry and its first revision through the runtime role. */
async function createStoredEntry(slug: string): Promise<{ id: string }> {
  const result = await asRuntimeRole((db) =>
    createEntry(db, articleInput({ slug })),
  );
  if (!result.ok) {
    throw new Error(`The fixture entry "${slug}" was refused.`);
  }
  return { id: result.entry.id };
}

/** Adds a revision the current code cannot read, as a later version would. */
async function insertUnknownRevision(entryId: string): Promise<string> {
  return withMigratorClient(async (client) => {
    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO revisions (entry_id, number, schema_v, content)
       VALUES ($1, 2, 99, '{"note":"unknown"}'::jsonb)
       RETURNING id`,
      [entryId],
    );
    const id = rows[0]?.id;
    if (id === undefined) {
      throw new Error("The database stored no unknown-version revision.");
    }
    return id;
  });
}

/** Reads the revision through `to_jsonb`, the shape the export writes. */
async function storedRevision(
  revisionId: string,
): Promise<Record<string, unknown>> {
  return withMigratorClient(async (client) => {
    const { rows } = await client.query<{ row: Record<string, unknown> }>(
      "SELECT to_jsonb(t) AS row FROM revisions t WHERE t.id = $1",
      [revisionId],
    );
    const row = rows[0]?.row;
    if (row === undefined) {
      throw new Error(`No revision has the id ${revisionId}.`);
    }
    return row;
  });
}
