-- =====================================================================
-- hidesign-web: rollback of 01_migration.sql (7003 database)
--
-- Use only together with rolling the application code back to the
-- 0.21.7 build. The database rollback is optional: the migrated schema
-- is additive and the old code simply ignores the new objects. Roll the
-- database back only when you need an exact pre-migration schema.
--
-- Safety:
--   * Refuses to drop a new table that already holds rows.
--   * Refuses to restore NOT NULL while NULL rows exist.
--   * workspaces.description is intentionally KEPT (old code ignores it,
--     and dropping it would destroy user data).
--   * Single transaction, idempotent.
--
--   psql -h 10.15.68.104 -p 5432 -U yapovichi -d hidesign-offical \
--        -v ON_ERROR_STOP=1 -f 02_rollback.sql
-- =====================================================================

BEGIN;

SET LOCAL search_path = public, pg_catalog;
SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '120s';

DO $guard$
DECLARE
  v_db    text := current_database();
  v_table text;
  v_count bigint;
BEGIN
  IF v_db IN ('hidesign', 'hidesign-web') THEN
    RAISE EXCEPTION 'REFUSED: connected to "%", which is the 7002 database.', v_db;
  END IF;

  IF v_db NOT IN ('hidesign-offical', 'hidesign-web-offical') THEN
    RAISE EXCEPTION 'REFUSED: unexpected database "%". Expected hidesign-offical (the 7003 database).', v_db;
  END IF;

  FOREACH v_table IN ARRAY ARRAY[
    'community_user_organizations',
    'community_resource_migrations',
    'workspace_irdms_refs',
    'workspace_git_refs'
  ] LOOP
    IF to_regclass('public.' || v_table) IS NOT NULL THEN
      EXECUTE format('SELECT count(*) FROM public.%I', v_table) INTO v_count;
      IF v_count > 0 THEN
        RAISE EXCEPTION 'REFUSED: public.% holds % row(s). Export or delete those rows first, then re-run this rollback.', v_table, v_count;
      END IF;
    END IF;
  END LOOP;
END
$guard$;

-- 1. Drop the updated_at triggers.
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
    IF to_regclass('public.' || r.table_name) IS NOT NULL THEN
      EXECUTE format('DROP TRIGGER IF EXISTS %I ON public.%I', r.trigger_name, r.table_name);
    END IF;
  END LOOP;
END
$triggers$;

-- 2. Drop the overview share unique index.
DROP INDEX IF EXISTS public.idx_share_links_workspace_overview;

-- 3. Restore NOT NULL on share_links, but only when no NULL rows exist.
DO $notnull$
DECLARE
  v_col   text;
  v_nulls bigint;
BEGIN
  IF to_regclass('public.share_links') IS NULL THEN
    RETURN;
  END IF;

  FOREACH v_col IN ARRAY ARRAY['project_id', 'resource_id', 'version_id', 'html_digest'] LOOP
    IF EXISTS (
      SELECT 1 FROM pg_attribute
      WHERE attrelid = 'public.share_links'::regclass
        AND attname = v_col
        AND NOT attnotnull
        AND NOT attisdropped
    ) THEN
      EXECUTE format('SELECT count(*) FROM public.share_links WHERE %I IS NULL', v_col) INTO v_nulls;
      IF v_nulls > 0 THEN
        RAISE EXCEPTION 'REFUSED: share_links.% has % NULL row(s); NOT NULL cannot be restored. Delete or backfill those rows first.', v_col, v_nulls;
      END IF;
      EXECUTE format('ALTER TABLE public.share_links ALTER COLUMN %I SET NOT NULL', v_col);
    END IF;
  END LOOP;
END
$notnull$;

-- 4. Drop the four new tables (foreign keys go with them).
DROP TABLE IF EXISTS public.workspace_git_refs;
DROP TABLE IF EXISTS public.workspace_irdms_refs;
DROP TABLE IF EXISTS public.community_resource_migrations;
DROP TABLE IF EXISTS public.community_user_organizations;

-- NOTE: public.workspaces.description is deliberately kept. The 0.21.7
-- code never reads or writes it, and dropping it would destroy data.

COMMIT;

-- Read-only confirmation of the rolled back state.
SELECT
  to_regclass('public.community_user_organizations')  AS community_user_organizations,
  to_regclass('public.community_resource_migrations') AS community_resource_migrations,
  to_regclass('public.workspace_irdms_refs')          AS workspace_irdms_refs,
  to_regclass('public.workspace_git_refs')            AS workspace_git_refs,
  (SELECT count(*) FROM pg_trigger
    WHERE tgname LIKE 'trg\_%\_updated' AND NOT tgisinternal) AS updated_at_triggers;
