-- Run before enabling team Skill/MCP retirement. No resources are migrated here.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE IF NOT EXISTS community_user_organizations (
  username TEXT PRIMARY KEY,
  department_id TEXT NOT NULL,
  department_name TEXT NOT NULL,
  verified_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS community_resource_migrations (
  resource_id TEXT PRIMARY KEY REFERENCES resources(id),
  source_workspace_id TEXT NOT NULL,
  source_owner_member_id TEXT NOT NULL,
  target_workspace_id TEXT NOT NULL,
  target_owner_member_id TEXT NOT NULL,
  owner_username TEXT NOT NULL,
  department_id TEXT NOT NULL,
  department_name TEXT NOT NULL,
  plan_id TEXT NOT NULL,
  operator_username TEXT NOT NULL,
  migrated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS community_resource_migrations_plan
  ON community_resource_migrations(plan_id, operator_username);

-- These tables intentionally keep their owner-default NULL ACLs. Explicit
-- grants here would make migration replay diverge from the live catalog.

COMMIT;
