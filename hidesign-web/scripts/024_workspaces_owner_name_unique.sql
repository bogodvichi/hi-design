-- Workspace names are labels. Different workspaces may intentionally use the
-- same name, and identity is always workspace_id.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE public.workspaces
  DROP CONSTRAINT IF EXISTS workspaces_owner_username_workspace_name_key;

DROP INDEX IF EXISTS public.workspaces_owner_username_workspace_name_key;
COMMIT;
