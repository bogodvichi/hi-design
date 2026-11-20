-- Workspace names are user-facing labels and may be duplicated. Projects are
-- identified by workspace_id, not by name.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE public.workspaces
  DROP CONSTRAINT IF EXISTS workspaces_owner_username_workspace_name_key;

DROP INDEX IF EXISTS public.workspaces_owner_username_workspace_name_key;
COMMIT;
