-- 026_tournaments.sql
-- BGC Tournament Manager (Tabletop Tour format).
--
-- Stores tournament definitions tied to BGC events, game lineups and copy
-- counts, participant rosters (imported from event registrations or added as
-- walk-ins), generated rounds/tables, per-table player assignments, and raw +
-- normalized round scores.
--
-- All six tables are private (RLS enabled, zero anon policies); the Worker
-- reads and writes via `service_role` and exposes public standings only for
-- tournaments flagged `is_public = true` in `in_progress` or `completed` state.
-- Multi-row schedule writes, score submissions, score clears, config
-- recomputations, and cross-table player swaps run inside `security definer`
-- RPCs so concurrent admin actions remain atomic and deadlock-free.

-- ============================================
-- TOURNAMENTS
-- ============================================
create table tournaments (
  id uuid primary key default uuid_generate_v4(),
  event_id uuid not null references events(id) on delete restrict,
  name text not null check (char_length(btrim(name)) between 1 and 200),
  format text not null default 'tabletop_tour'
    check (format in ('tabletop_tour')),
  status text not null default 'draft'
    check (status in ('draft', 'scheduled', 'in_progress', 'completed', 'cancelled')),
  config jsonb not null
    default '{"min_score":20,"max_score":80,"bonus_multiplier":1.5,"bonus_points":10}'::jsonb,
  schedule_seed integer,
  schedule_metrics jsonb,
  is_public boolean not null default false,
  notes text,
  created_by text,
  updated_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index tournaments_event_id_idx
  on tournaments (event_id);
create index tournaments_status_idx
  on tournaments (status);
create index tournaments_public_idx
  on tournaments (created_at desc)
  where is_public = true and status in ('in_progress', 'completed');

-- ============================================
-- TOURNAMENT GAMES
-- ============================================
create table tournament_games (
  id uuid primary key default uuid_generate_v4(),
  tournament_id uuid not null references tournaments(id) on delete cascade,
  game_id uuid not null references games(id) on delete restrict,
  copies integer not null default 1 check (copies >= 1),
  min_players integer not null check (min_players >= 2),
  max_players integer not null,
  scoring_type text not null default 'individual_vp'
    check (scoring_type in ('individual_vp', 'individual_rank', 'single_winner', 'team_vp', 'team_win_loss')),
  display_order integer not null default 0,
  created_at timestamptz not null default now(),
  check (max_players >= min_players),
  unique (tournament_id, game_id)
);

create index tournament_games_tournament_id_idx
  on tournament_games (tournament_id);
create index tournament_games_game_id_idx
  on tournament_games (game_id);

-- ============================================
-- TOURNAMENT PLAYERS
-- ============================================
create table tournament_players (
  id uuid primary key default uuid_generate_v4(),
  tournament_id uuid not null references tournaments(id) on delete cascade,
  user_id uuid references users(id) on delete set null,
  registration_id uuid references registrations(id) on delete set null,
  seat_index integer not null default 1 check (seat_index >= 1),
  display_name text not null check (char_length(btrim(display_name)) between 1 and 120),
  phone text,
  source text not null default 'registration'
    check (source in ('registration', 'walk_in')),
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index tournament_players_reg_seat_idx
  on tournament_players (tournament_id, registration_id, seat_index)
  where registration_id is not null;
create index tournament_players_tournament_id_idx
  on tournament_players (tournament_id);
create index tournament_players_user_id_idx
  on tournament_players (user_id)
  where user_id is not null;
create index tournament_players_registration_id_idx
  on tournament_players (registration_id)
  where registration_id is not null;

-- ============================================
-- TOURNAMENT ROUNDS
-- ============================================
create table tournament_rounds (
  id uuid primary key default uuid_generate_v4(),
  tournament_id uuid not null references tournaments(id) on delete cascade,
  round_number integer not null check (round_number >= 1),
  status text not null default 'pending'
    check (status in ('pending', 'in_progress', 'completed')),
  created_at timestamptz not null default now(),
  unique (tournament_id, round_number)
);

create index tournament_rounds_tournament_id_idx
  on tournament_rounds (tournament_id);

-- ============================================
-- TOURNAMENT TABLES
-- ============================================
create table tournament_tables (
  id uuid primary key default uuid_generate_v4(),
  tournament_id uuid not null references tournaments(id) on delete cascade,
  round_id uuid not null references tournament_rounds(id) on delete cascade,
  tournament_game_id uuid not null references tournament_games(id) on delete cascade,
  table_number integer not null check (table_number >= 1),
  copy_number integer not null check (copy_number >= 1),
  scored_at timestamptz,
  scored_by text,
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (round_id, table_number),
  unique (round_id, tournament_game_id, copy_number)
);

create index tournament_tables_tournament_id_idx
  on tournament_tables (tournament_id);
create index tournament_tables_round_id_idx
  on tournament_tables (round_id);
create index tournament_tables_game_id_idx
  on tournament_tables (tournament_game_id);

-- ============================================
-- TOURNAMENT TABLE PLAYERS
-- ============================================
create table tournament_table_players (
  id uuid primary key default uuid_generate_v4(),
  tournament_id uuid not null references tournaments(id) on delete cascade,
  round_id uuid not null references tournament_rounds(id) on delete cascade,
  table_id uuid not null references tournament_tables(id) on delete cascade,
  player_id uuid not null references tournament_players(id) on delete cascade,
  raw_vp numeric(10, 2),
  manual_rank numeric(6, 2),
  is_winner boolean,
  team_label text,
  effective_vp numeric(10, 4),
  table_rank numeric(6, 2),
  bonus_awarded boolean not null default false,
  round_score numeric(10, 4),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (round_id, player_id),
  unique (table_id, player_id)
);

create index tournament_table_players_tournament_id_idx
  on tournament_table_players (tournament_id);
create index tournament_table_players_round_id_idx
  on tournament_table_players (round_id);
create index tournament_table_players_table_id_idx
  on tournament_table_players (table_id);
create index tournament_table_players_player_id_idx
  on tournament_table_players (player_id);

-- ============================================
-- ROW LEVEL SECURITY & TABLE GRANTS
-- ============================================
alter table tournaments enable row level security;
alter table tournament_games enable row level security;
alter table tournament_players enable row level security;
alter table tournament_rounds enable row level security;
alter table tournament_tables enable row level security;
alter table tournament_table_players enable row level security;

-- New-table grants (see AGENTS.md): the Worker accesses these tables as
-- `service_role`; `anon` gets no grants and zero RLS policies exist.
grant all on public.tournaments to authenticated, service_role;
grant all on public.tournament_games to authenticated, service_role;
grant all on public.tournament_players to authenticated, service_role;
grant all on public.tournament_rounds to authenticated, service_role;
grant all on public.tournament_tables to authenticated, service_role;
grant all on public.tournament_table_players to authenticated, service_role;

-- ============================================
-- ATOMIC RPC FUNCTIONS
-- ============================================
-- Every RPC locks the parent `tournaments` row `for update` before locking
-- child rows so concurrent tournament operations share a strict top-down lock
-- hierarchy and cannot deadlock with one another.

create or replace function save_tournament_schedule(
  p_tournament_id uuid,
  p_seed integer,
  p_metrics jsonb,
  p_rounds jsonb,
  p_tables jsonb,
  p_assignments jsonb,
  p_force boolean default false,
  p_actor text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_rounds jsonb := coalesce(p_rounds, '[]'::jsonb);
  v_tables jsonb := coalesce(p_tables, '[]'::jsonb);
  v_assignments jsonb := coalesce(p_assignments, '[]'::jsonb);
  v_rounds_created integer := 0;
  v_tables_created integer := 0;
  v_assignments_created integer := 0;
begin
  if jsonb_typeof(v_rounds) <> 'array' then
    raise exception 'INVALID_ROUNDS_PAYLOAD';
  end if;
  if jsonb_typeof(v_tables) <> 'array' then
    raise exception 'INVALID_TABLES_PAYLOAD';
  end if;
  if jsonb_typeof(v_assignments) <> 'array' then
    raise exception 'INVALID_ASSIGNMENTS_PAYLOAD';
  end if;

  perform 1
  from tournaments
  where id = p_tournament_id
  for update;

  if not found then
    raise exception 'TOURNAMENT_NOT_FOUND';
  end if;

  if not coalesce(p_force, false) and exists (
    select 1
    from tournament_tables
    where tournament_id = p_tournament_id
      and scored_at is not null
  ) then
    raise exception 'SCHEDULE_HAS_SCORES';
  end if;

  -- Cascades to tournament_tables and tournament_table_players.
  delete from tournament_rounds
  where tournament_id = p_tournament_id;

  if jsonb_array_length(v_rounds) > 0 then
    insert into tournament_rounds (tournament_id, round_number)
    select p_tournament_id, r.round_number
    from jsonb_to_recordset(v_rounds) as r (round_number integer);

    get diagnostics v_rounds_created = row_count;
  end if;

  if jsonb_array_length(v_tables) > 0 then
    if exists (
      select 1
      from jsonb_to_recordset(v_tables) as t (
        round_number integer,
        tournament_game_id uuid,
        table_number integer,
        copy_number integer
      )
      left join tournament_rounds r
        on r.tournament_id = p_tournament_id
       and r.round_number = t.round_number
      where r.id is null
    ) then
      raise exception 'INVALID_SCHEDULE_ROUND';
    end if;

    if exists (
      select 1
      from jsonb_to_recordset(v_tables) as t (
        round_number integer,
        tournament_game_id uuid,
        table_number integer,
        copy_number integer
      )
      left join tournament_games g
        on g.id = t.tournament_game_id
       and g.tournament_id = p_tournament_id
      where g.id is null
    ) then
      raise exception 'INVALID_SCHEDULE_GAME';
    end if;

    insert into tournament_tables (
      tournament_id,
      round_id,
      tournament_game_id,
      table_number,
      copy_number
    )
    select
      p_tournament_id,
      r.id,
      g.id,
      t.table_number,
      t.copy_number
    from jsonb_to_recordset(v_tables) as t (
      round_number integer,
      tournament_game_id uuid,
      table_number integer,
      copy_number integer
    )
    join tournament_rounds r
      on r.tournament_id = p_tournament_id
     and r.round_number = t.round_number
    join tournament_games g
      on g.id = t.tournament_game_id
     and g.tournament_id = p_tournament_id;

    get diagnostics v_tables_created = row_count;
  end if;

  if jsonb_array_length(v_assignments) > 0 then
    if exists (
      select 1
      from jsonb_to_recordset(v_assignments) as a (
        round_number integer,
        table_number integer,
        player_id uuid
      )
      left join tournament_rounds r
        on r.tournament_id = p_tournament_id
       and r.round_number = a.round_number
      left join tournament_tables tb
        on tb.round_id = r.id
       and tb.table_number = a.table_number
      where tb.id is null
    ) then
      raise exception 'INVALID_SCHEDULE_TABLE';
    end if;

    if exists (
      select 1
      from jsonb_to_recordset(v_assignments) as a (
        round_number integer,
        table_number integer,
        player_id uuid
      )
      left join tournament_players p
        on p.id = a.player_id
       and p.tournament_id = p_tournament_id
      where p.id is null
    ) then
      raise exception 'INVALID_SCHEDULE_PLAYER';
    end if;

    insert into tournament_table_players (
      tournament_id,
      round_id,
      table_id,
      player_id
    )
    select
      p_tournament_id,
      r.id,
      tb.id,
      p.id
    from jsonb_to_recordset(v_assignments) as a (
      round_number integer,
      table_number integer,
      player_id uuid
    )
    join tournament_rounds r
      on r.tournament_id = p_tournament_id
     and r.round_number = a.round_number
    join tournament_tables tb
      on tb.round_id = r.id
     and tb.table_number = a.table_number
    join tournament_players p
      on p.id = a.player_id
     and p.tournament_id = p_tournament_id;

    get diagnostics v_assignments_created = row_count;
  end if;

  update tournaments
  set
    status = 'scheduled',
    schedule_seed = p_seed,
    schedule_metrics = p_metrics,
    updated_by = p_actor,
    updated_at = now()
  where id = p_tournament_id;

  return jsonb_build_object(
    'rounds_created', v_rounds_created,
    'tables_created', v_tables_created,
    'assignments_created', v_assignments_created
  );
end;
$$;

create or replace function save_tournament_table_scores(
  p_table_id uuid,
  p_entries jsonb,
  p_notes text default null,
  p_actor text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_tournament_id uuid;
  v_round_id uuid;
  v_seated_count integer;
  v_entry_count integer;
  v_distinct_entry_count integer;
  v_matched_count integer;
  v_round_status text;
  v_tournament_status text;
begin
  if p_entries is null or jsonb_typeof(p_entries) <> 'array' then
    raise exception 'SCORE_PLAYERS_MISMATCH';
  end if;

  -- Resolve parent tournament first so we lock `tournaments` before
  -- `tournament_tables`, matching the top-down lock order of all other RPCs.
  select tournament_id
  into v_tournament_id
  from tournament_tables
  where id = p_table_id;

  if not found then
    raise exception 'TABLE_NOT_FOUND';
  end if;

  perform 1
  from tournaments
  where id = v_tournament_id
  for update;

  if not found then
    raise exception 'TOURNAMENT_NOT_FOUND';
  end if;

  select round_id
  into v_round_id
  from tournament_tables
  where id = p_table_id
  for update;

  if not found then
    raise exception 'TABLE_NOT_FOUND';
  end if;

  select count(*)
  into v_seated_count
  from tournament_table_players
  where table_id = p_table_id;

  select
    count(*),
    count(distinct e.player_id),
    count(distinct tp.player_id)
  into
    v_entry_count,
    v_distinct_entry_count,
    v_matched_count
  from jsonb_to_recordset(p_entries) as e (player_id uuid)
  left join tournament_table_players tp
    on tp.table_id = p_table_id
   and tp.player_id = e.player_id;

  if v_seated_count = 0
    or v_entry_count <> v_seated_count
    or v_distinct_entry_count <> v_seated_count
    or v_matched_count <> v_seated_count
  then
    raise exception 'SCORE_PLAYERS_MISMATCH';
  end if;

  update tournament_table_players tp
  set
    raw_vp = e.raw_vp,
    manual_rank = e.manual_rank,
    is_winner = e.is_winner,
    team_label = e.team_label,
    effective_vp = e.effective_vp,
    table_rank = e.table_rank,
    bonus_awarded = coalesce(e.bonus_awarded, false),
    round_score = e.round_score,
    updated_at = now()
  from jsonb_to_recordset(p_entries) as e (
    player_id uuid,
    raw_vp numeric,
    manual_rank numeric,
    is_winner boolean,
    team_label text,
    effective_vp numeric,
    table_rank numeric,
    bonus_awarded boolean,
    round_score numeric
  )
  where tp.table_id = p_table_id
    and tp.player_id = e.player_id;

  update tournament_tables
  set
    scored_at = now(),
    scored_by = p_actor,
    notes = p_notes,
    updated_at = now()
  where id = p_table_id;

  select
    case
      when count(*) > 0 and count(*) filter (where scored_at is null) = 0 then 'completed'
      else 'in_progress'
    end
  into v_round_status
  from tournament_tables
  where round_id = v_round_id;

  update tournament_rounds
  set status = v_round_status
  where id = v_round_id;

  update tournaments
  set
    status = case
      when status in ('draft', 'scheduled') then 'in_progress'
      else status
    end,
    updated_by = p_actor,
    updated_at = now()
  where id = v_tournament_id
  returning status into v_tournament_status;

  return jsonb_build_object(
    'table_id', p_table_id,
    'round_status', v_round_status,
    'tournament_status', v_tournament_status
  );
end;
$$;

create or replace function clear_tournament_table_scores(
  p_table_id uuid,
  p_actor text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_tournament_id uuid;
  v_round_id uuid;
  v_round_status text;
  v_scored_tables_remaining integer;
  v_tournament_status text;
begin
  select tournament_id
  into v_tournament_id
  from tournament_tables
  where id = p_table_id;

  if not found then
    raise exception 'TABLE_NOT_FOUND';
  end if;

  perform 1
  from tournaments
  where id = v_tournament_id
  for update;

  if not found then
    raise exception 'TOURNAMENT_NOT_FOUND';
  end if;

  select round_id
  into v_round_id
  from tournament_tables
  where id = p_table_id
  for update;

  if not found then
    raise exception 'TABLE_NOT_FOUND';
  end if;

  update tournament_table_players
  set
    raw_vp = null,
    manual_rank = null,
    is_winner = null,
    team_label = null,
    effective_vp = null,
    table_rank = null,
    bonus_awarded = false,
    round_score = null,
    updated_at = now()
  where table_id = p_table_id;

  update tournament_tables
  set
    scored_at = null,
    scored_by = null,
    notes = null,
    updated_at = now()
  where id = p_table_id;

  select
    case
      when count(*) filter (where scored_at is not null) = 0 then 'pending'
      when count(*) > 0 and count(*) filter (where scored_at is null) = 0 then 'completed'
      else 'in_progress'
    end
  into v_round_status
  from tournament_tables
  where round_id = v_round_id;

  update tournament_rounds
  set status = v_round_status
  where id = v_round_id;

  select count(*)
  into v_scored_tables_remaining
  from tournament_tables
  where tournament_id = v_tournament_id
    and scored_at is not null;

  update tournaments
  set
    status = case
      when v_scored_tables_remaining = 0 and status = 'in_progress' then 'scheduled'
      else status
    end,
    updated_by = p_actor,
    updated_at = now()
  where id = v_tournament_id
  returning status into v_tournament_status;

  return jsonb_build_object(
    'table_id', p_table_id,
    'round_status', v_round_status,
    'tournament_status', v_tournament_status
  );
end;
$$;

create or replace function recompute_tournament_scores(
  p_tournament_id uuid,
  p_config jsonb,
  p_entries jsonb,
  p_actor text default null
)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_entries jsonb := coalesce(p_entries, '[]'::jsonb);
  v_updated_count integer := 0;
begin
  if p_config is null or jsonb_typeof(p_config) <> 'object' then
    raise exception 'INVALID_CONFIG_PAYLOAD';
  end if;

  if jsonb_typeof(v_entries) <> 'array' then
    raise exception 'INVALID_ENTRIES_PAYLOAD';
  end if;

  perform 1
  from tournaments
  where id = p_tournament_id
  for update;

  if not found then
    raise exception 'TOURNAMENT_NOT_FOUND';
  end if;

  update tournaments
  set
    config = p_config,
    updated_by = p_actor,
    updated_at = now()
  where id = p_tournament_id;

  if jsonb_array_length(v_entries) > 0 then
    if exists (
      select 1
      from jsonb_to_recordset(v_entries) as e (table_player_id uuid)
      group by e.table_player_id
      having e.table_player_id is null or count(*) > 1
    ) then
      raise exception 'INVALID_ENTRIES_PAYLOAD';
    end if;

    update tournament_table_players tp
    set
      effective_vp = e.effective_vp,
      table_rank = e.table_rank,
      bonus_awarded = coalesce(e.bonus_awarded, false),
      round_score = e.round_score,
      updated_at = now()
    from jsonb_to_recordset(v_entries) as e (
      table_player_id uuid,
      effective_vp numeric,
      table_rank numeric,
      bonus_awarded boolean,
      round_score numeric
    )
    where tp.id = e.table_player_id
      and tp.tournament_id = p_tournament_id;

    get diagnostics v_updated_count = row_count;
  end if;

  return v_updated_count;
end;
$$;

create or replace function swap_tournament_table_players(
  p_round_id uuid,
  p_player_a uuid,
  p_player_b uuid,
  p_actor text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_tournament_id uuid;
  v_assignment record;
  v_table record;
  v_row_a_id uuid;
  v_row_b_id uuid;
  v_table_a uuid;
  v_table_b uuid;
  v_locked_tables integer := 0;
  v_any_scored boolean := false;
begin
  if p_round_id is null or p_player_a is null or p_player_b is null then
    raise exception 'PLAYER_NOT_IN_ROUND';
  end if;

  if p_player_a = p_player_b then
    raise exception 'SAME_PLAYER';
  end if;

  select tournament_id
  into v_tournament_id
  from tournament_rounds
  where id = p_round_id;

  if not found then
    raise exception 'PLAYER_NOT_IN_ROUND';
  end if;

  perform 1
  from tournaments
  where id = v_tournament_id
  for update;

  if not found then
    raise exception 'TOURNAMENT_NOT_FOUND';
  end if;

  -- Lock both player assignments in deterministic ID order.
  for v_assignment in
    select id, player_id, table_id
    from tournament_table_players
    where round_id = p_round_id
      and player_id in (p_player_a, p_player_b)
    order by id
    for update
  loop
    if v_assignment.player_id = p_player_a then
      v_row_a_id := v_assignment.id;
      v_table_a := v_assignment.table_id;
    elsif v_assignment.player_id = p_player_b then
      v_row_b_id := v_assignment.id;
      v_table_b := v_assignment.table_id;
    end if;
  end loop;

  if v_row_a_id is null or v_row_b_id is null then
    raise exception 'PLAYER_NOT_IN_ROUND';
  end if;

  if v_table_a = v_table_b then
    raise exception 'SAME_TABLE';
  end if;

  -- Lock both tables in deterministic ID order to prevent deadlocks.
  for v_table in
    select id, scored_at
    from tournament_tables
    where id in (v_table_a, v_table_b)
    order by id
    for update
  loop
    v_locked_tables := v_locked_tables + 1;
    if v_table.scored_at is not null then
      v_any_scored := true;
    end if;
  end loop;

  if v_locked_tables <> 2 then
    raise exception 'TABLE_NOT_FOUND';
  end if;

  if v_any_scored then
    raise exception 'TABLE_ALREADY_SCORED';
  end if;

  update tournament_table_players
  set
    table_id = case id
      when v_row_a_id then v_table_b
      when v_row_b_id then v_table_a
    end,
    updated_at = now()
  where id in (v_row_a_id, v_row_b_id);

  update tournaments
  set
    updated_by = p_actor,
    updated_at = now()
  where id = v_tournament_id;

  return jsonb_build_object(
    'round_id', p_round_id,
    'player_a', p_player_a,
    'table_a', v_table_b,
    'player_b', p_player_b,
    'table_b', v_table_a
  );
end;
$$;

-- ============================================
-- RPC FUNCTION PRIVILEGES
-- ============================================
-- Revoke from `public`, `anon`, and `authenticated` (Supabase default
-- privileges grant execute directly to `anon`/`authenticated`) so only the
-- Worker's `service_role` client can invoke these `security definer` RPCs.

revoke all on function save_tournament_schedule(uuid, integer, jsonb, jsonb, jsonb, jsonb, boolean, text) from public;
revoke all on function save_tournament_schedule(uuid, integer, jsonb, jsonb, jsonb, jsonb, boolean, text) from anon, authenticated;
grant execute on function save_tournament_schedule(uuid, integer, jsonb, jsonb, jsonb, jsonb, boolean, text) to service_role;

revoke all on function save_tournament_table_scores(uuid, jsonb, text, text) from public;
revoke all on function save_tournament_table_scores(uuid, jsonb, text, text) from anon, authenticated;
grant execute on function save_tournament_table_scores(uuid, jsonb, text, text) to service_role;

revoke all on function clear_tournament_table_scores(uuid, text) from public;
revoke all on function clear_tournament_table_scores(uuid, text) from anon, authenticated;
grant execute on function clear_tournament_table_scores(uuid, text) to service_role;

revoke all on function recompute_tournament_scores(uuid, jsonb, jsonb, text) from public;
revoke all on function recompute_tournament_scores(uuid, jsonb, jsonb, text) from anon, authenticated;
grant execute on function recompute_tournament_scores(uuid, jsonb, jsonb, text) to service_role;

revoke all on function swap_tournament_table_players(uuid, uuid, uuid, text) from public;
revoke all on function swap_tournament_table_players(uuid, uuid, uuid, text) from anon, authenticated;
grant execute on function swap_tournament_table_players(uuid, uuid, uuid, text) to service_role;
