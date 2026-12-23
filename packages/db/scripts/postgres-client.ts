// The Postgres client commands (design D4): `pg_dump` and `pg_restore` run in
// the `postgres` service from `compose.yaml`, so the client always matches the
// server version in use. The connection string travels in the child's
// environment, its password apart from it, and no error prints either one or
// any row data.
import { spawn } from "node:child_process";
import { createReadStream, createWriteStream } from "node:fs";
import { pipeline } from "node:stream/promises";
import { sanitizeDiagnostics } from "../src/client-diagnostics.ts";
import { splitPassword } from "../src/postgres-connection.ts";

/**
 * The start of every command: a one-off container from the pinned `postgres`
 * image, with the named variables forwarded from the child's environment
 * (design D4).
 */
function composeRun(variables: readonly string[]): string[] {
  return [
    "compose",
    "run",
    "--rm",
    "-T",
    "--no-deps",
    ...variables.flatMap((name) => ["-e", name]),
    "postgres",
    "sh",
    "-c",
  ];
}

/** Where a container command's standard streams go. */
interface ContainerStreams {
  /** A file the child's stdout is written to. Omit to collect it instead. */
  readonly stdoutPath?: string;
  /** A file piped to the child's stdin. */
  readonly stdinPath?: string;
}

/**
 * Dumps the database at `snapshotId` into `path` (design D3, D4). The snapshot
 * keeps the dump on the same moment as the export and the counts.
 */
export async function runDump(path: string, snapshotId: string): Promise<void> {
  await runContainer(
    "pg_dump",
    `exec pg_dump --dbname="$DATABASE_URL" --format=custom --snapshot=${shellQuote(snapshotId)}`,
    { stdoutPath: path },
  );
}

/**
 * Restores `path` into the database named by `DATABASE_URL` (design D4). The
 * restore owns nothing and creates no privileges: the dump is data, not a
 * schema owner's plan.
 */
export async function runRestore(path: string): Promise<void> {
  await runContainer(
    "pg_restore",
    'exec pg_restore --dbname="$DATABASE_URL" --no-owner --no-privileges --clean --if-exists --exit-on-error',
    { stdinPath: path },
  );
}

/**
 * Runs `command` in the pinned `postgres` container. A failure names `step` and
 * carries the child's diagnostics, sanitized for a public log.
 */
async function runContainer(
  step: string,
  command: string,
  streams: ContainerStreams,
): Promise<void> {
  const url = process.env.DATABASE_URL ?? "";
  const { connectionString, password } = splitPassword(url);
  const variables =
    password === undefined ? ["DATABASE_URL"] : ["DATABASE_URL", "PGPASSWORD"];
  const child = spawn("docker", [...composeRun(variables), command], {
    stdio: ["pipe", "pipe", "pipe"],
    env: {
      ...process.env,
      DATABASE_URL: connectionString,
      PGPASSWORD: password,
    },
  });

  let diagnostics = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk: string) => {
    diagnostics += chunk;
  });

  let stdoutDone: Promise<void> = Promise.resolve();
  if (streams.stdoutPath === undefined) {
    child.stdout.resume();
  } else {
    stdoutDone = pipeline(child.stdout, createWriteStream(streams.stdoutPath));
  }
  let stdinDone: Promise<void> = Promise.resolve();
  if (streams.stdinPath === undefined) {
    child.stdin.end();
  } else {
    stdinDone = pipeline(createReadStream(streams.stdinPath), child.stdin);
  }
  const exitDone = new Promise<number>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code) => {
      resolve(code ?? 1);
    });
  });

  // Every outcome is awaited: a child that stops reading early breaks the input
  // pipe before it has exited and before its diagnostics have arrived.
  const [exit, ...transfers] = await Promise.allSettled([
    exitDone,
    stdoutDone,
    stdinDone,
  ]);
  const errors = [exit, ...transfers]
    .filter((outcome) => outcome.status === "rejected")
    .map((outcome) => outcome.reason as unknown);
  const exitedCleanly = exit.status === "fulfilled" && exit.value === 0;
  if (exitedCleanly && errors.length === 0) {
    return;
  }
  // After a failed exit a broken pipe is only a symptom, so it is left out.
  const causes = exitedCleanly
    ? errors
    : errors.filter((error) => !isBrokenPipe(error));
  throw stepFailure(
    step,
    [...causes.map(describe), diagnostics].join("\n"),
    url,
  );
}

function stepFailure(
  step: string,
  detail: string,
  connectionString: string,
): Error {
  const clean = sanitizeDiagnostics(detail, connectionString).trim();
  const suffix = clean === "" ? "" : `: ${clean}`;
  return new Error(`${step} failed${suffix}`);
}

function isBrokenPipe(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === "EPIPE";
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Quotes a value for the inner shell, keeping it one argument. */
function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}
