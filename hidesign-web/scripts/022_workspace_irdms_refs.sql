-- Store the IRDMS project binding for a workspace. A workspace can reference
-- only one IRDMS project; deleting the workspace removes the binding.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE IF NOT EXISTS public.workspace_irdms_refs (
    workspace_id character varying(64) NOT NULL,
    irdms_project_id text NOT NULL,
    description text NULL,
    created_at timestamptz NOT NULL DEFAULT NOW(),
    updated_at timestamptz NOT NULL DEFAULT NOW(),
    CONSTRAINT workspace_irdms_refs_pkey PRIMARY KEY (workspace_id),
    CONSTRAINT workspace_irdms_refs_workspace_id_fkey
        FOREIGN KEY (workspace_id)
        REFERENCES public.workspaces(workspace_id)
        ON DELETE CASCADE
);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'yapovichi') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON public.workspace_irdms_refs TO yapovichi;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'postgres') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON public.workspace_irdms_refs TO postgres;
  END IF;
END $$;

ALTER TABLE public.workspace_irdms_refs
  ADD COLUMN IF NOT EXISTS description text NULL;

COMMENT ON TABLE public.workspace_irdms_refs IS
  'One IRDMS project reference per workspace. The id/number sent at creation is normalized into irdms_project_id.';
COMMIT;
