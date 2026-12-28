-- Race Fueling Tracker — admin role and coach invites (schema v3).
-- Run AFTER schema-v2.sql, once: Supabase SQL Editor > New query > paste > Run. Re-runnable.
--
-- Roles in a squad:
--   admin   : created the squad (or was promoted). Everything a coach can do, plus: invite and
--             remove coaches and admins, promote/demote coaches, rename or delete the squad.
--   coach   : manages athletes, targets and the food library; invites and removes athletes.
--             Cannot manage other coaches or the squad itself.
--   athlete : unchanged from v2 (own data only; targets are read-only).
-- A squad always keeps at least one admin. Membership changes only happen through the functions
-- below; nobody can edit rft_members rows directly.
--
-- Existing squads: the person who created each squad becomes its admin; other coaches stay coaches.
-- schema-v2.sql is not modified; running it again later is harmless only BEFORE this file (v2 would
-- recreate the old two-role constraint and functions), so always re-run v3 after v2.

-- ---------------------------------------------------------------- roles on members

do $$
declare c record;
begin
  for c in select conname from pg_constraint
           where conrelid = 'public.rft_members'::regclass and contype = 'c'
             and (pg_get_constraintdef(oid) like '%role%' or pg_get_constraintdef(oid) like '%athlete_id%')
  loop
    execute format('alter table public.rft_members drop constraint %I', c.conname);
  end loop;
end $$;

alter table public.rft_members add constraint rft_members_role_ck check (
  (role in ('admin', 'coach') and athlete_id is null) or (role = 'athlete' and athlete_id is not null)
);

-- the squad's creator becomes its admin
update public.rft_members m set role = 'admin'
  from public.rft_squads s
 where s.id = m.squad_id and s.created_by = m.user_id and m.role = 'coach';
-- safety net: a squad that somehow has no admin gets its longest-standing coach as admin
update public.rft_members m set role = 'admin'
 where m.role = 'coach'
   and not exists (select 1 from public.rft_members a where a.squad_id = m.squad_id and a.role = 'admin')
   and m.user_id = (select m2.user_id from public.rft_members m2
                     where m2.squad_id = m.squad_id and m2.role = 'coach'
                     order by m2.created_at, m2.user_id limit 1);

-- ---------------------------------------------------------------- invites for coaches

alter table public.rft_invites add column if not exists role text not null default 'athlete';
alter table public.rft_invites alter column athlete_id drop not null;
alter table public.rft_invites drop constraint if exists rft_invites_role_ck;
alter table public.rft_invites add constraint rft_invites_role_ck check (
  (role = 'athlete' and athlete_id is not null) or (role = 'coach' and athlete_id is null)
);
alter table public.rft_invites drop constraint if exists rft_invites_squad_fk;
alter table public.rft_invites add constraint rft_invites_squad_fk
  foreign key (squad_id) references public.rft_squads (id) on delete cascade;

-- ---------------------------------------------------------------- helpers

create or replace function public.rft_is_admin(p_squad uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.rft_members m
                 where m.squad_id = p_squad and m.user_id = auth.uid() and m.role = 'admin');
$$;

-- "coach" now means coach OR admin, so every v2 policy keeps working and admins get coach powers.
create or replace function public.rft_is_coach(p_squad uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.rft_members m
                 where m.squad_id = p_squad and m.user_id = auth.uid() and m.role in ('coach', 'admin'));
$$;

-- ---------------------------------------------------------------- RPCs

create or replace function public.rft_create_squad(p_name text, p_display_name text default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  sid uuid;
begin
  if auth.uid() is null then raise exception 'not signed in'; end if;
  insert into public.rft_squads (name, created_by) values (p_name, auth.uid()) returning id into sid;
  insert into public.rft_members (squad_id, user_id, role, display_name)
  values (sid, auth.uid(), 'admin', p_display_name);
  return sid;
end;
$$;

-- Admin: one-time invite for a new coach. Returns the token ONCE.
create or replace function public.rft_create_coach_invite(p_squad uuid)
returns text language plpgsql security definer set search_path = public as $$
declare
  token text := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
begin
  if auth.uid() is null or p_squad is null or not public.rft_is_admin(p_squad) then
    raise exception 'not allowed';
  end if;
  insert into public.rft_invites (squad_id, athlete_id, role, token_hash)
  values (p_squad, null, 'coach', encode(sha256(convert_to(token, 'UTF8')), 'hex'));
  return token;
end;
$$;

-- Redeem an invite (athlete or coach). Every failure says the same thing, so tokens cannot be probed.
-- Someone who is already in the squad cannot redeem one: an athlete cannot become a coach this way.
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
     or (inv.role = 'athlete' and exists (select 1 from public.rft_members m where m.athlete_id = inv.athlete_id))
     or exists (select 1 from public.rft_members m
                where m.squad_id = inv.squad_id and m.user_id = auth.uid()) then
    raise exception 'invalid or expired invite';
  end if;
  insert into public.rft_members (squad_id, user_id, role, athlete_id, display_name)
  values (inv.squad_id, auth.uid(), inv.role, case when inv.role = 'athlete' then inv.athlete_id end, p_display_name);
  update public.rft_invites set used_by = auth.uid(), used_at = now() where id = inv.id;
  return query select inv.squad_id, inv.athlete_id;
end;
$$;

-- Coach or admin: who is in the squad (with sign-in email).
create or replace function public.rft_list_members(p_squad uuid)
returns table (out_user_id uuid, out_role text, out_athlete_id uuid, out_display_name text, out_email text, out_created_at timestamptz)
language plpgsql stable security definer set search_path = public as $$
begin
  if auth.uid() is null or not public.rft_is_coach(p_squad) then raise exception 'not allowed'; end if;
  return query
    select m.user_id, m.role, m.athlete_id, m.display_name, u.email::text, m.created_at
      from public.rft_members m left join auth.users u on u.id = m.user_id
     where m.squad_id = p_squad
     order by m.created_at, m.user_id;
end;
$$;

-- Admin: promote a coach to admin or demote an admin to coach. Athletes cannot be given a staff role.
create or replace function public.rft_set_member_role(p_squad uuid, p_user uuid, p_role text)
returns void language plpgsql security definer set search_path = public as $$
declare
  cur text;
begin
  if auth.uid() is null or not public.rft_is_admin(p_squad) then raise exception 'not allowed'; end if;
  if p_role not in ('admin', 'coach') then raise exception 'role must be admin or coach'; end if;
  perform 1 from public.rft_members where squad_id = p_squad and role = 'admin' for update; -- serialise admin changes
  select role into cur from public.rft_members where squad_id = p_squad and user_id = p_user;
  if cur is null or cur = 'athlete' then raise exception 'only a coach or admin can change role'; end if;
  if cur = 'admin' and p_role = 'coach'
     and not exists (select 1 from public.rft_members where squad_id = p_squad and role = 'admin' and user_id <> p_user) then
    raise exception 'a squad must keep at least one admin';
  end if;
  update public.rft_members set role = p_role where squad_id = p_squad and user_id = p_user;
end;
$$;

-- Remove a member (their data stays; athletes can be invited again).
--   admin   : anyone
--   coach   : athletes, and themselves
--   athlete : themselves
-- The last admin can never be removed.
create or replace function public.rft_remove_member(p_squad uuid, p_user uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  me text;
  target text;
begin
  if auth.uid() is null then raise exception 'not allowed'; end if;
  perform 1 from public.rft_members where squad_id = p_squad and role = 'admin' for update; -- serialise admin changes
  select role into me from public.rft_members where squad_id = p_squad and user_id = auth.uid();
  select role into target from public.rft_members where squad_id = p_squad and user_id = p_user;
  if me is null or target is null then raise exception 'not allowed'; end if;
  if not (me = 'admin'
          or (me = 'coach' and (target = 'athlete' or p_user = auth.uid()))
          or (me = 'athlete' and p_user = auth.uid())) then
    raise exception 'not allowed';
  end if;
  if target = 'admin'
     and not exists (select 1 from public.rft_members where squad_id = p_squad and role = 'admin' and user_id <> p_user) then
    raise exception 'a squad must keep at least one admin';
  end if;
  delete from public.rft_members where squad_id = p_squad and user_id = p_user;
end;
$$;

-- ---------------------------------------------------------------- policies
-- Squad settings belong to admins; coach invites are visible to and removable by admins only.

drop policy if exists squads_update on public.rft_squads;
drop policy if exists squads_delete on public.rft_squads;
create policy squads_update on public.rft_squads for update to authenticated
  using (public.rft_is_admin(id)) with check (public.rft_is_admin(id));
create policy squads_delete on public.rft_squads for delete to authenticated
  using (public.rft_is_admin(id));

drop policy if exists invites_select on public.rft_invites;
drop policy if exists invites_delete on public.rft_invites;
create policy invites_select on public.rft_invites for select to authenticated
  using (public.rft_is_admin(squad_id) or (role = 'athlete' and public.rft_is_coach(squad_id)));
create policy invites_delete on public.rft_invites for delete to authenticated
  using (public.rft_is_admin(squad_id) or (role = 'athlete' and public.rft_is_coach(squad_id)));

-- ---------------------------------------------------------------- function grants

revoke all on function public.rft_create_squad(text, text)        from public, anon;
revoke all on function public.rft_accept_invite(text, text)       from public, anon;
revoke all on function public.rft_is_admin(uuid)                  from public, anon;
revoke all on function public.rft_is_coach(uuid)                  from public, anon;
revoke all on function public.rft_create_coach_invite(uuid)       from public, anon;
revoke all on function public.rft_list_members(uuid)              from public, anon;
revoke all on function public.rft_set_member_role(uuid, uuid, text) from public, anon;
revoke all on function public.rft_remove_member(uuid, uuid)       from public, anon;
grant execute on function public.rft_create_squad(text, text)     to authenticated;
grant execute on function public.rft_accept_invite(text, text)    to authenticated;
grant execute on function public.rft_is_admin(uuid)               to authenticated;
grant execute on function public.rft_is_coach(uuid)               to authenticated;
grant execute on function public.rft_create_coach_invite(uuid)    to authenticated;
grant execute on function public.rft_list_members(uuid)           to authenticated;
grant execute on function public.rft_set_member_role(uuid, uuid, text) to authenticated;
grant execute on function public.rft_remove_member(uuid, uuid)    to authenticated;
