-- 039_tournament_roster_changes.sql
--
-- One atomic roster change for a tournament: remove players, add players, and
-- seat newly added players in open seats of rounds that haven't started yet.
--
-- Used by the admin "Sync from event" and "Add walk-in" actions:
--   * Before any table is scored, sync refreshes the roster: registration
--     seats that no longer match are removed and new ones added.
--   * Once scoring has started, nobody is removed. For a Tabletop Tour, new
--     players are also seated into open seats of the rounds after the last
--     round with a score, without moving anyone who is already seated.
--
-- The Worker plans the change from a snapshot it read without a lock, so every
-- rule is checked again here under the tournament row lock (same top-down lock
-- order as the other tournament RPCs). Any mismatch raises and nothing is
-- written; the Worker re-reads and plans again.

create or replace function apply_tournament_roster_changes(
  p_tournament_id uuid,
  p_expect_started boolean,
  p_remove_player_ids uuid[] default '{}',
  p_new_players jsonb default '[]'::jsonb,
  p_seats jsonb default '[]'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_new_players jsonb := coalesce(p_new_players, '[]'::jsonb);
  v_seats jsonb := coalesce(p_seats, '[]'::jsonb);
  v_remove uuid[] := coalesce(p_remove_player_ids, '{}');
  v_started boolean;
  v_removed integer := 0;
  v_player_ids uuid[] := '{}';
  v_player jsonb;
  v_new_id uuid;
  v_seat jsonb;
  v_index integer;
  v_table_id uuid;
  v_round_id uuid;
  v_round_number integer;
  v_scored_at timestamptz;
  v_max_players integer;
  v_seated_count integer;
  v_seated integer := 0;
begin
  if jsonb_typeof(v_new_players) <> 'array' then
    raise exception 'INVALID_PLAYERS_PAYLOAD';
  end if;
  if jsonb_typeof(v_seats) <> 'array' then
    raise exception 'INVALID_SEATS_PAYLOAD';
  end if;

  perform 1
  from tournaments
  where id = p_tournament_id
  for update;

  if not found then
    raise exception 'TOURNAMENT_NOT_FOUND';
  end if;

  v_started := exists (
    select 1
    from tournament_tables
    where tournament_id = p_tournament_id
      and scored_at is not null
  );

  if p_expect_started is not null and v_started <> p_expect_started then
    raise exception 'TOURNAMENT_STATE_CHANGED';
  end if;

  -- Removals: only before the tournament starts, and never a player with scores.
  if array_length(v_remove, 1) > 0 then
    if v_started then
      raise exception 'ROSTER_REMOVE_AFTER_START';
    end if;

    if exists (
      select 1
      from tournament_table_players
      where tournament_id = p_tournament_id
        and player_id = any (v_remove)
        and round_score is not null
    ) then
      raise exception 'PLAYER_HAS_SCORES';
    end if;

    -- Cascades to their unscored table seats.
    delete from tournament_players
    where tournament_id = p_tournament_id
      and id = any (v_remove);

    get diagnostics v_removed = row_count;
  end if;

  -- New players, in payload order. Seats refer to them by array index.
  for v_player in
    select value from jsonb_array_elements(v_new_players)
  loop
    insert into tournament_players (
      tournament_id,
      user_id,
      registration_id,
      seat_index,
      display_name,
      phone,
      source,
      is_active
    )
    values (
      p_tournament_id,
      nullif(v_player ->> 'user_id', '')::uuid,
      nullif(v_player ->> 'registration_id', '')::uuid,
      coalesce((v_player ->> 'seat_index')::integer, 1),
      v_player ->> 'display_name',
      nullif(v_player ->> 'phone', ''),
      coalesce(v_player ->> 'source', 'walk_in'),
      true
    )
    returning id into v_new_id;

    v_player_ids := v_player_ids || v_new_id;
  end loop;

  -- Late seats for the new players.
  for v_seat in
    select value from jsonb_array_elements(v_seats)
  loop
    v_index := (v_seat ->> 'player_index')::integer;
    v_table_id := (v_seat ->> 'table_id')::uuid;

    if v_index is null or v_index < 0 or v_index >= coalesce(array_length(v_player_ids, 1), 0) then
      raise exception 'INVALID_SEAT_PLAYER';
    end if;

    select tt.round_id, tr.round_number, tt.scored_at, tg.max_players
    into v_round_id, v_round_number, v_scored_at, v_max_players
    from tournament_tables tt
    join tournament_rounds tr on tr.id = tt.round_id
    join tournament_games tg on tg.id = tt.tournament_game_id
    where tt.id = v_table_id
      and tt.tournament_id = p_tournament_id
    for update of tt;

    if not found then
      raise exception 'INVALID_SEAT_TABLE';
    end if;

    -- The round must come after every round that has a score.
    if v_scored_at is not null or exists (
      select 1
      from tournament_tables tt2
      join tournament_rounds tr2 on tr2.id = tt2.round_id
      where tt2.tournament_id = p_tournament_id
        and tt2.scored_at is not null
        and tr2.round_number >= v_round_number
    ) then
      raise exception 'LATE_SEAT_ROUND_STARTED';
    end if;

    select count(*)
    into v_seated_count
    from tournament_table_players
    where table_id = v_table_id;

    if v_seated_count >= v_max_players then
      raise exception 'LATE_SEAT_TABLE_FULL';
    end if;

    insert into tournament_table_players (tournament_id, round_id, table_id, player_id)
    values (p_tournament_id, v_round_id, v_table_id, v_player_ids[v_index + 1]);

    v_seated := v_seated + 1;
  end loop;

  update tournaments
  set updated_at = now()
  where id = p_tournament_id;

  return jsonb_build_object(
    'started', v_started,
    'removed', v_removed,
    'player_ids', to_jsonb(v_player_ids),
    'seated', v_seated
  );
end;
$$;

-- Same lockdown as the other tournament RPCs: only the Worker's service_role.
revoke all on function apply_tournament_roster_changes(uuid, boolean, uuid[], jsonb, jsonb) from public;
revoke all on function apply_tournament_roster_changes(uuid, boolean, uuid[], jsonb, jsonb) from anon, authenticated;
grant execute on function apply_tournament_roster_changes(uuid, boolean, uuid[], jsonb, jsonb) to service_role;
