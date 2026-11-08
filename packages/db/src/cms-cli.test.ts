// The command line is the owner's entry point to backups (design D10), so a
// typo must fail with a message that names it, and no error may carry a secret.
import { describe, expect, it } from "vitest";
import { parseCommand } from "./cms-cli.ts";

describe("parseCommand", () => {
  it("reads a subcommand and its path", () => {
    expect(parseCommand(["backup-fetch", "tmp/backup"])).toEqual({
      name: "backup-fetch",
      path: "tmp/backup",
    });
  });

  it("names an unknown command", () => {
    expect(() => parseCommand(["restore", "tmp/backup"])).toThrow(
      'Unknown command "restore".',
    );
  });

  it("fails when the path is missing", () => {
    expect(() => parseCommand(["export"])).toThrow(
      "The export command needs a path.",
    );
  });

  it("fails when no command is given", () => {
    expect(() => parseCommand([])).toThrow("No command given.");
  });

  it("keeps connection strings and passwords out of its errors", () => {
    const badArguments = [[], ["backup"], ["restore-check", ""]];

    for (const args of badArguments) {
      expect(failureOf(args)).not.toMatch(/:\/\/|password/i);
    }
  });
});

/** The message `parseCommand` fails with, or a failure of the test itself. */
function failureOf(args: readonly string[]): string {
  try {
    parseCommand(args);
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  throw new Error(`parseCommand accepted ${JSON.stringify(args)}`);
}
