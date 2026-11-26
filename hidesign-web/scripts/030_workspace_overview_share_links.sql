BEGIN;

ALTER TABLE public.share_links
    ALTER COLUMN project_id DROP NOT NULL,
    ALTER COLUMN resource_id DROP NOT NULL,
    ALTER COLUMN version_id DROP NOT NULL,
    ALTER COLUMN html_digest DROP NOT NULL;

-- A row without a task ID shares the live workspace overview.
CREATE UNIQUE INDEX IF NOT EXISTS idx_share_links_workspace_overview
    ON public.share_links (workspace_id) WHERE project_id IS NULL;

COMMIT;
