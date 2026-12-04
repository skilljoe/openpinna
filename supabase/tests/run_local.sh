#!/usr/bin/env bash
# Runs the migration and access-model tests against a throwaway local Postgres 16.
# Usage: supabase/tests/run_local.sh   (needs Postgres 16 server binaries and psql)
set -euo pipefail
cd "$(dirname "$0")/../.."
BIN=${PG_BIN:-/usr/lib/postgresql/16/bin}
D=$(mktemp -d /var/tmp/openpinna-pg.XXXX); chmod 777 "$D"
RUN() { if [ "$(id -u)" = 0 ]; then su postgres -c "$*"; else bash -c "$*"; fi; }
RUN "$BIN/initdb -D $D/data -A trust >/dev/null && $BIN/pg_ctl -D $D/data -o '-k $D -p 5499 -c listen_addresses=' -l $D/log -w start >/dev/null"
trap 'RUN "$BIN/pg_ctl -D $D/data stop -m fast >/dev/null"; rm -rf "$D"' EXIT
P="psql -h $D -p 5499 -U postgres -d postgres -v ON_ERROR_STOP=1 -q -t -A"
$P -f supabase/tests/local_auth_stub.sql
for f in supabase/migrations/*.sql; do $P -f "$f" 2>/dev/null; done
OUT=$($P -f supabase/tests/rls_test.sql 2>&1) || { echo "$OUT"; echo "TESTS FAILED"; exit 1; }
echo "$OUT"
if echo "$OUT" | grep -qE '(^|[|])f([|]|$)|FAIL'; then echo "TESTS FAILED"; exit 1; fi
echo "$OUT" | grep -q 'ALL CHECKS COMPLETED' && echo "ALL TESTS PASSED"
