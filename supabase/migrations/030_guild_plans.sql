-- 030_guild_plans.sql
-- Guild Path v2 (2026-12-15): Guild Path plans become data that full admins
-- edit, instead of prices and benefits copied into code.
--
-- Plan: docs/superpowers/plans/2026-12-15-guild-path-v2.md
--
--   1. A fourth tier, Pathfinder.
--   2. `guild_plans`: one row per *version* of a plan. Admins change numbers
--      (price, term, discounts, tag-along seats, REPLAY %, per-seat cap) and
--      display (on sale, badge, colour, extra line). The discount *rules* stay
--      in code.
--   3. Every membership points at the exact plan row it was sold under, so a
--      price or benefit change never reaches people who already bought: once a
--      version has a membership, its terms are frozen (trigger below) and an
--      edit creates the next version instead (`guild_plan_save`).
--   4. The free community-host perk is a plan row of its own (`kind =
--      'community_host'`) carrying the original Initiate benefits.
--   5. Registrations record which membership gave their Guild discount, so
--      tag-along refunds go back to exactly that membership.
--
-- Seeds the three plans on sale today as version 1 (still on sale), and the
-- four new plans as drafts. Going live is an admin putting the drafts on sale,
-- not a deploy. Until then nothing anyone is charged changes.

-- ============================================
-- 1. PATHFINDER
-- ============================================
alter table guild_path_members drop constraint guild_path_members_tier_check;
alter table guild_path_members add constraint guild_path_members_tier_check
  check (tier in ('initiate', 'adventurer', 'pathfinder', 'guildmaster'));

-- ============================================
-- 2. GUILD PLANS
-- ============================================
create table guild_plans (
  id uuid primary key default gen_random_uuid(),
  -- The plan family. The four families are fixed: adding one is a migration
  -- here plus a REPLAY update (its `guild_tier_at_purchase` check).
  tier text not null check (tier in ('initiate', 'adventurer', 'pathfinder', 'guildmaster')),
  kind text not null default 'member' check (kind in ('member', 'community_host')),
  version integer not null check (version >= 1),
  name text not null check (char_length(name) between 1 and 40),

  price_inr integer not null check (price_inr between 0 and 100000),
  -- Null only for the host perk, which never expires.
  term_months integer check (term_months between 1 and 24),
  -- The member's own seat, once per event.
  event_discount_percent integer not null check (event_discount_percent between 0 and 100),
  -- 'allowance': N free seats over the term, in any mix (the paid plans).
  -- 'second_seat': one extra seat per event at tag_along_percent, no counter
  -- (the original Initiate and the host perk). Not editable by admins.
  tag_along_kind text not null default 'allowance' check (tag_along_kind in ('allowance', 'second_seat')),
  tag_along_seats integer not null default 0 check (tag_along_seats between 0 and 20),
  tag_along_percent integer not null default 100 check (tag_along_percent between 0 and 100),
  -- What the plan is worth on the member's first REPLAY ticket; REPLAY reads
  -- it through /api/guild-status. Max null = no rupee limit.
  replay_discount_percent integer not null default 0 check (replay_discount_percent between 0 and 100),
  replay_discount_max_inr integer check (replay_discount_max_inr >= 0),
  -- "Covers up to ₹X per ticket": the Guild discount on any one seat never
  -- exceeds this. Null = no limit.
  seat_discount_cap_inr integer check (seat_discount_cap_inr >= 0),

  on_sale boolean not null default false,
  first_on_sale_at timestamptz,
  badge text check (badge is null or char_length(badge) between 1 and 20),
  color text not null check (color in ('#4ECDC4', '#FFD166', '#A8E6CF', '#C3A6FF', '#FF6B6B', '#F47B20')),
  extra_benefit text check (extra_benefit is null or char_length(extra_benefit) between 1 and 80),

  created_at timestamptz not null default now(),
  created_by text not null,
  updated_at timestamptz not null default now(),
  updated_by text not null,

  unique (tier, kind, version),
  -- Target of the composite foreign key from guild_path_members, which keeps a
  -- membership's `tier` column in step with its plan.
  unique (id, tier),
  check ((kind = 'community_host') = (term_months is null)),
  check (kind = 'member' or (price_inr = 0 and not on_sale)),
  check (tag_along_kind = 'second_seat' or tag_along_percent = 100)
);

-- At most one version of each family is on sale; exactly one host perk exists.
create unique index guild_plans_one_on_sale_per_tier
  on guild_plans (tier) where on_sale and kind = 'member';
create unique index guild_plans_one_host_perk
  on guild_plans (kind) where kind = 'community_host';

-- New-table grants (see AGENTS.md). The public site reads plans through the
-- Worker's GET /api/guild-plans, never directly, so `anon` gets nothing — the
-- audit columns hold admin emails. RLS on with no policies: Worker only.
alter table guild_plans enable row level security;
grant all on public.guild_plans to authenticated, service_role;
-- Supabase's default privileges still hand anon a grant on new tables (seen
-- 2026-12-15); RLS already hides every row, but take it away explicitly.
revoke all on public.guild_plans from anon;

-- Seeds. The original plans' first sale is the Guild purchase flow's launch.
insert into guild_plans (
  tier, kind, version, name, price_inr, term_months, event_discount_percent,
  tag_along_kind, tag_along_seats, tag_along_percent,
  replay_discount_percent, replay_discount_max_inr, seat_discount_cap_inr,
  on_sale, first_on_sale_at, badge, color, extra_benefit, created_by, updated_by
) values
  -- Today's plans, still on sale. Their REPLAY numbers are what REPLAY charges
  -- today (its edition `adventurer_cap` has always been ₹1,000).
  ('initiate',    'member', 1, 'Initiate',     600,  3,  20, 'second_seat', 0, 10,  20, null, 1000, true, '2026-04-14T00:00:00+05:30', null,          '#4ECDC4', 'Early access and Guild Path only events', 'migration:030', 'migration:030'),
  ('adventurer',  'member', 1, 'Adventurer',  2000,  3, 100, 'allowance',   1, 100, 100, 1000, 1000, true, '2026-04-14T00:00:00+05:30', 'Recommended', '#FFD166', null, 'migration:030', 'migration:030'),
  ('guildmaster', 'member', 1, 'Guildmaster', 8000, 12, 100, 'allowance',   5, 100, 100, null, 1000, true, '2026-04-14T00:00:00+05:30', 'Best Value',  '#C3A6FF', null, 'migration:030', 'migration:030'),
  -- The new plans, as drafts.
  ('initiate',    'member', 2, 'Initiate',     999,  1, 100, 'allowance',   0, 100,   0, null, 1000, false, null, null,          '#4ECDC4', null, 'migration:030', 'migration:030'),
  ('adventurer',  'member', 2, 'Adventurer',  2499,  3, 100, 'allowance',   1, 100,  25, null, 1000, false, null, 'Recommended', '#FFD166', null, 'migration:030', 'migration:030'),
  ('pathfinder',  'member', 1, 'Pathfinder',  4999,  6, 100, 'allowance',   2, 100,  50, null, 1000, false, null, null,          '#A8E6CF', null, 'migration:030', 'migration:030'),
  ('guildmaster', 'member', 2, 'Guildmaster', 7999, 12, 100, 'allowance',   4, 100, 100, null, 1000, false, null, 'Best Value',  '#C3A6FF', null, 'migration:030', 'migration:030'),
  -- The community host perk: the original Initiate benefits, never expiring.
  ('initiate', 'community_host', 1, 'Community host perk', 0, null, 20, 'second_seat', 0, 10, 20, null, 1000, false, null, null, '#4ECDC4', null, 'migration:030', 'migration:030');

-- Sold plans are frozen. Identity never changes; terms change only while no
-- membership points at the version. The host perk is exempt from the "sold"
-- rule on purpose: it is a perk, not a purchase, and a change to it should
-- reach every host at once (made by a developer; the admin page shows it
-- read-only).
create or replace function guild_plans_guard()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.tier is distinct from old.tier
     or new.kind is distinct from old.kind
     or new.version is distinct from old.version then
    raise exception 'GUILD_PLAN_IDENTITY_FIXED';
  end if;

  if old.kind = 'member'
     and (new.name, new.price_inr, new.term_months, new.event_discount_percent,
          new.tag_along_kind, new.tag_along_seats, new.tag_along_percent,
          new.replay_discount_percent, new.replay_discount_max_inr, new.seat_discount_cap_inr)
         is distinct from
         (old.name, old.price_inr, old.term_months, old.event_discount_percent,
          old.tag_along_kind, old.tag_along_seats, old.tag_along_percent,
          old.replay_discount_percent, old.replay_discount_max_inr, old.seat_discount_cap_inr)
     and exists (select 1 from guild_path_members where plan_id = old.id) then
    raise exception 'GUILD_PLAN_SOLD';
  end if;

  new.updated_at := now();
  return new;
end;
$$;

create trigger guild_plans_guard
before update on guild_plans
for each row execute function guild_plans_guard();

-- ============================================
-- 3. MEMBERSHIPS POINT AT THEIR PLAN
-- ============================================
alter table guild_path_members add column plan_id uuid;

update guild_path_members m
set plan_id = p.id
from guild_plans p
where p.kind = 'community_host'
  and m.source = 'community_host'
  and m.tier = 'initiate';

update guild_path_members m
set plan_id = p.id
from guild_plans p
where m.plan_id is null
  and p.kind = 'member'
  and p.tier = m.tier
  and p.version = 1;

alter table guild_path_members alter column plan_id set not null;
alter table guild_path_members
  add constraint guild_path_members_plan_fk
  foreign key (plan_id, tier) references guild_plans (id, tier);
create index guild_path_members_plan_idx on guild_path_members (plan_id);

-- Every insert path sets plan_id itself; this covers anything that doesn't
-- (including the pre-v2 Worker during rollout): host rows get the host perk,
-- everything else the version of its tier that is on sale.
create or replace function guild_path_members_fill_plan()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.plan_id is not null then
    return new;
  end if;

  if new.source = 'community_host' then
    select id into new.plan_id from guild_plans where kind = 'community_host';
  else
    select id into new.plan_id
    from guild_plans
    where kind = 'member' and tier = new.tier and on_sale;
  end if;

  if new.plan_id is null then
    raise exception 'No % plan is on sale', initcap(new.tier);
  end if;
  return new;
end;
$$;

create trigger guild_path_members_fill_plan
before insert on guild_path_members
for each row execute function guild_path_members_fill_plan();

-- ============================================
-- 4. ADMIN WRITES
-- ============================================
-- Both RPCs lock the plan, then its whole family in version order, so version
-- numbers and on-sale swaps can't race.

-- Save an admin's edit. Terms changes to a version someone has bought create
-- the next version (a draft unless p_put_on_sale); anything else is edited in
-- place. p_put_on_sale only ever turns a version on, taking its sibling off.
create or replace function guild_plan_save(
  p_plan_id uuid,
  p_fields jsonb,
  p_put_on_sale boolean default false,
  p_actor text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_old guild_plans%rowtype;
  v_new guild_plans%rowtype;
  v_actor text := coalesce(nullif(p_actor, ''), 'unknown');
  v_fields jsonb := coalesce(p_fields, '{}'::jsonb);
  v_created boolean := false;
begin
  if jsonb_typeof(v_fields) <> 'object' then
    raise exception 'INVALID_FIELDS';
  end if;

  select * into v_old from guild_plans where id = p_plan_id for update;
  if not found then
    raise exception 'GUILD_PLAN_NOT_FOUND';
  end if;
  if v_old.kind <> 'member' then
    raise exception 'GUILD_PLAN_HOST_PERK';
  end if;

  perform 1 from guild_plans
  where tier = v_old.tier and kind = 'member'
  order by version
  for update;

  v_new := v_old;
  if v_fields ? 'price_inr' then v_new.price_inr := (v_fields->>'price_inr')::integer; end if;
  if v_fields ? 'term_months' then v_new.term_months := (v_fields->>'term_months')::integer; end if;
  if v_fields ? 'event_discount_percent' then v_new.event_discount_percent := (v_fields->>'event_discount_percent')::integer; end if;
  if v_fields ? 'tag_along_seats' then v_new.tag_along_seats := (v_fields->>'tag_along_seats')::integer; end if;
  if v_fields ? 'replay_discount_percent' then v_new.replay_discount_percent := (v_fields->>'replay_discount_percent')::integer; end if;
  if v_fields ? 'replay_discount_max_inr' then v_new.replay_discount_max_inr := (v_fields->>'replay_discount_max_inr')::integer; end if;
  if v_fields ? 'seat_discount_cap_inr' then v_new.seat_discount_cap_inr := (v_fields->>'seat_discount_cap_inr')::integer; end if;
  if v_fields ? 'badge' then v_new.badge := v_fields->>'badge'; end if;
  if v_fields ? 'color' then v_new.color := v_fields->>'color'; end if;
  if v_fields ? 'extra_benefit' then v_new.extra_benefit := v_fields->>'extra_benefit'; end if;

  if (v_new.price_inr, v_new.term_months, v_new.event_discount_percent, v_new.tag_along_seats,
      v_new.replay_discount_percent, v_new.replay_discount_max_inr, v_new.seat_discount_cap_inr)
     is distinct from
     (v_old.price_inr, v_old.term_months, v_old.event_discount_percent, v_old.tag_along_seats,
      v_old.replay_discount_percent, v_old.replay_discount_max_inr, v_old.seat_discount_cap_inr)
     and exists (select 1 from guild_path_members where plan_id = v_old.id) then
    v_new.id := gen_random_uuid();
    select max(version) + 1 into v_new.version
    from guild_plans where tier = v_old.tier and kind = 'member';
    v_new.on_sale := false;
    v_new.first_on_sale_at := null;
    v_new.created_at := now();
    v_new.created_by := v_actor;
    v_new.updated_at := now();
    v_new.updated_by := v_actor;
    insert into guild_plans select v_new.*;
    v_created := true;
  else
    update guild_plans set
      price_inr = v_new.price_inr,
      term_months = v_new.term_months,
      event_discount_percent = v_new.event_discount_percent,
      tag_along_seats = v_new.tag_along_seats,
      replay_discount_percent = v_new.replay_discount_percent,
      replay_discount_max_inr = v_new.replay_discount_max_inr,
      seat_discount_cap_inr = v_new.seat_discount_cap_inr,
      badge = v_new.badge,
      color = v_new.color,
      extra_benefit = v_new.extra_benefit,
      updated_by = v_actor
    where id = v_old.id;
  end if;

  if coalesce(p_put_on_sale, false) then
    update guild_plans set on_sale = false, updated_by = v_actor
    where tier = v_new.tier and kind = 'member' and on_sale and id <> v_new.id;
    update guild_plans
    set on_sale = true, first_on_sale_at = coalesce(first_on_sale_at, now()), updated_by = v_actor
    where id = v_new.id;
  end if;

  return jsonb_build_object(
    'plan', (select to_jsonb(p) from guild_plans p where p.id = v_new.id),
    'created_new_version', v_created
  );
end;
$$;

-- Put a version on sale (taking its sibling off) or take it off sale. Taking
-- the last version of a family off sale is allowed: that plan just isn't sold.
create or replace function guild_plan_set_on_sale(
  p_plan_id uuid,
  p_on_sale boolean,
  p_actor text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_plan guild_plans%rowtype;
  v_actor text := coalesce(nullif(p_actor, ''), 'unknown');
begin
  select * into v_plan from guild_plans where id = p_plan_id for update;
  if not found then
    raise exception 'GUILD_PLAN_NOT_FOUND';
  end if;
  if v_plan.kind <> 'member' then
    raise exception 'GUILD_PLAN_HOST_PERK';
  end if;

  perform 1 from guild_plans
  where tier = v_plan.tier and kind = 'member'
  order by version
  for update;

  if coalesce(p_on_sale, false) then
    update guild_plans set on_sale = false, updated_by = v_actor
    where tier = v_plan.tier and kind = 'member' and on_sale and id <> v_plan.id;
    update guild_plans
    set on_sale = true, first_on_sale_at = coalesce(first_on_sale_at, now()), updated_by = v_actor
    where id = v_plan.id;
  else
    update guild_plans set on_sale = false, updated_by = v_actor where id = v_plan.id;
  end if;

  return (select to_jsonb(p) from guild_plans p where p.id = v_plan.id);
end;
$$;

-- Supabase's default privileges grant execute to anon/authenticated; only the
-- Worker (service_role) may call these.
revoke all on function guild_plan_save(uuid, jsonb, boolean, text) from public;
revoke all on function guild_plan_save(uuid, jsonb, boolean, text) from anon, authenticated;
grant execute on function guild_plan_save(uuid, jsonb, boolean, text) to service_role;

revoke all on function guild_plan_set_on_sale(uuid, boolean, text) from public;
revoke all on function guild_plan_set_on_sale(uuid, boolean, text) from anon, authenticated;
grant execute on function guild_plan_set_on_sale(uuid, boolean, text) to service_role;

-- ============================================
-- 5. WHICH MEMBERSHIP GAVE A REGISTRATION ITS DISCOUNT
-- ============================================
alter table registrations
  add column guild_member_id uuid references guild_path_members(id) on delete set null;
create index registrations_guild_member_idx
  on registrations (guild_member_id) where guild_member_id is not null;
