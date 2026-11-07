-- The backup role's read-only grants (design D1, I6). The role itself is
-- created by scripts/ensure-runtime-role.ts before migrations run, because a
-- migration cannot name a role that does not exist yet. `cms_backup` reads
-- everything and writes nothing.
GRANT USAGE ON SCHEMA public TO cms_backup;
--> statement-breakpoint

-- The migrator's journal lives in `drizzle`, and a dump that cannot read it
-- cannot be restored into a working database.
GRANT USAGE ON SCHEMA drizzle TO cms_backup;
--> statement-breakpoint

-- A dump needs SELECT on tables and sequences alike: without the sequence
-- right, pg_dump fails with "failed to get data for sequence" (design D1).
GRANT SELECT ON ALL TABLES IN SCHEMA public TO cms_backup;
--> statement-breakpoint

GRANT SELECT ON ALL SEQUENCES IN SCHEMA public TO cms_backup;
--> statement-breakpoint

GRANT SELECT ON ALL TABLES IN SCHEMA drizzle TO cms_backup;
--> statement-breakpoint

GRANT SELECT ON ALL SEQUENCES IN SCHEMA drizzle TO cms_backup;
--> statement-breakpoint

-- A table or sequence that a later migration creates in `public` is readable
-- with no further grant, so a forgotten grant cannot break a backup (D1).
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO cms_backup;
--> statement-breakpoint

ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON SEQUENCES TO cms_backup;
