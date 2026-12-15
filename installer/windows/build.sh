#!/bin/bash
# Builds dist/ECO-Paie-Setup-<version>.exe on a Mac. Needs: npm install, brew install makensis.
# Downloads Node, PostgreSQL and the Microsoft runtime once into cache/, and refuses a file whose checksum differs.
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd); ROOT=$(cd "$HERE/../.." && pwd); CACHE="$HERE/cache"
NODE=node-v26.14.0-win-x64; PG=postgresql-16.16-2-windows-x64-binaries
VERSION=$(node -p "require('$ROOT/api/package.json').version")
get() { # url file sha256
  mkdir -p "$CACHE"; [ -f "$CACHE/$2" ] || { curl -fL "$1" -o "$CACHE/$2.part" && mv "$CACHE/$2.part" "$CACHE/$2"; }
  echo "$3  $CACHE/$2" | shasum -a 256 -c - >/dev/null || { echo "Checksum differs: $2"; exit 1; }
}
get "https://nodejs.org/dist/v26.14.0/$NODE.zip" "$NODE.zip" 3a86e25cddbf8d669289f91130c59ba6b0d4a0f4726a5a1d85f26ea50806920c
get "https://get.enterprisedb.com/postgresql/$PG.zip" "$PG.zip" add1de261b150e6923266abee293f05050795e73f5356158aee4221a2170c073
get "https://aka.ms/vs/17/release/vc_redist.x64.exe" VC_redist.x64.exe cc0ff0eb1dc3f5188ae6300faef32bf5beeba4bdd6e8e445a9184072096b713b

STAGE=$(mktemp -d); trap 'rm -rf "$STAGE"' EXIT
mkdir -p "$STAGE/app/api/src" "$STAGE/app/api/scripts" "$STAGE/app/web" "$STAGE/licences" "$STAGE/node" "$ROOT/dist"
# Not into web/dist: the app may be running from there.
(cd "$ROOT" && node_modules/.bin/vite build web --outDir "$STAGE/app/web/dist" --emptyOutDir >/dev/null)
cp -R "$ROOT/api/migrations" "$STAGE/app/api/migrations"
# The server in plain JavaScript files, same folders as the source: they find migrations and pages by relative path.
bundle() { "$ROOT/node_modules/.bin/esbuild" "$ROOT/api/$1.ts" --bundle --platform=node --target=node24 --format=esm --outfile="$STAGE/app/api/$1.mjs" --log-level=warning --external:pg-native \
  --banner:js="import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);"; }
for f in src/server scripts/migrate scripts/restore scripts/reset-password; do bundle "$f"; done
cp "$HERE/service.mjs" "$HERE/setup.mjs" "$HERE/bootstrap.sql" "$STAGE/app/"
cp "$HERE/eco-paie.cmd" "$HERE/ECO-Paie.ico" "$STAGE/"
unzip -q -j "$CACHE/$NODE.zip" "$NODE/node.exe" -d "$STAGE/node"
unzip -q -j "$CACHE/$NODE.zip" "$NODE/LICENSE" -d "$STAGE/licences" && mv "$STAGE/licences/LICENSE" "$STAGE/licences/node.txt"
unzip -q "$CACHE/$PG.zip" 'pgsql/bin/*' 'pgsql/lib/*' 'pgsql/share/*' pgsql/server_license.txt pgsql/commandlinetools_3rd_party_licenses.txt -d "$STAGE"
mv "$STAGE"/pgsql/*license*.txt "$STAGE/licences/"
rm -rf "$STAGE"/pgsql/lib/*.lib "$STAGE"/pgsql/lib/pkgconfig
LC_ALL=en_US.UTF-8 makensis -V2 -INPUTCHARSET UTF8 -DVERSION="$VERSION" -DSTAGE="$STAGE" -DVCREDIST="$CACHE/VC_redist.x64.exe" -DOUT="$ROOT/dist/ECO-Paie-Setup-$VERSION.exe" "$HERE/eco-paie.nsi"
ls -lh "$ROOT/dist/ECO-Paie-Setup-$VERSION.exe"
