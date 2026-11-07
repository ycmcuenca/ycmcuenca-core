# Spec Delta

## ADDED Requirements

### Requirement: The database check proves a backup can be restored

The database check SHALL run the backup command against its throwaway branch, restore the result into a second empty database on that branch and confirm the row counts against the manifest. It SHALL use no production credential and SHALL upload nothing.

#### Scenario: Migration breaks the backup

- **WHEN** a pull request adds a schema object that the dump or the restore cannot handle
- **THEN** the database check fails and names the failing step

#### Scenario: Backup round trip passes

- **WHEN** the backup and restore succeed and the counts match
- **THEN** the step passes and no backup file leaves the job
