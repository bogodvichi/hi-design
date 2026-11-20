-- Support duplicate-IRDMS checks scoped to all workspaces where a user is a
-- member. This is not a global uniqueness constraint because different users
-- may independently associate the same IRDMS project.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

CREATE INDEX IF NOT EXISTS idx_workspace_members_lower_username_workspace
  ON public.workspace_members(LOWER(username), workspace_id);

CREATE INDEX IF NOT EXISTS idx_workspace_irdms_refs_project
  ON public.workspace_irdms_refs(irdms_project_id);
COMMIT;
