#!/usr/bin/env bash
# End-to-end tests of the evidence upload flow, phase 2 (holds, disposal, disclosure) and phase 3 (media worker, redaction, transcripts, search): a throwaway Postgres 16 with every migration,
# an S3-compatible server with Object Lock (moto), then tests/e2e/*.test.ts.
# Usage: tests/e2e/run.sh   (needs Postgres 16 binaries, Node 22+, ffmpeg and poppler-utils, `npm ci` in services/media-worker, and `moto_server` on PATH
#        or MOTO_SERVER=/path/to/moto_server; install with: pip install "moto[server]")
set -euo pipefail
cd "$(dirname "$0")/../.."
BIN=${PG_BIN:-/usr/lib/postgresql/16/bin}
MOTO=${MOTO_SERVER:-moto_server}
PORT=${E2E_S3_PORT:-5098}
D=$(mktemp -d /var/tmp/openpinna-e2e.XXXX); chmod 777 "$D"
RUN() { if [ "$(id -u)" = 0 ]; then su postgres -c "$*"; else bash -c "$*"; fi; }
RUN "$BIN/initdb -D $D/data -A trust -U postgres >/dev/null && $BIN/pg_ctl -D $D/data -o '-k $D -p 5498 -c listen_addresses=' -l $D/log -w start >/dev/null"
"$MOTO" -p "$PORT" >"$D/moto.log" 2>&1 & MOTO_PID=$!
trap 'kill $MOTO_PID 2>/dev/null || true; RUN "$BIN/pg_ctl -D $D/data stop -m fast >/dev/null"; rm -rf "$D"' EXIT
PSQL="psql -h $D -p 5498 -U postgres -d postgres -v ON_ERROR_STOP=1 -q"
$PSQL -f supabase/tests/local_auth_stub.sql >/dev/null
for f in supabase/migrations/*.sql; do $PSQL -f "$f" >/dev/null; done
for i in $(seq 50); do curl -s --noproxy "*" "http://127.0.0.1:$PORT" >/dev/null && break; sleep 0.2; done
E2E_DATABASE_URL="postgresql://postgres@/postgres?host=$D&port=5498" E2E_S3_ENDPOINT="http://127.0.0.1:$PORT" \
  node --test --test-concurrency=1 --experimental-strip-types --import ./tests/ts-resolve.mjs tests/e2e/evidence-flow.test.ts tests/e2e/governance-flow.test.ts tests/e2e/media-flow.test.ts
