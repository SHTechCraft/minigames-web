BEGIN;
CREATE SCHEMA IF NOT EXISTS telemetry;

CREATE TABLE IF NOT EXISTS telemetry.status_snapshots (
  environment text NOT NULL CHECK (environment IN ('prod', 'dev')),
  captured_at timestamptz NOT NULL,
  revision text,
  player_count integer NOT NULL CHECK (player_count >= 0),
  servers jsonb NOT NULL CHECK (jsonb_typeof(servers) = 'array'),
  PRIMARY KEY (environment, captured_at),
  CHECK (captured_at >= '2020-01-01T00:00:00Z'::timestamptz)
);
ALTER TABLE telemetry.status_snapshots DROP CONSTRAINT IF EXISTS status_snapshots_revision_check;
ALTER TABLE telemetry.status_snapshots ADD CONSTRAINT status_snapshots_revision_check
  CHECK (revision IS NULL OR revision ~ '^([a-f0-9]{40}|[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12})$');
ALTER TABLE telemetry.status_snapshots ADD COLUMN IF NOT EXISTS update_status jsonb;

CREATE TABLE IF NOT EXISTS telemetry.latest_log_tails (
  environment text NOT NULL CHECK (environment IN ('prod', 'dev')),
  server_id text NOT NULL CHECK (server_id ~ '^[A-Za-z0-9_-]{1,128}$'),
  captured_at timestamptz NOT NULL,
  lines jsonb NOT NULL CHECK (jsonb_typeof(lines) = 'array' AND jsonb_array_length(lines) <= 500),
  PRIMARY KEY (environment, server_id)
);

DROP FUNCTION IF EXISTS telemetry.write_prod_status(timestamptz,text,integer,jsonb);
DROP FUNCTION IF EXISTS telemetry.write_dev_status(timestamptz,text,integer,jsonb);
DROP FUNCTION IF EXISTS telemetry.write_prod_log_tail(text,timestamptz,jsonb);
DROP FUNCTION IF EXISTS telemetry.write_dev_log_tail(text,timestamptz,jsonb);
DROP FUNCTION IF EXISTS telemetry.write_status(text,timestamptz,text,integer,jsonb);
DROP FUNCTION IF EXISTS telemetry.write_log_tail(text,text,timestamptz,jsonb);

CREATE OR REPLACE FUNCTION telemetry.write_prod_sample(
  target_revision text, target_player_count integer, target_servers jsonb,
  target_update jsonb, log_tails jsonb
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, telemetry AS $$
DECLARE
  observed_at timestamptz := clock_timestamp();
BEGIN
  IF target_player_count IS NULL OR target_player_count < 0
     OR jsonb_typeof(target_servers) IS DISTINCT FROM 'array'
     OR jsonb_array_length(target_servers) > 200
     OR (target_update IS NOT NULL AND jsonb_typeof(target_update) IS DISTINCT FROM 'object')
     OR jsonb_typeof(log_tails) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'invalid telemetry sample';
  END IF;
  IF (SELECT count(*) FROM jsonb_each(log_tails)) > 200
     OR EXISTS (SELECT FROM jsonb_each(log_tails) AS tail
                 WHERE CASE WHEN jsonb_typeof(tail.value) = 'array' THEN jsonb_array_length(tail.value) > 100 ELSE true END) THEN
    RAISE EXCEPTION 'invalid telemetry log tails';
  END IF;
  INSERT INTO telemetry.status_snapshots
    (environment, captured_at, revision, player_count, servers, update_status)
  VALUES ('prod', observed_at, target_revision, target_player_count, target_servers, target_update);
  INSERT INTO telemetry.latest_log_tails (environment, server_id, captured_at, lines)
    SELECT 'prod', tail.key, observed_at, tail.value FROM jsonb_each(log_tails) AS tail ORDER BY tail.key
    ON CONFLICT (environment, server_id) DO UPDATE SET
      captured_at = EXCLUDED.captured_at, lines = EXCLUDED.lines
    WHERE telemetry.latest_log_tails.captured_at <= EXCLUDED.captured_at;
  DELETE FROM telemetry.status_snapshots
    WHERE environment = 'prod' AND captured_at < observed_at - interval '30 days';
END $$;

REVOKE ALL ON SCHEMA telemetry FROM PUBLIC;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA telemetry FROM PUBLIC;

COMMIT;
