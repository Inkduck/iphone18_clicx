-- Access-control tests for schema-v4.sql (platform admin: read-only on every squad).
-- Run on a database with schema-v2, schema-v3 and schema-v4 (v4 applied twice). A failed assertion aborts the run.
create schema t;
grant usage on schema t to public;

create function t.as_user(u uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', u::text, false);
  set role authenticated;
end $$;
create function t.as_anon() returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', '', false);
  set role anon;
end $$;
create function t.as_admin() returns void language plpgsql as $$
begin
  reset role;
  perform set_config('request.jwt.claim.sub', '', false);
end $$;
create function t.denied(label text, stmt text) returns void language plpgsql as $$
begin
  begin
    execute stmt;
  exception when insufficient_privilege or check_violation or raise_exception or foreign_key_violation then
    raise notice 'ok   % (denied: %)', label, sqlerrm;
    return;
  end;
  raise exception 'FAIL % : statement was allowed: %', label, stmt;
end $$;
create function t.rows(label text, q text, n bigint) returns void language plpgsql as $$
declare got bigint;
begin
  execute format('select count(*) from (%s) q', q) into got;
  if got <> n then raise exception 'FAIL % : expected % rows, got % for: %', label, n, got, q; end if;
  raise notice 'ok   % (% rows)', label, n;
end $$;
create function t.touches(label text, stmt text, n bigint) returns void language plpgsql as $$
declare got bigint;
begin
  execute stmt;
  get diagnostics got = row_count;
  if got <> n then raise exception 'FAIL % : expected % rows changed, got % for: %', label, n, got, stmt; end if;
  raise notice 'ok   % (% rows changed)', label, n;
end $$;

\set owner   '''00000000-0000-0000-0000-0000000000a0'''
\set adminA  '''00000000-0000-0000-0000-0000000000d1'''
\set coachA  '''00000000-0000-0000-0000-0000000000c1'''
\set athA    '''00000000-0000-0000-0000-0000000000a1'''
\set adminB  '''00000000-0000-0000-0000-0000000000d2'''
\set athB    '''00000000-0000-0000-0000-0000000000a2'''
\set stranger '''00000000-0000-0000-0000-0000000000f1'''

insert into auth.users (id, email) values
  (:owner, 'owner@example.com'), (:adminA, 'adminA@example.com'), (:coachA, 'coachA@example.com'),
  (:athA, 'athA@example.com'), (:adminB, 'adminB@example.com'), (:athB, 'athB@example.com'),
  (:stranger, 'stranger@example.com');

-- ============================================================ setup: two squads with data
select t.as_user(:adminA);
create temp table ctx (k text primary key, v text);
grant all on ctx to public;
insert into ctx values ('A', public.rft_create_squad('Squad A', 'Admin A')::text);
insert into rft_athletes (id, squad_id, data) values
  ('aaaaaaaa-0000-0000-0000-00000000000a', (select v::uuid from ctx where k='A'), '{"name":"Ann","proteinGPerKg":1.6}');
insert into rft_foods (squad_id, data) values ((select v::uuid from ctx where k='A'), '{"name":"Rice"}');
insert into rft_day_plans values ('aaaaaaaa-0000-0000-0000-00000000000a', '2026-10-13', '{"gPerKg":8}');
insert into rft_race_plans values ('aaaaaaaa-0000-0000-0000-00000000000a', '{"x":1}');
insert into ctx values ('invA', public.rft_create_invite('aaaaaaaa-0000-0000-0000-00000000000a'));
select t.as_user(:athA);
select public.rft_accept_invite((select v from ctx where k='invA'), 'Ann');
insert into rft_log_entries (athlete_id, day, data) values ('aaaaaaaa-0000-0000-0000-00000000000a', '2026-10-13', '{"food":"rice"}');
insert into rft_hydration values ('aaaaaaaa-0000-0000-0000-00000000000a', '2026-10-13', '{"ml":500}');
insert into rft_weights values ('aaaaaaaa-0000-0000-0000-00000000000a', '2026-10-13', 60);
insert into rft_sweat_tests (athlete_id, data) values ('aaaaaaaa-0000-0000-0000-00000000000a', '{"loss":1}');
insert into rft_race_actuals values ('aaaaaaaa-0000-0000-0000-00000000000a', '{"done":1}');
select t.as_user(:adminB);
insert into ctx values ('B', public.rft_create_squad('Squad B', 'Admin B')::text);
insert into rft_athletes (id, squad_id, data) values
  ('bbbbbbbb-0000-0000-0000-00000000000b', (select v::uuid from ctx where k='B'), '{"name":"Bob"}');
select t.as_admin();
insert into rft_log_entries (athlete_id, day, data) values ('bbbbbbbb-0000-0000-0000-00000000000b', '2026-10-13', '{"food":"pasta"}');

-- ============================================================ before anyone is a platform admin
select t.as_user(:owner);
select t.rows('a user who is not (yet) a platform admin sees no squads', 'select * from rft_squads', 0);
select t.rows('...and no athletes', 'select * from rft_athletes', 0);
select t.denied('...and cannot call the platform squad list', 'select * from public.rft_platform_squads()');

-- ============================================================ nobody can make themselves one
select t.as_user(:owner);
select t.denied('a user cannot insert themselves into the platform admin table',
  format($$insert into rft_platform_admins (user_id) values (%L)$$, '00000000-0000-0000-0000-0000000000a0'));
select t.as_user(:adminA);
select t.denied('a squad admin cannot make themselves a platform admin',
  format($$insert into rft_platform_admins (user_id) values (%L)$$, '00000000-0000-0000-0000-0000000000d1'));
select t.denied('a squad admin cannot read the platform admin table', 'select * from rft_platform_admins');
select t.denied('a squad admin cannot update it', $$update rft_platform_admins set user_id = user_id$$);
select t.denied('a squad admin cannot delete from it', 'delete from rft_platform_admins');
select t.as_anon();
select t.denied('anon cannot read the platform admin table', 'select * from rft_platform_admins');
select t.denied('anon cannot ask whether it is a platform admin', 'select public.rft_is_platform_admin()');
select t.as_user(:stranger);
select t.denied('a stranger cannot read the platform admin table', 'select * from rft_platform_admins');

-- the owner makes themselves one with the documented SQL Editor statement
select t.as_admin();
insert into public.rft_platform_admins (user_id) select id from auth.users where email = 'owner@example.com';
select t.rows('the documented statement adds exactly one platform admin', 'select * from rft_platform_admins', 1);

-- ============================================================ the platform admin reads everything
select t.as_user(:owner);
select t.denied('even the platform admin cannot read the table directly', 'select * from rft_platform_admins');
select t.rows('rft_is_platform_admin is true for the owner', 'select 1 where public.rft_is_platform_admin()', 1);
select t.rows('sees both squads', 'select * from rft_squads', 2);
select t.rows('sees all members', 'select * from rft_members', 3);
select t.rows('sees all athletes', 'select * from rft_athletes', 2);
select t.rows('sees the coach-set protein target', $$select * from rft_athletes where data->>'proteinGPerKg' = '1.6'$$, 1);
select t.rows('sees foods', 'select * from rft_foods', 1);
select t.rows('sees day plans', 'select * from rft_day_plans', 1);
select t.rows('sees race plans', 'select * from rft_race_plans', 1);
select t.rows('sees race actuals', 'select * from rft_race_actuals', 1);
select t.rows('sees food logs of every squad', 'select * from rft_log_entries', 2);
select t.rows('sees hydration', 'select * from rft_hydration', 1);
select t.rows('sees weights', 'select * from rft_weights', 1);
select t.rows('sees sweat tests', 'select * from rft_sweat_tests', 1);
select t.rows('does not see invite rows', 'select * from rft_invites', 0);
select t.rows('squad list has both squads with counts', $$select * from public.rft_platform_squads() where (out_name = 'Squad A' and out_member_count = 2 and out_athlete_count = 1) or (out_name = 'Squad B' and out_member_count = 1 and out_athlete_count = 1)$$, 2);
select t.rows('lists any squad''s members with emails', format($$select * from public.rft_list_members(%L) where out_email like '%%@example.com'$$, (select v from ctx where k='A')), 2);

-- ============================================================ ...but cannot change anything
select t.denied('cannot insert a squad row', $$insert into rft_squads (name) values ('Hijack')$$);
select t.touches('cannot rename a squad', $$update rft_squads set name = 'Hijack'$$, 0);
select t.touches('cannot delete a squad', 'delete from rft_squads', 0);
select t.denied('cannot insert an athlete', format($$insert into rft_athletes (squad_id, data) values (%L, '{}')$$, (select v from ctx where k='A')));
select t.touches('cannot edit an athlete profile or target', $$update rft_athletes set data = '{"name":"x"}'$$, 0);
select t.touches('cannot delete an athlete', 'delete from rft_athletes', 0);
select t.denied('cannot insert a food', format($$insert into rft_foods (squad_id, data) values (%L, '{}')$$, (select v from ctx where k='A')));
select t.touches('cannot edit a food', $$update rft_foods set data = '{}'$$, 0);
select t.touches('cannot delete a food', 'delete from rft_foods', 0);
select t.denied('cannot insert a day plan', $$insert into rft_day_plans values ('aaaaaaaa-0000-0000-0000-00000000000a', '2026-10-14', '{}')$$);
select t.touches('cannot edit a day plan', $$update rft_day_plans set data = '{}'$$, 0);
select t.touches('cannot delete a day plan', 'delete from rft_day_plans', 0);
select t.denied('cannot insert a race plan', $$insert into rft_race_plans values ('bbbbbbbb-0000-0000-0000-00000000000b', '{}')$$);
select t.touches('cannot edit a race plan', $$update rft_race_plans set data = '{}'$$, 0);
select t.touches('cannot delete a race plan', 'delete from rft_race_plans', 0);
select t.denied('cannot insert race actuals', $$insert into rft_race_actuals values ('bbbbbbbb-0000-0000-0000-00000000000b', '{}')$$);
select t.touches('cannot edit race actuals', $$update rft_race_actuals set data = '{}'$$, 0);
select t.touches('cannot delete race actuals', 'delete from rft_race_actuals', 0);
select t.denied('cannot insert a log entry', $$insert into rft_log_entries (athlete_id, day, data) values ('aaaaaaaa-0000-0000-0000-00000000000a', '2026-10-15', '{}')$$);
select t.touches('cannot edit a log entry', $$update rft_log_entries set data = '{}'$$, 0);
select t.touches('cannot delete a log entry', 'delete from rft_log_entries', 0);
select t.denied('cannot insert hydration', $$insert into rft_hydration values ('aaaaaaaa-0000-0000-0000-00000000000a', '2026-10-15', '{}')$$);
select t.touches('cannot edit hydration', $$update rft_hydration set data = '{}'$$, 0);
select t.touches('cannot delete hydration', 'delete from rft_hydration', 0);
select t.denied('cannot insert a sweat test', $$insert into rft_sweat_tests (athlete_id, data) values ('aaaaaaaa-0000-0000-0000-00000000000a', '{}')$$);
select t.touches('cannot edit a sweat test', $$update rft_sweat_tests set data = '{}'$$, 0);
select t.touches('cannot delete a sweat test', 'delete from rft_sweat_tests', 0);
select t.denied('cannot insert a weight', $$insert into rft_weights values ('aaaaaaaa-0000-0000-0000-00000000000a', '2026-10-15', 70)$$);
select t.touches('cannot edit a weight', $$update rft_weights set kg = 99$$, 0);
select t.touches('cannot delete a weight', 'delete from rft_weights', 0);
select t.denied('cannot insert a member', format($$insert into rft_members (squad_id, user_id, role) values (%L, %L, 'admin')$$, (select v from ctx where k='A'), '00000000-0000-0000-0000-0000000000a0'));
select t.touches('cannot remove a member row directly', 'delete from rft_members', 0);
select t.denied('cannot invite an athlete', $$select public.rft_create_invite('aaaaaaaa-0000-0000-0000-00000000000a')$$);
select t.denied('cannot create a coach invite', format($$select public.rft_create_coach_invite(%L)$$, (select v from ctx where k='A')));
select t.denied('cannot change a member role', format($$select public.rft_set_member_role(%L, %L, 'coach')$$, (select v from ctx where k='A'), '00000000-0000-0000-0000-0000000000d1'));
select t.denied('cannot remove a member', format($$select public.rft_remove_member(%L, %L)$$, (select v from ctx where k='A'), '00000000-0000-0000-0000-0000000000a1'));

-- nothing changed underneath
select t.as_admin();
select t.rows('the data is exactly as before', $$select * from rft_squads where name in ('Squad A','Squad B')$$, 2);
select t.rows('profile untouched', $$select * from rft_athletes where data->>'name' in ('Ann','Bob')$$, 2);
select t.rows('weight untouched', 'select * from rft_weights where kg = 60', 1);

-- ============================================================ everyone else is unchanged
select t.as_user(:adminA);
select t.rows('squad admin A sees only squad A', 'select * from rft_squads', 1);
select t.rows('squad admin A sees only their members', 'select * from rft_members', 2);
select t.rows('squad admin A sees only their athletes', 'select * from rft_athletes', 1);
select t.denied('squad admin A cannot call the platform squad list', 'select * from public.rft_platform_squads()');
select t.denied('squad admin A cannot list squad B members', format($$select * from public.rft_list_members(%L)$$, (select v from ctx where k='B')));
select t.rows('rft_is_platform_admin is false for squad admins', 'select 1 where public.rft_is_platform_admin()', 0);
select t.as_user(:athA);
select t.rows('an athlete sees only their own athlete row', 'select * from rft_athletes', 1);
select t.rows('an athlete sees only their own log', 'select * from rft_log_entries', 1);
select t.rows('an athlete sees only their own squad', 'select * from rft_squads', 1);
select t.denied('an athlete cannot call the platform squad list', 'select * from public.rft_platform_squads()');
select t.touches('an athlete can still write their own log', $$update rft_log_entries set data = '{"food":"rice","edited":1}'$$, 1);
select t.as_user(:coachA);
select t.rows('a user with no membership sees nothing', 'select * from rft_squads', 0);
select t.as_user(:stranger);
select t.rows('a stranger sees nothing', 'select * from rft_athletes', 0);
select t.as_anon();
select t.denied('anon still reads nothing', 'select * from rft_squads');
select t.denied('anon cannot call the platform squad list', 'select * from public.rft_platform_squads()');

-- ============================================================ removing the role removes the access
select t.as_admin();
delete from public.rft_platform_admins where user_id = '00000000-0000-0000-0000-0000000000a0';
select t.as_user(:owner);
select t.rows('after the row is deleted the owner sees nothing again', 'select * from rft_squads', 0);
select t.denied('...and the squad list is closed again', 'select * from public.rft_platform_squads()');

\echo ALL V4 RLS TESTS PASSED
