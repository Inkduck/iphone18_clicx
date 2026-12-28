-- Minimal stand-in for the parts of Supabase that schema-v2.sql depends on,
-- so the policies can be tested on a plain PostgreSQL server.
-- roles are cluster-wide: the test script builds several databases in one server
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
end $$;

create schema auth;
create table auth.users (id uuid primary key, email text);
create function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
$$;
grant usage on schema auth to anon, authenticated;
grant usage on schema public to anon, authenticated;

-- Supabase hands anon/authenticated broad default privileges on new objects.
-- Reproduce that so the schema's own REVOKEs are what gets tested.
alter default privileges in schema public grant all on tables to anon, authenticated;
alter default privileges in schema public grant all on functions to anon, authenticated;
