\set ON_ERROR_STOP on
BEGIN;
DO $$
BEGIN
  IF has_function_privilege('minigames_release_prod','release.approve_workspace(uuid,text)','EXECUTE')
     OR has_function_privilege('minigames_release_submitter','release.approve_workspace(uuid,text)','EXECUTE')
     OR has_function_privilege('minigames_release_submitter','release.close_workspace(uuid,text)','EXECUTE')
     OR has_function_privilege('minigames_release_approver','release.submit_workspace(uuid,jsonb,jsonb,uuid,text,text)','EXECUTE')
     OR has_function_privilege('minigames_release_approver','release.close_own_workspace(uuid,text)','EXECUTE')
     OR has_function_privilege('minigames_release_signer','release.workspace_current()','EXECUTE')
     OR has_function_privilege('minigames_release_viewer','release.current_release()','EXECUTE') THEN
    RAISE EXCEPTION 'unsafe production function grants';
  END IF;
  IF EXISTS (
    SELECT 1 FROM (VALUES ('minigames_release_prod'),('minigames_release_submitter'),('minigames_release_approver'),('minigames_release_signer'),('minigames_release_viewer')) r(role_name)
    CROSS JOIN (VALUES ('release.revisions'),('release.targets'),('release.prod_candidates'),('release.target_audit'),('release.download_requests'),('release.download_cache')) t(table_name)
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
SET SESSION AUTHORIZATION minigames_release_submitter;
SELECT release.submit_workspace('33333333-3333-4333-8333-333333333333',
  (release.review_prod_candidate('11111111-1111-4111-8111-111111111111')->'configs'), '{}',
  '11111111-1111-4111-8111-111111111111','fixture:1','Web candidate');
SELECT release.submit_workspace('44444444-4444-4444-8444-444444444444',
  (release.review_prod_candidate('11111111-1111-4111-8111-111111111111')->'configs'), '{}',
  '11111111-1111-4111-8111-111111111111','fixture:1','Closed Web candidate');
DO $$ BEGIN
  PERFORM release.close_own_workspace('44444444-4444-4444-8444-444444444444','fixture:2');
  RAISE EXCEPTION 'another user closed candidate';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'no pending production candidate' THEN RAISE; END IF;
END $$;
SELECT release.close_own_workspace('44444444-4444-4444-8444-444444444444','fixture:1');
RESET SESSION AUTHORIZATION;
SET SESSION AUTHORIZATION minigames_release_approver;
DO $$ BEGIN
  BEGIN
    PERFORM release.approve_workspace('33333333-3333-4333-8333-333333333333','fixture:1');
    RAISE EXCEPTION 'author approved their own submission';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'cannot approve your own candidate' THEN RAISE; END IF;
  END;
  BEGIN
    PERFORM release.approve_workspace('44444444-4444-4444-8444-444444444444','fixture:2');
    RAISE EXCEPTION 'closed candidate was approved';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'no pending production candidate' THEN RAISE; END IF;
  END;
END $$;
SELECT release.approve_workspace('33333333-3333-4333-8333-333333333333','fixture:2');
RESET SESSION AUTHORIZATION;
SET SESSION AUTHORIZATION minigames_release_viewer;
DO $$ BEGIN
  IF (SELECT id FROM release.workspace_current()) IS DISTINCT FROM '33333333-3333-4333-8333-333333333333'::uuid THEN
    RAISE EXCEPTION 'different MUA approver did not activate the candidate';
  END IF;
END $$;
RESET SESSION AUTHORIZATION;
ROLLBACK;
