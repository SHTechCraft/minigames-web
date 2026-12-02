\set ON_ERROR_STOP on

BEGIN;
SELECT 'CREATE ROLE minigames_identity LOGIN' WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'minigames_identity')\gexec

\ir schema.sql
GRANT USAGE ON SCHEMA identity TO minigames_identity;
GRANT SELECT, INSERT ON identity.accounts, identity.links, identity.players, identity.permission_grants TO minigames_identity;
GRANT UPDATE (nickname) ON identity.links TO minigames_identity;
GRANT DELETE ON identity.players, identity.permission_grants TO minigames_identity;
SELECT 'REVOKE ALL ON identity.player_link_requests FROM minigames_identity; REVOKE UPDATE (status, updated_at) ON identity.player_link_requests FROM minigames_identity'
WHERE to_regclass('identity.player_link_requests') IS NOT NULL \gexec
COMMIT;
