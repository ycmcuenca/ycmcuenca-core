// A workflow log is public, so a client's diagnostics carry no row data and no
// secret. The samples are what pg_dump and pg_restore 18.6 printed for real
// failures.
import { describe, expect, it } from "vitest";
import { sanitizeDiagnostics } from "./client-diagnostics.ts";

const url = "postgres://owner:p%40ss@host:5432/cms?sslmode=require";

function sanitize(...lines: string[]): string {
  return sanitizeDiagnostics(lines.join("\n"), url);
}

describe("sanitizeDiagnostics", () => {
  it.each([
    [
      "a failing row that spans lines",
      [
        'pg_restore: error: COPY failed for table "t": ERROR:  new row for relation "t" violates check constraint "t_n_check"',
        "DETAIL:  Failing row contains (1, SECRET first",
        "SECRET second, 5).",
        'CONTEXT:  COPY t, line 1: "1\tSECRET first\\nSECRET second\t5"',
      ],
      'violates check constraint "t_n_check"',
    ],
    [
      "a duplicated key",
      [
        'pg_restore: error: could not execute query: ERROR:  could not create unique index "v_k"',
        "DETAIL:  Key (k)=(SECRET) is duplicated.",
        "Command was: CREATE UNIQUE INDEX v_k ON public.v USING btree (k);",
      ],
      'could not create unique index "v_k"',
    ],
    [
      "a column value in the context",
      [
        'pg_restore: error: COPY failed for table "t": ERROR:  value too long for type character varying(3)',
        'CONTEXT:  COPY t, line 1, column note: "SECRET first',
        'SECRET second"',
      ],
      "value too long for type character varying(3)",
    ],
    [
      "a value quoted by the error itself",
      [
        'pg_restore: error: COPY failed for table "t": ERROR:  invalid input syntax for type integer: "SECRET first',
        'SECRET second"',
      ],
      "invalid input syntax for type integer:",
    ],
    [
      "a value out of range",
      [
        'ERROR:  value "SECRET" is out of range for type integer',
        "SECRET trailing",
      ],
      "ERROR:  value",
    ],
    [
      "a detail line with the tool's prefix",
      [
        "pg_restore: error: could not execute query",
        "pg_restore: detail: Failing row contains (SECRET).",
        "SECRET trailing",
      ],
      "could not execute query",
    ],
  ])("drops %s and keeps what failed", (_case, lines, failure) => {
    const clean = sanitize(...lines);

    expect(clean).toContain(failure);
    expect(clean).toContain("[row data removed]");
    expect(clean).not.toContain("SECRET");
  });

  it("keeps a statement that holds no rows", () => {
    const lines = [
      'pg_restore: error: could not execute query: ERROR:  relation "v" already exists',
      "Command was: CREATE TABLE public.v (",
      "    k text",
      ");",
    ];

    expect(sanitize(...lines)).toBe(lines.join("\n"));
  });

  it("keeps the query pg_dump was refused", () => {
    const lines = [
      "pg_dump: error: query failed: ERROR:  permission denied for table t",
      "pg_dump: detail: Query was: LOCK TABLE public.t IN ACCESS SHARE MODE",
    ];

    expect(sanitize(...lines)).toBe(lines.join("\n"));
  });

  it("removes the URL and every spelling of its password", () => {
    const clean = sanitize(
      `could not use ${url}`,
      "password p@ss or p%40ss refused",
      "also postgresql://other:secret@elsewhere/db",
    );

    expect(clean).toBe(
      [
        "could not use [redacted]",
        "password [redacted] or [redacted] refused",
        "also [redacted]",
      ].join("\n"),
    );
  });
});
