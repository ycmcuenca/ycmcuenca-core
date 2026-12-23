// The runtime role's rights, enforced by the database (spec "The running app
// has least privilege", design D3). The tests run as `cms_runtime`, so a
// successful forbidden statement would be a real hole, not a mock's opinion.
import { sql } from "drizzle-orm";
import type { Client } from "pg";
import { beforeEach, describe, expect, it } from "vitest";
import { checkPrivileges } from "../scripts/check-privileges.ts";
import { backupRole, runtimeRole } from "../scripts/runtime-role.ts";
import { createEntry } from "./index.ts";
import {
  articleInput,
  asBackupRole,
  asRuntimeRole,
  errorCode,
  truncateEntries,
  withMigratorClient,
} from "./test-helpers.ts";

// SQLSTATE 42501: insufficient_privilege, the database refusing a statement.
const insufficientPrivilege = "42501";

beforeEach(truncateEntries);

describe("the runtime role's rights", () => {
  it("refuses to update or delete a revision", async () => {
    const created = await asRuntimeRole((db) =>
      createEntry(db, articleInput()),
    );
    expect(created.ok).toBe(true);

    const updateError = await asRuntimeRole((db) =>
      db.execute(sql`UPDATE revisions SET number = number`),
    ).catch((reason: unknown) => reason);
    expect(errorCode(updateError)).toBe(insufficientPrivilege);

    const deleteError = await asRuntimeRole((db) =>
      db.execute(sql`DELETE FROM revisions`),
    ).catch((reason: unknown) => reason);
    expect(errorCode(deleteError)).toBe(insufficientPrivilege);
  });

  it("refuses to create a table", async () => {
    const error = await asRuntimeRole((db) =>
      db.execute(sql`CREATE TABLE runtime_cannot (id integer)`),
    ).catch((reason: unknown) => reason);
    expect(errorCode(error)).toBe(insufficientPrivilege);
  });

  it("reports only the expected rights on a migrated database", async () => {
    const reports: string[] = [];
    await withMigratorClient(async (client) => {
      expect(await checkPrivileges(client, (line) => reports.push(line))).toBe(
        true,
      );
    });
    expect(reports.length).toBeGreaterThan(0);
    expect(reports.every((line) => line.startsWith("ok"))).toBe(true);
    expect(reports).toContainEqual(
      expect.stringContaining("SELECT on table public.entries"),
    );
  });

  it("reports an extra table right", async () => {
    const reports = await reportsAfterGrant((client) =>
      client.query("GRANT DELETE ON revisions TO cms_runtime"),
    );
    expect(reports).toContainEqual(
      expect.stringContaining(
        "DRIFT  granted  DELETE on table public.revisions",
      ),
    );
  });

  it("reports a column-level right", async () => {
    const reports = await reportsAfterGrant((client) =>
      client.query("GRANT UPDATE (content) ON revisions TO cms_runtime"),
    );
    expect(reports).toContainEqual(
      expect.stringContaining(
        "DRIFT  granted  UPDATE on column public.revisions.content",
      ),
    );
  });

  it("reports TRIGGER and REFERENCES on a table", async () => {
    const reports = await reportsAfterGrant((client) =>
      client.query("GRANT TRIGGER, REFERENCES ON revisions TO cms_runtime"),
    );
    expect(reports).toContainEqual(
      expect.stringContaining(
        "DRIFT  granted  TRIGGER on table public.revisions",
      ),
    );
    expect(reports).toContainEqual(
      expect.stringContaining(
        "DRIFT  granted  REFERENCES on table public.revisions",
      ),
    );
  });

  it("reports CREATE on a database", async () => {
    const reports = await reportsAfterGrant((client) =>
      client.query(
        `DO $$
         BEGIN
           EXECUTE format(
             'GRANT CREATE ON DATABASE %I TO cms_runtime',
             current_database()
           );
         END
         $$`,
      ),
    );
    expect(reports).toContainEqual(
      expect.stringContaining("DRIFT  granted  CREATE on database"),
    );
  });

  it("reports an extra table with every right", async () => {
    const reports = await reportsAfterGrant(async (client) => {
      await client.query("CREATE TABLE runtime_extra (id integer)");
      await client.query("GRANT ALL ON runtime_extra TO cms_runtime");
    });
    expect(reports).toContainEqual(
      expect.stringContaining(
        "DRIFT  granted  SELECT on table public.runtime_extra",
      ),
    );
    expect(reports).toContainEqual(
      expect.stringContaining(
        "DRIFT  granted  DELETE on table public.runtime_extra",
      ),
    );
  });
});

describe("the backup role's rights", () => {
  it("reads every table, including the migration journal", async () => {
    await asBackupRole(async (db) => {
      await db.execute(sql`SELECT count(*) FROM entries`);
      await db.execute(sql`SELECT count(*) FROM revisions`);
      await db.execute(sql`SELECT count(*) FROM drizzle.__drizzle_migrations`);
    });
  });

  it("cannot log in until the owner sets a password", async () => {
    await withMigratorClient(async (client) => {
      const { rows } = await client.query(
        "SELECT rolcanlogin FROM pg_roles WHERE rolname = $1",
        [backupRole],
      );
      expect(rows).toEqual([{ rolcanlogin: false }]);
    });
  });

  it("refuses to write or to create a table", async () => {
    const insertError = await asBackupRole((db) =>
      db.execute(
        sql`INSERT INTO entries (type, slug) VALUES ('article', 'backup-cannot-write')`,
      ),
    ).catch((reason: unknown) => reason);
    expect(errorCode(insertError)).toBe(insufficientPrivilege);

    const deleteError = await asBackupRole((db) =>
      db.execute(sql`DELETE FROM revisions`),
    ).catch((reason: unknown) => reason);
    expect(errorCode(deleteError)).toBe(insufficientPrivilege);

    const createError = await asBackupRole((db) =>
      db.execute(sql`CREATE TABLE backup_cannot (id integer)`),
    ).catch((reason: unknown) => reason);
    expect(errorCode(createError)).toBe(insufficientPrivilege);
  });

  it("reads a table created after the migration", async () => {
    await withMigratorClient(async (client) => {
      await client.query("CREATE TABLE backup_after_migration (id integer)");
      try {
        await asBackupRole(async (db) => {
          await db.execute(sql`SELECT count(*) FROM backup_after_migration`);
        });
      } finally {
        await client.query("DROP TABLE backup_after_migration");
      }
    });
  });

  it("reports only the expected rights on a migrated database", async () => {
    const reports: string[] = [];
    await withMigratorClient(async (client) => {
      expect(
        await checkPrivileges(client, (line) => reports.push(line), backupRole),
      ).toBe(true);
    });
    expect(reports.length).toBeGreaterThan(0);
    expect(reports.every((line) => line.startsWith("ok"))).toBe(true);
    expect(reports).toContainEqual(
      expect.stringContaining("SELECT on table public.entries"),
    );
    expect(reports).toContainEqual(
      expect.stringContaining("SELECT by default on tables in public"),
    );
  });

  it("reports an extra write right", async () => {
    const reports = await reportsAfterGrant(
      (client) => client.query("GRANT INSERT ON revisions TO cms_backup"),
      backupRole,
    );
    expect(reports).toContainEqual(
      expect.stringContaining(
        "DRIFT  granted  INSERT on table public.revisions",
      ),
    );
  });

  it("reports a missing read right", async () => {
    const reports = await reportsAfterGrant(
      (client) => client.query("REVOKE SELECT ON entries FROM cms_backup"),
      backupRole,
    );
    expect(reports).toContainEqual(
      expect.stringContaining("DRIFT  denied  SELECT on table public.entries"),
    );
  });
});

/**
 * Runs the privilege check for `role` after `grant` and rolls the grant back,
 * so the shared local roles are unchanged even when an assertion fails. The
 * check reads the catalog on the same connection, so it sees the uncommitted
 * grant.
 */
async function reportsAfterGrant(
  grant: (client: Client) => Promise<unknown>,
  role: string = runtimeRole,
): Promise<string[]> {
  return withMigratorClient(async (client) => {
    await client.query("BEGIN");
    try {
      await grant(client);
      const reports: string[] = [];
      expect(
        await checkPrivileges(client, (line) => reports.push(line), role),
      ).toBe(false);
      return reports;
    } finally {
      await client.query("ROLLBACK");
    }
  });
}
