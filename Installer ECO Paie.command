#!/bin/bash
# Double-click to install ECO Paie on this Mac, or to update or repair it. Safe to run again: existing data is kept.
set -eu -o pipefail
DIR=$(cd "$(dirname "$0")" && pwd); cd "$DIR"
export PATH="/opt/homebrew/bin:/usr/local/bin:/opt/homebrew/opt/postgresql@16/bin:/usr/local/opt/postgresql@16/bin:$PATH"
APPS=${ECO_PAIE_APPS:-$HOME/Applications}; DESK=${ECO_PAIE_DESKTOP:-$HOME/Desktop}; export PGPORT=${PGPORT:-5432}
LOG=$(mktemp -t eco-paie-installation)
say() { printf '\n\033[1m%s\033[0m\n' "$1"; }
stop() { printf '\n\033[31m%s\033[0m\n' "$1"; exit 1; }
quiet() { "$@" >"$LOG" 2>&1 || { tail -25 "$LOG"; stop "Cette étape a échoué. Corrigez le problème, puis relancez l’installation : elle reprendra sans rien perdre."; }; }
[ "$(uname)" = Darwin ] || stop "Cet installateur est prévu pour Mac."
echo "ECO Paie, installation dans : $DIR"

say "1/5  Programmes nécessaires"
missing=()
node -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>24||(a===24&&b>=7)?0:1)' 2>/dev/null || missing+=(node)
command -v pg_dump >/dev/null && pg_dump --version | grep -q ' 16\.' || missing+=(postgresql@16)
if [ ${#missing[@]} -gt 0 ]; then
  command -v brew >/dev/null || stop "Il manque : ${missing[*]}. Installez d’abord Homebrew en suivant https://brew.sh, puis relancez cet installateur."
  read -r -p "Il manque : ${missing[*]}. Les installer avec Homebrew (internet nécessaire) ? [o/N] " yes
  case "$yes" in o|O|oui|Oui|y|Y) ;; *) stop "Installation annulée. Rien n’a été changé." ;; esac
  for p in "${missing[@]}"; do if brew list "$p" >/dev/null 2>&1; then brew upgrade "$p"; else brew install "$p"; fi; done
fi
if ! pg_isready -q -h 127.0.0.1 -p "$PGPORT"; then
  quiet brew services start postgresql@16
  for _ in $(seq 30); do pg_isready -q -h 127.0.0.1 -p "$PGPORT" && break; sleep 1; done
  pg_isready -q -h 127.0.0.1 -p "$PGPORT" || stop "PostgreSQL ne démarre pas. Redémarrez le Mac, puis relancez cet installateur."
fi
echo "Node $(node -v) et PostgreSQL 16 sont prêts."

# Stops ECO Paie only: the program on this port must have been started from this folder.
APP_PORT=$( [ -f api/.env ] && sed -n 's/^PORT=//p' api/.env | head -1 || true); APP_PORT=${APP_PORT:-${PORT:-4100}}
pid=$(lsof -tnP -iTCP:"$APP_PORT" -sTCP:LISTEN || true)
if [ -n "$pid" ]; then
  [ "$(lsof -a -p "$pid" -d cwd -Fn | sed -n 's/^n//p')" = "$DIR/api" ] || stop "Un autre programme utilise le port $APP_PORT (numéro $pid). Fermez-le, puis relancez cet installateur."
  echo "ECO Paie est ouvert : il va redémarrer."
  kill "$pid"; for _ in $(seq 20); do kill -0 "$pid" 2>/dev/null || break; sleep 0.5; done
  ! kill -0 "$pid" 2>/dev/null || stop "ECO Paie ne s’arrête pas. Redémarrez le Mac, puis relancez cet installateur."
fi

say "2/5  Composants de l’application"
lock=$(shasum package-lock.json | cut -d' ' -f1)
if [ "$(cat node_modules/.eco-paie-lock 2>/dev/null || true)" != "$lock" ]; then quiet npm ci --no-audit --no-fund; echo "$lock" > node_modules/.eco-paie-lock; fi
echo "Prêts."

say "3/5  Base de données"
[ -f api/.env ] || quiet env PSQL="$(command -v psql)" sh api/scripts/db-bootstrap.sh
quiet npm run db:migrate
grep -E '^\[migrate\]|^Sauvegarde' "$LOG" || echo "Déjà à jour."

say "4/5  Pages de l’application"
quiet npm run build
echo "Prêtes."

say "5/5  Icône"
APP="$APPS/ECO Paie.app"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
cp installer/ECO-Paie.icns "$APP/Contents/Resources/"
{ echo '#!/bin/bash'; printf 'DIR=%q\n' "$DIR"; tail -n +2 installer/lanceur.sh; } > "$APP/Contents/MacOS/eco-paie"
chmod 755 "$APP/Contents/MacOS/eco-paie"
cat > "$APP/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleName</key><string>ECO Paie</string>
<key>CFBundleIdentifier</key><string>local.eco-paie</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleVersion</key><string>1</string>
<key>CFBundleExecutable</key><string>eco-paie</string>
<key>CFBundleIconFile</key><string>ECO-Paie</string>
<key>LSUIElement</key><true/>
<key>LSArchitecturePriority</key><array><string>arm64</string><string>x86_64</string></array>
<key>NSDesktopFolderUsageDescription</key><string>ECO Paie est installé dans ce dossier.</string>
<key>NSDocumentsFolderUsageDescription</key><string>ECO Paie est installé dans ce dossier.</string>
<key>NSDownloadsFolderUsageDescription</key><string>ECO Paie est installé dans ce dossier.</string>
</dict></plist>
PLIST
touch "$APP"
if [ -L "$DESK/ECO Paie" ] || [ ! -e "$DESK/ECO Paie" ]; then ln -sfn "$APP" "$DESK/ECO Paie"; fi
echo "« ECO Paie » est sur le Bureau et dans $APPS."

rm -f "$LOG"
say "Terminé. ECO Paie s’ouvre dans le navigateur."
echo "Ensuite, double-cliquez sur l’icône ECO Paie. Vous pouvez fermer cette fenêtre. Ne déplacez pas le dossier de l’application."
if [ -n "${ECO_PAIE_NO_BROWSER:-}" ]; then "$APP/Contents/MacOS/eco-paie"; else open "$APP"; fi
