-- The same owner cannot create two workspaces with the same name, whether
-- the workspace is IRDMS-bound or a normal project.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

CREATE UNIQUE INDEX IF NOT EXISTS workspaces_owner_username_workspace_name_key
    ON public.workspaces(owner_username, workspace_name);

COMMENT ON INDEX public.workspaces_owner_username_workspace_name_key IS
  'Enforces unique workspace names per owner across IRDMS and normal workspaces.';
COMMIT;
