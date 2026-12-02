\set ON_ERROR_STOP on
BEGIN;
DO $$
BEGIN
  IF has_function_privilege('minigames_release_prod','release.approve_prod(uuid)','EXECUTE')
     OR has_function_privilege('minigames_release_submitter','release.approve_prod(uuid)','EXECUTE')
     OR has_function_privilege('minigames_release_approver','release.submit_prod(uuid,jsonb,jsonb,uuid)','EXECUTE')
     OR has_function_privilege('minigames_release_signer','release.current_release()','EXECUTE')
     OR has_function_privilege('minigames_release_viewer','release.current_release()','EXECUTE')
     OR has_function_privilege('minigames_release_viewer','release.review_prod_candidate(uuid)','EXECUTE') THEN
    RAISE EXCEPTION 'unsafe production function grants';
  END IF;
  IF EXISTS (
    SELECT 1 FROM (VALUES ('minigames_release_prod'),('minigames_release_submitter'),('minigames_release_approver'),('minigames_release_signer'),('minigames_release_viewer')) r(role_name)
    CROSS JOIN (VALUES ('release.revisions'),('release.targets'),('release.prod_candidates'),('release.download_requests'),('release.download_cache')) t(table_name)
    WHERE has_table_privilege(role_name,table_name,'SELECT,INSERT,UPDATE,DELETE')
  ) THEN RAISE EXCEPTION 'application role has direct table privileges'; END IF;
END $$;

-- Use only on a fresh disposable database.
SET SESSION AUTHORIZATION minigames_release_submitter;
SELECT release.submit_prod('11111111-1111-4111-8111-111111111111',
  '{"cores.json":{"schema_version":1,"artifacts":{}},"mods.json":{"schema_version":1,"artifacts":{}},"plugins.json":{"schema_version":1,"artifacts":{}},"worlds.json":{"schema_version":1,"artifacts":{}},"servers/Proxy.json":{},"servers/Lobby.json":{}}',
  '{}', NULL);
SELECT release.submit_prod('22222222-2222-4222-8222-222222222222',
  (release.review_prod_candidate('11111111-1111-4111-8111-111111111111')->'configs'), '{}', NULL);
RESET SESSION AUTHORIZATION;
SET SESSION AUTHORIZATION minigames_release_prod;
DO $$ BEGIN
  PERFORM release.current_release();
  RAISE EXCEPTION 'unapproved candidate can be downloaded';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'no current release for role' THEN RAISE; END IF;
END $$;
RESET SESSION AUTHORIZATION;
SET SESSION AUTHORIZATION minigames_release_approver;
SELECT release.approve_prod('11111111-1111-4111-8111-111111111111');
DO $$ BEGIN
  PERFORM release.approve_prod('22222222-2222-4222-8222-222222222222');
  RAISE EXCEPTION 'stale candidate was approved';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'production target moved' THEN RAISE; END IF;
END $$;
RESET SESSION AUTHORIZATION;
SET SESSION AUTHORIZATION minigames_release_prod;
DO $$ BEGIN
  IF release.current_release()->>'id' <> '11111111-1111-4111-8111-111111111111' THEN
    RAISE EXCEPTION 'approved release is not visible to Scheduler';
  END IF;
  BEGIN
    PERFORM release.request_downloads('22222222-2222-4222-8222-222222222222','[]');
    RAISE EXCEPTION 'unapproved download request accepted';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'revision is not current' THEN RAISE; END IF;
  END;
END $$;
RESET SESSION AUTHORIZATION;
ROLLBACK;
