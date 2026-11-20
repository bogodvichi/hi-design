-- Add folder_id to workspace_project_shares so batch-shared projects
-- can record which cloud folder they belong to. Set by the
-- /shared-space/share-batch endpoint when sharing a folder's projects.
--
-- The folder_id is a UUID referencing the folders table. It is nullable
-- because single-project shares (via /shared-space/share) do not carry
-- a folder_id, and existing rows predate this column.

ALTER TABLE workspace_project_shares
    ADD COLUMN IF NOT EXISTS folder_id TEXT;

-- Older deployments created this column as UUID. Converting through text keeps
-- that migration path repeatable while matching the current schema.
ALTER TABLE workspace_project_shares
    ALTER COLUMN folder_id TYPE TEXT USING folder_id::text;

DO $do$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'yapovichi') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON workspace_project_shares TO yapovichi;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'postgres') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON workspace_project_shares TO postgres;
  END IF;
END;
$do$;
