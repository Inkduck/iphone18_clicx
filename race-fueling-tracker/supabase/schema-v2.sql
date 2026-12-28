-- Race Fueling Tracker — accounts, roles and per-athlete privacy (schema v2).
-- Run once in Supabase: SQL Editor > New query > paste > Run.
--
-- It is independent of the old team-code table (schema.sql), so running it does
-- not break the app version that is live today.
--
-- Access model (enforced by Postgres Row Level Security, not by the UI):
--   coach    : member of a squad with role 'coach'. Reads everything in the squad.
--              Writes athlete profiles, targets (day plans, race plans) and the food library.
--   athlete  : member of a squad with role 'athlete', linked to exactly ONE athlete row.
--              Reads only their own athlete row, targets and logs, plus the squad's food library.
--              Writes only their own logs (food diary, hydration, weight, sweat tests, race actuals).
--   anon     : no access at all.
--
-- Targets (what the coach assigns) and actuals (what the athlete logs) live in
-- separate tables so ownership is a property of the table, which keeps the
-- policies simple and easy to audit.
--
-- Requires Supabase Auth (provides auth.users and auth.uid()).

-- ---------------------------------------------------------------- squads & members

create table if not exists public.rft_squads (
  id         uuid primary key default gen_random_uuid(),
  name       text not null check (length(trim(name)) between 1 and 80),
  created_by uuid not null default auth.uid() references auth.users (id),
  created_at timestamptz not null default now()
);

create table if not exists public.rft_athletes (
  id         uuid primary key default gen_random_uuid(),
  squad_id   uuid not null references public.rft_squads (id) on delete cascade,
  data       jsonb not null,
  deleted    boolean not null default false,
  updated_at timestamptz not null default now(),
  unique (squad_id, id),
  check (jsonb_typeof(data) = 'object' and pg_column_size(data) < 262144)
);
create index if not exists rft_athletes_squad_idx on public.rft_athletes (squad_id);

create table if not exists public.rft_members (
  squad_id     uuid not null references public.rft_squads (id) on delete cascade,
  user_id      uuid not null references auth.users (id) on delete cascade,
  role         text not null check (role in ('coach', 'athlete')),
  athlete_id   uuid,
  display_name text check (display_name is null or length(display_name) <= 80),
  created_at   timestamptz not null default now(),
  primary key (squad_id, user_id),
  -- a coach is linked to no athlete; an athlete to exactly one in the same squad
  check ((role = 'coach' and athlete_id is null) or (role = 'athlete' and athlete_id is not null)),
  foreign key (squad_id, athlete_id) references public.rft_athletes (squad_id, id) on delete cascade
);
-- one login per athlete
create unique index if not exists rft_members_one_login_per_athlete
  on public.rft_members (athlete_id) where athlete_id is not null;
create index if not exists rft_members_user_idx on public.rft_members (user_id);

-- Invites are created by a coach, redeemed once by an athlete. Only a hash of the
-- token is stored, so reading this table never reveals a usable link.
create table if not exists public.rft_invites (
  id         uuid primary key default gen_random_uuid(),
  squad_id   uuid not null,
  athlete_id uuid not null,
  token_hash text not null unique,
  created_by uuid not null default auth.uid() references auth.users (id),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '7 days',
  used_by    uuid references auth.users (id),
  used_at    timestamptz,
  foreign key (squad_id, athlete_id) references public.rft_athletes (squad_id, id) on delete cascade
);

-- ---------------------------------------------------------------- targets (coach-owned)

create table if not exists public.rft_foods (
  id         uuid primary key default gen_random_uuid(),
  squad_id   uuid not null references public.rft_squads (id) on delete cascade,
  data       jsonb not null,
  deleted    boolean not null default false,
  updated_at timestamptz not null default now(),
  check (jsonb_typeof(data) = 'object' and pg_column_size(data) < 262144)
);
create index if not exists rft_foods_squad_idx on public.rft_foods (squad_id);

create table if not exists public.rft_day_plans (
  athlete_id uuid not null references public.rft_athletes (id) on delete cascade,
  day        date not null,
  data       jsonb not null,
  deleted    boolean not null default false,
  updated_at timestamptz not null default now(),
  primary key (athlete_id, day),
  check (jsonb_typeof(data) = 'object' and pg_column_size(data) < 262144)
);

create table if not exists public.rft_race_plans (
  athlete_id uuid primary key references public.rft_athletes (id) on delete cascade,
  data       jsonb not null,
  deleted    boolean not null default false,
  updated_at timestamptz not null default now(),
  check (jsonb_typeof(data) = 'object' and pg_column_size(data) < 262144)
);

-- ---------------------------------------------------------------- actuals (athlete-owned)

create table if not exists public.rft_race_actuals (
  athlete_id uuid primary key references public.rft_athletes (id) on delete cascade,
  data       jsonb not null,
  deleted    boolean not null default false,
  updated_at timestamptz not null default now(),
  check (jsonb_typeof(data) = 'object' and pg_column_size(data) < 262144)
);

create table if not exists public.rft_log_entries (
  id         uuid primary key default gen_random_uuid(),
  athlete_id uuid not null references public.rft_athletes (id) on delete cascade,
  day        date not null,
  data       jsonb not null,
  deleted    boolean not null default false,
  updated_at timestamptz not null default now(),
  check (jsonb_typeof(data) = 'object' and pg_column_size(data) < 262144)
);
create index if not exists rft_log_entries_athlete_day_idx on public.rft_log_entries (athlete_id, day);

create table if not exists public.rft_hydration (
  athlete_id uuid not null references public.rft_athletes (id) on delete cascade,
  day        date not null,
  data       jsonb not null,
  deleted    boolean not null default false,
  updated_at timestamptz not null default now(),
  primary key (athlete_id, day),
  check (jsonb_typeof(data) = 'object' and pg_column_size(data) < 262144)
);

create table if not exists public.rft_sweat_tests (
  id         uuid primary key default gen_random_uuid(),
  athlete_id uuid not null references public.rft_athletes (id) on delete cascade,
  data       jsonb not null,
  deleted    boolean not null default false,
  updated_at timestamptz not null default now(),
  check (jsonb_typeof(data) = 'object' and pg_column_size(data) < 262144)
);
create index if not exists rft_sweat_tests_athlete_idx on public.rft_sweat_tests (athlete_id);

-- Weight is the one table both sides may write: the athlete weighs themselves,
-- and the coach may enter it for an athlete who has not joined yet.
-- kg null = "cleared" (no target is computed from a cleared weight).
create table if not exists public.rft_weights (
  athlete_id uuid not null references public.rft_athletes (id) on delete cascade,
  day        date not null,
  kg         numeric check (kg is null or (kg >= 25 and kg <= 250)),
  updated_at timestamptz not null default now(),
  primary key (athlete_id, day)
);

-- ---------------------------------------------------------------- helper functions
-- SECURITY DEFINER so they can read rft_members without re-entering its own policy.
-- They only ever answer questions about auth.uid().

create or replace function public.rft_is_member(p_squad uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.rft_members m
                 where m.squad_id = p_squad and m.user_id = auth.uid());
$$;

create or replace function public.rft_is_coach(p_squad uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.rft_members m
                 where m.squad_id = p_squad and m.user_id = auth.uid() and m.role = 'coach');
$$;

create or replace function public.rft_athlete_squad(p_athlete uuid)
returns uuid language sql stable security definer set search_path = public as $$
  select a.squad_id from public.rft_athletes a where a.id = p_athlete;
$$;

create or replace function public.rft_is_me(p_athlete uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.rft_members m
                 where m.user_id = auth.uid() and m.role = 'athlete' and m.athlete_id = p_athlete);
$$;

create or replace function public.rft_can_read_athlete(p_athlete uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select public.rft_is_me(p_athlete)
      or public.rft_is_coach(public.rft_athlete_squad(p_athlete));
$$;

create or replace function public.rft_touch()
returns trigger language plpgsql as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

-- ---------------------------------------------------------------- RPCs

-- Create a squad and become its coach.
create or replace function public.rft_create_squad(p_name text, p_display_name text default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  sid uuid;
begin
  if auth.uid() is null then raise exception 'not signed in'; end if;
  insert into public.rft_squads (name, created_by) values (p_name, auth.uid()) returning id into sid;
  insert into public.rft_members (squad_id, user_id, role, display_name)
  values (sid, auth.uid(), 'coach', p_display_name);
  return sid;
end;
$$;

-- Coach: make a one-time invite link token for an athlete. Returns the token ONCE.
create or replace function public.rft_create_invite(p_athlete uuid)
returns text language plpgsql security definer set search_path = public as $$
declare
  sid   uuid := public.rft_athlete_squad(p_athlete);
  token text := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
begin
  if auth.uid() is null or sid is null or not public.rft_is_coach(sid) then
    raise exception 'not allowed';
  end if;
  if exists (select 1 from public.rft_members m where m.athlete_id = p_athlete) then
    raise exception 'this athlete already has a login';
  end if;
  delete from public.rft_invites i where i.athlete_id = p_athlete and i.used_at is null;
  insert into public.rft_invites (squad_id, athlete_id, token_hash)
  values (sid, p_athlete, encode(sha256(convert_to(token, 'UTF8')), 'hex'));
  return token;
end;
$$;

-- Athlete: redeem an invite token and get linked to the athlete profile.
-- Every failure says the same thing, so tokens cannot be probed.
create or replace function public.rft_accept_invite(p_token text, p_display_name text default null)
returns table (out_squad_id uuid, out_athlete_id uuid)
language plpgsql security definer set search_path = public as $$
declare
  inv public.rft_invites;
begin
  if auth.uid() is null then raise exception 'not signed in'; end if;
  select * into inv from public.rft_invites i
   where i.token_hash = encode(sha256(convert_to(trim(coalesce(p_token, '')), 'UTF8')), 'hex')
     and i.used_at is null and i.expires_at > now()
   for update;
  if not found
     or exists (select 1 from public.rft_members m where m.athlete_id = inv.athlete_id)
     or exists (select 1 from public.rft_members m
                where m.squad_id = inv.squad_id and m.user_id = auth.uid()) then
    raise exception 'invalid or expired invite';
  end if;
  insert into public.rft_members (squad_id, user_id, role, athlete_id, display_name)
  values (inv.squad_id, auth.uid(), 'athlete', inv.athlete_id, p_display_name);
  update public.rft_invites set used_by = auth.uid(), used_at = now() where id = inv.id;
  return query select inv.squad_id, inv.athlete_id;
end;
$$;

-- ---------------------------------------------------------------- triggers

do $$
declare t text;
begin
  foreach t in array array['rft_athletes','rft_foods','rft_day_plans','rft_race_plans',
                           'rft_race_actuals','rft_log_entries','rft_hydration',
                           'rft_sweat_tests','rft_weights']
  loop
    execute format('drop trigger if exists rft_touch on public.%I', t);
    execute format('create trigger rft_touch before insert or update on public.%I
                    for each row execute function public.rft_touch()', t);
  end loop;
end $$;

-- ---------------------------------------------------------------- privileges
-- Start from nothing, then grant the minimum. RLS below narrows it further.

revoke all on table public.rft_squads, public.rft_athletes, public.rft_members, public.rft_invites,
  public.rft_foods, public.rft_day_plans, public.rft_race_plans, public.rft_race_actuals,
  public.rft_log_entries, public.rft_hydration, public.rft_sweat_tests, public.rft_weights
  from anon, authenticated, public;

grant select, update (name), delete on public.rft_squads to authenticated;
grant select, delete                on public.rft_members to authenticated;  -- joins/promotions only via RPC
grant select, delete                on public.rft_invites to authenticated;  -- created/redeemed only via RPC
grant select, insert, update, delete on
  public.rft_athletes, public.rft_foods, public.rft_day_plans, public.rft_race_plans,
  public.rft_race_actuals, public.rft_log_entries, public.rft_hydration,
  public.rft_sweat_tests, public.rft_weights
  to authenticated;

-- ---------------------------------------------------------------- row level security

alter table public.rft_squads        enable row level security;
alter table public.rft_athletes      enable row level security;
alter table public.rft_members       enable row level security;
alter table public.rft_invites       enable row level security;
alter table public.rft_foods         enable row level security;
alter table public.rft_day_plans     enable row level security;
alter table public.rft_race_plans    enable row level security;
alter table public.rft_race_actuals  enable row level security;
alter table public.rft_log_entries   enable row level security;
alter table public.rft_hydration     enable row level security;
alter table public.rft_sweat_tests   enable row level security;
alter table public.rft_weights       enable row level security;

drop policy if exists squads_select on public.rft_squads;
drop policy if exists squads_update on public.rft_squads;
drop policy if exists squads_delete on public.rft_squads;
create policy squads_select on public.rft_squads for select to authenticated
  using (public.rft_is_member(id));
create policy squads_update on public.rft_squads for update to authenticated
  using (public.rft_is_coach(id)) with check (public.rft_is_coach(id));
create policy squads_delete on public.rft_squads for delete to authenticated
  using (public.rft_is_coach(id));

drop policy if exists members_select on public.rft_members;
drop policy if exists members_delete on public.rft_members;
create policy members_select on public.rft_members for select to authenticated
  using (user_id = auth.uid() or public.rft_is_coach(squad_id));
-- a coach can remove an athlete's login; an athlete can leave. Coaches are never removable here.
create policy members_delete on public.rft_members for delete to authenticated
  using (role = 'athlete' and (user_id = auth.uid() or public.rft_is_coach(squad_id)));

drop policy if exists invites_select on public.rft_invites;
drop policy if exists invites_delete on public.rft_invites;
create policy invites_select on public.rft_invites for select to authenticated
  using (public.rft_is_coach(squad_id));
create policy invites_delete on public.rft_invites for delete to authenticated
  using (public.rft_is_coach(squad_id));

-- athlete profiles: coach manages, the athlete reads their own
drop policy if exists athletes_select on public.rft_athletes;
drop policy if exists athletes_write  on public.rft_athletes;
create policy athletes_select on public.rft_athletes for select to authenticated
  using (public.rft_is_coach(squad_id) or public.rft_is_me(id));
create policy athletes_write on public.rft_athletes for all to authenticated
  using (public.rft_is_coach(squad_id)) with check (public.rft_is_coach(squad_id));

-- food library: any squad member reads, coach writes
drop policy if exists foods_select on public.rft_foods;
drop policy if exists foods_write  on public.rft_foods;
create policy foods_select on public.rft_foods for select to authenticated
  using (public.rft_is_member(squad_id));
create policy foods_write on public.rft_foods for all to authenticated
  using (public.rft_is_coach(squad_id)) with check (public.rft_is_coach(squad_id));

-- Per-athlete tables. Everyone entitled to see an athlete may read their rows;
-- who may write depends on the table's owner.
do $$
declare t text;
begin
  -- coach-owned targets
  foreach t in array array['rft_day_plans','rft_race_plans'] loop
    execute format('drop policy if exists %1$s_select on public.%1$I', t);
    execute format('drop policy if exists %1$s_write  on public.%1$I', t);
    execute format('create policy %1$s_select on public.%1$I for select to authenticated
                    using (public.rft_can_read_athlete(athlete_id))', t);
    execute format('create policy %1$s_write on public.%1$I for all to authenticated
                    using (public.rft_is_coach(public.rft_athlete_squad(athlete_id)))
                    with check (public.rft_is_coach(public.rft_athlete_squad(athlete_id)))', t);
  end loop;

  -- athlete-owned actuals (the coach can read, not write)
  foreach t in array array['rft_race_actuals','rft_log_entries','rft_hydration','rft_sweat_tests'] loop
    execute format('drop policy if exists %1$s_select on public.%1$I', t);
    execute format('drop policy if exists %1$s_write  on public.%1$I', t);
    execute format('create policy %1$s_select on public.%1$I for select to authenticated
                    using (public.rft_can_read_athlete(athlete_id))', t);
    execute format('create policy %1$s_write on public.%1$I for all to authenticated
                    using (public.rft_is_me(athlete_id))
                    with check (public.rft_is_me(athlete_id))', t);
  end loop;
end $$;

-- weights: the athlete or the coach
drop policy if exists rft_weights_select on public.rft_weights;
drop policy if exists rft_weights_write  on public.rft_weights;
create policy rft_weights_select on public.rft_weights for select to authenticated
  using (public.rft_can_read_athlete(athlete_id));
create policy rft_weights_write on public.rft_weights for all to authenticated
  using (public.rft_can_read_athlete(athlete_id))
  with check (public.rft_can_read_athlete(athlete_id));

-- ---------------------------------------------------------------- function grants

revoke all on function public.rft_create_squad(text, text)    from public, anon;
revoke all on function public.rft_create_invite(uuid)         from public, anon;
revoke all on function public.rft_accept_invite(text, text)   from public, anon;
revoke all on function public.rft_is_member(uuid)             from public, anon;
revoke all on function public.rft_is_coach(uuid)              from public, anon;
revoke all on function public.rft_athlete_squad(uuid)         from public, anon;
revoke all on function public.rft_is_me(uuid)                 from public, anon;
revoke all on function public.rft_can_read_athlete(uuid)      from public, anon;
grant execute on function public.rft_create_squad(text, text)  to authenticated;
grant execute on function public.rft_create_invite(uuid)       to authenticated;
grant execute on function public.rft_accept_invite(text, text) to authenticated;
grant execute on function public.rft_is_member(uuid)           to authenticated;
grant execute on function public.rft_is_coach(uuid)            to authenticated;
grant execute on function public.rft_athlete_squad(uuid)       to authenticated;
grant execute on function public.rft_is_me(uuid)               to authenticated;
grant execute on function public.rft_can_read_athlete(uuid)    to authenticated;
