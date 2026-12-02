\set ON_ERROR_STOP on
BEGIN;
SELECT 'CREATE ROLE telemetry_reader LOGIN' WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'telemetry_reader')\gexec
SELECT 'CREATE ROLE telemetry_prod_writer LOGIN' WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'telemetry_prod_writer')\gexec
SELECT format('REVOKE ALL ON SCHEMA telemetry FROM %I', rolname) FROM pg_roles WHERE rolname='telemetry_dev_writer'\gexec

REVOKE ALL ON SCHEMA telemetry FROM PUBLIC, telemetry_reader, telemetry_prod_writer;
REVOKE ALL ON ALL TABLES IN SCHEMA telemetry FROM PUBLIC, telemetry_reader, telemetry_prod_writer;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA telemetry FROM PUBLIC, telemetry_reader, telemetry_prod_writer;
GRANT USAGE ON SCHEMA telemetry TO telemetry_reader, telemetry_prod_writer;
GRANT SELECT ON telemetry.status_snapshots, telemetry.latest_log_tails TO telemetry_reader;
GRANT EXECUTE ON FUNCTION telemetry.write_prod_status(timestamptz,text,integer,jsonb), telemetry.write_prod_log_tail(text,timestamptz,jsonb) TO telemetry_prod_writer;
ALTER DEFAULT PRIVILEGES IN SCHEMA telemetry REVOKE ALL ON TABLES FROM PUBLIC;
ALTER DEFAULT PRIVILEGES IN SCHEMA telemetry REVOKE ALL ON FUNCTIONS FROM PUBLIC;
COMMIT;
