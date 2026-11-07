// The Postgres client commands (design D4): `pg_dump`, `pg_restore` and
// `psql` run in the `postgres` service from `compose.yaml`, so the client
// always matches the server version in use. The connection string travels in
// the child's environment, never on a command line, and no error prints it.
import { spawn } from "node:child_process";
import { createReadStream, createWriteStream } from "node:fs";
import { pipeline } from "node:stream/promises";

/**
 * The start of every command: a one-off container from the pinned `postgres`
 * image, with `DATABASE_URL` forwarded from this process (design D4).
 */
const composeRun = [
  "compose",
  "run",
  "--rm",
  "-T",
  "--no-deps",
  "-e",
  "DATABASE_URL",
  "postgres",
  "sh",
  "-c",
];

/** Where a container command's standard streams go. */
interface ContainerStreams {
  /** A file the child's stdout is written to. Omit to collect it instead. */
  readonly stdoutPath?: string;
  /** A file piped to the child's stdin. */
  readonly stdinPath?: string;
  /** Text written to the child's stdin when no file is piped. */
  readonly input?: string;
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

/** Runs SQL through `psql`, returning its output (used for CI's second database). */
export async function runPsql(sql: string): Promise<string> {
  return runContainer(
    "psql",
    'exec psql --dbname="$DATABASE_URL" --set=ON_ERROR_STOP=1',
    { input: sql },
  );
}

/**
 * Runs `command` in the pinned `postgres` container and returns its stdout. A
 * failure names `step` and carries the child's diagnostics with the connection
 * string removed, so a log line never holds a password.
 */
async function runContainer(
  step: string,
  command: string,
  streams: ContainerStreams = {},
): Promise<string> {
  const child = spawn("docker", [...composeRun, command], {
    stdio: ["pipe", "pipe", "pipe"],
  });

  const output: Buffer[] = [];
  if (streams.stdoutPath === undefined) {
    child.stdout.on("data", (chunk: Buffer) => {
      output.push(chunk);
    });
  }
  let diagnostics = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk: string) => {
    diagnostics += chunk;
  });

  const stdoutDone =
    streams.stdoutPath === undefined
      ? Promise.resolve()
      : pipeline(child.stdout, createWriteStream(streams.stdoutPath));
  const stdinDone =
    streams.stdinPath === undefined
      ? Promise.resolve(child.stdin.end(streams.input ?? ""))
      : pipeline(createReadStream(streams.stdinPath), child.stdin);
  const exitDone = new Promise<number>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code) => {
      resolve(code ?? 1);
    });
  });

  let exitCode: number;
  try {
    [exitCode] = await Promise.all([exitDone, stdoutDone, stdinDone]);
  } catch (error) {
    throw stepFailure(step, `${describe(error)}\n${diagnostics}`);
  }
  if (exitCode !== 0) {
    throw stepFailure(step, diagnostics);
  }
  return Buffer.concat(output).toString("utf8");
}

function stepFailure(step: string, detail: string): Error {
  const clean = redacted(detail).trim();
  const suffix = clean === "" ? "" : `: ${clean}`;
  return new Error(`${step} failed${suffix}`);
}

/** Removes the connection string and its password from any text. */
function redacted(text: string): string {
  const url = process.env.DATABASE_URL;
  let clean = text;
  if (url !== undefined && url !== "") {
    clean = clean.split(url).join("[redacted]");
    for (const password of passwordsOf(url)) {
      clean = clean.split(password).join("[redacted]");
    }
  }
  return clean.replace(/postgres(?:ql)?:\/\/[^\s'"]+/g, "[redacted]");
}

/** The password a URL carries, both as written and decoded. */
function passwordsOf(url: string): string[] {
  try {
    const password = new URL(url).password;
    if (password === "") {
      return [];
    }
    const decoded = decodeURIComponent(password);
    return decoded === password ? [password] : [password, decoded];
  } catch {
    return [];
  }
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Quotes a value for the inner shell, keeping it one argument. */
function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}
