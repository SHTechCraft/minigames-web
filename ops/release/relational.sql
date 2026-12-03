-- Relational snapshot storage. Run after schema.sql, in the same transaction.
CREATE TABLE IF NOT EXISTS release.config_documents (
  revision_id uuid NOT NULL REFERENCES release.revisions(id) ON DELETE CASCADE,
  path text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('server','core','plugin','mod','world','resourcepack','external')),
  PRIMARY KEY (revision_id,path)
);
CREATE TABLE IF NOT EXISTS release.config_values (
  revision_id uuid NOT NULL,
  document_path text NOT NULL,
  node_path text[] NOT NULL,
  parent_path text[],
  member_key text,
  array_index integer,
  value_type text NOT NULL CHECK (value_type IN ('object','array','string','number','boolean','null')),
  scalar_value text,
  PRIMARY KEY (revision_id,document_path,node_path),
  FOREIGN KEY (revision_id,document_path) REFERENCES release.config_documents(revision_id,path) ON DELETE CASCADE,
  CHECK ((node_path='{}' AND parent_path IS NULL AND member_key IS NULL AND array_index IS NULL)
      OR (parent_path IS NOT NULL AND ((member_key IS NOT NULL) <> (array_index IS NOT NULL)))),
  CHECK ((value_type IN ('string','number','boolean') AND scalar_value IS NOT NULL)
      OR (value_type IN ('object','array','null') AND scalar_value IS NULL))
);
CREATE TABLE IF NOT EXISTS release.release_objects (
  revision_id uuid NOT NULL REFERENCES release.revisions(id) ON DELETE CASCADE,
  path text NOT NULL,
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  size bigint NOT NULL CHECK (size BETWEEN 0 AND 5368709120),
  object_key text NOT NULL,
  PRIMARY KEY (revision_id,path)
);
CREATE TABLE IF NOT EXISTS release.server_definitions (
  revision_id uuid NOT NULL, path text NOT NULL,
  core_kind text NOT NULL, minecraft_version text NOT NULL, loader_version text, loader_version_present boolean NOT NULL,
  java_version text NOT NULL, jar text, jar_present boolean NOT NULL,
  initial_mib integer NOT NULL, maximum_mib integer NOT NULL, properties_present boolean NOT NULL,
  PRIMARY KEY(revision_id,path), FOREIGN KEY(revision_id,path) REFERENCES release.config_documents(revision_id,path) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS release.server_properties (
  revision_id uuid NOT NULL, path text NOT NULL, name text NOT NULL, value text NOT NULL,
  PRIMARY KEY(revision_id,path,name), FOREIGN KEY(revision_id,path) REFERENCES release.server_definitions(revision_id,path) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS release.artifact_bundles (
  revision_id uuid NOT NULL, path text NOT NULL, artifact_key text NOT NULL,
  archive text, archive_present boolean NOT NULL,
  PRIMARY KEY(revision_id,path,artifact_key), FOREIGN KEY(revision_id,path) REFERENCES release.config_documents(revision_id,path) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS release.artifact_files (
  revision_id uuid NOT NULL, path text NOT NULL, artifact_key text NOT NULL, ordinal integer NOT NULL,
  target text NOT NULL, sha256 text, sha512 text, sha512_present boolean NOT NULL, size bigint,
  source_type text NOT NULL, source_path text, source_url text, source_key text,
  project text, source_version text, filename text, game_version text, loader text,
  resource_id integer, project_id integer, file_id integer, version_id integer, loader_type integer,
  PRIMARY KEY(revision_id,path,artifact_key,ordinal),
  FOREIGN KEY(revision_id,path,artifact_key) REFERENCES release.artifact_bundles(revision_id,path,artifact_key) ON DELETE CASCADE
);
ALTER TABLE release.artifact_files ADD COLUMN IF NOT EXISTS origin jsonb CHECK (origin IS NULL OR jsonb_typeof(origin)='object');
CREATE TABLE IF NOT EXISTS release.resource_packs (
  revision_id uuid NOT NULL, path text NOT NULL, pack_id text NOT NULL, pack_uuid uuid NOT NULL,
  sha1 text NOT NULL, sha256 text NOT NULL, size bigint NOT NULL, pack_format integer NOT NULL,
  link_id text NOT NULL, short_url text NOT NULL, updated_at timestamptz NOT NULL, updated_at_source text NOT NULL,
  PRIMARY KEY(revision_id,path,pack_id), FOREIGN KEY(revision_id,path) REFERENCES release.config_documents(revision_id,path) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS config_values_parent ON release.config_values(revision_id,document_path,parent_path,array_index,member_key);

CREATE OR REPLACE FUNCTION release.put_json_node(p_revision uuid,p_document text,p_path text[],p_value jsonb,p_parent text[] DEFAULT NULL,p_key text DEFAULT NULL,p_index integer DEFAULT NULL) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,release AS $$
DECLARE t text:=jsonb_typeof(p_value); e record;
BEGIN
  INSERT INTO release.config_values(revision_id,document_path,node_path,parent_path,member_key,array_index,value_type,scalar_value)
  VALUES(p_revision,p_document,p_path,p_parent,p_key,p_index,t,CASE WHEN t='string' THEN p_value#>>'{}' WHEN t IN ('number','boolean') THEN p_value::text END);
  IF t='object' THEN
    FOR e IN SELECT key,value FROM jsonb_each(p_value) LOOP
      PERFORM release.put_json_node(p_revision,p_document,p_path||e.key,e.value,p_path,e.key,NULL);
    END LOOP;
  ELSIF t='array' THEN
    FOR e IN SELECT value,ordinality::integer-1 AS i FROM jsonb_array_elements(p_value) WITH ORDINALITY LOOP
      PERFORM release.put_json_node(p_revision,p_document,p_path||('#'||e.i),e.value,p_path,NULL,e.i);
    END LOOP;
  END IF;
END $$;

CREATE OR REPLACE FUNCTION release.json_node(p_revision uuid,p_document text,p_path text[]) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,release AS $$
DECLARE n release.config_values%ROWTYPE; result jsonb;
BEGIN
  SELECT * INTO STRICT n FROM release.config_values WHERE revision_id=p_revision AND document_path=p_document AND node_path=p_path;
  IF n.value_type='object' THEN
    SELECT coalesce(jsonb_object_agg(c.member_key,release.json_node(p_revision,p_document,c.node_path)),'{}'::jsonb) INTO result
    FROM release.config_values c WHERE c.revision_id=p_revision AND c.document_path=p_document AND c.parent_path=p_path;
  ELSIF n.value_type='array' THEN
    SELECT coalesce(jsonb_agg(release.json_node(p_revision,p_document,c.node_path) ORDER BY c.array_index),'[]'::jsonb) INTO result
    FROM release.config_values c WHERE c.revision_id=p_revision AND c.document_path=p_document AND c.parent_path=p_path;
  ELSIF n.value_type='string' THEN result:=to_jsonb(n.scalar_value);
  ELSIF n.value_type='number' THEN result:=n.scalar_value::jsonb;
  ELSIF n.value_type='boolean' THEN result:=to_jsonb(n.scalar_value::boolean);
  ELSE result:='null'::jsonb; END IF;
  RETURN result;
END $$;

CREATE OR REPLACE FUNCTION release.artifact_file_json(f release.artifact_files) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,release AS $$
DECLARE src jsonb:=jsonb_build_object('type',f.source_type); result jsonb;
BEGIN
  src:=src||CASE f.source_type
    WHEN 'file' THEN jsonb_build_object('path',f.source_path)
    WHEN 'url' THEN jsonb_build_object('url',f.source_url)
    WHEN 'oss' THEN jsonb_build_object('key',f.source_key)
    WHEN 'modrinth_latest' THEN jsonb_build_object('project',f.project,'game_version',f.game_version,'loader',f.loader)
    WHEN 'paper' THEN jsonb_build_object('project',f.project,'game_version',f.game_version)
    WHEN 'fabric' THEN jsonb_build_object('game_version',f.game_version)
    WHEN 'spigot_latest' THEN jsonb_build_object('resource_id',f.resource_id,'game_version',f.game_version)
    WHEN 'curseforge_latest' THEN jsonb_build_object('project_id',f.project_id,'game_version',f.game_version,'loader_type',f.loader_type)
    WHEN 'modrinth' THEN jsonb_build_object('project',f.project,'version',f.source_version,'filename',f.filename)
    WHEN 'curseforge' THEN jsonb_build_object('project_id',f.project_id,'file_id',f.file_id)
    WHEN 'spigot' THEN jsonb_build_object('resource_id',f.resource_id,'version_id',f.version_id)
  END;
  result:=jsonb_build_object('target',f.target,'source',src);
  IF f.sha256 IS NOT NULL THEN result:=result||jsonb_build_object('sha256',f.sha256); END IF;
  IF f.sha512_present THEN result:=result||jsonb_build_object('sha512',f.sha512); END IF;
  IF f.size IS NOT NULL THEN result:=result||jsonb_build_object('size',f.size); END IF;
  IF f.origin IS NOT NULL THEN result:=result||jsonb_build_object('origin',f.origin); END IF;
  RETURN result;
END $$;

CREATE OR REPLACE FUNCTION release.document_json(p_revision uuid,p_path text,p_kind text) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,release AS $$
DECLARE s release.server_definitions%ROWTYPE; result jsonb; props jsonb;
BEGIN
 IF p_kind='server' THEN
  SELECT * INTO STRICT s FROM release.server_definitions WHERE revision_id=p_revision AND path=p_path;
  result:=release.json_node(p_revision,p_path,'{}')
    ||jsonb_build_object('core',jsonb_build_object('kind',s.core_kind,'minecraft_version',s.minecraft_version,'java',s.java_version),
                         'memory',jsonb_build_object('initial_mib',s.initial_mib,'maximum_mib',s.maximum_mib));
  IF s.loader_version_present THEN result:=jsonb_set(result,'{core,loader_version}',coalesce(to_jsonb(s.loader_version),'null'::jsonb)); END IF;
  IF s.jar_present THEN result:=jsonb_set(result,'{core,jar}',coalesce(to_jsonb(s.jar),'null'::jsonb)); END IF;
  IF s.properties_present THEN
    SELECT coalesce(jsonb_object_agg(name,value),'{}'::jsonb) INTO props FROM release.server_properties WHERE revision_id=p_revision AND path=p_path;
    result:=result||jsonb_build_object('properties',props);
  END IF;
  RETURN result;
 ELSIF p_kind IN ('core','plugin','mod','world') THEN
  SELECT jsonb_build_object('schema_version',1,'artifacts',coalesce(jsonb_object_agg(b.artifact_key,
    jsonb_build_object('files',(SELECT jsonb_agg(release.artifact_file_json(f) ORDER BY f.ordinal) FROM release.artifact_files f WHERE f.revision_id=b.revision_id AND f.path=b.path AND f.artifact_key=b.artifact_key))
    ||CASE WHEN b.archive_present THEN jsonb_build_object('archive',b.archive) ELSE '{}'::jsonb END),'{}'::jsonb))
    INTO result FROM release.artifact_bundles b WHERE b.revision_id=p_revision AND b.path=p_path;
  RETURN result;
 ELSIF p_kind='resourcepack' THEN
  SELECT jsonb_build_object('schema_version',1,'packs',coalesce(jsonb_object_agg(pack_id,jsonb_build_object(
    'uuid',pack_uuid,'sha1',sha1,'sha256',sha256,'size',size,'pack_format',pack_format,
    'link_id',link_id,'url',short_url,'updated_at',updated_at_source)),'{}'::jsonb))
    INTO result FROM release.resource_packs WHERE revision_id=p_revision AND path=p_path;
  RETURN result;
 ELSE RETURN release.json_node(p_revision,p_path,'{}'); END IF;
END $$;

CREATE OR REPLACE FUNCTION release.revision_configs(p_revision uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,release AS $$
 SELECT coalesce(jsonb_object_agg(d.path,release.document_json(d.revision_id,d.path,d.kind)),'{}'::jsonb) FROM release.config_documents d WHERE d.revision_id=p_revision
$$;
CREATE OR REPLACE FUNCTION release.revision_objects(p_revision uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,release AS $$
 SELECT coalesce(jsonb_object_agg(o.path,jsonb_build_object('sha256',o.sha256,'size',o.size,'object_key',o.object_key)),'{}'::jsonb) FROM release.release_objects o WHERE o.revision_id=p_revision
$$;

CREATE OR REPLACE FUNCTION release.store_revision_data(p_revision uuid,p_configs jsonb,p_objects jsonb) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,release AS $$
DECLARE c record; o record; b record; f record; p record; k text; remainder jsonb;
BEGIN
 PERFORM release.assert_revision(p_configs,p_objects);
 FOR c IN SELECT key,value FROM jsonb_each(p_configs) LOOP
  k:=CASE WHEN c.key='servers/external-servers.json' THEN 'external' WHEN c.key LIKE 'servers/%' THEN 'server' WHEN c.key='cores.json' THEN 'core' WHEN c.key='plugins.json' THEN 'plugin' WHEN c.key='mods.json' THEN 'mod' WHEN c.key='worlds.json' THEN 'world' WHEN c.key='resourcepacks.json' THEN 'resourcepack' ELSE 'external' END;
  INSERT INTO release.config_documents VALUES(p_revision,c.key,k);
  IF k='server' THEN
   INSERT INTO release.server_definitions VALUES(p_revision,c.key,c.value#>>'{core,kind}',c.value#>>'{core,minecraft_version}',c.value#>>'{core,loader_version}',c.value->'core' ? 'loader_version',
     c.value#>>'{core,java}',c.value#>>'{core,jar}',c.value->'core' ? 'jar',(c.value#>>'{memory,initial_mib}')::integer,(c.value#>>'{memory,maximum_mib}')::integer,c.value ? 'properties');
   INSERT INTO release.server_properties SELECT p_revision,c.key,key,value FROM jsonb_each_text(coalesce(c.value->'properties','{}'::jsonb));
   remainder:=c.value-'core'-'memory'-'properties'; PERFORM release.put_json_node(p_revision,c.key,'{}',remainder);
  ELSIF k IN ('core','plugin','mod','world') THEN
   FOR b IN SELECT key,value FROM jsonb_each(c.value->'artifacts') LOOP
    INSERT INTO release.artifact_bundles VALUES(p_revision,c.key,b.key,b.value->>'archive',b.value ? 'archive');
    FOR f IN SELECT value,ordinality::integer-1 ordinal FROM jsonb_array_elements(b.value->'files') WITH ORDINALITY LOOP
     INSERT INTO release.artifact_files VALUES(p_revision,c.key,b.key,f.ordinal,f.value->>'target',f.value->>'sha256',f.value->>'sha512',f.value ? 'sha512',(f.value->>'size')::bigint,
      f.value#>>'{source,type}',f.value#>>'{source,path}',f.value#>>'{source,url}',f.value#>>'{source,key}',f.value#>>'{source,project}',f.value#>>'{source,version}',f.value#>>'{source,filename}',f.value#>>'{source,game_version}',f.value#>>'{source,loader}',
      (f.value#>>'{source,resource_id}')::integer,(f.value#>>'{source,project_id}')::integer,(f.value#>>'{source,file_id}')::integer,(f.value#>>'{source,version_id}')::integer,(f.value#>>'{source,loader_type}')::integer,f.value->'origin');
    END LOOP;
   END LOOP;
  ELSIF k='resourcepack' THEN
   FOR p IN SELECT key,value FROM jsonb_each(c.value->'packs') LOOP
    INSERT INTO release.resource_packs VALUES(p_revision,c.key,p.key,(p.value->>'uuid')::uuid,p.value->>'sha1',p.value->>'sha256',(p.value->>'size')::bigint,(p.value->>'pack_format')::integer,p.value->>'link_id',p.value->>'url',(p.value->>'updated_at')::timestamptz,p.value->>'updated_at');
   END LOOP;
  ELSE PERFORM release.put_json_node(p_revision,c.key,'{}',c.value); END IF;
 END LOOP;
 FOR o IN SELECT key,value FROM jsonb_each(p_objects) LOOP
  IF (SELECT array_agg(key ORDER BY key) FROM jsonb_object_keys(o.value) key) IS DISTINCT FROM ARRAY['object_key','sha256','size'] THEN RAISE EXCEPTION 'unsupported object metadata fields at %',o.key; END IF;
  INSERT INTO release.release_objects VALUES(p_revision,o.key,o.value->>'sha256',(o.value->>'size')::bigint,o.value->>'object_key');
 END LOOP;
END $$;
CREATE OR REPLACE FUNCTION release.store_revision(p_revision uuid,p_configs jsonb,p_objects jsonb,p_created_by text) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,release AS $$
BEGIN
 INSERT INTO release.revisions(id,created_by) VALUES(p_revision,p_created_by);
 PERFORM release.store_revision_data(p_revision,p_configs,p_objects);
 IF release.revision_configs(p_revision) IS DISTINCT FROM p_configs OR release.revision_objects(p_revision) IS DISTINCT FROM p_objects THEN
  RAISE EXCEPTION 'release config does not round-trip through relational storage';
 END IF;
END $$;

-- Backfill atomically and prove exact JSONB equality before removing legacy snapshots.
DO $$ DECLARE r record;
BEGIN
 IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='release' AND table_name='revisions' AND column_name='configs') THEN
  FOR r IN SELECT id,configs,objects FROM release.revisions WHERE configs IS NOT NULL AND objects IS NOT NULL LOOP
   IF NOT EXISTS (SELECT 1 FROM release.config_documents WHERE revision_id=r.id) THEN PERFORM release.store_revision_data(r.id,r.configs,r.objects); END IF;
   IF release.revision_configs(r.id) IS DISTINCT FROM r.configs OR release.revision_objects(r.id) IS DISTINCT FROM r.objects THEN RAISE EXCEPTION 'relational backfill mismatch for %',r.id; END IF;
  END LOOP;
 END IF;
END $$;

DROP FUNCTION IF EXISTS release.workspace_current();
DROP FUNCTION IF EXISTS release.workspace_revision(uuid);
DROP FUNCTION IF EXISTS release.review_prod_candidate(uuid);
DROP FUNCTION IF EXISTS release.current_release();
DROP FUNCTION IF EXISTS release.request_downloads(uuid,jsonb);
DROP FUNCTION IF EXISTS release.submit_prod(uuid,jsonb,jsonb,uuid);
DROP FUNCTION IF EXISTS release.submit_workspace(uuid,jsonb,jsonb,uuid,text,text);
ALTER TABLE release.revisions DROP COLUMN IF EXISTS configs;
ALTER TABLE release.revisions DROP COLUMN IF EXISTS objects;

CREATE FUNCTION release.submit_prod(p_revision_id uuid,p_configs jsonb,p_objects jsonb,p_base uuid) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,release AS $$ DECLARE current_id uuid; BEGIN SELECT revision_id INTO current_id FROM release.targets WHERE environment='prod' FOR SHARE; IF current_id IS DISTINCT FROM p_base THEN RAISE EXCEPTION 'production target moved'; END IF; PERFORM release.store_revision(p_revision_id,p_configs,p_objects,session_user); INSERT INTO release.prod_candidates(revision_id,base_revision_id,submitted_by) VALUES(p_revision_id,p_base,session_user); RETURN p_revision_id; END $$;
CREATE FUNCTION release.submit_workspace(p_revision_id uuid,p_configs jsonb,p_objects jsonb,p_base uuid,p_actor text,p_title text) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,release AS $$ DECLARE current_id uuid; BEGIN IF p_actor IS NULL OR p_actor='' OR p_title IS NULL OR length(p_title) NOT BETWEEN 1 AND 120 THEN RAISE EXCEPTION 'invalid workspace submission'; END IF; SELECT revision_id INTO current_id FROM release.targets WHERE environment='prod' FOR SHARE; IF current_id IS DISTINCT FROM p_base THEN RAISE EXCEPTION 'production target moved'; END IF; PERFORM release.store_revision(p_revision_id,p_configs,p_objects,p_actor); INSERT INTO release.prod_candidates(revision_id,base_revision_id,submitted_by,title) VALUES(p_revision_id,p_base,p_actor,p_title); RETURN p_revision_id; END $$;
CREATE FUNCTION release.workspace_current() RETURNS TABLE(id uuid,configs jsonb,objects jsonb,version text) LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,release AS $$ SELECT r.id,release.revision_configs(r.id),release.revision_objects(r.id),r.version FROM release.targets t JOIN release.revisions r ON r.id=t.revision_id WHERE t.environment='prod' $$;
CREATE FUNCTION release.workspace_revision(p_id uuid) RETURNS TABLE(id uuid,configs jsonb,objects jsonb,version text) LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,release AS $$ SELECT r.id,release.revision_configs(r.id),release.revision_objects(r.id),r.version FROM release.revisions r WHERE r.id=p_id $$;
CREATE FUNCTION release.review_prod_candidate(p_revision_id uuid) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,release AS $$ SELECT jsonb_build_object('id',r.id,'base',c.base_revision_id,'submitted_by',c.submitted_by,'approved_by',c.approved_by,'configs',release.revision_configs(r.id),'objects',release.revision_objects(r.id)) FROM release.prod_candidates c JOIN release.revisions r ON r.id=c.revision_id WHERE c.revision_id=p_revision_id $$;

CREATE OR REPLACE FUNCTION release.runtime_configs(p_revision uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,release AS $$
 SELECT coalesce(jsonb_object_agg(c.path,CASE WHEN c.kind IN ('core','plugin','mod','world')
  THEN jsonb_build_object('schema_version',1,'artifacts',coalesce((
   SELECT jsonb_object_agg(b.artifact_key,jsonb_build_object('files',(
    SELECT jsonb_agg(release.artifact_file_json(f)-'origin' ORDER BY f.ordinal) FROM release.artifact_files f
    WHERE f.revision_id=b.revision_id AND f.path=b.path AND f.artifact_key=b.artifact_key))
    ||CASE WHEN b.archive_present THEN jsonb_build_object('archive',b.archive) ELSE '{}'::jsonb END)
   FROM release.artifact_bundles b WHERE b.revision_id=c.revision_id AND b.path=c.path),'{}'::jsonb))
  ELSE release.document_json(c.revision_id,c.path,c.kind) END),'{}'::jsonb)
 FROM release.config_documents c WHERE c.revision_id=p_revision
$$;

CREATE FUNCTION release.current_release() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,release AS $$
DECLARE result jsonb;
BEGIN
 SELECT jsonb_build_object('id',r.id::text,'version',r.version,'configs',release.runtime_configs(r.id),
                           'objects',release.revision_objects(r.id)) INTO result
 FROM release.targets t JOIN release.revisions r ON r.id=t.revision_id
 WHERE t.environment='prod' AND session_user='minigames_release_prod';
 IF result IS NULL THEN RAISE EXCEPTION 'no current release for role'; END IF;
 RETURN result;
END $$;
CREATE FUNCTION release.request_downloads(p_revision uuid,p_paths jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,release AS $$ DECLARE current_id uuid; result jsonb; BEGIN IF jsonb_typeof(p_paths) IS DISTINCT FROM 'array' OR jsonb_array_length(p_paths)>50 OR EXISTS(SELECT 1 FROM jsonb_array_elements(p_paths)e WHERE jsonb_typeof(e)<>'string') THEN RAISE EXCEPTION 'paths must contain up to 50 strings'; END IF; IF session_user<>'minigames_release_prod' THEN RAISE EXCEPTION 'invalid release reader'; END IF; SELECT revision_id INTO current_id FROM release.targets WHERE environment='prod' FOR SHARE; IF current_id IS NULL OR current_id IS DISTINCT FROM p_revision THEN RAISE EXCEPTION 'revision is not current'; END IF; IF EXISTS(SELECT 1 FROM jsonb_array_elements_text(p_paths)p LEFT JOIN release.release_objects o ON o.revision_id=p_revision AND o.path=p WHERE o.path IS NULL) THEN RAISE EXCEPTION 'unknown object path'; END IF; INSERT INTO release.download_requests(revision_id,path,object_key) SELECT DISTINCT p_revision,p,o.object_key FROM jsonb_array_elements_text(p_paths)p JOIN release.release_objects o ON o.revision_id=p_revision AND o.path=p LEFT JOIN release.download_cache c ON c.revision_id=p_revision AND c.path=p AND c.expires_at>now()+interval '30 seconds' WHERE c.path IS NULL ON CONFLICT(revision_id,path) DO UPDATE SET status='pending',available_at=now() WHERE release.download_requests.status='signing' AND release.download_requests.claimed_at<now()-interval '1 minute'; SELECT coalesce(jsonb_object_agg(p,jsonb_build_object('url',c.url,'expires_at',c.expires_at)),'{}'::jsonb) INTO result FROM jsonb_array_elements_text(p_paths)p JOIN release.download_cache c ON c.revision_id=p_revision AND c.path=p AND c.expires_at>now()+interval '30 seconds'; RETURN result; END $$;
