-- Same accounts and rights as api/scripts/db-bootstrap.sh, without the test database. Safe to run again.
SELECT format('CREATE ROLE %I LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE', r)
FROM unnest(ARRAY['eco_paie_owner','eco_paie_app']) r
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) \gexec
ALTER ROLE eco_paie_owner PASSWORD :'owner_pw';
ALTER ROLE eco_paie_app PASSWORD :'app_pw';
ALTER ROLE eco_paie_app SET statement_timeout = '30s';
SELECT 'CREATE DATABASE eco_paie_db OWNER eco_paie_owner ENCODING ''UTF8'' TEMPLATE template0'
WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = 'eco_paie_db') \gexec
REVOKE ALL ON DATABASE eco_paie_db FROM PUBLIC;
GRANT CONNECT ON DATABASE eco_paie_db TO eco_paie_app;
