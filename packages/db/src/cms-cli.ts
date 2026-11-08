// The arguments of `bun run cms` (design D10). Parsing is pure: it returns a
// command or fails with a message that names the mistake. Nothing here reads
// the environment, and no error echoes a connection string or a credential.

const commandNames = [
  "export",
  "backup",
  "backup-upload",
  "backup-fetch",
  "restore-check",
] as const;

/** One subcommand of `bun run cms` (design D10). */
export type CommandName = (typeof commandNames)[number];

/** A parsed command and the path it works on: a file or a directory. */
export interface CmsCommand {
  readonly name: CommandName;
  readonly path: string;
}

const usage = [
  "Usage: bun run cms <command> <path>",
  "  export <file>        write every table as NDJSON",
  "  backup <dir>         write a dump, an export and a manifest",
  "  backup-upload <dir>  upload a backup to object storage",
  "  backup-fetch <dir>   download the newest complete backup",
  "  restore-check <dir>  restore into DATABASE_URL, overwriting it, and compare counts",
].join("\n");

/**
 * Reads the subcommand and its path from `args`, the arguments after the
 * script name. Fails when the command is missing or unknown, or when it has no
 * path, and the message always carries the usage.
 */
export function parseCommand(args: readonly string[]): CmsCommand {
  const [name, path] = args;
  if (name === undefined) {
    throw new Error(`No command given.\n${usage}`);
  }
  if (!isCommandName(name)) {
    throw new Error(`Unknown command "${name}".\n${usage}`);
  }
  if (path === undefined || path === "") {
    throw new Error(`The ${name} command needs a path.\n${usage}`);
  }
  return { name, path };
}

function isCommandName(name: string): name is CommandName {
  return (commandNames as readonly string[]).includes(name);
}
