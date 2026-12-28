#!/usr/bin/env bash
# Runs supabase/schema-v2.sql, then schema-v3.sql and schema-v4.sql, with their access tests on a throwaway local PostgreSQL.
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
echo "--- v2 tests passed. Now: a squad made under v2, migrated by schema-v3.sql, then the admin-role tests"
$psql -d postgres -c "create database rft3" >/dev/null
$psql -d rft3 -f "$here/harness.sql" >/dev/null
$psql -d rft3 -f "$here/../schema-v2.sql" >/dev/null
$psql -d rft3 -f "$here/rls-v3-pre.sql" >/dev/null
$psql -d rft3 -f "$here/../schema-v3.sql"
echo "v3 applied; applying it a second time to prove it is re-runnable"
$psql -d rft3 -f "$here/../schema-v3.sql"
$psql -d rft3 -f "$here/rls-v3.test.sql" >/dev/null
echo "--- admin tests passed. Now: the original v2 tests against v2 + v3 (nothing may regress)"
$psql -d postgres -c "create database rft3b" >/dev/null
$psql -d rft3b -f "$here/harness.sql" >/dev/null
$psql -d rft3b -f "$here/../schema-v2.sql" >/dev/null
$psql -d rft3b -f "$here/../schema-v3.sql" >/dev/null
$psql -d rft3b -f "$here/rls.test.sql" >/dev/null
echo "--- v2-on-v3 tests passed. Now: schema-v4.sql (platform owner, read-only) on top of v2 + v3"
$psql -d postgres -c "create database rft4" >/dev/null
$psql -d rft4 -f "$here/harness.sql" >/dev/null
$psql -d rft4 -f "$here/../schema-v2.sql" >/dev/null
$psql -d rft4 -f "$here/../schema-v3.sql" >/dev/null
$psql -d rft4 -f "$here/../schema-v4.sql"
echo "v4 applied; applying it a second time to prove it is re-runnable"
$psql -d rft4 -f "$here/../schema-v4.sql"
$psql -d rft4 -f "$here/rls-v4.test.sql" >/dev/null
echo "--- platform admin tests passed. Now: the v2 and v3 tests once more with v4 installed (nothing may regress)"
$psql -d postgres -c "create database rft4b" >/dev/null
$psql -d rft4b -f "$here/harness.sql" >/dev/null
$psql -d rft4b -f "$here/../schema-v2.sql" >/dev/null
$psql -d rft4b -f "$here/../schema-v3.sql" >/dev/null
$psql -d rft4b -f "$here/../schema-v4.sql" >/dev/null
$psql -d rft4b -f "$here/rls.test.sql" >/dev/null
echo "ALL RLS TESTS PASSED (v2, v3 migration + admin role, v2 on top of v3, v4 platform owner)"
