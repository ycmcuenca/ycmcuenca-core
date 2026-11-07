# Tasks

## 1. Storage setup (manual)

- [ ] 1.1 **Owner task:** create the private bucket with `bunx wrangler r2 bucket create ycmcuenca-core-backups` (from `apps/admin`), and confirm public access stays off. Verify: `bunx wrangler r2 bucket info ycmcuenca-core-backups` shows the bucket. If R2 is not yet enabled on the account, enable it in the dashboard first.
- [ ] 1.2 **Owner task:** add the rules with `bunx wrangler r2 bucket lifecycle add ycmcuenca-core-backups expire-dumps dumps/ --expire-days 30` and `bunx wrangler r2 bucket lock add ycmcuenca-core-backups lock-dumps dumps/ --retention-days 29`. Verify: `bunx wrangler r2 bucket lifecycle list ycmcuenca-core-backups` and `bunx wrangler r2 bucket lock list ycmcuenca-core-backups` show both.
- [ ] 1.3 **Owner task:** create an Account API token with Object Read & Write, scoped to `ycmcuenca-core-backups` only. Record the access key id, the secret and the S3 endpoint outside the repository, for the last group. Verify: the dashboard shows the one bucket in the token's scope.
- [ ] 1.4 **Owner task:** prove Bun's client against R2 (design D5). With the three values in your shell, run `bun --no-env-file -e 'const c=new Bun.S3Client({accessKeyId:process.env.K,secretAccessKey:process.env.S,endpoint:process.env.E,bucket:"ycmcuenca-core-backups"});await c.write("dumps/smoke.txt","x");console.log((await c.list({prefix:"dumps/"})).contents?.map(o=>o.key));await c.delete("dumps/smoke.txt").catch(e=>console.log("delete refused:",e.code??e.message))'`. Verify: it lists `dumps/smoke.txt` and reports the delete as refused. If the write or the list fails, or the delete succeeds, **stop and tell the agent**: design D5 or D8 must change. The file expires by itself.

## 2. The read-only role

Check: `set -a && . ./.env && set +a && docker compose up -d --wait postgres && bun run db:prepare && bun run --cwd packages/db test:integration src/privileges.integration.test.ts && bun run --cwd packages/db check`

- [x] 2.1 In the Sprint 3 section of `docs/ROADMAP.md`, add a status table like Sprint 2's with a `data-backups` row set to `proposed`, keep `contact-inbox` and `media-uploads` as candidates, and list the order as `data-backups`, `contact-inbox`, `media-uploads`.
- [x] 2.2 Add `backupRole = "cms_backup"` in `packages/db/scripts/runtime-role.ts`, and an idempotent `ensureBackupRole` next to `ensureRuntimeRole` in `packages/db/scripts/ensure-runtime-role.ts`, creating the role `NOLOGIN` and granting it to the current user. Call it from `applyMigrations` in `packages/db/scripts/migrate.ts` before `migrate()`.
- [x] 2.3 Add custom migration `packages/db/migrations/0003_backup-grants.sql` with its `meta/_journal.json` entry, with the grants and default privileges in design D1. Its journal `when` must exceed `1793961242135`, or existing databases skip it.
- [x] 2.4 Make the role a parameter of `collectGrantedRights` and `checkPrivileges` in `packages/db/scripts/check-privileges.ts`. Add the backup role's expected set from the catalog (design D2), and check both roles from `applyMigrations`.
- [x] 2.5 Extend `packages/db/src/privileges.integration.test.ts`: the backup role can read every table, cannot write or create, reads a table created after the migration, and the check reports an extra write right and a missing read right by name.

## 3. Export and backup commands

Check: `set -a && . ./.env && set +a && docker compose up -d --wait postgres && bun run db:prepare && bun run --cwd packages/db test:integration src/backup.integration.test.ts && bun run --cwd packages/db check && bun run --cwd packages/db test src/backup-manifest.test.ts`
Depends: 2

- [x] 3.1 Add `packages/db/scripts/export.ts` (`exportTables`): find the tables in `public` from the catalog, and write one `{"table":…,"row":…}` line per row using `to_jsonb` (design D9).
- [x] 3.2 Add `packages/db/src/backup-manifest.ts` (`buildManifest`, `readManifest`, `compareCounts`): the manifest's type, its parser with Zod (add `zod` `4.6.7` to `packages/db/package.json`, the version `cms-core` pins), and the comparison that names a table whose count differs. Cover the comparison and a bad manifest in `packages/db/src/backup-manifest.test.ts`.
- [x] 3.3 Add `packages/db/scripts/backup.ts` (`createBackup`): the snapshot transaction in design D3, the export, the counts for `public` and `drizzle`, the hashes and the manifest, with the dump passed in as a function so tests can fake it.
- [x] 3.4 Add `packages/db/scripts/postgres-client.ts` (`runDump`, `runRestore`): the `docker compose run` calls in design D4, with `pg_restore --no-owner --no-privileges --clean --if-exists --exit-on-error`. An error names the step and never includes the URL.
- [x] 3.5 Add `packages/db/src/backup.integration.test.ts`: one line per row, a revision with an unknown `schema_v` exports unchanged, a row inserted during the fake dump is absent from the export and the counts, and a failing dump leaves no manifest.

## 4. Store, restore check and command line

Check: `bun run --cwd packages/db test src/backup-selection.test.ts src/cms-cli.test.ts && bun run --cwd packages/db check`
Depends: 3

- [ ] 4.1 Add `packages/db/src/backup-store.ts` (the `BackupStore` port in design D5) and `packages/db/src/backup-selection.ts` (`backupKeys`, `newestComplete`, `assertFresh`). Cover the manifest rule, the 48-hour limit and the empty bucket in `packages/db/src/backup-selection.test.ts`, using a fake store.
- [ ] 4.2 Add `packages/db/scripts/r2-backup-store.ts` implementing `BackupStore` on `Bun.S3Client`, as the only file that imports `bun`. Add `@types/bun` at the exact version matching `packageManager`, and `"bun"` to `types` in `packages/db/tsconfig.json`.
- [ ] 4.3 Add `packages/db/scripts/restore-check.ts` (`restoreCheck`): confirm the hashes, restore, count and compare, failing before the restore on a bad hash.
- [ ] 4.4 Add `packages/db/scripts/cms.ts`, dispatching the subcommands in design D10, with `requireEnvironment` from `packages/db/scripts/main.ts`, and the root `package.json` script `cms`. Keep argument parsing in `packages/db/src/cms-cli.ts`, covered by `packages/db/src/cms-cli.test.ts` (unknown command, missing path).

## 5. Workflows

Check: `docker run --rm -v "$PWD:/repo" -w /repo rhysd/actionlint:1.7.12 .github/workflows/backup.yml .github/workflows/restore-drill.yml .github/workflows/ci.yml`
Depends: 4

- [ ] 5.1 Add `.github/workflows/backup.yml`: the schedule in design D11 and `workflow_dispatch`, top-level `permissions: {}`, one job in the `backups` environment with `contents: read` and a timeout, `persist-credentials: false`, SHA-pinned actions copied from `ci.yml`, then `bun run cms backup` and `bun run cms backup-upload`. Map `DATABASE_URL` from `secrets.NEON_BACKUP_URL`, and set `POSTGRES_PASSWORD: not-used`.
- [ ] 5.2 Add `.github/workflows/restore-drill.yml`: the schedule in design D11 and `workflow_dispatch`, the same job rules, `bun run cms backup-fetch`, a CI-project branch with a 1-hour expiry named `restore-drill-<run id>-<attempt>`, `bun run cms restore-check`, and branch deletion with `if: always()` (design D7). Copy the branch steps from the `database` job.
- [ ] 5.3 Add the round trip to the `database` job in `.github/workflows/ci.yml` after the integration tests (design D6): `bun run cms backup` against the branch's `db_url`, `CREATE DATABASE restore_check` through `docker compose run … psql`, derive that database's URL with `bun --no-env-file -e` and mask it with `::add-mask::`, then `bun run cms restore-check` against it. Never print a URL.

## 6. Settings, documents and release

Check: `bash -n scripts/github/apply-settings.sh && bunx prettier --check README.md docs/ROADMAP.md packages/db/README.md && scripts/docs/check-living-docs.sh`
Depends: 5

- [ ] 6.1 Add a step to `scripts/github/apply-settings.sh`, modelled on the `production` step, that applies the `backups` environment limited to `main` and reports the secrets `NEON_BACKUP_URL`, `R2_BACKUP_ACCESS_KEY_ID` and `R2_BACKUP_SECRET_ACCESS_KEY` and the variables `R2_BACKUP_ENDPOINT` and `R2_BACKUP_BUCKET` by name. Share one function with the `production` step, because that step's globals would otherwise be overwritten.
- [ ] 6.2 Document in `README.md`: the new credentials in the table, the commands from group 1, setting `cms_backup`'s password, running a backup and a drill by hand, how to restore into a Neon branch after a real loss, and that a leftover `restore-drill-*` branch is safe to delete. Add `cms_backup` to the Roles section of `packages/db/README.md`.
- [ ] 6.3 Add to Recurring checks in `docs/ROADMAP.md`: monthly, confirm that the backup schedule is enabled and that backups older than 30 days have gone.
- [ ] 6.4 Add a comment in `apps/admin/wrangler.jsonc` saying that `admin`'s deploy also creates `cms_backup`, run `bun run gen` in `apps/admin`, and commit the comment with any generated change as `feat(admin): create the backup role on deploy`, so release-please proposes the release that runs migration `0003` (P14).

## 7. First production backup (manual)

Phase: after-verify

- [ ] 7.1 **Owner task:** after the merge, merge the `admin` release PR. Verify: the deploy passes, and `\du cms_backup` in the Neon SQL editor shows the role.
- [ ] 7.2 **Owner task:** set `cms_backup`'s password once in the Neon SQL editor (`ALTER ROLE cms_backup LOGIN PASSWORD '…'`, at least 60 bits of entropy). Run `scripts/github/apply-settings.sh`, then set the secrets and variables in the `backups` environment. `NEON_BACKUP_URL` is the unpooled string for `cms_backup`, built from the Neon console. `R2_BACKUP_BUCKET` is `ycmcuenca-core-backups`. Verify: `scripts/github/apply-settings.sh --check` reports no drift.
- [ ] 7.3 **Owner task:** run `backup.yml` by hand from `main`. Verify: the run passes and the dashboard shows three files under one `dumps/<stamp>/`.
- [ ] 7.4 **Owner task:** run `restore-drill.yml` by hand from `main`. Verify: the run passes and shows matching counts, `neon branches list` shows no `restore-drill-*` branch, and the run log contains no connection string.
- [ ] 7.5 **Owner task:** the next morning, check that the scheduled backup ran. Verify: a new `dumps/<stamp>/` exists with the night's date.

## Workflow follow-up

- On archive, record the amendments to I6, I8 and C4 in `docs/DECISIONS.md`, note that I5 is built, with a parking-lot row for backing up originals, and complete the `Backup and restore as a tested process` entry in `docs/SYSTEM_DESIGN.md`.
