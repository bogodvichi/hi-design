-- Git repositories and selected branches configured for a workspace.
-- Rows are addressed by id; (workspace, repository, branch) remains the business key.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE IF NOT EXISTS public.workspace_git_refs (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    workspace_id character varying(64) NOT NULL,
    git_url text NOT NULL,
    git_branch_name text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT NOW(),
    updated_at timestamptz NOT NULL DEFAULT NOW(),
    CONSTRAINT workspace_git_refs_unique_key
        UNIQUE (workspace_id, git_url, git_branch_name),
    CONSTRAINT workspace_git_refs_workspace_id_fkey
        FOREIGN KEY (workspace_id)
        REFERENCES public.workspaces(workspace_id)
        ON DELETE CASCADE
);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'postgres') THEN
    ALTER TABLE public.workspace_git_refs OWNER TO postgres;
    ALTER SEQUENCE public.workspace_git_refs_id_seq OWNER TO postgres;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'yapovichi') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON public.workspace_git_refs TO yapovichi;
  END IF;
END;
$$;

COMMENT ON TABLE public.workspace_git_refs IS
  'Git repository and branch references configured for a workspace.';
COMMIT;
