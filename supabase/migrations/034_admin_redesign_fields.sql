-- 034_admin_redesign_fields.sql
-- Adds admin-only fields needed by the Four Rooms admin redesign:
--   - users.notes: freeform admin notes on a person's profile
--   - games.notes: internal admin notes on a library game (condition, sleeves, missing pieces)
--   - games.held_since: timestamp tracking when a game was handed out to its current holder
--
-- Note: games.notes and games.held_since are internal admin-only columns (just like
-- owned_by and currently_with) and must never be selected or surfaced by public site queries.

alter table public.users
  add column if not exists notes text;

comment on column public.users.notes is
  'Internal admin-only notes about a community member.';

alter table public.games
  add column if not exists notes text,
  add column if not exists held_since timestamptz;

comment on column public.games.notes is
  'Internal admin-only notes about a game (condition, sleeves, etc.). Never expose publicly.';

comment on column public.games.held_since is
  'Internal admin-only timestamp when currently_with was last assigned to a borrower. Never expose publicly.';

create or replace function public.games_sync_held_since()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_new_holder text := nullif(btrim(coalesce(new.currently_with, '')), '');
  v_old_holder text := case when tg_op = 'UPDATE' then nullif(btrim(coalesce(old.currently_with, '')), '') else null end;
  v_owner text := nullif(btrim(coalesce(new.owned_by, '')), '');
  v_on_shelf boolean;
begin
  -- Consider a game "on the shelf / with owner" when currently_with is empty,
  -- 'BGC' (case-insensitive), or matches the owner.
  v_on_shelf := v_new_holder is null
    or lower(v_new_holder) = 'bgc'
    or (v_owner is not null and lower(v_new_holder) = lower(v_owner));

  if v_on_shelf then
    new.held_since := null;
  elsif tg_op = 'INSERT' then
    if new.held_since is null then
      new.held_since := now();
    end if;
  elsif tg_op = 'UPDATE' then
    if lower(coalesce(v_new_holder, '')) is distinct from lower(coalesce(v_old_holder, '')) then
      if new.held_since is not distinct from old.held_since then
        new.held_since := now();
      end if;
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists games_sync_held_since_trg on public.games;
create trigger games_sync_held_since_trg
  before insert or update of currently_with, owned_by on public.games
  for each row
  execute function public.games_sync_held_since();
