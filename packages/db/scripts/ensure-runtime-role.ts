// Creates the runtime and backup roles and gives the runtime role the login the
// app needs (design D1, D3). It runs as the migrator, before the migrations,
// because the grant migration names the roles, and it is idempotent: a second
// run changes nothing.
import { Client } from "pg";
import { backupRole, runtimeRole } from "./runtime-role.ts";

/**
 * Ensures `cms_runtime` exists (NOLOGIN, so it cannot log in until a password
 * is set), that the current user may assume it, and — when `password` is given
 * — that it can log in with that password. Production sets the password by
 * hand once; local runs and CI pass it from the environment. It arrives as an
 * argument, so this module never reads the environment itself (design D3).
 */
export async function ensureRuntimeRole(
  client: Client,
  password: string | undefined,
): Promise<void> {
  await ensureRole(client, runtimeRole);
  if (password !== undefined && password !== "") {
    // A utility statement cannot take a bind parameter, so build the safe
    // literal with `format`'s `%L` and run that (the password never reaches
    // the SQL text unescaped).
    const { rows } = await client.query<{ statement: string }>(
      `SELECT format('ALTER ROLE ${runtimeRole} LOGIN PASSWORD %L', $1::text) AS statement`,
      [password],
    );
    const statement = rows[0]?.statement;
    if (statement === undefined) {
      throw new Error("Could not build the runtime password statement.");
    }
    await client.query(statement);
  }
}

/**
 * Ensures `cms_backup` exists with no login, and that the current user may
 * assume it. It stays NOLOGIN until the owner sets a password by hand, so no
 * new database is reachable through it (design D1).
 */
export async function ensureBackupRole(client: Client): Promise<void> {
  await ensureRole(client, backupRole);
}

/**
 * Creates the role when it is absent and lets the migrator assume it, so tests
 * and the privilege check can run `SET ROLE` (design D1, D3).
 */
async function ensureRole(client: Client, role: string): Promise<void> {
  const existing = await client.query(
    "SELECT 1 FROM pg_roles WHERE rolname = $1",
    [role],
  );
  if (existing.rowCount === 0) {
    await client.query(`CREATE ROLE ${role} NOLOGIN`);
  }
  await client.query(`GRANT ${role} TO CURRENT_USER`);
}
