-- Minimal stand-in for the parts of Supabase that schema-v2.sql depends on,
-- so the policies can be tested on a plain PostgreSQL server.
create role anon nologin;
create role authenticated nologin;

create schema auth;
create table auth.users (id uuid primary key);
create function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
$$;
grant usage on schema auth to anon, authenticated;
grant usage on schema public to anon, authenticated;

-- Supabase hands anon/authenticated broad default privileges on new objects.
-- Reproduce that so the schema's own REVOKEs are what gets tested.
alter default privileges in schema public grant all on tables to anon, authenticated;
alter default privileges in schema public grant all on functions to anon, authenticated;
