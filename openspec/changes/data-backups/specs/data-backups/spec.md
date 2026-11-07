# Spec Delta

## Purpose

Keeps a tested, restorable copy of the CMS database outside Neon, and gives the owner a portable export of its content as an exit path.

## ADDED Requirements

### Requirement: The export command writes every table as NDJSON

The `cms export` command SHALL write every table in the application schema to one file, one JSON object per line, naming the table and holding the row exactly as stored. Tables SHALL be found from the database, so a new table needs no change to the command.

#### Scenario: Export of a migrated database

- **WHEN** the owner runs the export against a database holding entries and revisions
- **THEN** the file holds one line per row of each table, and each line names its table

#### Scenario: Revision of an unknown schema version

- **WHEN** a stored revision has a schema version the current code cannot read
- **THEN** the export still succeeds and writes that row unchanged

#### Scenario: New table

- **WHEN** a later migration adds a table
- **THEN** the next export includes its rows with no change to the command

### Requirement: A backup captures one consistent moment

The `cms backup` command SHALL produce a database dump, an export and a manifest that all reflect the same database snapshot. The manifest SHALL record the time, the row count of every table in the dump, and the size and SHA-256 hash of each file.

#### Scenario: Write during a backup

- **WHEN** a row is inserted after the backup has started
- **THEN** that row is absent from the dump, the export and the manifest's counts

#### Scenario: Dump fails

- **WHEN** the dump cannot be completed
- **THEN** the command exits non-zero and writes no manifest

### Requirement: A backup runs every night

A scheduled workflow SHALL run a backup once a day and upload it to private object storage. The manifest SHALL be uploaded last, so its presence marks a complete backup. The owner SHALL also be able to start a backup by hand from `main`.

#### Scenario: Nightly run

- **WHEN** the schedule fires
- **THEN** a new dated backup with its dump, export and manifest appears in the bucket

#### Scenario: Interrupted upload

- **WHEN** an upload fails before the manifest is written
- **THEN** the run fails, and that backup is never chosen by a restore

#### Scenario: Failed run

- **WHEN** any step of the nightly run fails
- **THEN** the workflow run is marked as failed

### Requirement: Backups are private and kept for 30 days

Backups SHALL be stored in a bucket with no public access, separate from media. Each object SHALL be refused deletion or overwriting for 29 days and SHALL expire after 30. The credential the workflows use SHALL reach this bucket only.

#### Scenario: Deleting a recent backup

- **WHEN** anyone holding the workflow's credential tries to delete a backup less than 29 days old
- **THEN** the storage service refuses the request

#### Scenario: Old backup

- **WHEN** a backup is older than 30 days
- **THEN** the storage service removes it without any workflow acting

#### Scenario: Another bucket

- **WHEN** the workflow's credential is used against any other bucket
- **THEN** the storage service refuses the request

### Requirement: Secrets stay out of output

No backup or drill command SHALL print a connection string or a storage credential, including when it fails. Backup files SHALL NOT be stored as workflow artifacts.

#### Scenario: Connection fails

- **WHEN** a backup cannot reach the database
- **THEN** the error names the failed step and contains no password

### Requirement: The restore drill proves a backup can be restored

A workflow SHALL run each quarter and on demand. It SHALL restore the newest complete backup into a throwaway database, confirm the file hashes and the row counts against the manifest, and delete the throwaway database, also when a step fails. Any mismatch SHALL fail the run.

#### Scenario: Healthy backup

- **WHEN** the drill restores a complete backup
- **THEN** every table's row count equals the manifest's count and the run succeeds

#### Scenario: Row count differs

- **WHEN** a restored table's row count differs from the manifest
- **THEN** the run fails and names the table

#### Scenario: Damaged file

- **WHEN** a downloaded file's hash differs from the manifest
- **THEN** the run fails before restoring anything

#### Scenario: Throwaway database removed

- **WHEN** the drill finishes, whether it passed or failed
- **THEN** the throwaway database no longer exists

### Requirement: The drill notices when backups have stopped

The drill SHALL fail if the newest complete backup is more than 48 hours old, or if no complete backup exists.

#### Scenario: Schedule stopped

- **WHEN** nightly backups stopped three days ago and the drill runs
- **THEN** the run fails and states the age of the newest backup

#### Scenario: Empty bucket

- **WHEN** the bucket holds no manifest and the drill runs
- **THEN** the run fails and states that no backup exists
