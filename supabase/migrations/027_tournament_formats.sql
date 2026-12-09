-- 027_tournament_formats.sql
-- Multi-format expansion for BGC Tournament Manager:
--   - tabletop_tour (existing)
--   - single_game_open (upfront heats + optional Final Table)
--   - round_robin (1v1 circle method, single/double, wave splitting)
--   - king_of_the_hill (round-by-round promotion/relegation)
--   - open_play (ad-hoc convention ladder)
--   - knockout (1v1/pod single elimination & 1v1 double elimination)
--
-- Strictly additive & backward-compatible with 026_tournaments.sql.
-- Every RPC locks `tournaments` top-down (`for update`) to stay deadlock-free
-- and grants execute exclusively to `service_role`.

-- ============================================
-- 1. EXPAND TOURNAMENT FORMATS & INDEXES
-- ============================================

do $$
declare
  v_conname text;
begin
  for v_conname in
    select c.conname
    from pg_constraint c
    where c.conrelid = 'public.tournaments'::regclass
      and c.contype = 'c'
      and pg_get_constraintdef(c.oid) ~ '\mformat\M'
  loop
    execute format('alter table public.tournaments drop constraint %I', v_conname);
  end loop;

  alter table public.tournaments
    add constraint tournaments_format_check
    check (format in (
      'tabletop_tour',
      'single_game_open',
      'round_robin',
      'king_of_the_hill',
      'open_play',
      'knockout'
    ));
end $$;

-- Refresh public leaderboard partial index to also cover `scheduled` status.
drop index if exists public.tournaments_public_idx;
create index tournaments_public_idx
  on public.tournaments (created_at desc)
  where is_public = true and status in ('scheduled', 'in_progress', 'completed');

-- ============================================
-- 2. OPTIONAL SEEDING & ROUND/TABLE METADATA
-- ============================================

alter table public.tournament_players
  add column if not exists seed integer;

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conname = 'tournament_players_seed_check'
      and conrelid = 'public.tournament_players'::regclass
  ) then
    alter table public.tournament_players
      add constraint tournament_players_seed_check
      check (seed is null or seed >= 1);
  end if;
end $$;

alter table public.tournament_rounds
  add column if not exists meta jsonb;

alter table public.tournament_tables
  add column if not exists meta jsonb;

-- ============================================
-- 3. UPDATED SCHEDULE RPC (PERSISTS ROUND/TABLE META)
-- ============================================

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
    insert into tournament_rounds (tournament_id, round_number, meta)
    select p_tournament_id, r.round_number, r.meta
    from jsonb_to_recordset(v_rounds) as r (round_number integer, meta jsonb);

    get diagnostics v_rounds_created = row_count;
  end if;

  if jsonb_array_length(v_tables) > 0 then
    if exists (
      select 1
      from jsonb_to_recordset(v_tables) as t (
        round_number integer,
        tournament_game_id uuid,
        table_number integer,
        copy_number integer,
        meta jsonb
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
        copy_number integer,
        meta jsonb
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
      copy_number,
      meta
    )
    select
      p_tournament_id,
      r.id,
      g.id,
      t.table_number,
      t.copy_number,
      t.meta
    from jsonb_to_recordset(v_tables) as t (
      round_number integer,
      tournament_game_id uuid,
      table_number integer,
      copy_number integer,
      meta jsonb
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

-- ============================================
-- 4. ROUND-BY-ROUND PROGRESSION RPCS
-- ============================================

create or replace function append_tournament_round(
  p_tournament_id uuid,
  p_round_number integer,
  p_round_meta jsonb,
  p_tables jsonb,
  p_assignments jsonb,
  p_actor text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_tables jsonb := coalesce(p_tables, '[]'::jsonb);
  v_assignments jsonb := coalesce(p_assignments, '[]'::jsonb);
  v_max_round integer := 0;
  v_prev_round_id uuid;
  v_round_id uuid;
  v_tables_created integer := 0;
  v_assignments_created integer := 0;
begin
  if p_round_number is null or p_round_number < 1 then
    raise exception 'ROUND_SEQUENCE_MISMATCH';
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

  select coalesce(max(round_number), 0)
  into v_max_round
  from tournament_rounds
  where tournament_id = p_tournament_id;

  if p_round_number <> v_max_round + 1 then
    raise exception 'ROUND_SEQUENCE_MISMATCH';
  end if;

  if v_max_round > 0 then
    select id
    into v_prev_round_id
    from tournament_rounds
    where tournament_id = p_tournament_id
      and round_number = v_max_round;

    if exists (
      select 1
      from tournament_tables
      where round_id = v_prev_round_id
        and scored_at is null
    ) then
      raise exception 'PREVIOUS_ROUND_INCOMPLETE';
    end if;
  end if;

  insert into tournament_rounds (
    tournament_id,
    round_number,
    status,
    meta
  )
  values (
    p_tournament_id,
    p_round_number,
    case when jsonb_array_length(v_tables) = 0 then 'completed' else 'pending' end,
    p_round_meta
  )
  returning id into v_round_id;

  if jsonb_array_length(v_tables) > 0 then
    if exists (
      select 1
      from jsonb_to_recordset(v_tables) as t (
        tournament_game_id uuid,
        table_number integer,
        copy_number integer,
        meta jsonb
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
      copy_number,
      meta
    )
    select
      p_tournament_id,
      v_round_id,
      g.id,
      t.table_number,
      t.copy_number,
      t.meta
    from jsonb_to_recordset(v_tables) as t (
      tournament_game_id uuid,
      table_number integer,
      copy_number integer,
      meta jsonb
    )
    join tournament_games g
      on g.id = t.tournament_game_id
     and g.tournament_id = p_tournament_id;

    get diagnostics v_tables_created = row_count;
  end if;

  if jsonb_array_length(v_assignments) > 0 then
    if exists (
      select 1
      from jsonb_to_recordset(v_assignments) as a (
        table_number integer,
        player_id uuid
      )
      left join tournament_tables tb
        on tb.round_id = v_round_id
       and tb.table_number = a.table_number
      where tb.id is null
    ) then
      raise exception 'INVALID_SCHEDULE_TABLE';
    end if;

    if exists (
      select 1
      from jsonb_to_recordset(v_assignments) as a (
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
      v_round_id,
      tb.id,
      p.id
    from jsonb_to_recordset(v_assignments) as a (
      table_number integer,
      player_id uuid
    )
    join tournament_tables tb
      on tb.round_id = v_round_id
     and tb.table_number = a.table_number
    join tournament_players p
      on p.id = a.player_id
     and p.tournament_id = p_tournament_id;

    get diagnostics v_assignments_created = row_count;
  end if;

  update tournaments
  set
    status = case
      when status = 'draft' then 'scheduled'
      else status
    end,
    updated_by = p_actor,
    updated_at = now()
  where id = p_tournament_id;

  return jsonb_build_object(
    'round_id', v_round_id,
    'round_number', p_round_number,
    'tables_created', v_tables_created,
    'assignments_created', v_assignments_created
  );
end;
$$;

create or replace function delete_last_tournament_round(
  p_tournament_id uuid,
  p_round_id uuid,
  p_force boolean default false,
  p_actor text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_target_round_number integer;
  v_max_round_number integer;
  v_rounds_remaining integer := 0;
  v_scored_remaining integer := 0;
  v_tournament_status text;
begin
  perform 1
  from tournaments
  where id = p_tournament_id
  for update;

  if not found then
    raise exception 'TOURNAMENT_NOT_FOUND';
  end if;

  select round_number
  into v_target_round_number
  from tournament_rounds
  where id = p_round_id
    and tournament_id = p_tournament_id;

  if not found then
    raise exception 'ROUND_NOT_FOUND';
  end if;

  select max(round_number)
  into v_max_round_number
  from tournament_rounds
  where tournament_id = p_tournament_id;

  if v_target_round_number <> v_max_round_number then
    raise exception 'NOT_LATEST_ROUND';
  end if;

  if not coalesce(p_force, false) and exists (
    select 1
    from tournament_tables
    where round_id = p_round_id
      and scored_at is not null
  ) then
    raise exception 'ROUND_HAS_SCORES';
  end if;

  delete from tournament_rounds
  where id = p_round_id;

  select count(*)
  into v_rounds_remaining
  from tournament_rounds
  where tournament_id = p_tournament_id;

  select count(*)
  into v_scored_remaining
  from tournament_tables
  where tournament_id = p_tournament_id
    and scored_at is not null;

  update tournaments
  set
    status = case
      when v_rounds_remaining = 0 and status in ('scheduled', 'in_progress') then 'draft'
      when v_scored_remaining = 0 and status = 'in_progress' then 'scheduled'
      else status
    end,
    updated_by = p_actor,
    updated_at = now()
  where id = p_tournament_id
  returning status into v_tournament_status;

  return jsonb_build_object(
    'deleted_round_id', p_round_id,
    'tournament_status', v_tournament_status
  );
end;
$$;

-- ============================================
-- 5. OPEN PLAY AD-HOC TABLE RPCS
-- ============================================

create or replace function log_open_play_table(
  p_tournament_id uuid,
  p_tournament_game_id uuid,
  p_entries jsonb,
  p_notes text default null,
  p_round_meta jsonb default null,
  p_table_meta jsonb default null,
  p_actor text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_format text;
  v_entry_count integer := 0;
  v_distinct_count integer := 0;
  v_matched_count integer := 0;
  v_next_round integer := 1;
  v_round_id uuid;
  v_table_id uuid;
  v_tournament_status text;
begin
  if p_entries is null or jsonb_typeof(p_entries) <> 'array' then
    raise exception 'SCORE_PLAYERS_MISMATCH';
  end if;

  select format
  into v_format
  from tournaments
  where id = p_tournament_id
  for update;

  if not found then
    raise exception 'TOURNAMENT_NOT_FOUND';
  end if;

  if v_format <> 'open_play' then
    raise exception 'INVALID_FORMAT_FOR_OPEN_PLAY';
  end if;

  perform 1
  from tournament_games
  where id = p_tournament_game_id
    and tournament_id = p_tournament_id;

  if not found then
    raise exception 'INVALID_SCHEDULE_GAME';
  end if;

  select
    count(*),
    count(distinct e.player_id),
    count(distinct p.id)
  into
    v_entry_count,
    v_distinct_count,
    v_matched_count
  from jsonb_to_recordset(p_entries) as e (player_id uuid)
  left join tournament_players p
    on p.id = e.player_id
   and p.tournament_id = p_tournament_id;

  if v_entry_count < 2 or v_distinct_count <> v_entry_count then
    raise exception 'SCORE_PLAYERS_MISMATCH';
  end if;

  if v_matched_count <> v_entry_count then
    raise exception 'INVALID_SCHEDULE_PLAYER';
  end if;

  select coalesce(max(round_number), 0) + 1
  into v_next_round
  from tournament_rounds
  where tournament_id = p_tournament_id;

  insert into tournament_rounds (
    tournament_id,
    round_number,
    status,
    meta
  )
  values (
    p_tournament_id,
    v_next_round,
    'completed',
    jsonb_build_object('label', format('Game #%s', v_next_round)) || coalesce(p_round_meta, '{}'::jsonb)
  )
  returning id into v_round_id;

  insert into tournament_tables (
    tournament_id,
    round_id,
    tournament_game_id,
    table_number,
    copy_number,
    scored_at,
    scored_by,
    notes,
    meta
  )
  values (
    p_tournament_id,
    v_round_id,
    p_tournament_game_id,
    1,
    1,
    now(),
    p_actor,
    p_notes,
    p_table_meta
  )
  returning id into v_table_id;

  insert into tournament_table_players (
    tournament_id,
    round_id,
    table_id,
    player_id,
    raw_vp,
    manual_rank,
    is_winner,
    team_label,
    effective_vp,
    table_rank,
    bonus_awarded,
    round_score
  )
  select
    p_tournament_id,
    v_round_id,
    v_table_id,
    e.player_id,
    e.raw_vp,
    e.manual_rank,
    e.is_winner,
    e.team_label,
    e.effective_vp,
    e.table_rank,
    coalesce(e.bonus_awarded, false),
    e.round_score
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
  );

  update tournaments
  set
    status = case
      when status in ('draft', 'scheduled') then 'in_progress'
      else status
    end,
    updated_by = p_actor,
    updated_at = now()
  where id = p_tournament_id
  returning status into v_tournament_status;

  return jsonb_build_object(
    'round_id', v_round_id,
    'round_number', v_next_round,
    'table_id', v_table_id,
    'tournament_status', v_tournament_status
  );
end;
$$;

create or replace function delete_open_play_table(
  p_tournament_id uuid,
  p_table_id uuid,
  p_actor text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_format text;
  v_is_public boolean;
  v_round_id uuid;
  v_scored_remaining integer := 0;
  v_tournament_status text;
begin
  select format, is_public
  into v_format, v_is_public
  from tournaments
  where id = p_tournament_id
  for update;

  if not found then
    raise exception 'TOURNAMENT_NOT_FOUND';
  end if;

  if v_format <> 'open_play' then
    raise exception 'INVALID_FORMAT_FOR_OPEN_PLAY';
  end if;

  select round_id
  into v_round_id
  from tournament_tables
  where id = p_table_id
    and tournament_id = p_tournament_id;

  if not found then
    raise exception 'TABLE_NOT_FOUND';
  end if;

  -- Cascades to tournament_tables and tournament_table_players.
  delete from tournament_rounds
  where id = v_round_id;

  select count(*)
  into v_scored_remaining
  from tournament_tables
  where tournament_id = p_tournament_id
    and scored_at is not null;

  update tournaments
  set
    status = case
      when v_scored_remaining = 0 and status = 'in_progress' then
        case when v_is_public then 'scheduled' else 'draft' end
      else status
    end,
    updated_by = p_actor,
    updated_at = now()
  where id = p_tournament_id
  returning status into v_tournament_status;

  return jsonb_build_object(
    'deleted_table_id', p_table_id,
    'deleted_round_id', v_round_id,
    'tournament_status', v_tournament_status
  );
end;
$$;

-- ============================================
-- 6. BULK MANUAL SEEDING RPC
-- ============================================

create or replace function set_tournament_player_seeds(
  p_tournament_id uuid,
  p_player_ids uuid[],
  p_actor text default null
)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_ids uuid[] := coalesce(p_player_ids, '{}'::uuid[]);
  v_distinct_count integer := 0;
  v_matched_count integer := 0;
  v_updated integer := 0;
begin
  perform 1
  from tournaments
  where id = p_tournament_id
  for update;

  if not found then
    raise exception 'TOURNAMENT_NOT_FOUND';
  end if;

  if coalesce(array_length(v_ids, 1), 0) > 0 then
    select
      count(distinct u.player_id),
      count(distinct p.id)
    into
      v_distinct_count,
      v_matched_count
    from unnest(v_ids) as u (player_id)
    left join tournament_players p
      on p.id = u.player_id
     and p.tournament_id = p_tournament_id;

    if v_distinct_count <> array_length(v_ids, 1) or v_matched_count <> array_length(v_ids, 1) then
      raise exception 'INVALID_SEED_PLAYERS';
    end if;
  end if;

  update tournament_players
  set seed = null, updated_at = now()
  where tournament_id = p_tournament_id
    and seed is not null;

  if coalesce(array_length(v_ids, 1), 0) > 0 then
    update tournament_players tp
    set seed = ord.seed_num::integer, updated_at = now()
    from unnest(v_ids) with ordinality as ord (player_id, seed_num)
    where tp.id = ord.player_id
      and tp.tournament_id = p_tournament_id;

    get diagnostics v_updated = row_count;
  end if;

  update tournaments
  set
    updated_by = p_actor,
    updated_at = now()
  where id = p_tournament_id;

  return v_updated;
end;
$$;

-- ============================================
-- 7. RPC FUNCTION PRIVILEGES
-- ============================================

revoke all on function save_tournament_schedule(uuid, integer, jsonb, jsonb, jsonb, jsonb, boolean, text) from public;
revoke all on function save_tournament_schedule(uuid, integer, jsonb, jsonb, jsonb, jsonb, boolean, text) from anon, authenticated;
grant execute on function save_tournament_schedule(uuid, integer, jsonb, jsonb, jsonb, jsonb, boolean, text) to service_role;

revoke all on function append_tournament_round(uuid, integer, jsonb, jsonb, jsonb, text) from public;
revoke all on function append_tournament_round(uuid, integer, jsonb, jsonb, jsonb, text) from anon, authenticated;
grant execute on function append_tournament_round(uuid, integer, jsonb, jsonb, jsonb, text) to service_role;

revoke all on function delete_last_tournament_round(uuid, uuid, boolean, text) from public;
revoke all on function delete_last_tournament_round(uuid, uuid, boolean, text) from anon, authenticated;
grant execute on function delete_last_tournament_round(uuid, uuid, boolean, text) to service_role;

revoke all on function log_open_play_table(uuid, uuid, jsonb, text, jsonb, jsonb, text) from public;
revoke all on function log_open_play_table(uuid, uuid, jsonb, text, jsonb, jsonb, text) from anon, authenticated;
grant execute on function log_open_play_table(uuid, uuid, jsonb, text, jsonb, jsonb, text) to service_role;

revoke all on function delete_open_play_table(uuid, uuid, text) from public;
revoke all on function delete_open_play_table(uuid, uuid, text) from anon, authenticated;
grant execute on function delete_open_play_table(uuid, uuid, text) to service_role;

revoke all on function set_tournament_player_seeds(uuid, uuid[], text) from public;
revoke all on function set_tournament_player_seeds(uuid, uuid[], text) from anon, authenticated;
grant execute on function set_tournament_player_seeds(uuid, uuid[], text) to service_role;
