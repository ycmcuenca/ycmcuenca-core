// The client commands against a stand-in `docker` on the PATH, so no container
// is needed: what reaches the command line, what reaches the environment and
// what a failure says (design D4).
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runDump, runRestore } from "../scripts/postgres-client.ts";

let directory = "";

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "postgres-client-"));
  vi.stubEnv("PATH", `${directory}${delimiter}${process.env.PATH ?? ""}`);
  vi.stubEnv("PGPASSWORD", undefined);
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(directory, { recursive: true, force: true });
});

describe("runDump", () => {
  it("passes the password in the environment and never as an argument", async () => {
    vi.stubEnv(
      "DATABASE_URL",
      "postgres://owner:p%40ss@host/cms?sslmode=require",
    );
    await installDocker(recordInvocation);

    await runDump(join(directory, "database.dump"), "snapshot-1");

    const argumentsSeen = await readRecord("arguments");
    expect(argumentsSeen).toContain("-e\nPGPASSWORD\n");
    expect(argumentsSeen).not.toMatch(/p@ss|p%40ss/);
    expect(await readRecord("environment")).toBe(
      "postgres://owner@host/cms?sslmode=require\np@ss\n",
    );
    expect(process.env.DATABASE_URL).toContain("p%40ss");
  });

  it("forwards no password variable for a URL without one", async () => {
    vi.stubEnv("DATABASE_URL", "postgres://owner@host/cms");
    await installDocker(recordInvocation);

    await runDump(join(directory, "database.dump"), "snapshot-1");

    expect(await readRecord("arguments")).not.toContain("PGPASSWORD");
  });
});

describe("runRestore", () => {
  it("reports the client's error when it stops reading its input early", async () => {
    vi.stubEnv("DATABASE_URL", "postgres://owner:s3cret@host/cms");
    // Closes stdin, then reports late, as a client behind a container may.
    await installDocker(`
      exec 0<&-
      sleep 0.5
      echo 'pg_restore: error: the archive is refused' >&2
      echo 'DETAIL:  Key (k)=(SECRET) s3cret' >&2
      exit 1
    `);
    const dump = join(directory, "database.dump");
    await writeFile(dump, Buffer.alloc(8 * 1024 * 1024));

    const failure = await runRestore(dump).then(
      () => "no failure",
      (error: Error) => error.message,
    );

    expect(failure).toBe(
      "pg_restore failed: pg_restore: error: the archive is refused\n[row data removed]",
    );
  });

  it("fails when the input file cannot be read", async () => {
    vi.stubEnv("DATABASE_URL", "postgres://owner:s3cret@host/cms");
    await installDocker("cat >/dev/null");

    await expect(runRestore(join(directory, "absent.dump"))).rejects.toThrow(
      /pg_restore failed: ENOENT/,
    );
  });
});

const recordInvocation = `
  printf '%s\\n' "$@" > "$(dirname "$0")/arguments"
  printf '%s\\n%s\\n' "$DATABASE_URL" "$PGPASSWORD" > "$(dirname "$0")/environment"
`;

async function installDocker(script: string): Promise<void> {
  const path = join(directory, "docker");
  await writeFile(path, `#!/bin/sh\n${script}\n`);
  await chmod(path, 0o755);
}

async function readRecord(name: string): Promise<string> {
  return readFile(join(directory, name), "utf8");
}
