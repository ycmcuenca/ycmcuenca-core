# Spec Delta

## ADDED Requirements

### Requirement: A read-only role backs up the database

A separate database role SHALL be able to read every table and sequence that a backup needs, including the record of applied migrations, and SHALL NOT be able to change any data or schema. A table added by a later migration SHALL be readable by this role with no extra grant. The role SHALL hold no password until the owner sets one.

#### Scenario: Write refused

- **WHEN** the backup role tries to insert, update or delete a row, or to create a table
- **THEN** the database refuses with a permission error

#### Scenario: Whole database readable

- **WHEN** the backup role dumps a migrated database
- **THEN** the dump succeeds and holds every table, including the record of applied migrations

#### Scenario: New table

- **WHEN** a later migration creates a table
- **THEN** the backup role can read it with no further grant

#### Scenario: No login until the owner sets a password

- **WHEN** migrations have created the role on a new database
- **THEN** the role cannot log in
