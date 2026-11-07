## Why

The production database has no backup of its own. Neon Free restores only the last 6 hours, so a mistake noticed the next morning cannot be undone (I8). Inbox messages arrive in the next change, and they cannot be recreated at all. This change comes first in Sprint 3, so the data is protected before the next migrations reach production. It also delivers the exit path that I5 promises.

## What Changes

- A `cms export` command writes every table in `public` as NDJSON (one JSON object per line), as raw rows.
- A `cms backup` command writes a database dump, the export and a manifest from one consistent snapshot of the database. The manifest holds row counts and file hashes.
- A nightly GitHub Actions workflow runs the backup and uploads it to a new private R2 bucket. Objects stay 30 days and are locked against deletion for 29.
- A restore drill workflow runs each quarter and on demand. It restores the newest backup into a throwaway branch of the Neon CI project, compares row counts with the manifest, and fails if the newest backup is older than 48 hours.
- A new SELECT-only database role, `cms_backup`, reads the data. The deploy's privilege check covers it.
- A new `backups` GitHub environment, limited to `main`, holds the credentials. The settings script applies and checks it.
- The CI database job runs a backup and restore round trip, so the path is proven before it merges.

This change amends three decisions, and the owner approved all three during planning:

- **I6:** three database roles instead of two.
- **C4:** R2 originals cannot be rebuilt from Neon. They are not backed up, and the risk is accepted and recorded.
- **I8:** the bucket also gets a deletion lock.

## Capabilities

### New Capabilities

- `data-backups`: the export command, the nightly backup, its storage rules and the restore drill.

### Modified Capabilities

- `content-store`: adds the read-only backup role.
- `deployment`: the deploy's privilege check also covers the backup role.
- `repository-governance`: adds the `backups` environment to the committed settings.
- `ci-checks`: the database check also proves a backup and restore round trip.

## Impact

- **Code:** new scripts in `packages/db/scripts/`, one new migration and a wider `check-privileges.ts`.
- **Workflows:** new `backup.yml` and `restore-drill.yml`, and new steps in the `database` job of `ci.yml`.
- **Settings:** `scripts/github/apply-settings.sh`.
- **Documents:** `README.md` and `docs/ROADMAP.md`.
- **Accounts:** one new R2 bucket and one bucket-scoped key, both created by the owner.
- **Cost:** within R2's free tier, because a dump is small and at most 30 are kept.
- **Release:** `cms_backup` is created when `admin` deploys, so the final owner tasks run after that release.

## Out of Scope

- Backing up R2 originals (parked with a trigger in DECISIONS).
- A backup before each deploy.
- Encrypting dumps beyond R2's own storage encryption.
- Automatic recovery, or restoring into production. The drill only proves that a restore works.
- Importing an export file. `cms export` is an exit path only.
- The `media` and `inbox` tables, which arrive in later changes. Both commands find tables by themselves, so these need no backup code.
