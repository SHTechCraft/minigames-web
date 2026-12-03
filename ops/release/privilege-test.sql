\set ON_ERROR_STOP on
BEGIN;
DO $$
BEGIN
  IF has_function_privilege('minigames_release_prod','release.approve_workspace(uuid,text,text)','EXECUTE')
     OR has_function_privilege('minigames_release_submitter','release.approve_workspace(uuid,text,text)','EXECUTE')
     OR has_function_privilege('minigames_release_submitter','release.close_workspace(uuid,text)','EXECUTE')
     OR has_function_privilege('minigames_release_approver','release.submit_workspace(uuid,jsonb,jsonb,uuid,text,text)','EXECUTE')
     OR has_function_privilege('minigames_release_approver','release.close_own_workspace(uuid,text)','EXECUTE')
     OR has_function_privilege('minigames_release_signer','release.workspace_current()','EXECUTE')
     OR has_function_privilege('minigames_release_prod','release.workspace_versions(uuid)','EXECUTE')
     OR has_function_privilege('minigames_release_viewer','release.current_release()','EXECUTE') THEN
    RAISE EXCEPTION 'unsafe production function grants';
  END IF;
  IF EXISTS (
    SELECT 1 FROM (VALUES ('minigames_release_prod'),('minigames_release_submitter'),('minigames_release_approver'),('minigames_release_signer'),('minigames_release_viewer')) r(role_name)
    CROSS JOIN (VALUES ('release.revisions'),('release.targets'),('release.prod_candidates'),('release.target_audit'),('release.download_requests'),('release.download_cache'),('release.config_documents'),('release.config_values'),('release.release_objects'),('release.server_definitions'),('release.server_properties'),('release.artifact_bundles'),('release.artifact_files'),('release.resource_packs')) t(table_name)
    WHERE has_table_privilege(role_name,table_name,'SELECT,INSERT,UPDATE,DELETE')
  ) THEN RAISE EXCEPTION 'application role has direct table privileges'; END IF;
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema='release' AND table_name='revisions' AND column_name IN ('configs','objects')
  ) OR EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema='release' AND table_name IN ('config_documents','config_values','release_objects')
      AND data_type IN ('json','jsonb')
  ) THEN RAISE EXCEPTION 'raw snapshot JSON is persisted'; END IF;
END $$;

-- Use only on a fresh disposable database.
SET SESSION AUTHORIZATION minigames_release_submitter;
SELECT release.submit_prod('11111111-1111-4111-8111-111111111111',
  '{"cores.json":{"schema_version":1,"artifacts":{}},"mods.json":{"schema_version":1,"artifacts":{}},"plugins.json":{"schema_version":1,"artifacts":{}},"worlds.json":{"schema_version":1,"artifacts":{}},"servers/Proxy.json":{"core":{"kind":"velocity","minecraft_version":"4.2.0","java":"25","jar":"velocity.jar"},"memory":{"initial_mib":1024,"maximum_mib":1024},"autostart":true,"idle_timeout_seconds":null,"server_args":[],"plugins":[],"mods":[],"properties":{}},"servers/Lobby.json":{"core":{"kind":"paper","minecraft_version":"26.2","java":"25","jar":"paper.jar"},"memory":{"initial_mib":2048,"maximum_mib":3192},"plugins":[],"mods":[],"properties":{}}}',
  '{}', NULL);
DO $$ DECLARE server jsonb;
BEGIN
  server:=release.review_prod_candidate('11111111-1111-4111-8111-111111111111')#>'{configs,servers/Proxy.json}';
  IF server->'autostart' IS DISTINCT FROM 'true'::jsonb
     OR jsonb_typeof(server->'idle_timeout_seconds') IS DISTINCT FROM 'null'
     OR server->'server_args' IS DISTINCT FROM '[]'::jsonb THEN
    RAISE EXCEPTION 'typed server remainder did not round-trip bool/null/array';
  END IF;
  BEGIN
    PERFORM release.submit_prod('77777777-7777-4777-8777-777777777777',
      jsonb_set(release.review_prod_candidate('11111111-1111-4111-8111-111111111111')->'configs',
        '{servers/Proxy.json,core,unrecognized}', 'true'), '{}', NULL);
    RAISE EXCEPTION 'candidate with a field that would be lost was accepted';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'release config does not round-trip through relational storage' THEN RAISE; END IF;
  END;
END $$;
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
SET SESSION AUTHORIZATION minigames_release_viewer;
DO $$ BEGIN
  IF (SELECT version FROM release.workspace_revision('11111111-1111-4111-8111-111111111111')) <> '1.0.0' THEN
    RAISE EXCEPTION 'first approved release did not receive 1.0.0';
  END IF;
END $$;
RESET SESSION AUTHORIZATION;
SET SESSION AUTHORIZATION minigames_release_prod;
DO $$ BEGIN
  IF release.current_release()->>'id' <> '11111111-1111-4111-8111-111111111111' THEN
    RAISE EXCEPTION 'approved release is not visible to Scheduler';
  END IF;
  IF release.current_release()->>'version' IS DISTINCT FROM '1.0.0' THEN
    RAISE EXCEPTION 'approved version is not visible to Scheduler';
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
DO $$ BEGIN
  IF release.approve_workspace('33333333-3333-4333-8333-333333333333','fixture:2') <> '1.0.1' THEN
    RAISE EXCEPTION 'default patch did not increment version';
  END IF;
END $$;
RESET SESSION AUTHORIZATION;
SET SESSION AUTHORIZATION minigames_release_submitter;
SELECT release.submit_workspace('55555555-5555-4555-8555-555555555555',
  (release.review_prod_candidate('33333333-3333-4333-8333-333333333333')->'configs'), '{}',
  '33333333-3333-4333-8333-333333333333','fixture:1','Minor candidate');
RESET SESSION AUTHORIZATION;
SET SESSION AUTHORIZATION minigames_release_approver;
DO $$ BEGIN
  IF release.approve_workspace('55555555-5555-4555-8555-555555555555','fixture:2','minor') <> '1.1.0' THEN
    RAISE EXCEPTION 'minor bump did not reset patch';
  END IF;
END $$;
RESET SESSION AUTHORIZATION;
SET SESSION AUTHORIZATION minigames_release_submitter;
SELECT release.submit_workspace('66666666-6666-4666-8666-666666666666',
  (release.review_prod_candidate('55555555-5555-4555-8555-555555555555')->'configs'), '{}',
  '55555555-5555-4555-8555-555555555555','fixture:1','Major candidate');
RESET SESSION AUTHORIZATION;
SET SESSION AUTHORIZATION minigames_release_approver;
DO $$ BEGIN
  IF release.approve_workspace('66666666-6666-4666-8666-666666666666','fixture:2','major') <> '2.0.0' THEN
    RAISE EXCEPTION 'major bump did not reset minor and patch';
  END IF;
END $$;
RESET SESSION AUTHORIZATION;
SET SESSION AUTHORIZATION minigames_release_viewer;
DO $$ BEGIN
  IF (SELECT target_version FROM release.workspace_versions('55555555-5555-4555-8555-555555555555')) <> '2.0.0'
     OR (SELECT applied_version FROM release.workspace_versions('55555555-5555-4555-8555-555555555555')) <> '1.1.0' THEN
    RAISE EXCEPTION 'viewer version lookup returned wrong versions';
  END IF;
END $$;
RESET SESSION AUTHORIZATION;
SET SESSION AUTHORIZATION minigames_release_viewer;
DO $$ BEGIN
  IF (SELECT id FROM release.workspace_current()) IS DISTINCT FROM '66666666-6666-4666-8666-666666666666'::uuid THEN
    RAISE EXCEPTION 'approved candidate was not activated';
  END IF;
END $$;
RESET SESSION AUTHORIZATION;
DO $$ DECLARE configs jsonb; item jsonb; restored jsonb; runtime jsonb; id uuid:='88888888-8888-4888-8888-888888888888';
BEGIN
  SELECT w.configs INTO configs FROM release.workspace_current() AS w;
  item:='{"target":"fabric-api.jar","source":{"type":"file","path":"depend/fabric-api.jar"},"origin":{"type":"modrinth","project":"fabric-api","version":"project-version","filename":"fabric-api.jar"}}';
  configs:=jsonb_set(configs,'{mods.json,artifacts}',jsonb_build_object('fabric-api/26.2',jsonb_build_object('files',jsonb_build_array(item))));
  PERFORM release.store_revision(id,configs,jsonb_build_object('depend/fabric-api.jar',
    jsonb_build_object('sha256',repeat('a',64),'size',17,'object_key','cas/sha256/aa/'||repeat('a',64)||'.jar')),'fixture:origin');
  restored:=release.revision_configs(id)#>'{mods.json,artifacts,fabric-api/26.2,files,0}';
  runtime:=release.runtime_configs(id)#>'{mods.json,artifacts,fabric-api/26.2,files,0}';
  IF restored IS DISTINCT FROM item OR runtime IS DISTINCT FROM item-'origin' THEN
    RAISE EXCEPTION 'artifact origin did not round-trip separately from the runtime delivery source';
  END IF;
END $$;
DO $$ DECLARE configs jsonb; doc jsonb; item jsonb; id uuid:='99999999-9999-4999-8999-999999999999';
BEGIN
  SELECT w.configs INTO configs FROM release.workspace_current() AS w;
  item:=jsonb_build_object('target','fabric-api.jar','sha256',repeat('a',64),'source',
    '{"type":"modrinth","project":"Abc12345","version":"Def12345","filename":"fabric-api.jar"}'::jsonb);
  doc:=jsonb_set(configs,'{mods.json,artifacts}',jsonb_build_object('fabric-api/26.2',jsonb_build_object('files',jsonb_build_array(item))));
  PERFORM release.store_revision(id,doc,'{}','fixture:modrinth');
  IF release.runtime_configs(id)#>'{mods.json,artifacts,fabric-api/26.2,files,0}' IS DISTINCT FROM item
     OR release.revision_objects(id) IS DISTINCT FROM '{}'::jsonb THEN
    RAISE EXCEPTION 'direct Modrinth file did not round-trip without OSS';
  END IF;
  BEGIN
    PERFORM release.assert_revision(doc#-'{mods.json,artifacts,fabric-api/26.2,files,0,sha256}','{}');
    RAISE EXCEPTION 'unsigned Modrinth file was accepted';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'invalid pinned Modrinth source' THEN RAISE; END IF;
  END;
END $$;
ROLLBACK;
