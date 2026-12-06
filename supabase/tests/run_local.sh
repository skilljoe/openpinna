#!/usr/bin/env bash
# Runs the migrations and access-model tests against a throwaway local Postgres 16.
# Usage: supabase/tests/run_local.sh   (needs Postgres 16 server binaries and psql)
#   1. Fresh install: every migration, then rls_test.sql.
#   2. Upgrade: the migrations before 20261205, legacy data, the rest, then upgrade_test.sql.
set -euo pipefail
cd "$(dirname "$0")/../.."
BIN=${PG_BIN:-/usr/lib/postgresql/16/bin}
D=$(mktemp -d /var/tmp/openpinna-pg.XXXX); chmod 777 "$D"
RUN() { if [ "$(id -u)" = 0 ]; then su postgres -c "$*"; else bash -c "$*"; fi; }
RUN "$BIN/initdb -D $D/data -A trust -U postgres >/dev/null && $BIN/pg_ctl -D $D/data -o '-k $D -p 5499 -c listen_addresses=' -l $D/log -w start >/dev/null"
trap 'RUN "$BIN/pg_ctl -D $D/data stop -m fast >/dev/null"; rm -rf "$D"' EXIT
PSQL="psql -h $D -p 5499 -U postgres -v ON_ERROR_STOP=1 -q -t -A"
FAILED=0

check() { # name, output
  echo "== $1"; echo "$2" | grep -v '^$'
  if echo "$2" | grep -qE '(^|[|])f([|]|$)|^NULL$|FAIL' || ! echo "$2" | grep -q 'ALL CHECKS COMPLETED'; then echo "== $1: FAILED"; FAILED=1; else echo "== $1: passed"; fi
}

# 1. Fresh install
$PSQL -d postgres -c "create database fresh" >/dev/null
$PSQL -d fresh -f supabase/tests/local_auth_stub.sql >/dev/null
for f in supabase/migrations/*.sql; do $PSQL -d fresh -f "$f" >/dev/null 2>"$D/err" || { cat "$D/err"; exit 1; }; done
check "fresh install" "$($PSQL -d fresh -f supabase/tests/rls_test.sql 2>&1 || true)"

# 1b. Concurrent writers: 8 sessions add 25 views each to the same item at once.
#     Every chain must stay contiguous and linked (chain_index is assigned under the item lock).
EV=$($PSQL -d fresh -c "select id from public.evidence_items order by created_at limit 1")
CLAIMS='{"sub":"22222222-2222-2222-2222-222222222222","aal":"aal2","role":"authenticated"}'
for i in $(seq 8); do
  ( for j in $(seq 25); do echo "select set_config('request.jwt.claims', '$CLAIMS', false); set role authenticated; insert into public.custody_events (evidence_id, org_id, action, hash_signature) values ('$EV','aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','VIEW','x'); reset role;"; done | $PSQL -d fresh >/dev/null ) &
done
wait
check "concurrent custody writers" "$($PSQL -d fresh -c "
  select count(*) >= 200 and bool_and(linked) and bool_and(contiguous) from (
    select (chain_index = 0 and prev_hash is null) or prev_hash = lag(hash_signature) over w as linked,
           chain_index = row_number() over w - 1 as contiguous
    from public.custody_events where evidence_id = '$EV' window w as (order by chain_index)) x" -c "select 'ALL CHECKS COMPLETED'" 2>&1 || true)"

# 2. Upgrade from the first release
$PSQL -d postgres -c "create database upgrade" >/dev/null
$PSQL -d upgrade -f supabase/tests/local_auth_stub.sql >/dev/null
for f in supabase/migrations/*.sql; do
  case "$(basename "$f")" in 2026120[5-9]*|202612[1-3]*|2027*) continue;; esac
  $PSQL -d upgrade -f "$f" >/dev/null 2>"$D/err" || { cat "$D/err"; exit 1; }
done
$PSQL -d upgrade -f supabase/tests/upgrade_seed.sql >/dev/null
for f in supabase/migrations/*.sql; do
  case "$(basename "$f")" in 2026120[5-9]*|202612[1-3]*|2027*) $PSQL -d upgrade -f "$f" >/dev/null 2>"$D/err" || { cat "$D/err"; exit 1; };; esac
done
check "upgrade" "$($PSQL -d upgrade -f supabase/tests/upgrade_test.sql 2>&1 || true)"

[ "$FAILED" = 0 ] && echo "ALL TESTS PASSED" || { echo "TESTS FAILED"; exit 1; }
