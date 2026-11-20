-- Align object ownership and explicit ACLs with the live hidesign database.
-- Run this migration as postgres (or a superuser) so it can set both owners.
-- Null ACLs are intentional: those objects rely on their owner's implicit
-- privileges. The live git identity sequence has no application grant.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

DO $do$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'yapovichi')
     AND EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'postgres')
     AND NOT pg_has_role(current_user, 'postgres', 'MEMBER')
     AND NOT EXISTS (
       SELECT 1
       FROM pg_roles
       WHERE rolname = current_user
         AND rolsuper
     ) THEN
    RAISE EXCEPTION
      '029_hidesign_app_privileges.sql must run as postgres or another superuser';
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'postgres') THEN
    ALTER SCHEMA public OWNER TO postgres;
    SET LOCAL ROLE postgres;
    REVOKE ALL PRIVILEGES ON SCHEMA public FROM PUBLIC;
    GRANT USAGE, CREATE ON SCHEMA public TO PUBLIC;
    RESET ROLE;

    ALTER TABLE public.project_comments OWNER TO postgres;
    ALTER TABLE public.workspace_git_refs OWNER TO postgres;
    ALTER TABLE public.workspace_irdms_refs OWNER TO postgres;
    ALTER TABLE public.workspace_project_shares OWNER TO postgres;
    ALTER TABLE public.workspace_resource_shares OWNER TO postgres;
    ALTER SEQUENCE public.project_comments_seq_seq OWNER TO postgres;
    ALTER SEQUENCE public.workspace_git_refs_id_seq OWNER TO postgres;
    ALTER SEQUENCE public.project_comments_seq_seq
      OWNED BY public.project_comments.seq;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'yapovichi') THEN
    ALTER TABLE public.blobs OWNER TO yapovichi;
    ALTER TABLE public.community_plugin_versions OWNER TO yapovichi;
    ALTER TABLE public.community_plugins OWNER TO yapovichi;
    ALTER TABLE public.community_publisher_profiles OWNER TO yapovichi;
    ALTER TABLE public.community_resource_actor_stats OWNER TO yapovichi;
    ALTER TABLE public.community_resource_migrations OWNER TO yapovichi;
    ALTER TABLE public.community_resource_stats OWNER TO yapovichi;
    ALTER TABLE public.community_user_organizations OWNER TO yapovichi;
    ALTER TABLE public.folder_shares OWNER TO yapovichi;
    ALTER TABLE public.folders OWNER TO yapovichi;
    ALTER TABLE public.pending_version_uploads OWNER TO yapovichi;
    ALTER TABLE public.project_transfers OWNER TO yapovichi;
    ALTER TABLE public.resource_name_registry OWNER TO yapovichi;
    ALTER TABLE public.resource_name_registry_state OWNER TO yapovichi;
    ALTER TABLE public.resource_refs OWNER TO yapovichi;
    ALTER TABLE public.resource_version_blobs OWNER TO yapovichi;
    ALTER TABLE public.resource_versions OWNER TO yapovichi;
    ALTER TABLE public.resources OWNER TO yapovichi;
    ALTER TABLE public.share_links OWNER TO yapovichi;
    ALTER TABLE public.team_projects OWNER TO yapovichi;
    ALTER TABLE public.workspace_blob_refs OWNER TO yapovichi;
    ALTER TABLE public.workspace_members OWNER TO yapovichi;
    ALTER TABLE public.workspaces OWNER TO yapovichi;
    ALTER FUNCTION public.update_updated_at() OWNER TO yapovichi;
  END IF;
END;
$do$;

DO $do$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'yapovichi')
     AND EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'postgres') THEN
    SET LOCAL ROLE yapovichi;
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.blobs TO postgres;
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.community_plugin_versions TO postgres;
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.community_plugins TO postgres;
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.folders TO postgres;
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.pending_version_uploads TO postgres;
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.project_transfers TO postgres;
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.resource_refs TO postgres;
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.resource_version_blobs TO postgres;
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.resource_versions TO postgres;
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.resources TO postgres;
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.share_links TO postgres;
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.team_projects TO postgres;
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.workspace_blob_refs TO postgres;
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.workspace_members TO postgres;
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.workspaces TO postgres;

    -- These two live ACLs are explicit owner-only ACLs, not NULL ACLs.
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.resource_name_registry TO yapovichi;
    GRANT SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER
      ON TABLE public.resource_name_registry_state TO yapovichi;
    RESET ROLE;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'postgres') THEN
    SET LOCAL ROLE postgres;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'yapovichi') THEN
      GRANT SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER
        ON TABLE public.project_comments TO yapovichi;
      GRANT SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER
        ON TABLE public.workspace_project_shares TO yapovichi;
      GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.workspace_git_refs TO yapovichi;
      GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.workspace_irdms_refs TO yapovichi;
      GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.workspace_resource_shares TO yapovichi;
      GRANT USAGE, SELECT ON SEQUENCE public.project_comments_seq_seq TO yapovichi;
    END IF;
    RESET ROLE;
  END IF;
END;
$do$;

COMMIT;
