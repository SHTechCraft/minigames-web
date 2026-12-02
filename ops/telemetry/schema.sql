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

CREATE TABLE IF NOT EXISTS telemetry.latest_log_tails (
  environment text NOT NULL CHECK (environment IN ('prod', 'dev')),
  server_id text NOT NULL CHECK (server_id ~ '^[A-Za-z0-9_-]{1,128}$'),
  captured_at timestamptz NOT NULL,
  lines jsonb NOT NULL CHECK (jsonb_typeof(lines) = 'array' AND jsonb_array_length(lines) <= 500),
  PRIMARY KEY (environment, server_id)
);

CREATE OR REPLACE FUNCTION telemetry.write_status(
  target_environment text, observed_at timestamptz, target_revision text,
  target_player_count integer, target_servers jsonb
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, telemetry AS $$
BEGIN
  IF target_environment IS DISTINCT FROM 'prod'
     OR observed_at < clock_timestamp() - interval '10 minutes'
     OR observed_at > clock_timestamp() + interval '1 minute'
     OR target_player_count < 0 OR jsonb_typeof(target_servers) <> 'array'
     OR jsonb_array_length(target_servers) > 200 THEN
    RAISE EXCEPTION 'invalid telemetry status';
  END IF;
  INSERT INTO telemetry.status_snapshots VALUES
    (target_environment, observed_at, target_revision, target_player_count, target_servers);
  DELETE FROM telemetry.status_snapshots WHERE captured_at < clock_timestamp() - interval '30 days';
END $$;

CREATE OR REPLACE FUNCTION telemetry.write_log_tail(
  target_environment text, target_server_id text, observed_at timestamptz, target_lines jsonb
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, telemetry AS $$
BEGIN
  IF target_environment IS DISTINCT FROM 'prod'
     OR target_server_id !~ '^[A-Za-z0-9_-]{1,128}$'
     OR observed_at < clock_timestamp() - interval '10 minutes'
     OR observed_at > clock_timestamp() + interval '1 minute'
     OR jsonb_typeof(target_lines) <> 'array' OR jsonb_array_length(target_lines) > 500 THEN
    RAISE EXCEPTION 'invalid telemetry log tail';
  END IF;
  INSERT INTO telemetry.latest_log_tails VALUES
    (target_environment, target_server_id, observed_at, target_lines)
  ON CONFLICT (environment, server_id) DO UPDATE SET
    captured_at = EXCLUDED.captured_at, lines = EXCLUDED.lines
  WHERE telemetry.latest_log_tails.captured_at <= EXCLUDED.captured_at;
END $$;
CREATE OR REPLACE FUNCTION telemetry.write_prod_status(
  observed_at timestamptz, target_revision text, target_player_count integer, target_servers jsonb
) RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, telemetry AS $$
  SELECT telemetry.write_status('prod', observed_at, target_revision, target_player_count, target_servers)
$$;
DROP FUNCTION IF EXISTS telemetry.write_dev_status(timestamptz,text,integer,jsonb);
CREATE OR REPLACE FUNCTION telemetry.write_prod_log_tail(
  target_server_id text, observed_at timestamptz, target_lines jsonb
) RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, telemetry AS $$
  SELECT telemetry.write_log_tail('prod', target_server_id, observed_at, target_lines)
$$;
DROP FUNCTION IF EXISTS telemetry.write_dev_log_tail(text,timestamptz,jsonb);

REVOKE ALL ON SCHEMA telemetry FROM PUBLIC;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA telemetry FROM PUBLIC;

COMMIT;
