// The password leaves the URL before a client tool can put it on a command
// line (design D4), and nothing else about the URL changes.
import { describe, expect, it } from "vitest";
import { passwordSpellings, splitPassword } from "./postgres-connection.ts";

const parameters = "sslmode=require&channel_binding=require&options=a%20b";

describe("splitPassword", () => {
  it("decodes the password and keeps the rest of the URL", () => {
    expect(
      splitPassword(`postgresql://owner:p%40ss@host:5432/cms?${parameters}`),
    ).toEqual({
      connectionString: `postgresql://owner@host:5432/cms?${parameters}`,
      password: "p@ss",
    });
  });

  it("takes a password parameter out of the query", () => {
    expect(
      splitPassword(`postgres://owner@host/cms?password=s3cret&${parameters}`),
    ).toEqual({
      connectionString: `postgres://owner@host/cms?${parameters}`,
      password: "s3cret",
    });
  });

  it("returns no password for a URL without one", () => {
    expect(splitPassword("postgres://owner@host/cms")).toEqual({
      connectionString: "postgres://owner@host/cms",
      password: undefined,
    });
  });

  it.each(["host=db password=s3cret", "postgres://owner:s3cret%zz@host/cms"])(
    "fails without quoting an unusable URL: %#",
    (connectionString) => {
      expect(() => splitPassword(connectionString)).toThrow(/DATABASE_URL/);
      expect(() => splitPassword(connectionString)).not.toThrow(/s3cret/);
    },
  );
});

describe("passwordSpellings", () => {
  it("lists the password as written and decoded, longest first", () => {
    expect(passwordSpellings("postgres://owner:p%40ss@host/cms")).toEqual([
      "p%40ss",
      "p@ss",
    ]);
  });

  it("adds the encoded spelling of a password written plainly", () => {
    expect(passwordSpellings("postgres://owner@host/cms?password=a,b")).toEqual(
      ["a%2Cb", "a,b"],
    );
  });
});
