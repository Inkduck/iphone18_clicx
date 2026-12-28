-- Race Fueling Tracker — platform owner with read-only access to every squad (schema v4).
-- Run AFTER schema-v2.sql and schema-v3.sql, once: Supabase SQL Editor > New query > paste > Run. Re-runnable.
--
-- A "platform admin" (the owner of the whole system) can READ every squad: squad list and member
-- counts, members with their sign-in emails, athletes (profiles and protein/fat targets), foods, day
-- and race plans, race actuals, food logs, hydration, weights and sweat tests. They cannot write
-- anything: no insert, update or delete on any table, and none of the squad-management functions
-- (invites, roles, removals) accept them unless they are also a coach/admin of that squad.
--
-- Nobody becomes a platform admin through the app. There is no function, policy or grant that adds a
-- row to rft_platform_admins; the owner does it with one SQL statement in the SQL Editor (see
-- ACCOUNTS-SETUP-TH.md). The table is invisible and untouchable for every signed-in user, so a
-- squad admin or coach cannot see who the platform admins are or promote themselves.
--
-- Always run this file LAST. Re-running schema-v3.sql afterwards would replace rft_list_members
-- with the version that does not know about platform admins; run this file again to restore it.

-- ---------------------------------------------------------------- who is a platform admin

create table if not exists public.rft_platform_admins (
  user_id    uuid primary key references auth.users (id) on delete cascade,
  created_at timestamptz not null default now()
);
alter table public.rft_platform_admins enable row level security;
revoke all on table public.rft_platform_admins from anon, authenticated, public;
-- no policies on purpose: with RLS on and no policy, API roles see and change nothing.
-- (The SQL Editor runs as the database owner, which is how the owner adds themselves.)

-- Only ever answers the question "am I one?" about the caller.
create or replace function public.rft_is_platform_admin()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.rft_platform_admins p where p.user_id = auth.uid());
$$;
revoke all on function public.rft_is_platform_admin() from public, anon;
grant execute on function public.rft_is_platform_admin() to authenticated;

-- ---------------------------------------------------------------- read-only access
-- Extra SELECT policies only. They are OR-ed with the existing ones and never touch the write
-- policies, so ordinary members keep exactly the access they had, and platform admins gain no write.
-- (rft_can_read_athlete is deliberately NOT changed: rft_weights uses it for its write policy.)

do $$
declare t text;
begin
  foreach t in array array['rft_squads','rft_members','rft_athletes','rft_foods','rft_day_plans',
                           'rft_race_plans','rft_race_actuals','rft_log_entries','rft_hydration',
                           'rft_sweat_tests','rft_weights']
  loop
    execute format('drop policy if exists %1$s_platform_read on public.%1$I', t);
    execute format('create policy %1$s_platform_read on public.%1$I for select to authenticated
                    using (public.rft_is_platform_admin())', t);
  end loop;
end $$;

-- ---------------------------------------------------------------- functions

-- Every squad with counts, for the squad switcher.
create or replace function public.rft_platform_squads()
returns table (out_squad_id uuid, out_name text, out_created_at timestamptz, out_member_count bigint, out_athlete_count bigint)
language plpgsql stable security definer set search_path = public as $$
begin
  if auth.uid() is null or not public.rft_is_platform_admin() then raise exception 'not allowed'; end if;
  return query
    select s.id, s.name, s.created_at,
           (select count(*) from public.rft_members m where m.squad_id = s.id),
           (select count(*) from public.rft_athletes a where a.squad_id = s.id and not a.deleted)
      from public.rft_squads s
     order by s.name, s.created_at, s.id;
end;
$$;

-- Same as v3, plus: a platform admin may list any squad's members (with sign-in email).
create or replace function public.rft_list_members(p_squad uuid)
returns table (out_user_id uuid, out_role text, out_athlete_id uuid, out_display_name text, out_email text, out_created_at timestamptz)
language plpgsql stable security definer set search_path = public as $$
begin
  if auth.uid() is null or not (public.rft_is_coach(p_squad) or public.rft_is_platform_admin()) then
    raise exception 'not allowed';
  end if;
  return query
    select m.user_id, m.role, m.athlete_id, m.display_name, u.email::text, m.created_at
      from public.rft_members m left join auth.users u on u.id = m.user_id
     where m.squad_id = p_squad
     order by m.created_at, m.user_id;
end;
$$;

revoke all on function public.rft_platform_squads() from public, anon;
revoke all on function public.rft_list_members(uuid) from public, anon;
grant execute on function public.rft_platform_squads() to authenticated;
grant execute on function public.rft_list_members(uuid) to authenticated;
