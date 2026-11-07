# Spec Delta

## ADDED Requirements

### Requirement: Backups deployment environment

The repository SHALL have a `backups` deployment environment that only runs from `main` and holds the backup credentials. The committed settings script SHALL apply it, check it for drift and report whether each credential is set, without reading any value. The credentials SHALL be set by the owner and never committed.

#### Scenario: Environment applied

- **WHEN** the owner runs the settings script on a repository without the environment
- **THEN** the `backups` environment exists afterwards and allows deployments only from `main`

#### Scenario: Branch restriction drift

- **WHEN** the environment's branch restriction is widened by hand and the owner runs the settings script in check mode
- **THEN** it reports the environment as drifted and exits non-zero

#### Scenario: Missing credential

- **WHEN** a backup credential is not set and the owner runs the settings script in check mode
- **THEN** it names the missing credential and exits non-zero

#### Scenario: Run from another branch

- **WHEN** a backup workflow is started by hand from a branch other than `main`
- **THEN** its job cannot access the `backups` environment and fails without reading any credential
