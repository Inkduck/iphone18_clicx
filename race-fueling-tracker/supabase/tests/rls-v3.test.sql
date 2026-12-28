-- Access-control tests for schema-v3.sql (admin role). Run on a database with schema-v2, then rls-v3-pre.sql, then schema-v3 (twice).
-- Any failed assertion aborts the run.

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

-- the statement must be refused (RLS, privilege, check or an explicit RAISE in an RPC)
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

-- a SELECT must return exactly n rows
create function t.rows(label text, q text, n bigint) returns void language plpgsql as $$
declare got bigint;
begin
  execute format('select count(*) from (%s) q', q) into got;
  if got <> n then raise exception 'FAIL % : expected % rows, got % for: %', label, n, got, q; end if;
  raise notice 'ok   % (% rows)', label, n;
end $$;

-- an INSERT/UPDATE/DELETE must succeed and touch exactly n rows (0 = silently filtered by RLS)
create function t.touches(label text, stmt text, n bigint) returns void language plpgsql as $$
declare got bigint;
begin
  execute stmt;
  get diagnostics got = row_count;
  if got <> n then raise exception 'FAIL % : expected % rows changed, got % for: %', label, n, got, stmt; end if;
  raise notice 'ok   % (% rows changed)', label, n;
end $$;


-- ids
\set admin1 '''00000000-0000-0000-0000-0000000000d1'''
\set admin2 '''00000000-0000-0000-0000-0000000000d2'''
\set coach1 '''00000000-0000-0000-0000-0000000000c1'''
\set coach2 '''00000000-0000-0000-0000-0000000000c2'''
\set coach3 '''00000000-0000-0000-0000-0000000000c3'''
\set user_a1 '''00000000-0000-0000-0000-0000000000a1'''
\set user_a2 '''00000000-0000-0000-0000-0000000000a2'''
\set other_admin '''00000000-0000-0000-0000-0000000000e1'''
\set stranger '''00000000-0000-0000-0000-0000000000f1'''
\set legacy1 '''00000000-0000-0000-0000-0000000000b1'''
\set legacy2 '''00000000-0000-0000-0000-0000000000b2'''

insert into auth.users (id, email) values
  (:admin1, 'admin1@example.com'), (:admin2, 'admin2@example.com'), (:coach1, 'coach1@example.com'),
  (:coach2, 'coach2@example.com'), (:coach3, 'coach3@example.com'), (:user_a1, 'a1@example.com'),
  (:user_a2, 'a2@example.com'), (:other_admin, 'other@example.com'), (:stranger, 'stranger@example.com');

-- ============================================================ migration of a squad made under v2
select t.as_admin();
select t.rows('legacy creator became admin', $$select * from rft_members where user_id = '00000000-0000-0000-0000-0000000000b1' and role = 'admin'$$, 1);
select t.rows('legacy extra coach stays coach', $$select * from rft_members where user_id = '00000000-0000-0000-0000-0000000000b2' and role = 'coach'$$, 1);
select t.as_user(:legacy1);
select t.rows('legacy admin sees both members', 'select * from rft_members', 2);
select t.as_user(:legacy2);
select t.rows('legacy coach still sees the squad', 'select * from rft_squads', 1);
select t.denied('legacy coach cannot invite a coach',
  format($$select public.rft_create_coach_invite(%L)$$, (select v from legacy.ctx where k = 'squad')));

-- ============================================================ setup
select t.as_user(:admin1);
create temp table ctx (k text primary key, v text);
grant all on ctx to public;
insert into ctx values ('s', public.rft_create_squad('Squad', 'Admin One')::text);
select t.as_user(:other_admin);
insert into ctx values ('x', public.rft_create_squad('Other Squad', 'Other')::text);
select t.as_admin();
select t.rows('squad creator is an admin', $$select * from rft_members where user_id = '00000000-0000-0000-0000-0000000000d1' and role = 'admin'$$, 1);

-- admin invites two coaches
select t.as_user(:admin1);
insert into ctx values ('ct1', public.rft_create_coach_invite((select v::uuid from ctx where k='s')));
insert into ctx values ('ct2', public.rft_create_coach_invite((select v::uuid from ctx where k='s')));
insert into ctx values ('ct3', public.rft_create_coach_invite((select v::uuid from ctx where k='s')));
select t.rows('admin sees the 3 pending coach invites', $$select * from rft_invites where role = 'coach' and used_at is null$$, 3);
select t.rows('only hashes are stored', $$select * from rft_invites where token_hash in (select v from ctx)$$, 0);

-- anonymous / strangers / non-admins cannot make coach invites
select t.as_anon();
select t.denied('anon cannot create a coach invite', format($$select public.rft_create_coach_invite(%L)$$, (select v from ctx where k='s')));
select t.as_user(:stranger);
select t.denied('stranger cannot create a coach invite', format($$select public.rft_create_coach_invite(%L)$$, (select v from ctx where k='s')));
select t.denied('stranger cannot list members', format($$select * from public.rft_list_members(%L)$$, (select v from ctx where k='s')));

-- coach 1 and 2 join
select t.as_user(:coach1);
select t.touches('coach1 redeems a coach invite', format($$select public.rft_accept_invite(%L, 'Coach One')$$, (select v from ctx where k='ct1')), 1);
select t.as_user(:coach2);
select t.touches('coach2 redeems a coach invite', format($$select public.rft_accept_invite(%L, 'Coach Two')$$, (select v from ctx where k='ct2')), 1);
select t.as_admin();
select t.rows('both joined as plain coaches, no athlete link', $$select * from rft_members where role = 'coach' and athlete_id is null and user_id in ('00000000-0000-0000-0000-0000000000c1','00000000-0000-0000-0000-0000000000c2')$$, 2);
select t.as_user(:stranger);
select t.denied('a coach invite works once', format($$select public.rft_accept_invite(%L)$$, (select v from ctx where k='ct1')));
select t.denied('a garbage token fails the same way', $$select public.rft_accept_invite('nope')$$);
select t.as_admin();
update rft_invites set expires_at = now() - interval '1 day' where token_hash = encode(sha256(convert_to((select v from ctx where k='ct3'), 'UTF8')), 'hex');
select t.as_user(:stranger);
select t.denied('an expired coach invite fails', format($$select public.rft_accept_invite(%L)$$, (select v from ctx where k='ct3')));

-- ============================================================ coach powers are unchanged
select t.as_user(:coach1);
insert into rft_athletes (id, squad_id, data) values
  ('11111111-1111-1111-1111-111111111111', (select v::uuid from ctx where k='s'), '{"name":"Athlete One"}'),
  ('22222222-2222-2222-2222-222222222222', (select v::uuid from ctx where k='s'), '{"name":"Athlete Two"}');
select t.touches('coach edits an athlete profile', $$update rft_athletes set data = '{"name":"Athlete 1"}' where id = '11111111-1111-1111-1111-111111111111'$$, 1);
insert into ctx values ('ai1', public.rft_create_invite('11111111-1111-1111-1111-111111111111'));
insert into ctx values ('ai2', public.rft_create_invite('22222222-2222-2222-2222-222222222222'));
select t.as_user(:admin1);
select t.touches('admin edits an athlete profile too', $$update rft_athletes set data = '{"name":"Athlete One"}' where id = '11111111-1111-1111-1111-111111111111'$$, 1);
select t.as_user(:user_a1);
select t.touches('athlete a1 redeems an athlete invite', format($$select public.rft_accept_invite(%L)$$, (select v from ctx where k='ai1')), 1);
select t.as_user(:user_a2);
select t.touches('athlete a2 redeems an athlete invite', format($$select public.rft_accept_invite(%L)$$, (select v from ctx where k='ai2')), 1);
select t.as_admin();
select t.rows('athletes joined with their profile links', $$select * from rft_members where role = 'athlete' and athlete_id is not null$$, 2);

-- ============================================================ nobody can become staff by themselves
select t.as_user(:user_a1);
select t.denied('an athlete cannot redeem a coach invite into their own squad',
  format($$select public.rft_accept_invite(%L)$$, (select v from ctx where k='ct3')));
select t.as_admin();
insert into ctx values ('ct4', 'placeholder');
select t.as_user(:admin1);
update ctx set v = public.rft_create_coach_invite((select v::uuid from ctx where k='s')) where k = 'ct4';
select t.as_user(:user_a1);
select t.denied('an athlete already in the squad cannot redeem a fresh coach invite',
  format($$select public.rft_accept_invite(%L)$$, (select v from ctx where k='ct4')));
select t.denied('an athlete cannot promote themselves (rpc)',
  format($$select public.rft_set_member_role(%L, %L, 'coach')$$, (select v from ctx where k='s'), '00000000-0000-0000-0000-0000000000a1'));
select t.denied('an athlete cannot promote themselves (direct update)', $$update rft_members set role = 'admin' where user_id = '00000000-0000-0000-0000-0000000000a1'$$);
select t.denied('an athlete cannot insert a membership', format($$insert into rft_members (squad_id, user_id, role) values (%L, '00000000-0000-0000-0000-0000000000a1', 'admin')$$, (select v from ctx where k='s')));
select t.denied('an athlete cannot list members', format($$select * from public.rft_list_members(%L)$$, (select v from ctx where k='s')));
select t.denied('an athlete cannot remove a coach',
  format($$select public.rft_remove_member(%L, %L)$$, (select v from ctx where k='s'), '00000000-0000-0000-0000-0000000000c1'));
select t.denied('an athlete cannot remove another athlete',
  format($$select public.rft_remove_member(%L, %L)$$, (select v from ctx where k='s'), '00000000-0000-0000-0000-0000000000a2'));
select t.rows('athlete sees no invites', 'select * from rft_invites', 0);

-- ============================================================ coaches cannot manage coaches or the squad
select t.as_user(:coach1);
select t.rows('coach lists everyone in the squad', format($$select * from public.rft_list_members(%L)$$, (select v from ctx where k='s')), 5);
select t.rows('the member list shows sign-in emails', format($$select * from public.rft_list_members(%L) where out_email like '%%@example.com'$$, (select v from ctx where k='s')), 5);
select t.rows('coach sees athlete invites only, not coach invites', $$select * from rft_invites where role = 'coach'$$, 0);
select t.denied('coach cannot create a coach invite', format($$select public.rft_create_coach_invite(%L)$$, (select v from ctx where k='s')));
select t.denied('coach cannot promote a coach', format($$select public.rft_set_member_role(%L, %L, 'admin')$$, (select v from ctx where k='s'), '00000000-0000-0000-0000-0000000000c2'));
select t.denied('coach cannot promote themselves', format($$select public.rft_set_member_role(%L, %L, 'admin')$$, (select v from ctx where k='s'), '00000000-0000-0000-0000-0000000000c1'));
select t.denied('coach cannot demote an admin', format($$select public.rft_set_member_role(%L, %L, 'coach')$$, (select v from ctx where k='s'), '00000000-0000-0000-0000-0000000000d1'));
select t.denied('coach cannot remove another coach (rpc)', format($$select public.rft_remove_member(%L, %L)$$, (select v from ctx where k='s'), '00000000-0000-0000-0000-0000000000c2'));
select t.denied('coach cannot remove the admin (rpc)', format($$select public.rft_remove_member(%L, %L)$$, (select v from ctx where k='s'), '00000000-0000-0000-0000-0000000000d1'));
select t.touches('coach cannot remove another coach (direct delete)', $$delete from rft_members where role in ('coach','admin')$$, 0);
select t.denied('coach cannot edit roles directly', $$update rft_members set role = 'admin'$$);
select t.touches('coach cannot rename the squad', $$update rft_squads set name = 'Mine now'$$, 0);
select t.touches('coach cannot delete the squad', $$delete from rft_squads$$, 0);
select t.touches('coach cannot delete a coach invite', $$delete from rft_invites where role = 'coach'$$, 0);
select t.denied('coach cannot set a role that does not exist', format($$select public.rft_set_member_role(%L, %L, 'owner')$$, (select v from ctx where k='s'), '00000000-0000-0000-0000-0000000000c2'));

-- ============================================================ other squads are walled off
select t.as_user(:other_admin);
select t.rows('other admin sees only their own squad', 'select * from rft_squads', 1);
select t.rows('other admin sees only their own members', 'select * from rft_members', 1);
select t.denied('other admin cannot list this squad', format($$select * from public.rft_list_members(%L)$$, (select v from ctx where k='s')));
select t.denied('other admin cannot invite a coach here', format($$select public.rft_create_coach_invite(%L)$$, (select v from ctx where k='s')));
select t.denied('other admin cannot change roles here', format($$select public.rft_set_member_role(%L, %L, 'admin')$$, (select v from ctx where k='s'), '00000000-0000-0000-0000-0000000000c1'));
select t.denied('other admin cannot remove people here', format($$select public.rft_remove_member(%L, %L)$$, (select v from ctx where k='s'), '00000000-0000-0000-0000-0000000000a1'));
select t.rows('other admin sees no athletes of this squad', 'select * from rft_athletes', 0);

-- ============================================================ admin: coach powers, but not an athlete's data
select t.as_user(:admin1);
select t.rows('admin sees all athletes', 'select * from rft_athletes', 2);
select t.touches('admin assigns a target',
  $$insert into rft_day_plans (athlete_id, day, data) values ('11111111-1111-1111-1111-111111111111','2026-06-01','{"gPerKg":8}')$$, 1);
select t.denied('admin cannot write an athlete''s food log',
  $$insert into rft_log_entries (athlete_id, day, data) values ('11111111-1111-1111-1111-111111111111','2026-06-01','{}')$$);
select t.denied('nobody inserts memberships directly, admin included',
  format($$insert into rft_members (squad_id, user_id, role) values (%L, '00000000-0000-0000-0000-0000000000f1', 'coach')$$, (select v from ctx where k='s')));
select t.rows('admin sees the member list', format($$select * from public.rft_list_members(%L)$$, (select v from ctx where k='s')), 5);
select t.touches('admin renames the squad', $$update rft_squads set name = 'Renamed' where name = 'Squad'$$, 1);

-- ============================================================ admin manages staff
select t.touches('admin promotes a coach to admin', format($$select public.rft_set_member_role(%L, %L, 'admin')$$, (select v from ctx where k='s'), '00000000-0000-0000-0000-0000000000c1'), 1);
select t.as_user(:coach1);
select t.touches('the promoted coach can now invite coaches', format($$select public.rft_create_coach_invite(%L)$$, (select v from ctx where k='s')), 1);
select t.as_user(:admin1);
select t.denied('an athlete cannot be given a staff role', format($$select public.rft_set_member_role(%L, %L, 'coach')$$, (select v from ctx where k='s'), '00000000-0000-0000-0000-0000000000a1'));
select t.denied('role changes for non-members fail', format($$select public.rft_set_member_role(%L, %L, 'coach')$$, (select v from ctx where k='s'), '00000000-0000-0000-0000-0000000000f1'));
select t.touches('admin demotes the other admin back to coach', format($$select public.rft_set_member_role(%L, %L, 'coach')$$, (select v from ctx where k='s'), '00000000-0000-0000-0000-0000000000c1'), 1);
select t.denied('the only admin cannot demote themselves', format($$select public.rft_set_member_role(%L, %L, 'coach')$$, (select v from ctx where k='s'), '00000000-0000-0000-0000-0000000000d1'));
select t.denied('the only admin cannot leave', format($$select public.rft_remove_member(%L, %L)$$, (select v from ctx where k='s'), '00000000-0000-0000-0000-0000000000d1'));
-- two admins: one may step down, the last one still cannot
select t.touches('admin makes coach2 an admin', format($$select public.rft_set_member_role(%L, %L, 'admin')$$, (select v from ctx where k='s'), '00000000-0000-0000-0000-0000000000c2'), 1);
select t.touches('admin1 steps down to coach', format($$select public.rft_set_member_role(%L, %L, 'coach')$$, (select v from ctx where k='s'), '00000000-0000-0000-0000-0000000000d1'), 1);
select t.as_user(:coach2);
select t.denied('the remaining admin cannot demote themselves', format($$select public.rft_set_member_role(%L, %L, 'coach')$$, (select v from ctx where k='s'), '00000000-0000-0000-0000-0000000000c2'));
select t.denied('the remaining admin cannot remove themselves', format($$select public.rft_remove_member(%L, %L)$$, (select v from ctx where k='s'), '00000000-0000-0000-0000-0000000000c2'));
select t.touches('coach2 (admin) hands admin back to admin1', format($$select public.rft_set_member_role(%L, %L, 'admin')$$, (select v from ctx where k='s'), '00000000-0000-0000-0000-0000000000d1'), 1);
select t.as_admin();
select t.rows('the squad has two admins again', $$select * from rft_members where role = 'admin' and squad_id = (select v::uuid from ctx where k='s')$$, 2);

-- ============================================================ removing people
select t.as_user(:admin1);
insert into ctx values ('ct5', public.rft_create_coach_invite((select v::uuid from ctx where k='s')));
select t.as_user(:coach3);
select t.touches('coach3 joins', format($$select public.rft_accept_invite(%L, 'Coach Three')$$, (select v from ctx where k='ct5')), 1);
select t.touches('a coach may leave the squad themselves', format($$select public.rft_remove_member(%L, %L)$$, (select v from ctx where k='s'), '00000000-0000-0000-0000-0000000000c3'), 1);
select t.as_user(:admin1);
select t.touches('admin removes a coach', format($$select public.rft_remove_member(%L, %L)$$, (select v from ctx where k='s'), '00000000-0000-0000-0000-0000000000c1'), 1);
select t.as_user(:coach1);
select t.rows('a removed coach sees nothing of the squad', 'select * from rft_athletes', 0);
select t.rows('a removed coach sees no members', 'select * from rft_members', 0);
select t.as_user(:coach2);
select t.touches('coach removes an athlete''s login', format($$select public.rft_remove_member(%L, %L)$$, (select v from ctx where k='s'), '00000000-0000-0000-0000-0000000000a2'), 1);
select t.as_user(:user_a1);
select t.touches('an athlete may leave', format($$select public.rft_remove_member(%L, %L)$$, (select v from ctx where k='s'), '00000000-0000-0000-0000-0000000000a1'), 1);
select t.as_admin();
select t.rows('the athletes'' profiles survive their logins', $$select * from rft_athletes$$, 2);
select t.rows('only the two admins are left, plus none', $$select * from rft_members where squad_id = (select v::uuid from ctx where k='s')$$, 2);

-- ============================================================ deleting a squad is for admins
select t.as_user(:coach2);
select t.touches('an admin deletes the squad', $$delete from rft_squads where id = (select v::uuid from ctx where k='s')$$, 1);
select t.as_admin();
select t.rows('squad data and memberships go with it', $$select * from rft_members where squad_id = (select v::uuid from ctx where k='s')$$, 0);
select t.rows('its invites go too', $$select * from rft_invites where squad_id = (select v::uuid from ctx where k='s')$$, 0);

\echo ALL V3 RLS TESTS PASSED
