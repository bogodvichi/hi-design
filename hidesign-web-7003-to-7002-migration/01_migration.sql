-- =====================================================================
-- hidesign-web: 7003 (old) -> 7002 (new) schema parity migration
--
-- Target database : hidesign-offical   (service 7003, E:\platform\hidesign-web-offical)
-- Reference       : hidesign           (service 7002, D:\platform\hidesign-web)
-- Server          : PostgreSQL 11, 10.15.68.104:5432
--
-- Properties:
--   * Pure SQL. No psql meta-commands, so psql / pgAdmin / DBeaver all work.
--   * Single transaction: any failure rolls the whole file back.
--   * Idempotent: safe to re-run, no duplicates, no data loss.
--   * Additive only: no DROP, no column removal, no ownership change.
--   * Safe for the currently running 0.21.7 code: every change is either a
--     new object or a relaxation (NOT NULL -> nullable).
--
-- Run as the application role (yapovichi) if possible:
--   psql -h 10.15.68.104 -p 5432 -U yapovichi -d hidesign-offical \
--        -v ON_ERROR_STOP=1 -f 01_migration.sql
-- Do NOT pass psql -1 (the file manages its own transaction).
-- Never run this against the 7002 database; the preflight block refuses it.
--
-- Intentionally NOT done by this script (see README.md for the reasoning):
--   * table ownership / ACL changes on existing tables
--   * 029_hidesign_app_privileges.sql
--   * project_comments.seq default (7003 keeps project_comments_app_seq)
--   * renaming idx_community_publisher_profiles_avatar_stable
--   * resource_name_registry backfill (7003 is already complete: 35 skill + 5 mcp = 40 rows)
-- =====================================================================

BEGIN;

SET LOCAL search_path = public, pg_catalog;
SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '120s';

-- ---------------------------------------------------------------------
-- 0. Preflight: refuse to run anywhere unexpected, and verify the
--    prerequisites the migration depends on.
-- ---------------------------------------------------------------------
DO $preflight$
DECLARE
  v_db      text := current_database();
  v_missing text;
BEGIN
  IF v_db IN ('hidesign', 'hidesign-web') THEN
    RAISE EXCEPTION 'REFUSED: connected to "%", which is the 7002 database. This script only migrates the 7003 database.', v_db;
  END IF;

  IF v_db NOT IN ('hidesign-offical', 'hidesign-web-offical') THEN
    RAISE EXCEPTION 'REFUSED: unexpected database "%". Expected hidesign-offical (the 7003 database).', v_db;
  END IF;

  SELECT string_agg(t, ', ') INTO v_missing
  FROM unnest(ARRAY[
    'workspaces', 'workspace_members', 'share_links', 'resources',
    'resource_refs', 'team_projects', 'community_plugins'
  ]) AS t
  WHERE to_regclass('public.' || t) IS NULL;

  IF v_missing IS NOT NULL THEN
    RAISE EXCEPTION 'REFUSED: base tables missing: %', v_missing;
  END IF;

  IF to_regprocedure('public.update_updated_at()') IS NULL THEN
    RAISE EXCEPTION 'REFUSED: function public.update_updated_at() is missing.';
  END IF;

  IF to_regprocedure('public.gen_random_uuid()') IS NULL THEN
    RAISE EXCEPTION 'REFUSED: public.gen_random_uuid() is missing (pgcrypto not installed in public).';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.share_links
    WHERE project_id IS NULL
    GROUP BY workspace_id
    HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION 'REFUSED: share_links already has duplicate workspace_id rows with project_id IS NULL; the unique overview index cannot be created.';
  END IF;

  RAISE NOTICE 'Preflight passed on database "%" as user "%".', v_db, current_user;
END
$preflight$;

-- ---------------------------------------------------------------------
-- 1. workspaces.description (new nullable column, added last like 7002)
-- ---------------------------------------------------------------------
ALTER TABLE public.workspaces ADD COLUMN IF NOT EXISTS description text;

COMMENT ON COLUMN public.workspaces.description IS 'User-entered workspace description for normal projects.';

-- ---------------------------------------------------------------------
-- 2. community_user_organizations (community publication department gate)
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.community_user_organizations (
  username        text        NOT NULL,
  department_id   text        NOT NULL,
  department_name text        NOT NULL,
  verified_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT community_user_organizations_pkey PRIMARY KEY (username)
);

-- ---------------------------------------------------------------------
-- 3. community_resource_migrations (community migration audit trail)
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.community_resource_migrations (
  resource_id            text        NOT NULL,
  source_workspace_id    text        NOT NULL,
  source_owner_member_id text        NOT NULL,
  target_workspace_id    text        NOT NULL,
  target_owner_member_id text        NOT NULL,
  owner_username         text        NOT NULL,
  department_id          text        NOT NULL,
  department_name        text        NOT NULL,
  plan_id                text        NOT NULL,
  operator_username      text        NOT NULL,
  migrated_at            timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT community_resource_migrations_pkey PRIMARY KEY (resource_id)
);

CREATE INDEX IF NOT EXISTS community_resource_migrations_plan
  ON public.community_resource_migrations (plan_id, operator_username);

-- ---------------------------------------------------------------------
-- 4. workspace_irdms_refs (one IRDMS project reference per workspace)
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.workspace_irdms_refs (
  workspace_id     character varying(64) NOT NULL,
  irdms_project_id text                  NOT NULL,
  description      text,
  created_at       timestamptz           NOT NULL DEFAULT now(),
  updated_at       timestamptz           NOT NULL DEFAULT now(),
  CONSTRAINT workspace_irdms_refs_pkey PRIMARY KEY (workspace_id)
);

COMMENT ON TABLE public.workspace_irdms_refs IS 'One IRDMS project reference per workspace. The id/number sent at creation is normalized into irdms_project_id.';

-- ---------------------------------------------------------------------
-- 5. workspace_git_refs (git url + branch per workspace)
--    Column order matches 7002 exactly: id is the LAST column.
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.workspace_git_refs (
  workspace_id    character varying(64) NOT NULL,
  git_url         text                  NOT NULL,
  git_branch_name text                  NOT NULL,
  created_at      timestamptz           NOT NULL DEFAULT now(),
  updated_at      timestamptz           NOT NULL DEFAULT now(),
  id              character varying(64) NOT NULL DEFAULT public.gen_random_uuid(),
  CONSTRAINT workspace_git_refs_pkey PRIMARY KEY (id),
  CONSTRAINT workspace_git_refs_unique_key UNIQUE (workspace_id, git_url, git_branch_name)
);

COMMENT ON TABLE public.workspace_git_refs IS 'Git repository and branch references configured for a workspace.';

-- ---------------------------------------------------------------------
-- 6. Foreign keys (guarded, so a partially prepared database is fine)
-- ---------------------------------------------------------------------
DO $fk$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'community_resource_migrations_resource_id_fkey'
      AND conrelid = 'public.community_resource_migrations'::regclass
  ) THEN
    ALTER TABLE public.community_resource_migrations
      ADD CONSTRAINT community_resource_migrations_resource_id_fkey
      FOREIGN KEY (resource_id) REFERENCES public.resources (id);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'workspace_irdms_refs_workspace_id_fkey'
      AND conrelid = 'public.workspace_irdms_refs'::regclass
  ) THEN
    ALTER TABLE public.workspace_irdms_refs
      ADD CONSTRAINT workspace_irdms_refs_workspace_id_fkey
      FOREIGN KEY (workspace_id) REFERENCES public.workspaces (workspace_id) ON DELETE CASCADE;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'workspace_git_refs_workspace_id_fkey'
      AND conrelid = 'public.workspace_git_refs'::regclass
  ) THEN
    ALTER TABLE public.workspace_git_refs
      ADD CONSTRAINT workspace_git_refs_workspace_id_fkey
      FOREIGN KEY (workspace_id) REFERENCES public.workspaces (workspace_id) ON DELETE CASCADE;
  END IF;
END
$fk$;

-- ---------------------------------------------------------------------
-- 7. share_links: project-scoped columns become nullable so that
--    workspace overview shares (project_id IS NULL) can be stored.
--    Relaxation only: existing rows are untouched and 0.21.7 keeps
--    writing all four columns.
-- ---------------------------------------------------------------------
DO $nullable$
DECLARE
  v_col text;
BEGIN
  FOREACH v_col IN ARRAY ARRAY['project_id', 'resource_id', 'version_id', 'html_digest'] LOOP
    IF EXISTS (
      SELECT 1 FROM pg_attribute
      WHERE attrelid = 'public.share_links'::regclass
        AND attname = v_col
        AND attnotnull
        AND NOT attisdropped
    ) THEN
      EXECUTE format('ALTER TABLE public.share_links ALTER COLUMN %I DROP NOT NULL', v_col);
    END IF;
  END LOOP;
END
$nullable$;

-- ---------------------------------------------------------------------
-- 8. One overview share per workspace (upsert target used by
--    share_link.js onConflict((workspace_id) WHERE project_id IS NULL))
-- ---------------------------------------------------------------------
CREATE UNIQUE INDEX IF NOT EXISTS idx_share_links_workspace_overview
  ON public.share_links (workspace_id)
  WHERE project_id IS NULL;

-- ---------------------------------------------------------------------
-- 9. updated_at maintenance triggers (7 tables, same as 7002)
-- ---------------------------------------------------------------------
DO $triggers$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT * FROM (VALUES
      ('community_plugins', 'trg_community_plugins_updated'),
      ('resource_refs',     'trg_resource_refs_updated'),
      ('resources',         'trg_resources_updated'),
      ('share_links',       'trg_share_links_updated'),
      ('team_projects',     'trg_team_projects_updated'),
      ('workspace_members', 'trg_workspace_members_updated'),
      ('workspaces',        'trg_workspaces_updated')
    ) AS t (table_name, trigger_name)
  LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_trigger
      WHERE tgrelid = ('public.' || r.table_name)::regclass
        AND tgname = r.trigger_name
        AND NOT tgisinternal
    ) THEN
      EXECUTE format(
        'CREATE TRIGGER %I BEFORE UPDATE ON public.%I FOR EACH ROW EXECUTE PROCEDURE public.update_updated_at()',
        r.trigger_name, r.table_name
      );
    END IF;
  END LOOP;
END
$triggers$;

-- ---------------------------------------------------------------------
-- 10. Application role access for the new tables.
--     No-op when the script already runs as yapovichi (the normal case).
--     7002 grants yapovichi SELECT/INSERT/UPDATE/DELETE on these tables;
--     this keeps 7003 usable even if a superuser runs the script.
-- ---------------------------------------------------------------------
DO $grants$
BEGIN
  IF current_user <> 'yapovichi' AND EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'yapovichi') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON
      public.community_user_organizations,
      public.community_resource_migrations,
      public.workspace_irdms_refs,
      public.workspace_git_refs
    TO yapovichi;
    RAISE NOTICE 'Granted SELECT/INSERT/UPDATE/DELETE on the new tables to yapovichi.';
  END IF;
END
$grants$;

-- ---------------------------------------------------------------------
-- 11. Post-check: any missing object aborts and rolls back everything.
-- ---------------------------------------------------------------------
DO $postcheck$
DECLARE
  v_missing text;
BEGIN
  SELECT string_agg(item, ', ') INTO v_missing
  FROM (
    SELECT 'table ' || t AS item
    FROM unnest(ARRAY[
      'community_user_organizations',
      'community_resource_migrations',
      'workspace_irdms_refs',
      'workspace_git_refs'
    ]) AS t
    WHERE to_regclass('public.' || t) IS NULL

    UNION ALL
    SELECT 'column workspaces.description'
    WHERE NOT EXISTS (
      SELECT 1 FROM pg_attribute
      WHERE attrelid = 'public.workspaces'::regclass
        AND attname = 'description'
        AND NOT attisdropped
    )

    UNION ALL
    SELECT 'index idx_share_links_workspace_overview'
    WHERE NOT EXISTS (
      SELECT 1 FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public'
        AND c.relname = 'idx_share_links_workspace_overview'
    )

    UNION ALL
    SELECT 'still NOT NULL: share_links.' || c
    FROM unnest(ARRAY['project_id', 'resource_id', 'version_id', 'html_digest']) AS c
    WHERE EXISTS (
      SELECT 1 FROM pg_attribute
      WHERE attrelid = 'public.share_links'::regclass
        AND attname = c
        AND attnotnull
        AND NOT attisdropped
    )

    UNION ALL
    SELECT 'trigger ' || trg
    FROM (VALUES
      ('community_plugins', 'trg_community_plugins_updated'),
      ('resource_refs',     'trg_resource_refs_updated'),
      ('resources',         'trg_resources_updated'),
      ('share_links',       'trg_share_links_updated'),
      ('team_projects',     'trg_team_projects_updated'),
      ('workspace_members', 'trg_workspace_members_updated'),
      ('workspaces',        'trg_workspaces_updated')
    ) AS t (tbl, trg)
    WHERE NOT EXISTS (
      SELECT 1 FROM pg_trigger
      WHERE tgrelid = ('public.' || tbl)::regclass
        AND tgname = trg
        AND NOT tgisinternal
    )

    UNION ALL
    SELECT 'fk ' || fk
    FROM (VALUES
      ('community_resource_migrations', 'community_resource_migrations_resource_id_fkey'),
      ('workspace_irdms_refs',          'workspace_irdms_refs_workspace_id_fkey'),
      ('workspace_git_refs',            'workspace_git_refs_workspace_id_fkey')
    ) AS t (tbl, fk)
    WHERE NOT EXISTS (
      SELECT 1 FROM pg_constraint
      WHERE conname = fk
        AND conrelid = ('public.' || tbl)::regclass
    )
  ) AS problems;

  IF v_missing IS NOT NULL THEN
    RAISE EXCEPTION 'POST-CHECK FAILED (transaction rolled back). Missing: %', v_missing;
  END IF;

  RAISE NOTICE 'Post-check passed: 7003 schema now matches 7002 for every migrated object.';
END
$postcheck$;

COMMIT;

-- ---------------------------------------------------------------------
-- Read-only summary (safe to re-run at any time).
-- ---------------------------------------------------------------------
SELECT
  (SELECT count(*) FROM public.community_user_organizations)        AS community_user_organizations_rows,
  (SELECT count(*) FROM public.community_resource_migrations)       AS community_resource_migrations_rows,
  (SELECT count(*) FROM public.workspace_irdms_refs)                AS workspace_irdms_refs_rows,
  (SELECT count(*) FROM public.workspace_git_refs)                  AS workspace_git_refs_rows,
  (SELECT count(*) FROM public.share_links WHERE project_id IS NULL) AS overview_share_rows,
  (SELECT count(*) FROM public.share_links)                         AS share_links_rows;
