# Design

## Context

See proposal.md for the motivation and the specs for the required behavior.

Current state, observed on 2026-11-07:

- The database has two tables in `public`, `entries` and `revisions` (`packages/db/src/schema.ts:24,56`). Drizzle keeps its journal in `drizzle.__drizzle_migrations`.
- `applyMigrations` creates `cms_runtime` before it migrates (`packages/db/scripts/migrate.ts:32-33`). The owner sets that role's password once in the Neon SQL editor (`README.md:228-229`).
- `check-privileges.ts` compares `cms_runtime`'s rights with an exact list, and the role is hard-wired (`packages/db/scripts/check-privileges.ts:79-102,150-163`).
- No schedule exists in any workflow. `.github/workflows/ci.yml` has a `database` job that makes a throwaway Neon branch (`ci.yml:225-288`).
- `compose.yaml:14` pins Postgres 18.6 by digest. `ci.yml:78` repeats it.
- `apply-settings.sh` manages the `production` environment and reports its credentials (`scripts/github/apply-settings.sh:299-398`).

### Facts verified (2026-11-07)

| Item                  | Fact                                                                                                                                                                                                                                                        | Source                                                        |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| pg_dump rights        | A role with USAGE on `public` and `drizzle` and SELECT on tables but not sequences fails: `failed to get data for sequence`. With SELECT on sequences it succeeds. The same role's INSERT is refused.                                                       | Scratch test on `postgres:18.6` by digest                     |
| Shared snapshot       | A `REPEATABLE READ READ ONLY` transaction, `pg_export_snapshot()` and `pg_dump --snapshot` restored 2 rows while the source held 3 after a later insert. A count in the same transaction gave 2.                                                            | Scratch test                                                  |
| Restore               | `pg_restore --no-owner --no-privileges --clean --if-exists` into an empty database exits 0 and holds the `drizzle` journal.                                                                                                                                 | Scratch test                                                  |
| Compose run           | `docker compose run --rm -T --no-deps -e DATABASE_URL postgres sh -c …` runs pg_dump 18.6 and passes the variable, with a placeholder `POSTGRES_PASSWORD`. A local Docker 29.8.2 run; the runner has Compose 2.38.2.                                        | Scratch test; `actions/runner-images` Ubuntu2404-Readme       |
| Neon and pg_dump      | Use an unpooled connection string. The client version should match the project's Postgres version.                                                                                                                                                          | neon.com/docs/manage/backups-pg-dump (updated 2026-11-04)     |
| Neon CI branch output | `db_url` is the unpooled string; `db_url_pooled` is separate.                                                                                                                                                                                               | `neondatabase/create-branch-action` README                    |
| R2 tokens             | Object Read & Write can be scoped to chosen buckets, and works only through the S3-compatible API.                                                                                                                                                          | developers.cloudflare.com/r2/api/tokens (read 2026-11-07)     |
| R2 rules              | `wrangler r2 bucket lifecycle add <bucket> [name] [prefix] --expire-days`, `wrangler r2 bucket lock add <bucket> [name] [prefix] --retention-days`. A lock refuses deletion and overwriting. Free tier: 10 GB-month, 1 million class A, 10 million class B. | Local `wrangler --help`; r2/buckets/bucket-locks; r2/pricing  |
| Bun S3                | `Bun.S3Client` works with R2 through `endpoint`, handles multipart for large files and lists up to 1,000 objects by prefix.                                                                                                                                 | Context7 `/oven-sh/bun` (runtime/s3); bun.com/docs/runtime/s3 |
| GitHub schedules      | Run only on the default branch, and are disabled in a public repository after 60 days with no repository activity.                                                                                                                                          | docs.github.com, events that trigger workflows                |

## Goals / Non-Goals

**Goals:**

- A stolen nightly credential cannot change the database and cannot erase recent backups.
- The dump, the export and the manifest always agree.
- The backup path is proven before it merges, not first at night in production.

**Non-Goals:**

- Point-in-time recovery. The recovery point objective is 24 hours.
- A measured recovery time. The drill proves that a restore works, and its run time gives the first estimate.

## Decisions

### D1: A third role that can only read

**Pattern:** [least privilege](../../../docs/SYSTEM_DESIGN.md#least-privilege).

`cms_backup` is created `NOLOGIN` by `applyMigrations`, in the same way as `cms_runtime`. Migration `0003` grants USAGE on `public` and `drizzle`, and SELECT on all their tables and sequences. It also sets `ALTER DEFAULT PRIVILEGES IN SCHEMA public` for tables and sequences, so later tables need no new grant. The scratch test shows that the sequence right is required.

It fits because the nightly secret is the most exposed database credential: it sits in a scheduled job and reads everything, but never needs to write.

Rejected:

- Reuse `NEON_MIGRATOR_URL`: a nightly job would hold schema-owner rights.
- `pg_read_all_data`: a broader right, and not verified on Neon.
- Explicit grants in each later migration: a forgotten grant would break the backup, and default privileges remove that step.

Failure mode: a table made by some other role would not inherit the default. The privilege check finds every table in `public` and `drizzle` from the catalog, so the deploy stops and names the table (D2).

Amends I6.

### D2: One privilege check, driven by a role's expected rights

**Pattern:** [fitness functions](../../../docs/SYSTEM_DESIGN.md#fitness-functions).

`collectGrantedRights` and `checkPrivileges` take the role as a parameter. `cms_runtime` keeps its exact list. For `cms_backup`, the expected set is built from the catalog: USAGE on the two schemas, SELECT on every table and sequence in them, the two default-privilege entries from D1, and nothing else apart from the CONNECT and TEMPORARY rights every role gets through PUBLIC, which `allowedRights` already tolerates. `applyMigrations` checks both roles.

Rejected: a second, separate script, which would duplicate the catalog queries.

### D3: One snapshot for the dump, the export and the counts

**Pattern:** [backup and restore as a tested process](../../../docs/SYSTEM_DESIGN.md#backup-and-restore-as-a-tested-process).

`cms backup` opens a `REPEATABLE READ READ ONLY` transaction and calls `pg_export_snapshot()`. It runs `pg_dump --snapshot=<id>` while that transaction stays open, writes the export and counts rows inside it, then commits and writes the manifest. This is why the counts can be compared exactly once inbox messages arrive at any time.

Rejected:

- Sequential dump and export: a message arriving between them would make the drill fail with a false alarm.
- Counting in the drill only: this proves nothing about what the backup was meant to hold.

Failure mode: the snapshot needs a direct connection. A pooled string fails loudly, and the CI round trip proves this on Neon (D6).

### D4: The dump client comes from `compose.yaml`

`cms backup` and `cms restore-check` run `docker compose run --rm -T --no-deps -e DATABASE_URL postgres sh -c 'exec pg_dump --dbname="$DATABASE_URL" …'`. They write through stdout and read through stdin. The URL travels in the environment, never on the command line.

It fits because the client always matches the server version in use, and Renovate already updates the digest. A workflow sets `POSTGRES_PASSWORD: not-used`, which compose requires but `run` does not use.

Rejected:

- A third copy of the digest.
- An apt install: unpinned, and it adds a package source.

Limit: the URL must be reachable from a container, so the command is not for a database on the host's `127.0.0.1`. Integration tests inject a fake dump, and the CI round trip covers the real one.

### D5: Upload with Bun's S3 client, through a small port

**Pattern:** [hexagonal architecture](../../../docs/SYSTEM_DESIGN.md#hexagonal-architecture-ports-and-adapters).

A `BackupStore` interface offers `put(key, path)`, `list(prefix)` and `get(key, path)`. `r2-backup-store.ts` implements it on `Bun.S3Client`, and it is the only file that imports `bun`. Vitest runs under Node, so tests use a fake store and never load this file.

Keys are `dumps/<UTC stamp>/{database.dump,export.ndjson,manifest.json}`. The manifest goes last, and a backup without one is ignored. At most about 90 keys exist, which is below the 1,000-key listing limit, so no paging is needed.

The owner chose this over the AWS CLI on 2026-11-07. The key has the same scope, no extra tool or digest is needed, and the selection logic can be tested.

Failure mode: the client has not been run against R2 in this repository, so owner task 1.4 proves it before any code depends on it.

### D6: A backup and restore round trip in the CI database job

**Pattern:** [testing the production artifact](../../../docs/SYSTEM_DESIGN.md#testing-the-production-artifact).

After the integration tests, the `database` job runs `cms backup`, creates a second database on the branch and runs `cms restore-check` against it. The new database matters, because `--clean` would otherwise overwrite the branch's own. Neon's owner role may create databases (neon.com/docs/manage/database-access, updated 2026-11-05). It uses the branch's own URL and uploads nothing. Workflows can run only from `main`, so this is the one proof available before merge.

Rejected: trusting the first nightly run. A break would then surface only after merge, with the production secret already in use.

### D7: The drill runs in the CI project

`restore-drill.yml` runs in the `backups` environment, and adds the repository's `NEON_CI_API_KEY`. It makes a branch in the CI project with a 1-hour expiry, and always deletes it.

Rejected: a branch of the production project, which would need a production-wide Neon key in Actions.

Trade-off: production rows, including contact messages later, sit in the CI project for up to an hour. The owner accepted this on 2026-11-07. A pull-request job holding the project key could reach that branch if the two overlapped, so the exposure is limited by time and by the owner being the only contributor. A branch's connection string is never printed.

### D8: Storage rules live on the bucket

**Pattern:** [settings as code](../../../docs/SYSTEM_DESIGN.md#settings-as-code).

An owner task creates the bucket with a 30-day lifecycle rule and a 29-day lock on `dumps/`, and `README.md` records the exact commands. The job therefore needs no cleanup logic. The Object Read & Write key can still try to delete, and the lock is what refuses it.

Rejected: a script applying these two rules, which would be one more script for two one-time commands.

### D9: Raw rows in the export

`cms export` uses `to_jsonb` on each row and never calls `readStoredContent`, which throws on any `schema_v` other than the current one (`packages/cms-core/src/stored-content.ts:37-43`). A backup must not fail because of the data it protects. It reads `public` only, as the journal is internal and the dump has it. A table loads into memory one at a time, which is acceptable under Neon Free's 1 GB limit.

### D10: The command line

A root script `"cms": "bun --no-env-file packages/db/scripts/cms.ts"` dispatches these subcommands:

| Command               | Needs                  | Does                                                         |
| --------------------- | ---------------------- | ------------------------------------------------------------ |
| `export <file>`       | `DATABASE_URL`         | Writes the NDJSON in its own read-only transaction.          |
| `backup <dir>`        | `DATABASE_URL`, Docker | Writes the three files (D3).                                 |
| `backup-upload <dir>` | R2 settings            | Uploads under a new stamped key, manifest last.              |
| `backup-fetch <dir>`  | R2 settings            | Gets the newest complete backup, and fails if it is too old. |
| `restore-check <dir>` | `DATABASE_URL`, Docker | Checks hashes, restores and compares counts.                 |

`--no-env-file` stops Bun loading a developer's `.env`, as the README already requires for production runs. The R2 settings are `R2_BACKUP_ACCESS_KEY_ID` and `R2_BACKUP_SECRET_ACCESS_KEY` (secrets), and `R2_BACKUP_ENDPOINT` and `R2_BACKUP_BUCKET` (variables). In `backup.yml`, `DATABASE_URL` comes from the secret `NEON_BACKUP_URL`.

### D11: Schedules

The backup runs at `17 18 * * *` (18:17 UTC, the small hours in the Neon project's `ap-southeast-1` region, and away from the top of the hour). The drill runs at `41 19 3 1,4,7,10 *`. A failed run reaches the owner through GitHub's own failure email (I9 allows no third-party tool).

## Risks / Trade-offs

- \[GitHub disables schedules after 60 days without repository activity\] → The monthly recurring check in the roadmap catches it. The drill cannot, because its schedule is in the same repository and is disabled too. While schedules are active, the drill's 48-hour check still catches a backup that fails or stops.
- \[A stolen R2 key can read every dump\] → The key is limited to `main` jobs through the environment. Encryption was considered and rejected, because the drill would need the private key in Actions too.
- \[The lock and the lifecycle rule might interact in a way the docs do not state\] → The 29-day lock ends before the 30-day expiry. The monthly check confirms that old backups do expire.
- \[A nightly failure until the owner finishes setup\] → The workflow merges before the role has a password. The final owner tasks follow straight after the release.
- \[R2 originals are not backed up\] → Accepted (C4 amendment). Deleting the media bucket by hand loses originals unless the owner keeps copies. Parked with a trigger.
- \[Dump size grows\] → A database close to Neon Free's 1 GB limit could pass R2's free 10 GB across 30 backups. Today it is far below that, and the monthly usage check (P3) covers storage.

## Migration Plan

1. Owner creates the bucket, its rules and the key (group 1).
2. The pull request merges. Migration `0003` is additive, so the running `admin` is unaffected. `backup.yml` starts failing nightly, because its secrets do not exist yet.
3. The `feat(admin)` release runs the migration and creates `cms_backup` (P14).
4. Owner sets the password and the secrets, then runs a backup and a drill by hand (last group).

Rollback: revert the workflows to stop the runs. The role and its grants stay, and they are harmless (forward-only migrations).

## Open Questions

- How long does a restore take on Neon? The first drill's run time answers this and gives the first recovery time estimate. It changes nothing here.
