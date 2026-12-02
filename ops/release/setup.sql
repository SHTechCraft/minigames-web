\set ON_ERROR_STOP on
BEGIN;
SELECT 'CREATE ROLE minigames_release_prod LOGIN' WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname='minigames_release_prod')\gexec
SELECT 'CREATE ROLE minigames_release_signer LOGIN' WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname='minigames_release_signer')\gexec
SELECT 'CREATE ROLE minigames_release_submitter LOGIN' WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname='minigames_release_submitter')\gexec
SELECT 'CREATE ROLE minigames_release_approver LOGIN' WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname='minigames_release_approver')\gexec
SELECT 'CREATE ROLE minigames_release_viewer LOGIN' WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname='minigames_release_viewer')\gexec

\ir schema.sql
\ir relational.sql

REVOKE ALL ON SCHEMA release FROM PUBLIC;
REVOKE ALL ON ALL TABLES IN SCHEMA release FROM PUBLIC;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA release FROM PUBLIC;
SELECT format('REVOKE ALL ON SCHEMA release FROM %I', rolname) FROM pg_roles WHERE rolname IN ('minigames_release_dev','minigames_release_publisher')\gexec
SELECT format('REVOKE ALL ON ALL FUNCTIONS IN SCHEMA release FROM %I', rolname) FROM pg_roles WHERE rolname IN ('minigames_release_dev','minigames_release_publisher')\gexec
GRANT USAGE ON SCHEMA release TO minigames_release_prod,minigames_release_signer,minigames_release_submitter,minigames_release_approver,minigames_release_viewer;
GRANT EXECUTE ON FUNCTION release.current_release(),release.request_downloads(uuid,jsonb) TO minigames_release_prod;
GRANT EXECUTE ON FUNCTION release.claim_downloads(integer),release.complete_download(bigint,text,timestamptz) TO minigames_release_signer;
GRANT EXECUTE ON FUNCTION release.submit_prod(uuid,jsonb,jsonb,uuid),release.submit_workspace(uuid,jsonb,jsonb,uuid,text,text),release.close_own_workspace(uuid,text) TO minigames_release_submitter;
GRANT EXECUTE ON FUNCTION release.approve_prod(uuid),release.approve_workspace(uuid,text,text),release.close_workspace(uuid,text) TO minigames_release_approver;
GRANT EXECUTE ON FUNCTION release.review_prod_candidate(uuid) TO minigames_release_submitter,minigames_release_approver;
GRANT EXECUTE ON FUNCTION release.prod_target(),release.workspace_current(),release.workspace_revision(uuid),release.workspace_changes(),release.workspace_change(uuid),release.workspace_versions(uuid) TO minigames_release_viewer;
COMMIT;
