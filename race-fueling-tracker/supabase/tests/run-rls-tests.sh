#!/usr/bin/env bash
# Runs supabase/schema-v2.sql plus supabase/tests/rls.test.sql on a throwaway local PostgreSQL.
# Needs the PostgreSQL server binaries (initdb, pg_ctl, psql). No Supabase account required.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
bin="$(ls -d /usr/lib/postgresql/*/bin 2>/dev/null | sort -V | tail -1 || true)"
[ -n "$bin" ] || { echo "PostgreSQL server binaries not found" >&2; exit 2; }
dir="$(mktemp -d)"; port=54329
chmod 755 "$dir"
run_as=""
if [ "$(id -u)" = 0 ]; then run_as="runuser -u postgres --"; chown postgres "$dir"; chmod 755 "$here" "$here"/.. ; fi
cleanup() { $run_as "$bin/pg_ctl" -D "$dir/data" -m immediate stop >/dev/null 2>&1 || true; rm -rf "$dir"; }
trap cleanup EXIT
$run_as "$bin/initdb" -D "$dir/data" -A trust -U postgres >/dev/null
$run_as "$bin/pg_ctl" -D "$dir/data" -o "-p $port -k $dir -c listen_addresses=''" -l "$dir/log" -w start >/dev/null
psql="psql -h $dir -p $port -U postgres -v ON_ERROR_STOP=1 -q -X"
$psql -d postgres -c "create database rft" >/dev/null
$psql -d rft -f "$here/harness.sql" >/dev/null
$psql -d rft -f "$here/../schema-v2.sql"
echo "schema applied; applying it a second time to prove it is re-runnable"
$psql -d rft -f "$here/../schema-v2.sql"
$psql -d rft -f "$here/rls.test.sql" >/dev/null
