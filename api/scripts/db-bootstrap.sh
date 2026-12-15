#!/bin/sh
# Creates the ECO Paie roles and databases on the local PostgreSQL, and api/.env + api/.env.test (git-ignored, mode 600).
# Safe to re-run: existing passwords are reused and existing databases are kept.
set -eu
DIR=$(cd "$(dirname "$0")/.." && pwd)
PSQL=${PSQL:-/opt/homebrew/opt/postgresql@16/bin/psql}
PGHOST=${PGHOST:-127.0.0.1}; PGPORT=${PGPORT:-5432}
get() { if [ -f "$DIR/.env" ]; then sed -n "s/^$1=//p" "$DIR/.env" | head -1; fi; }
OWNER_PW=$(get OWNER_PASSWORD); [ -n "$OWNER_PW" ] || OWNER_PW=$(openssl rand -hex 24)
APP_PW=$(get APP_PASSWORD); [ -n "$APP_PW" ] || APP_PW=$(openssl rand -hex 24)

"$PSQL" -h "$PGHOST" -p "$PGPORT" -d postgres -X -q -v ON_ERROR_STOP=1 -v owner_pw="$OWNER_PW" -v app_pw="$APP_PW" <<'SQL'
SELECT format('CREATE ROLE %I LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE', r)
FROM unnest(ARRAY['eco_paie_owner','eco_paie_app']) r
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) \gexec
ALTER ROLE eco_paie_owner PASSWORD :'owner_pw';
ALTER ROLE eco_paie_app PASSWORD :'app_pw';
ALTER ROLE eco_paie_app SET statement_timeout = '30s';
SELECT format('CREATE DATABASE %I OWNER eco_paie_owner ENCODING ''UTF8'' TEMPLATE template0', d)
FROM unnest(ARRAY['eco_paie_db','eco_paie_test']) d
WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = d) \gexec
REVOKE ALL ON DATABASE eco_paie_db, eco_paie_test FROM PUBLIC;
GRANT CONNECT ON DATABASE eco_paie_db, eco_paie_test TO eco_paie_app;
SQL

umask 077
write_env() {
  cat > "$1" <<ENV
OWNER_PASSWORD=$OWNER_PW
APP_PASSWORD=$APP_PW
DATABASE_OWNER_URL=postgresql://eco_paie_owner:$OWNER_PW@$PGHOST:$PGPORT/$2
DATABASE_URL=postgresql://eco_paie_app:$APP_PW@$PGHOST:$PGPORT/$2
PORT=${PORT:-4100}
ENV
}
[ -f "$DIR/.env" ] || write_env "$DIR/.env" eco_paie_db
write_env "$DIR/.env.test" eco_paie_test
echo "Bases prêtes : eco_paie_db, eco_paie_test."
