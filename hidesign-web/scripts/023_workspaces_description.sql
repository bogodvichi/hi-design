-- Store descriptions for normal workspaces. IRDMS descriptions stay on
-- workspace_irdms_refs because they belong to the bound project.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE public.workspaces
  ADD COLUMN IF NOT EXISTS description text NULL;

COMMENT ON COLUMN public.workspaces.description IS
  'User-entered workspace description for normal projects.';
COMMIT;
