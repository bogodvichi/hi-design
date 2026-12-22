-- =====================================================================
-- hidesign-web: read-only verification for the 7003 -> 7002 migration.
--
-- Run it BEFORE 01_migration.sql to capture the baseline, and AFTER to
-- confirm parity. It never writes. Sections 1, 3 and 4 are safe on a
-- pre-migration database; section 2 reports "table missing" instead of
-- failing.
--
--   psql -h 10.15.68.104 -p 5432 -U yapovichi -d hidesign-offical \
--        -v ON_ERROR_STOP=1 -f 03_verify.sql
--
-- Expected after a successful migration: every row reports OK, and
-- section 2 reports 0 rows in the four new tables (nothing is copied
-- from 7002; the migration is schema-only).
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Context
-- ---------------------------------------------------------------------
SELECT current_database() AS database_name,
       current_user      AS connected_as,
       version()         AS server_version;

-- ---------------------------------------------------------------------
-- 2. Object parity checks against the 7002 schema
-- ---------------------------------------------------------------------
WITH checks (item, expected, actual) AS (
  SELECT 'table community_user_organizations', 'present',
         CASE WHEN to_regclass('public.community_user_organizations') IS NOT NULL THEN 'present' ELSE 'missing' END
  UNION ALL SELECT 'table community_resource_migrations', 'present',
         CASE WHEN to_regclass('public.community_resource_migrations') IS NOT NULL THEN 'present' ELSE 'missing' END
  UNION ALL SELECT 'table workspace_irdms_refs', 'present',
         CASE WHEN to_regclass('public.workspace_irdms_refs') IS NOT NULL THEN 'present' ELSE 'missing' END
  UNION ALL SELECT 'table workspace_git_refs', 'present',
         CASE WHEN to_regclass('public.workspace_git_refs') IS NOT NULL THEN 'present' ELSE 'missing' END
  UNION ALL SELECT 'column workspaces.description', 'present',
         CASE WHEN EXISTS (
           SELECT 1 FROM pg_attribute
           WHERE attrelid = 'public.workspaces'::regclass
             AND attname = 'description'
             AND NOT attisdropped
         ) THEN 'present' ELSE 'missing' END
  UNION ALL SELECT 'index idx_share_links_workspace_overview', 'present',
         CASE WHEN EXISTS (
           SELECT 1 FROM pg_class c
           JOIN pg_namespace n ON n.oid = c.relnamespace
           WHERE n.nspname = 'public'
             AND c.relname = 'idx_share_links_workspace_overview'
         ) THEN 'present' ELSE 'missing' END
  UNION ALL SELECT 'index community_resource_migrations_plan', 'present',
         CASE WHEN EXISTS (
           SELECT 1 FROM pg_class c
           JOIN pg_namespace n ON n.oid = c.relnamespace
           WHERE n.nspname = 'public'
             AND c.relname = 'community_resource_migrations_plan'
         ) THEN 'present' ELSE 'missing' END
  UNION ALL SELECT 'share_links.project_id', 'nullable',
         CASE WHEN EXISTS (
           SELECT 1 FROM pg_attribute
           WHERE attrelid = 'public.share_links'::regclass
             AND attname = 'project_id'
             AND NOT attnotnull
             AND NOT attisdropped
         ) THEN 'nullable' ELSE 'not null' END
  UNION ALL SELECT 'share_links.resource_id', 'nullable',
         CASE WHEN EXISTS (
           SELECT 1 FROM pg_attribute
           WHERE attrelid = 'public.share_links'::regclass
             AND attname = 'resource_id'
             AND NOT attnotnull
             AND NOT attisdropped
         ) THEN 'nullable' ELSE 'not null' END
  UNION ALL SELECT 'share_links.version_id', 'nullable',
         CASE WHEN EXISTS (
           SELECT 1 FROM pg_attribute
           WHERE attrelid = 'public.share_links'::regclass
             AND attname = 'version_id'
             AND NOT attnotnull
             AND NOT attisdropped
         ) THEN 'nullable' ELSE 'not null' END
  UNION ALL SELECT 'share_links.html_digest', 'nullable',
         CASE WHEN EXISTS (
           SELECT 1 FROM pg_attribute
           WHERE attrelid = 'public.share_links'::regclass
             AND attname = 'html_digest'
             AND NOT attnotnull
             AND NOT attisdropped
         ) THEN 'nullable' ELSE 'not null' END
  UNION ALL SELECT 'function update_updated_at()', 'present',
         CASE WHEN to_regprocedure('public.update_updated_at()') IS NOT NULL THEN 'present' ELSE 'missing' END
  UNION ALL SELECT 'function gen_random_uuid()', 'present',
         CASE WHEN to_regprocedure('public.gen_random_uuid()') IS NOT NULL THEN 'present' ELSE 'missing' END
  UNION ALL SELECT 'trigger trg_community_plugins_updated', 'present',
         CASE WHEN EXISTS (
           SELECT 1 FROM pg_trigger
           WHERE tgrelid = 'public.community_plugins'::regclass
             AND tgname = 'trg_community_plugins_updated'
             AND NOT tgisinternal
         ) THEN 'present' ELSE 'missing' END
  UNION ALL SELECT 'trigger trg_resource_refs_updated', 'present',
         CASE WHEN EXISTS (
           SELECT 1 FROM pg_trigger
           WHERE tgrelid = 'public.resource_refs'::regclass
             AND tgname = 'trg_resource_refs_updated'
             AND NOT tgisinternal
         ) THEN 'present' ELSE 'missing' END
  UNION ALL SELECT 'trigger trg_resources_updated', 'present',
         CASE WHEN EXISTS (
           SELECT 1 FROM pg_trigger
           WHERE tgrelid = 'public.resources'::regclass
             AND tgname = 'trg_resources_updated'
             AND NOT tgisinternal
         ) THEN 'present' ELSE 'missing' END
  UNION ALL SELECT 'trigger trg_share_links_updated', 'present',
         CASE WHEN EXISTS (
           SELECT 1 FROM pg_trigger
           WHERE tgrelid = 'public.share_links'::regclass
             AND tgname = 'trg_share_links_updated'
             AND NOT tgisinternal
         ) THEN 'present' ELSE 'missing' END
  UNION ALL SELECT 'trigger trg_team_projects_updated', 'present',
         CASE WHEN EXISTS (
           SELECT 1 FROM pg_trigger
           WHERE tgrelid = 'public.team_projects'::regclass
             AND tgname = 'trg_team_projects_updated'
             AND NOT tgisinternal
         ) THEN 'present' ELSE 'missing' END
  UNION ALL SELECT 'trigger trg_workspace_members_updated', 'present',
         CASE WHEN EXISTS (
           SELECT 1 FROM pg_trigger
           WHERE tgrelid = 'public.workspace_members'::regclass
             AND tgname = 'trg_workspace_members_updated'
             AND NOT tgisinternal
         ) THEN 'present' ELSE 'missing' END
  UNION ALL SELECT 'trigger trg_workspaces_updated', 'present',
         CASE WHEN EXISTS (
           SELECT 1 FROM pg_trigger
           WHERE tgrelid = 'public.workspaces'::regclass
             AND tgname = 'trg_workspaces_updated'
             AND NOT tgisinternal
         ) THEN 'present' ELSE 'missing' END
  UNION ALL SELECT 'fk community_resource_migrations_resource_id_fkey', 'present',
         CASE WHEN EXISTS (
           SELECT 1 FROM pg_constraint
           WHERE conname = 'community_resource_migrations_resource_id_fkey'
             AND conrelid = 'public.community_resource_migrations'::regclass
         ) THEN 'present' ELSE 'missing' END
  UNION ALL SELECT 'fk workspace_irdms_refs_workspace_id_fkey', 'present',
         CASE WHEN EXISTS (
           SELECT 1 FROM pg_constraint
           WHERE conname = 'workspace_irdms_refs_workspace_id_fkey'
             AND conrelid = 'public.workspace_irdms_refs'::regclass
         ) THEN 'present' ELSE 'missing' END
  UNION ALL SELECT 'fk workspace_git_refs_workspace_id_fkey', 'present',
         CASE WHEN EXISTS (
           SELECT 1 FROM pg_constraint
           WHERE conname = 'workspace_git_refs_workspace_id_fkey'
             AND conrelid = 'public.workspace_git_refs'::regclass
         ) THEN 'present' ELSE 'missing' END
  UNION ALL SELECT 'share_links overview duplicates', 'none',
         CASE WHEN EXISTS (
           SELECT 1 FROM public.share_links
           WHERE project_id IS NULL
           GROUP BY workspace_id
           HAVING count(*) > 1
         ) THEN 'duplicates found' ELSE 'none' END
  UNION ALL SELECT 'resource_name_registry_state.ready', 'true',
         COALESCE(
           (SELECT ready::text FROM public.resource_name_registry_state WHERE id = 'global'),
           'missing'
         )
)
SELECT item, expected, actual,
       CASE WHEN actual = expected THEN 'OK' ELSE 'REVIEW' END AS status
FROM checks
ORDER BY (actual = expected) ASC, item;

-- ---------------------------------------------------------------------
-- 3. Row counts of the new tables (0 expected right after migration:
--    nothing is copied from 7002, the migration is schema-only)
-- ---------------------------------------------------------------------
DO $counts$
DECLARE
  v_table text;
  v_count bigint;
BEGIN
  FOREACH v_table IN ARRAY ARRAY[
    'community_user_organizations',
    'community_resource_migrations',
    'workspace_irdms_refs',
    'workspace_git_refs'
  ] LOOP
    IF to_regclass('public.' || v_table) IS NULL THEN
      RAISE NOTICE '% : table missing', v_table;
    ELSE
      EXECUTE format('SELECT count(*) FROM public.%I', v_table) INTO v_count;
      RAISE NOTICE '% : % row(s)', v_table, v_count;
    END IF;
  END LOOP;
END
$counts$;

-- ---------------------------------------------------------------------
-- 4. Data that the new code depends on
-- ---------------------------------------------------------------------
SELECT count(*)                                        AS share_links_rows,
       count(*) FILTER (WHERE project_id IS NULL)     AS overview_share_rows
FROM public.share_links;

SELECT r.kind,
       count(*)                  AS resources,
       count(reg.resource_id)    AS registered_names
FROM public.resources r
LEFT JOIN public.resource_name_registry reg ON reg.resource_id = r.id
WHERE r.kind IN ('skill', 'mcp')
GROUP BY r.kind
ORDER BY r.kind;

SELECT count(*) AS workspaces_without_description
FROM public.workspaces
WHERE description IS NULL;
