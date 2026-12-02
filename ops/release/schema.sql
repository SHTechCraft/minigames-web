CREATE SCHEMA IF NOT EXISTS release;

CREATE TABLE IF NOT EXISTS release.revisions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  configs jsonb NOT NULL CHECK (jsonb_typeof(configs) = 'object'),
  objects jsonb NOT NULL CHECK (jsonb_typeof(objects) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by text NOT NULL CHECK (created_by <> '')
);

CREATE TABLE IF NOT EXISTS release.targets (
  environment text PRIMARY KEY CHECK (environment = 'prod'),
  revision_id uuid REFERENCES release.revisions(id),
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by text NOT NULL DEFAULT 'bootstrap',
  base_revision_id uuid REFERENCES release.revisions(id)
);
INSERT INTO release.targets(environment) VALUES ('prod') ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS release.prod_candidates (
  revision_id uuid PRIMARY KEY REFERENCES release.revisions(id),
  base_revision_id uuid REFERENCES release.revisions(id),
  submitted_by text NOT NULL,
  submitted_at timestamptz NOT NULL DEFAULT now(),
  title text NOT NULL DEFAULT '手动发布' CHECK (length(title) BETWEEN 1 AND 120),
  closed_by text,
  closed_at timestamptz,
  approved_by text,
  approved_at timestamptz
);
ALTER TABLE release.prod_candidates ALTER COLUMN submitted_by TYPE text, ALTER COLUMN approved_by TYPE text;
ALTER TABLE release.revisions ALTER COLUMN created_by TYPE text;
ALTER TABLE release.targets ALTER COLUMN updated_by TYPE text;
ALTER TABLE release.prod_candidates ADD COLUMN IF NOT EXISTS title text NOT NULL DEFAULT '手动发布';
ALTER TABLE release.prod_candidates ADD COLUMN IF NOT EXISTS closed_by text;
ALTER TABLE release.prod_candidates ADD COLUMN IF NOT EXISTS closed_at timestamptz;

CREATE TABLE IF NOT EXISTS release.target_audit (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  environment text NOT NULL,
  revision_id uuid NOT NULL,
  base_revision_id uuid,
  actor text NOT NULL,
  changed_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE release.target_audit ALTER COLUMN actor TYPE text;

CREATE TABLE IF NOT EXISTS release.download_cache (
  revision_id uuid NOT NULL REFERENCES release.revisions(id) ON DELETE CASCADE,
  path text NOT NULL,
  object_key text NOT NULL,
  url text NOT NULL,
  expires_at timestamptz NOT NULL,
  PRIMARY KEY (revision_id, path)
);

CREATE TABLE IF NOT EXISTS release.download_requests (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  revision_id uuid NOT NULL REFERENCES release.revisions(id) ON DELETE CASCADE,
  path text NOT NULL,
  object_key text NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'signing')),
  available_at timestamptz NOT NULL DEFAULT now(),
  claimed_at timestamptz,
  UNIQUE (revision_id, path)
);

CREATE OR REPLACE FUNCTION release.assert_revision(p_configs jsonb, p_objects jsonb) RETURNS void
LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog AS $$
DECLARE k text; v jsonb; src jsonb;
BEGIN
  IF jsonb_typeof(p_configs) IS DISTINCT FROM 'object' OR jsonb_typeof(p_objects) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'configs and objects must be objects'; END IF;
  FOREACH k IN ARRAY ARRAY['cores.json','mods.json','plugins.json','worlds.json','servers/Proxy.json','servers/Lobby.json'] LOOP
    IF NOT p_configs ? k OR jsonb_typeof(p_configs->k) <> 'object' THEN RAISE EXCEPTION 'missing config %', k; END IF;
  END LOOP;
  IF EXISTS (
    SELECT 1 FROM jsonb_each(p_configs) AS c(path, body)
    WHERE path !~ '^((cores|mods|plugins|worlds|resourcepacks)\.json|servers/[A-Za-z0-9_-]+\.json)$'
       OR jsonb_typeof(body) IS DISTINCT FROM 'object'
  ) THEN RAISE EXCEPTION 'unsupported config path or body'; END IF;
  FOR k, v IN SELECT * FROM jsonb_each(p_objects) LOOP
    IF length(k) > 1024 OR k !~ '^(files|depend)/[^/]+(/[^/]+)*$' OR k ~ '(^|/)\.\.?(/|$)' OR k ~ '[[:cntrl:]]' OR strpos(k, chr(92)) > 0 THEN
      RAISE EXCEPTION 'invalid object path';
    END IF;
    IF jsonb_typeof(v) IS DISTINCT FROM 'object' OR coalesce(v->>'sha256', '') !~ '^[0-9a-f]{64}$'
       OR jsonb_typeof(v->'size') IS DISTINCT FROM 'number' OR (v->>'size') !~ '^[0-9]{1,10}$'
       OR (v->>'size')::numeric > 5368709120
       OR coalesce(v->>'object_key', '') !~ ('^cas/sha256/' || substring(v->>'sha256',1,2) || '/' || (v->>'sha256') || '(\.[A-Za-z0-9._-]{1,48})?$') THEN
      RAISE EXCEPTION 'invalid release object metadata';
    END IF;
  END LOOP;
  FOREACH k IN ARRAY ARRAY['cores.json','mods.json','plugins.json','worlds.json'] LOOP
    IF jsonb_typeof(p_configs->k->'artifacts') IS DISTINCT FROM 'object' OR p_configs->k->>'schema_version' IS DISTINCT FROM '1' THEN
      RAISE EXCEPTION 'invalid manifest %', k;
    END IF;
    FOR src IN
      SELECT file->'source'
      FROM jsonb_each(p_configs->k->'artifacts') AS bundle(id, body)
      CROSS JOIN LATERAL jsonb_array_elements(body->'files') AS entry(file)
    LOOP
      IF jsonb_typeof(src) IS DISTINCT FROM 'object' OR (src->>'type') IS DISTINCT FROM 'file'
         OR coalesce(src->>'path', '') !~ '^depend/' OR NOT p_objects ? (src->>'path') THEN
        RAISE EXCEPTION 'invalid source in %', k;
      END IF;
    END LOOP;
  END LOOP;
END $$;

DROP FUNCTION IF EXISTS release.publish(text,uuid,jsonb,jsonb,text,uuid);

CREATE OR REPLACE FUNCTION release.submit_prod(p_revision_id uuid, p_configs jsonb, p_objects jsonb, p_base uuid) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, release AS $$
DECLARE current_id uuid;
BEGIN
  PERFORM release.assert_revision(p_configs, p_objects);
  SELECT revision_id INTO current_id FROM release.targets WHERE environment='prod' FOR SHARE;
  IF current_id IS DISTINCT FROM p_base THEN RAISE EXCEPTION 'production target moved'; END IF;
  INSERT INTO release.revisions(id,configs,objects,created_by) VALUES(p_revision_id,p_configs,p_objects,session_user);
  INSERT INTO release.prod_candidates(revision_id,base_revision_id,submitted_by) VALUES(p_revision_id,p_base,session_user);
  RETURN p_revision_id;
END $$;

CREATE OR REPLACE FUNCTION release.approve_prod(p_revision_id uuid) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, release AS $$
DECLARE current_id uuid; proposal release.prod_candidates%ROWTYPE;
BEGIN
  SELECT revision_id INTO current_id FROM release.targets WHERE environment='prod' FOR UPDATE;
  SELECT * INTO proposal FROM release.prod_candidates WHERE revision_id=p_revision_id FOR UPDATE;
  IF NOT FOUND OR proposal.approved_at IS NOT NULL OR proposal.closed_at IS NOT NULL THEN RAISE EXCEPTION 'no pending production candidate'; END IF;
  IF proposal.submitted_by=session_user THEN RAISE EXCEPTION 'cannot approve your own candidate'; END IF;
  IF current_id IS DISTINCT FROM proposal.base_revision_id THEN RAISE EXCEPTION 'production target moved'; END IF;
  UPDATE release.prod_candidates SET approved_by=session_user,approved_at=now() WHERE revision_id=p_revision_id;
  UPDATE release.targets SET revision_id=p_revision_id,base_revision_id=current_id,updated_at=now(),updated_by=session_user WHERE environment='prod';
  INSERT INTO release.target_audit(environment,revision_id,base_revision_id,actor) VALUES('prod',p_revision_id,current_id,session_user);
  RETURN p_revision_id;
END $$;

CREATE OR REPLACE FUNCTION release.submit_workspace(p_revision_id uuid, p_configs jsonb, p_objects jsonb, p_base uuid, p_actor text, p_title text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, release AS $$
DECLARE current_id uuid;
BEGIN
  IF p_actor IS NULL OR p_actor='' OR p_title IS NULL OR length(p_title) NOT BETWEEN 1 AND 120 THEN RAISE EXCEPTION 'invalid workspace submission'; END IF;
  PERFORM release.assert_revision(p_configs,p_objects);
  SELECT revision_id INTO current_id FROM release.targets WHERE environment='prod' FOR SHARE;
  IF current_id IS DISTINCT FROM p_base THEN RAISE EXCEPTION 'production target moved'; END IF;
  INSERT INTO release.revisions(id,configs,objects,created_by) VALUES(p_revision_id,p_configs,p_objects,p_actor);
  INSERT INTO release.prod_candidates(revision_id,base_revision_id,submitted_by,title) VALUES(p_revision_id,p_base,p_actor,p_title);
  RETURN p_revision_id;
END $$;

CREATE OR REPLACE FUNCTION release.approve_workspace(p_revision_id uuid,p_actor text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, release AS $$
DECLARE current_id uuid; proposal release.prod_candidates%ROWTYPE;
BEGIN
  SELECT revision_id INTO current_id FROM release.targets WHERE environment='prod' FOR UPDATE;
  SELECT * INTO proposal FROM release.prod_candidates WHERE revision_id=p_revision_id FOR UPDATE;
  IF NOT FOUND OR proposal.approved_at IS NOT NULL OR proposal.closed_at IS NOT NULL THEN RAISE EXCEPTION 'no pending production candidate'; END IF;
  IF proposal.submitted_by=p_actor THEN RAISE EXCEPTION 'cannot approve your own candidate'; END IF;
  IF current_id IS DISTINCT FROM proposal.base_revision_id THEN RAISE EXCEPTION 'production target moved'; END IF;
  UPDATE release.prod_candidates SET approved_by=p_actor,approved_at=now() WHERE revision_id=p_revision_id;
  UPDATE release.targets SET revision_id=p_revision_id,base_revision_id=current_id,updated_at=now(),updated_by=p_actor WHERE environment='prod';
  INSERT INTO release.target_audit(environment,revision_id,base_revision_id,actor) VALUES('prod',p_revision_id,current_id,p_actor);
  RETURN p_revision_id;
END $$;

CREATE OR REPLACE FUNCTION release.close_own_workspace(p_revision_id uuid,p_actor text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, release AS $$
BEGIN
  UPDATE release.prod_candidates SET closed_by=p_actor,closed_at=now()
  WHERE revision_id=p_revision_id AND submitted_by=p_actor AND approved_at IS NULL AND closed_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'no pending production candidate'; END IF;
END $$;

CREATE OR REPLACE FUNCTION release.close_workspace(p_revision_id uuid,p_actor text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, release AS $$
BEGIN
  UPDATE release.prod_candidates SET closed_by=p_actor,closed_at=now()
  WHERE revision_id=p_revision_id AND approved_at IS NULL AND closed_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'no pending production candidate'; END IF;
END $$;

CREATE OR REPLACE FUNCTION release.workspace_current() RETURNS TABLE(id uuid,configs jsonb,objects jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, release AS $$
  SELECT r.id,r.configs,r.objects FROM release.targets t JOIN release.revisions r ON r.id=t.revision_id WHERE t.environment='prod'
$$;

CREATE OR REPLACE FUNCTION release.workspace_revision(p_id uuid) RETURNS TABLE(id uuid,configs jsonb,objects jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, release AS $$
  SELECT r.id,r.configs,r.objects FROM release.revisions r WHERE r.id=p_id
$$;

CREATE OR REPLACE FUNCTION release.workspace_changes() RETURNS TABLE(id uuid,title text,state text,submitted_by text,created_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, release AS $$
  SELECT c.revision_id,c.title,CASE WHEN c.approved_at IS NOT NULL THEN 'approved' WHEN c.closed_at IS NOT NULL THEN 'closed' ELSE 'pending' END,c.submitted_by,c.submitted_at
  FROM release.prod_candidates c ORDER BY c.submitted_at DESC LIMIT 100
$$;

CREATE OR REPLACE FUNCTION release.workspace_change(p_id uuid) RETURNS TABLE(id uuid,title text,state text,submitted_by text,created_at timestamptz,base_revision_id uuid,revision_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, release AS $$
  SELECT c.revision_id,c.title,CASE WHEN c.approved_at IS NOT NULL THEN 'approved' WHEN c.closed_at IS NOT NULL THEN 'closed' ELSE 'pending' END,c.submitted_by,c.submitted_at,c.base_revision_id,c.revision_id
  FROM release.prod_candidates c WHERE c.revision_id=p_id
$$;

CREATE OR REPLACE FUNCTION release.prod_target() RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, release AS $$
  SELECT revision_id FROM release.targets WHERE environment='prod'
$$;

CREATE OR REPLACE FUNCTION release.review_prod_candidate(p_revision_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, release AS $$
  SELECT jsonb_build_object('id',r.id,'base',c.base_revision_id,'submitted_by',c.submitted_by,
                            'approved_by',c.approved_by,'configs',r.configs,'objects',r.objects)
  FROM release.prod_candidates c JOIN release.revisions r ON r.id=c.revision_id
  WHERE c.revision_id=p_revision_id
$$;

CREATE OR REPLACE FUNCTION release.current_release() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, release AS $$
DECLARE result jsonb;
BEGIN
  SELECT jsonb_build_object('id',r.id::text,'configs',r.configs,'objects',r.objects) INTO result
  FROM release.targets t JOIN release.revisions r ON r.id=t.revision_id
  WHERE t.environment='prod' AND session_user='minigames_release_prod';
  IF result IS NULL THEN RAISE EXCEPTION 'no current release for role'; END IF;
  RETURN result;
END $$;

CREATE OR REPLACE FUNCTION release.request_downloads(p_revision uuid, p_paths jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, release AS $$
DECLARE current_id uuid; bad boolean; result jsonb;
BEGIN
  IF jsonb_typeof(p_paths) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'paths must be a string array'; END IF;
  IF jsonb_array_length(p_paths) > 50 OR EXISTS (SELECT 1 FROM jsonb_array_elements(p_paths) e WHERE jsonb_typeof(e) <> 'string') THEN RAISE EXCEPTION 'paths must contain up to 50 strings'; END IF;
  IF session_user <> 'minigames_release_prod' THEN RAISE EXCEPTION 'invalid release reader'; END IF;
  SELECT revision_id INTO current_id FROM release.targets WHERE environment='prod' FOR SHARE;
  IF current_id IS NULL OR current_id IS DISTINCT FROM p_revision THEN RAISE EXCEPTION 'revision is not current'; END IF;
  SELECT EXISTS(SELECT 1 FROM jsonb_array_elements_text(p_paths) p LEFT JOIN release.revisions r ON r.id=p_revision WHERE NOT r.objects ? p) INTO bad;
  IF bad THEN RAISE EXCEPTION 'unknown object path'; END IF;
  INSERT INTO release.download_requests(revision_id,path,object_key)
    SELECT DISTINCT p_revision,p,r.objects->p->>'object_key' FROM jsonb_array_elements_text(p_paths) p JOIN release.revisions r ON r.id=p_revision
    LEFT JOIN release.download_cache c ON c.revision_id=p_revision AND c.path=p AND c.expires_at > now()+interval '30 seconds'
    WHERE c.path IS NULL ON CONFLICT (revision_id,path) DO UPDATE SET status='pending',available_at=now() WHERE release.download_requests.status='signing' AND release.download_requests.claimed_at < now()-interval '1 minute';
  SELECT coalesce(jsonb_object_agg(p,jsonb_build_object('url',c.url,'expires_at',c.expires_at)), '{}'::jsonb) INTO result
    FROM jsonb_array_elements_text(p_paths) p JOIN release.download_cache c ON c.revision_id=p_revision AND c.path=p AND c.expires_at > now()+interval '30 seconds';
  RETURN result;
END $$;

CREATE OR REPLACE FUNCTION release.claim_downloads(p_limit integer DEFAULT 50) RETURNS TABLE(id bigint, object_key text)
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, release AS $$
  WITH picked AS (SELECT r.id FROM release.download_requests r WHERE EXISTS (SELECT 1 FROM release.targets t WHERE t.environment='prod' AND t.revision_id=r.revision_id) AND r.available_at<=now() AND (r.status='pending' OR r.claimed_at<now()-interval '1 minute') ORDER BY r.id FOR UPDATE OF r SKIP LOCKED LIMIT least(greatest(p_limit,1),100)),
  claimed AS (UPDATE release.download_requests r SET status='signing',claimed_at=now() FROM picked WHERE r.id=picked.id RETURNING r.id,r.object_key)
  SELECT * FROM claimed
$$;

CREATE OR REPLACE FUNCTION release.complete_download(p_id bigint, p_url text, p_expires_at timestamptz) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, release AS $$
DECLARE req release.download_requests%ROWTYPE;
BEGIN
  IF p_url IS NULL OR p_url !~ '^https://' OR p_expires_at IS NULL OR p_expires_at <= now()+interval '30 seconds' OR p_expires_at > now()+interval '1 hour' THEN RAISE EXCEPTION 'invalid signed URL'; END IF;
  DELETE FROM release.download_requests WHERE id=p_id AND status='signing' RETURNING * INTO req;
  IF req.id IS NULL THEN RAISE EXCEPTION 'request not claimed'; END IF;
  INSERT INTO release.download_cache(revision_id,path,object_key,url,expires_at) VALUES(req.revision_id,req.path,req.object_key,p_url,p_expires_at)
  ON CONFLICT (revision_id,path) DO UPDATE SET object_key=excluded.object_key,url=excluded.url,expires_at=excluded.expires_at;
END $$;
