CREATE SCHEMA IF NOT EXISTS release;

CREATE TABLE IF NOT EXISTS release.revisions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by text NOT NULL CHECK (created_by <> '')
);

ALTER TABLE release.revisions ADD COLUMN IF NOT EXISTS version text;
ALTER TABLE release.revisions DROP CONSTRAINT IF EXISTS revisions_version_check;
ALTER TABLE release.revisions ADD CONSTRAINT revisions_version_check CHECK (version IS NULL OR version ~ '^[0-9]+\.[0-9]+\.[0-9]+$');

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

-- Preserve approval chronology while assigning stable display versions to existing releases.
WITH approved AS (
  SELECT r.id, row_number() OVER (ORDER BY coalesce(c.approved_at,a.changed_at,r.created_at),r.id) - 1 AS patch
  FROM release.revisions r
  LEFT JOIN release.prod_candidates c ON c.revision_id=r.id AND c.approved_at IS NOT NULL
  LEFT JOIN LATERAL (SELECT min(changed_at) AS changed_at FROM release.target_audit WHERE revision_id=r.id) a ON true
  WHERE c.revision_id IS NOT NULL OR a.changed_at IS NOT NULL
     OR EXISTS (SELECT 1 FROM release.targets t WHERE t.revision_id=r.id)
), numbered AS (
  SELECT id, '1.0.' || patch AS version FROM approved
)
UPDATE release.revisions r SET version=n.version FROM numbered n WHERE r.id=n.id AND r.version IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS revisions_version_unique ON release.revisions(version) WHERE version IS NOT NULL;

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
DECLARE k text; v jsonb; src jsonb; artifact jsonb;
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
  IF EXISTS (
    SELECT 1 FROM jsonb_each(p_configs) AS c(path,body)
    WHERE path ~ '^servers/[A-Za-z0-9_-]+\.json$' AND path <> 'servers/external-servers.json'
      AND (jsonb_typeof(body->'core') IS DISTINCT FROM 'object'
        OR coalesce(body->'core'->>'kind','') NOT IN ('paper','velocity','fabric')
        OR jsonb_typeof(body->'memory') IS DISTINCT FROM 'object'
        OR jsonb_typeof(body->'memory'->'initial_mib') IS DISTINCT FROM 'number'
        OR jsonb_typeof(body->'memory'->'maximum_mib') IS DISTINCT FROM 'number'
        OR jsonb_typeof(body->'plugins') IS DISTINCT FROM 'array'
        OR jsonb_typeof(body->'mods') IS DISTINCT FROM 'array'
        OR jsonb_typeof(body->'properties') IS DISTINCT FROM 'object')
  ) THEN RAISE EXCEPTION 'invalid server definition'; END IF;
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
    FOR artifact IN
      SELECT file
      FROM jsonb_each(p_configs->k->'artifacts') AS bundle(id, body)
      CROSS JOIN LATERAL jsonb_array_elements(body->'files') AS entry(file)
    LOOP
      src:=artifact->'source';
      IF src->>'type'='modrinth' AND k='mods.json' THEN
        IF jsonb_typeof(artifact->'sha256') IS DISTINCT FROM 'string' OR artifact->>'sha256' !~ '^[0-9a-f]{64}$'
           OR coalesce(src->>'project','') !~ '^[A-Za-z0-9]{8}$' OR coalesce(src->>'version','') !~ '^[A-Za-z0-9]{8}$'
           OR coalesce(src->>'filename','') !~* '^[^/[:cntrl:]]+[.]jar$' OR char_length(src->>'filename')>255 OR strpos(src->>'filename',chr(92))>0
           OR (SELECT array_agg(key ORDER BY key) FROM jsonb_object_keys(src) key) IS DISTINCT FROM ARRAY['filename','project','type','version'] THEN
          RAISE EXCEPTION 'invalid pinned Modrinth source';
        END IF;
      ELSIF jsonb_typeof(src) IS DISTINCT FROM 'object' OR (src->>'type') IS DISTINCT FROM 'file'
          OR coalesce(src->>'path', '') !~ '^depend/' OR NOT p_objects ? (src->>'path') THEN
        RAISE EXCEPTION 'invalid source in %', k;
      END IF;
    END LOOP;
  END LOOP;
END $$;

DROP FUNCTION IF EXISTS release.publish(text,uuid,jsonb,jsonb,text,uuid);


CREATE OR REPLACE FUNCTION release.approve_prod(p_revision_id uuid) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, release AS $$
DECLARE current_id uuid; current_version text; next_version text; proposal release.prod_candidates%ROWTYPE;
BEGIN
  SELECT revision_id INTO current_id FROM release.targets WHERE environment='prod' FOR UPDATE;
  SELECT version INTO current_version FROM release.revisions WHERE id=current_id;
  SELECT * INTO proposal FROM release.prod_candidates WHERE revision_id=p_revision_id FOR UPDATE;
  IF NOT FOUND OR proposal.approved_at IS NOT NULL OR proposal.closed_at IS NOT NULL THEN RAISE EXCEPTION 'no pending production candidate'; END IF;
  IF proposal.submitted_by=session_user THEN RAISE EXCEPTION 'cannot approve your own candidate'; END IF;
  IF current_id IS DISTINCT FROM proposal.base_revision_id THEN RAISE EXCEPTION 'production target moved'; END IF;
  IF current_version IS NULL THEN next_version := '1.0.0'; ELSE
    next_version := split_part(current_version,'.',1) || '.' || split_part(current_version,'.',2) || '.' || (split_part(current_version,'.',3)::bigint + 1);
  END IF;
  UPDATE release.revisions SET version=next_version WHERE id=p_revision_id;
  UPDATE release.prod_candidates SET approved_by=session_user,approved_at=now() WHERE revision_id=p_revision_id;
  UPDATE release.targets SET revision_id=p_revision_id,base_revision_id=current_id,updated_at=now(),updated_by=session_user WHERE environment='prod';
  INSERT INTO release.target_audit(environment,revision_id,base_revision_id,actor) VALUES('prod',p_revision_id,current_id,session_user);
  RETURN p_revision_id;
END $$;


DROP FUNCTION IF EXISTS release.approve_workspace(uuid,text);
CREATE OR REPLACE FUNCTION release.approve_workspace(p_revision_id uuid,p_actor text,p_bump text DEFAULT 'patch') RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, release AS $$
DECLARE current_id uuid; current_version text; next_version text; parts text[]; proposal release.prod_candidates%ROWTYPE;
BEGIN
  IF p_bump NOT IN ('major','minor','patch') THEN RAISE EXCEPTION 'invalid version bump'; END IF;
  SELECT revision_id INTO current_id FROM release.targets WHERE environment='prod' FOR UPDATE;
  SELECT version INTO current_version FROM release.revisions WHERE id=current_id;
  SELECT * INTO proposal FROM release.prod_candidates WHERE revision_id=p_revision_id FOR UPDATE;
  IF NOT FOUND OR proposal.approved_at IS NOT NULL OR proposal.closed_at IS NOT NULL THEN RAISE EXCEPTION 'no pending production candidate'; END IF;
  IF proposal.submitted_by=p_actor THEN RAISE EXCEPTION 'cannot approve your own candidate'; END IF;
  IF current_id IS DISTINCT FROM proposal.base_revision_id THEN RAISE EXCEPTION 'production target moved'; END IF;
  parts := string_to_array(coalesce(current_version,'0.0.0'),'.');
  next_version := CASE p_bump
    WHEN 'major' THEN (parts[1]::bigint + 1) || '.0.0'
    WHEN 'minor' THEN parts[1] || '.' || (parts[2]::bigint + 1) || '.0'
    ELSE CASE WHEN current_version IS NULL THEN '1.0.0' ELSE parts[1] || '.' || parts[2] || '.' || (parts[3]::bigint + 1) END
  END;
  UPDATE release.revisions SET version=next_version WHERE id=p_revision_id;
  UPDATE release.prod_candidates SET approved_by=p_actor,approved_at=now() WHERE revision_id=p_revision_id;
  UPDATE release.targets SET revision_id=p_revision_id,base_revision_id=current_id,updated_at=now(),updated_by=p_actor WHERE environment='prod';
  INSERT INTO release.target_audit(environment,revision_id,base_revision_id,actor) VALUES('prod',p_revision_id,current_id,p_actor);
  RETURN next_version;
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


DROP FUNCTION IF EXISTS release.workspace_changes();
CREATE OR REPLACE FUNCTION release.workspace_changes() RETURNS TABLE(id uuid,title text,state text,submitted_by text,created_at timestamptz,version text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, release AS $$
  SELECT c.revision_id,c.title,CASE WHEN c.approved_at IS NOT NULL THEN 'approved' WHEN c.closed_at IS NOT NULL THEN 'closed' ELSE 'pending' END,c.submitted_by,c.submitted_at,r.version
  FROM release.prod_candidates c JOIN release.revisions r ON r.id=c.revision_id ORDER BY c.submitted_at DESC,c.revision_id DESC LIMIT 100
$$;

DROP FUNCTION IF EXISTS release.workspace_change(uuid);
CREATE OR REPLACE FUNCTION release.workspace_change(p_id uuid) RETURNS TABLE(id uuid,title text,state text,submitted_by text,created_at timestamptz,base_revision_id uuid,revision_id uuid,version text,base_version text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, release AS $$
  SELECT c.revision_id,c.title,CASE WHEN c.approved_at IS NOT NULL THEN 'approved' WHEN c.closed_at IS NOT NULL THEN 'closed' ELSE 'pending' END,c.submitted_by,c.submitted_at,c.base_revision_id,c.revision_id,r.version,b.version
  FROM release.prod_candidates c JOIN release.revisions r ON r.id=c.revision_id LEFT JOIN release.revisions b ON b.id=c.base_revision_id WHERE c.revision_id=p_id
$$;

CREATE OR REPLACE FUNCTION release.workspace_versions(p_applied uuid) RETURNS TABLE(target_revision uuid,target_version text,applied_version text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, release AS $$
  SELECT t.revision_id,target.version,applied.version
  FROM release.targets t LEFT JOIN release.revisions target ON target.id=t.revision_id
  LEFT JOIN release.revisions applied ON applied.id=p_applied WHERE t.environment='prod'
$$;

CREATE OR REPLACE FUNCTION release.prod_target() RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, release AS $$
  SELECT revision_id FROM release.targets WHERE environment='prod'
$$;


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
