-- Runs after schema-v2.sql and BEFORE schema-v3.sql: a squad as v2 made it, to prove v3 migrates it.
create schema legacy;
create table legacy.ctx (k text primary key, v text);
grant usage on schema legacy to public;
grant select on legacy.ctx to public;
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000000b1', 'legacy.creator@example.com'),
  ('00000000-0000-0000-0000-0000000000b2', 'legacy.coach@example.com');
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000b1', false);
insert into legacy.ctx values ('squad', public.rft_create_squad('Legacy Squad', 'Legacy Creator')::text);
-- a second coach added by hand, as the v2 workaround allowed
insert into public.rft_members (squad_id, user_id, role)
  values ((select v::uuid from legacy.ctx where k = 'squad'), '00000000-0000-0000-0000-0000000000b2', 'coach');
select set_config('request.jwt.claim.sub', '', false);
