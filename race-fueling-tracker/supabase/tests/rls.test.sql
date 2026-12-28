-- Access-control tests for schema-v2.sql. Any failed assertion aborts the run.
-- Cast: coach1 + athletes a1, a2 in squad S1; coach2 in another squad S2; one anonymous caller.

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
\set coach1 '''00000000-0000-0000-0000-0000000000c1'''
\set coach2 '''00000000-0000-0000-0000-0000000000c2'''
\set user_a1 '''00000000-0000-0000-0000-0000000000a1'''
\set user_a2 '''00000000-0000-0000-0000-0000000000a2'''
\set stranger '''00000000-0000-0000-0000-0000000000f1'''

insert into auth.users (id) values (:coach1), (:coach2), (:user_a1), (:user_a2), (:stranger);

-- ============================================================ setup
select t.as_user(:coach1);
create temp table ctx (k text primary key, v text);
grant all on ctx to public;
insert into ctx values ('s1', public.rft_create_squad('Squad One', 'Coach One')::text);
select t.as_user(:coach2);
insert into ctx values ('s2', public.rft_create_squad('Squad Two', 'Coach Two')::text);

select t.as_user(:coach1);
insert into rft_athletes (id, squad_id, data) values
  ('11111111-1111-1111-1111-111111111111', (select v::uuid from ctx where k='s1'), '{"name":"Athlete One"}'),
  ('22222222-2222-2222-2222-222222222222', (select v::uuid from ctx where k='s1'), '{"name":"Athlete Two"}');
insert into rft_foods (squad_id, data) values ((select v::uuid from ctx where k='s1'), '{"name":"Gel"}');
insert into rft_day_plans (athlete_id, day, data) values
  ('11111111-1111-1111-1111-111111111111', '2026-06-01', '{"gPerKg":8}'),
  ('22222222-2222-2222-2222-222222222222', '2026-06-01', '{"gPerKg":10}');
insert into rft_race_plans (athlete_id, data) values
  ('11111111-1111-1111-1111-111111111111', '{"carbGPerHour":60}'),
  ('22222222-2222-2222-2222-222222222222', '{"carbGPerHour":90}');
insert into rft_weights (athlete_id, day, kg) values ('11111111-1111-1111-1111-111111111111', '2026-05-01', 60);

insert into ctx values ('tok1', public.rft_create_invite('11111111-1111-1111-1111-111111111111'));
insert into ctx values ('tok2', public.rft_create_invite('22222222-2222-2222-2222-222222222222'));

-- ============================================================ invites
select t.as_anon();
select t.denied('anon cannot redeem an invite',
  format('select * from public.rft_accept_invite(%L)', (select v from ctx where k='tok1')));

select t.as_user(:stranger);
select t.denied('garbage token is refused', $$select * from public.rft_accept_invite('nope')$$);
select t.denied('empty token is refused', $$select * from public.rft_accept_invite('')$$);
select t.denied('a non-coach cannot create an invite',
  $$select public.rft_create_invite('11111111-1111-1111-1111-111111111111')$$);
select t.rows('invite table is invisible to non-coaches', 'select * from rft_invites', 0);

select t.as_user(:coach2);
select t.denied('another squad coach cannot create an invite for a foreign athlete',
  $$select public.rft_create_invite('11111111-1111-1111-1111-111111111111')$$);

select t.as_user(:user_a1);
select t.touches('a1 redeems own invite',
  format('select * from public.rft_accept_invite(%L, %L)', (select v from ctx where k='tok1'), 'A One'), 1);
select t.denied('invite token is single use',
  format('select * from public.rft_accept_invite(%L)', (select v from ctx where k='tok1')));

select t.as_user(:stranger);
select t.denied('a used token cannot be redeemed by someone else',
  format('select * from public.rft_accept_invite(%L)', (select v from ctx where k='tok1')));

select t.as_user(:user_a1);
select t.denied('a1 cannot also redeem a2''s invite and join the same squad twice',
  format('select * from public.rft_accept_invite(%L)', (select v from ctx where k='tok2')));

select t.as_user(:user_a2);
select t.touches('a2 redeems own invite',
  format('select * from public.rft_accept_invite(%L)', (select v from ctx where k='tok2')), 1);

select t.as_user(:coach1);
select t.denied('cannot invite an athlete who already has a login',
  $$select public.rft_create_invite('11111111-1111-1111-1111-111111111111')$$);

-- an expired invite
select t.as_admin();
insert into rft_athletes (id, squad_id, data) values
  ('33333333-3333-3333-3333-333333333333', (select v::uuid from ctx where k='s1'), '{"name":"Athlete Three"}');
select t.as_user(:coach1);
insert into ctx values ('tok3', public.rft_create_invite('33333333-3333-3333-3333-333333333333'));
select t.as_admin();
update rft_invites set expires_at = now() - interval '1 minute'
 where athlete_id = '33333333-3333-3333-3333-333333333333';
select t.as_user(:stranger);
select t.denied('expired invite is refused',
  format('select * from public.rft_accept_invite(%L)', (select v from ctx where k='tok3')));

-- tokens are stored hashed
select t.as_admin();
select t.rows('plaintext token is not stored',
  format('select 1 from rft_invites where token_hash = %L', (select v from ctx where k='tok3')), 0);

-- ============================================================ anonymous
select t.as_anon();
select t.denied('anon cannot read athletes', 'select * from rft_athletes');
select t.denied('anon cannot read log entries', 'select * from rft_log_entries');
select t.denied('anon cannot insert athletes',
  $$insert into rft_athletes (squad_id, data) values ((select v::uuid from ctx where k='s1'), '{}')$$);
select t.denied('anon cannot create a squad', $$select public.rft_create_squad('x')$$);

-- ============================================================ athlete: read isolation
select t.as_user(:user_a1);
select t.rows('a1 sees only their own athlete row', 'select * from rft_athletes', 1);
select t.rows('a1 sees only their own day plans', 'select * from rft_day_plans', 1);
select t.rows('a1 sees only their own race plan', 'select * from rft_race_plans', 1);
select t.rows('a1 sees only their own weights', 'select * from rft_weights', 1);
select t.rows('a1 can read the squad food library', 'select * from rft_foods', 1);
select t.rows('a1 sees their own membership only', 'select * from rft_members', 1);
select t.rows('a1 cannot see a2''s athlete row',
  $$select * from rft_athletes where id = '22222222-2222-2222-2222-222222222222'$$, 0);
select t.rows('a1 cannot see invites', 'select * from rft_invites', 0);
select t.rows('a1 can see their squad', 'select * from rft_squads', 1);

-- ============================================================ athlete: cannot touch targets
select t.denied('a1 cannot create an athlete',
  $$insert into rft_athletes (squad_id, data) values ((select v::uuid from ctx where k='s1'), '{}')$$);
select t.touches('a1 cannot edit own athlete profile',
  $$update rft_athletes set data = '{"name":"hacked"}' where id = '11111111-1111-1111-1111-111111111111'$$, 0);
select t.touches('a1 cannot delete own athlete profile',
  $$delete from rft_athletes where id = '11111111-1111-1111-1111-111111111111'$$, 0);
select t.touches('a1 cannot change own carb target',
  $$update rft_day_plans set data = '{"gPerKg":20}' where athlete_id = '11111111-1111-1111-1111-111111111111'$$, 0);
select t.denied('a1 cannot add a day plan for self',
  $$insert into rft_day_plans (athlete_id, day, data) values ('11111111-1111-1111-1111-111111111111','2026-06-02','{"gPerKg":20}')$$);
select t.touches('a1 cannot delete own day plan',
  $$delete from rft_day_plans where athlete_id = '11111111-1111-1111-1111-111111111111'$$, 0);
select t.touches('a1 cannot change own race plan',
  $$update rft_race_plans set data = '{"carbGPerHour":200}' where athlete_id = '11111111-1111-1111-1111-111111111111'$$, 0);
select t.denied('a1 cannot write the food library',
  $$insert into rft_foods (squad_id, data) values ((select v::uuid from ctx where k='s1'), '{"name":"x"}')$$);
select t.touches('a1 cannot edit foods',
  $$update rft_foods set data = '{"name":"x"}'$$, 0);

-- ============================================================ athlete: cannot escalate
select t.denied('a1 cannot add themselves as a coach',
  $$insert into rft_members (squad_id, user_id, role) values ((select v::uuid from ctx where k='s1'), '00000000-0000-0000-0000-0000000000a1', 'coach')$$);
select t.denied('a1 cannot edit their own membership',
  $$update rft_members set role = 'coach', athlete_id = null where user_id = '00000000-0000-0000-0000-0000000000a1'$$);
select t.denied('a1 cannot create invites directly',
  $$insert into rft_invites (squad_id, athlete_id, token_hash) values ((select v::uuid from ctx where k='s1'), '22222222-2222-2222-2222-222222222222', 'x')$$);
select t.touches('a1 cannot rename the squad',
  $$update rft_squads set name = 'mine'$$, 0);
select t.denied('a1 cannot create a second link to a2''s data via RPC',
  $$select public.rft_create_invite('22222222-2222-2222-2222-222222222222')$$);
select t.denied('an empty squad name is refused',
  $$select public.rft_create_squad('')$$);

-- ============================================================ athlete: own logs
select t.touches('a1 logs food',
  $$insert into rft_log_entries (athlete_id, day, data) values ('11111111-1111-1111-1111-111111111111','2026-06-01','{"food":"rice"}')$$, 1);
select t.touches('a1 logs hydration',
  $$insert into rft_hydration (athlete_id, day, data) values ('11111111-1111-1111-1111-111111111111','2026-06-01','{"ml":500}')$$, 1);
select t.touches('a1 saves a sweat test',
  $$insert into rft_sweat_tests (athlete_id, data) values ('11111111-1111-1111-1111-111111111111','{"rate":1.3}')$$, 1);
select t.touches('a1 saves race actuals',
  $$insert into rft_race_actuals (athlete_id, data) values ('11111111-1111-1111-1111-111111111111','{"e1":"consumed"}')$$, 1);
select t.touches('a1 records own weight',
  $$insert into rft_weights (athlete_id, day, kg) values ('11111111-1111-1111-1111-111111111111','2026-06-01',60.5)$$, 1);
select t.touches('a1 edits own log', $$update rft_log_entries set data = '{"food":"pasta"}'$$, 1);
select t.denied('weight outside 25-250 is refused',
  $$insert into rft_weights (athlete_id, day, kg) values ('11111111-1111-1111-1111-111111111111','2026-06-02',5)$$);

-- ============================================================ athlete: cannot reach a2
select t.denied('a1 cannot log food for a2',
  $$insert into rft_log_entries (athlete_id, day, data) values ('22222222-2222-2222-2222-222222222222','2026-06-01','{"food":"x"}')$$);
select t.denied('a1 cannot log hydration for a2',
  $$insert into rft_hydration (athlete_id, day, data) values ('22222222-2222-2222-2222-222222222222','2026-06-01','{}')$$);
select t.denied('a1 cannot write a2''s weight',
  $$insert into rft_weights (athlete_id, day, kg) values ('22222222-2222-2222-2222-222222222222','2026-06-01',70)$$);
select t.denied('a1 cannot reassign own log to a2',
  $$update rft_log_entries set athlete_id = '22222222-2222-2222-2222-222222222222'$$);

select t.as_user(:user_a2);
select t.rows('a2 does not see a1''s food log', 'select * from rft_log_entries', 0);
select t.rows('a2 does not see a1''s hydration', 'select * from rft_hydration', 0);
select t.rows('a2 does not see a1''s sweat tests', 'select * from rft_sweat_tests', 0);
select t.rows('a2 does not see a1''s race actuals', 'select * from rft_race_actuals', 0);
select t.rows('a2 does not see a1''s weights', 'select * from rft_weights', 0);
select t.rows('a2 sees only their own athlete row', 'select * from rft_athletes', 1);
select t.touches('a2 cannot edit a1''s log', $$update rft_log_entries set data = '{}'$$, 0);
select t.touches('a2 cannot delete a1''s log', $$delete from rft_log_entries$$, 0);

-- ============================================================ coach
select t.as_user(:coach1);
select t.rows('coach sees all athletes', 'select * from rft_athletes', 3);
select t.rows('coach sees all day plans', 'select * from rft_day_plans', 2);
select t.rows('coach sees a1''s food log', 'select * from rft_log_entries', 1);
select t.rows('coach sees a1''s hydration', 'select * from rft_hydration', 1);
select t.rows('coach sees a1''s sweat tests', 'select * from rft_sweat_tests', 1);
select t.rows('coach sees a1''s race actuals', 'select * from rft_race_actuals', 1);
select t.rows('coach sees all squad members', 'select * from rft_members', 3);
select t.rows('coach sees pending invites (not redeemed ones)', 'select * from rft_invites where used_at is null', 1);
select t.touches('coach assigns a target',
  $$update rft_day_plans set data = '{"gPerKg":9}' where athlete_id = '11111111-1111-1111-1111-111111111111'$$, 1);
select t.touches('coach edits a race plan',
  $$update rft_race_plans set data = '{"carbGPerHour":70}' where athlete_id = '11111111-1111-1111-1111-111111111111'$$, 1);
select t.touches('coach manages foods', $$update rft_foods set data = '{"name":"Gel 2"}'$$, 1);
select t.touches('coach can enter a weight for an athlete',
  $$insert into rft_weights (athlete_id, day, kg) values ('22222222-2222-2222-2222-222222222222','2026-06-01',70)$$, 1);
select t.denied('coach cannot write an athlete''s food log',
  $$insert into rft_log_entries (athlete_id, day, data) values ('11111111-1111-1111-1111-111111111111','2026-06-01','{}')$$);
select t.touches('coach cannot overwrite an athlete''s food log',
  $$update rft_log_entries set data = '{"food":"changed"}'$$, 0);
select t.touches('coach cannot delete an athlete''s sweat tests', $$delete from rft_sweat_tests$$, 0);
select t.touches('coach cannot overwrite race actuals', $$update rft_race_actuals set data = '{}'$$, 0);
select t.denied('coach cannot demote or promote members directly',
  $$update rft_members set role = 'coach'$$);
select t.touches('coach cannot remove another coach (own row is a coach)',
  $$delete from rft_members where role = 'coach'$$, 0);

-- ============================================================ other squad
select t.as_user(:coach2);
select t.rows('coach2 sees none of squad 1''s athletes', $$select * from rft_athletes where squad_id = (select v::uuid from ctx where k='s1')$$, 0);
select t.rows('coach2 sees no logs', 'select * from rft_log_entries', 0);
select t.rows('coach2 sees no day plans', 'select * from rft_day_plans', 0);
select t.rows('coach2 sees no foods', 'select * from rft_foods', 0);
select t.rows('coach2 sees only own squad', 'select * from rft_squads', 1);
select t.denied('coach2 cannot add an athlete to squad 1',
  $$insert into rft_athletes (squad_id, data) values ((select v::uuid from ctx where k='s1'), '{}')$$);
select t.denied('coach2 cannot add a day plan to squad 1''s athlete',
  $$insert into rft_day_plans (athlete_id, day, data) values ('11111111-1111-1111-1111-111111111111','2026-07-01','{}')$$);
select t.denied('coach2 cannot add foods to squad 1',
  $$insert into rft_foods (squad_id, data) values ((select v::uuid from ctx where k='s1'), '{}')$$);
select t.touches('coach2 cannot rename squad 1',
  $$update rft_squads set name = 'x' where id = (select v::uuid from ctx where k='s1')$$, 0);
select t.touches('coach2 cannot delete squad 1',
  $$delete from rft_squads where id = (select v::uuid from ctx where k='s1')$$, 0);
select t.touches('coach2 cannot remove squad 1''s athletes logins',
  $$delete from rft_members where role = 'athlete'$$, 0);

-- a coach cannot slip an athlete of their own squad into another squad's rows
select t.as_user(:coach1);
select t.denied('coach1 cannot move an athlete into squad 2',
  $$update rft_athletes set squad_id = (select v::uuid from ctx where k='s2') where id = '33333333-3333-3333-3333-333333333333'$$);

-- ============================================================ size / shape limits
select t.as_user(:coach1);
select t.denied('non-object data is refused',
  $$insert into rft_foods (squad_id, data) values ((select v::uuid from ctx where k='s1'), '[1,2]')$$);
select t.denied('oversized data is refused',
  $$insert into rft_foods (squad_id, data) select (select v::uuid from ctx where k='s1'), jsonb_build_object('x', repeat(md5(random()::text), 20000))$$);

-- ============================================================ leaving & removing
select t.as_user(:user_a1);
select t.touches('a1 can leave the squad', $$delete from rft_members where user_id = '00000000-0000-0000-0000-0000000000a1'$$, 1);
select t.rows('after leaving, a1 sees no athlete data', 'select * from rft_athletes', 0);
select t.rows('after leaving, a1 sees no logs', 'select * from rft_log_entries', 0);

select t.as_user(:coach1);
select t.touches('coach removes a2''s login', $$delete from rft_members where user_id = '00000000-0000-0000-0000-0000000000a2'$$, 1);
select t.as_user(:user_a2);
select t.rows('after removal, a2 sees no athlete data', 'select * from rft_athletes', 0);
select t.rows('after removal, a2 sees no foods', 'select * from rft_foods', 0);

-- the coach re-invites a1 after they left
select t.as_user(:coach1);
insert into ctx values ('tok1b', public.rft_create_invite('11111111-1111-1111-1111-111111111111'));
select t.as_user(:user_a1);
select t.touches('a1 can rejoin with a fresh invite',
  format('select * from public.rft_accept_invite(%L)', (select v from ctx where k='tok1b')), 1);
select t.rows('rejoined a1 still has their old log', 'select * from rft_log_entries', 1);

-- deleting an athlete removes their data everywhere
select t.as_user(:coach1);
select t.touches('coach deletes an athlete', $$delete from rft_athletes where id = '11111111-1111-1111-1111-111111111111'$$, 1);
select t.as_admin();
select t.rows('athlete''s logs cascade away', 'select * from rft_log_entries', 0);
select t.rows('athlete''s login cascades away', $$select * from rft_members where athlete_id = '11111111-1111-1111-1111-111111111111'$$, 0);

select t.as_admin();
do $$ begin raise notice 'ALL RLS TESTS PASSED'; end $$;
