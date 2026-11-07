# Spec Delta

## MODIFIED Requirements

### Requirement: Runtime privileges are checked on deploy

After migrations and before the upload, a deploy of `admin` SHALL check that the runtime database role has exactly the expected rights and that the backup role has read access only, covering every table and sequence it must read, and SHALL stop if either differs.

#### Scenario: Privilege drift

- **WHEN** the runtime role was granted an extra right by hand and `admin` is deployed
- **THEN** the run fails before the upload and names the unexpected right

#### Scenario: Backup role can write

- **WHEN** the backup role was granted a write right by hand and `admin` is deployed
- **THEN** the run fails before the upload and names the unexpected right

#### Scenario: Backup role cannot read a table

- **WHEN** the backup role lacks read access to a table and `admin` is deployed
- **THEN** the run fails before the upload and names the table
