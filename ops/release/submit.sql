\set ON_ERROR_STOP on
\if :{?base}
\else
  \set base ''
\endif
\set configs `cat configs.json`
\set objects `cat objects.json`
SELECT release.submit_prod(:'revision'::uuid, :'configs'::jsonb, :'objects'::jsonb, NULLIF(:'base', '')::uuid);
