// The backup manifest is the contract a restore trusts (design D3, D5), so a
// comparison names the table that differs and a damaged manifest never parses.
import { describe, expect, it } from "vitest";
import {
  buildManifest,
  compareCounts,
  readManifest,
  type BackupManifest,
} from "./backup-manifest.ts";

const manifest: BackupManifest = {
  createdAt: "2026-11-07T18:17:00.000Z",
  counts: {
    public: { entries: 2, revisions: 3 },
    drizzle: { __drizzle_migrations: 3 },
  },
  files: {
    dump: { bytes: 1024, sha256: "a".repeat(64) },
    export: { bytes: 512, sha256: "b".repeat(64) },
  },
};

describe("compareCounts", () => {
  it("names the table whose count differs", () => {
    const restored: BackupManifest["counts"] = {
      public: { entries: 3, revisions: 3 },
      drizzle: { __drizzle_migrations: 3 },
    };

    expect(compareCounts(manifest.counts, restored)).toEqual([
      "public.entries: manifest 2, restored 3",
    ]);
  });

  it("returns nothing when every count agrees", () => {
    expect(compareCounts(manifest.counts, manifest.counts)).toEqual([]);
  });
});

describe("readManifest", () => {
  it("rejects a manifest that does not match the contract", () => {
    const damaged = { ...manifest, files: { export: manifest.files.export } };

    expect(() => readManifest(JSON.stringify(damaged))).toThrow(
      /backup manifest is invalid/,
    );
  });

  it("rejects text that is not JSON", () => {
    expect(() => readManifest("{")).toThrow(/not valid JSON/);
  });

  it("reads back what buildManifest wrote", () => {
    expect(readManifest(JSON.stringify(buildManifest(manifest)))).toEqual(
      manifest,
    );
  });
});
