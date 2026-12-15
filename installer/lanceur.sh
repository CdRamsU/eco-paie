#!/bin/bash
# Runs when « ECO Paie » is double-clicked: starts the app if needed, then opens the browser. The installer adds DIR above this part.
export PATH="/opt/homebrew/bin:/usr/local/bin:/opt/homebrew/opt/postgresql@16/bin:/usr/local/opt/postgresql@16/bin:/usr/bin:/bin:/usr/sbin:/sbin"
LOG="${ECO_PAIE_LOG:-$HOME/Library/Logs/ECO Paie.log}"
fail() { osascript -e 'on run a' -e 'display alert "ECO Paie ne peut pas s’ouvrir" message (item 1 of a) as critical' -e 'end run' "$1" >/dev/null; exit 1; }
cd "$DIR/api" 2>/dev/null && [ -r .env ] || fail "Le dossier « $DIR » est introuvable ou son accès a été refusé. S’il a été déplacé, ouvrez « Installer ECO Paie » dans son nouvel emplacement. Sinon, autorisez ECO Paie dans Réglages Système > Confidentialité et sécurité > Fichiers et dossiers."
PORT=$(sed -n 's/^PORT=//p' .env | head -1); PORT=${PORT:-4100}
DB_PORT=$(sed -n 's#^DATABASE_URL=.*@[^:/]*:\([0-9]*\)/.*#\1#p' .env | head -1); DB_PORT=${DB_PORT:-5432}
URL="http://127.0.0.1:$PORT"
up() { curl -fsS -m 3 "$URL/api/status" 2>/dev/null | grep -q '"needsSetup"'; }
database() { pg_isready -q -h 127.0.0.1 -p "$DB_PORT"; }

if ! up; then
  if ! database; then
    brew services start postgresql@16 >/dev/null 2>&1
    for _ in $(seq 30); do database && break; sleep 0.5; done
    database || fail "La base de données ne démarre pas. Redémarrez le Mac, puis réessayez."
  fi
  if ! lsof -tnP -iTCP:"$PORT" -sTCP:LISTEN >/dev/null; then
    [ -f "$LOG" ] && mv -f "$LOG" "$LOG.old"
    (umask 077; nohup node --env-file=.env ../node_modules/tsx/dist/cli.mjs src/server.ts >"$LOG" 2>&1 </dev/null &)
  fi
  for _ in $(seq 40); do up && break; sleep 0.5; done
  up || fail "L’application ne répond pas. Ouvrez « Installer ECO Paie » pour la réparer. Détails : $LOG"
fi
[ -n "$ECO_PAIE_NO_BROWSER" ] || open "$URL"
