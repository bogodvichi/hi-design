-- The live hidesign database does not contain any of the workspace-member or
-- workspace-IRDMS indexes previously proposed by this migration. Keep this
-- migration as a no-op so replaying scripts/ preserves the live schema.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

SELECT 1;
COMMIT;
