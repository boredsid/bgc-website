-- 054_quiz_results_and_media.sql
--
-- Quizzes, phase 3: two more kinds of round, a cover picture, a results page,
-- the public leaderboard, and views for Ask AI.
--
--   wall     Sixteen tiles in four groups: data { groups: [{ link, accept, words }], shuffle }.
--   pounce   A typed question answered in secret first, then out loud in turn.
--
-- Questions of any kind may also carry data { sound_url }, and buzzer pictures
-- data { uncover: true }.

alter table public.quiz_rounds drop constraint if exists quiz_rounds_type_check;
alter table public.quiz_rounds add constraint quiz_rounds_type_check
  check (type in ('multiple_choice', 'open', 'clue_board', 'link', 'sequence', 'missing_vowels', 'nearest', 'wall', 'pounce'));

alter table public.quizzes add column if not exists cover_url text
  check (cover_url is null or char_length(cover_url) <= 500);

-- Off until an admin turns it on.
alter table public.quiz_sessions add column if not exists is_public boolean not null default false;
-- [{ round, number, right, of, mode }], counting rounds from 0 and questions from 1.
alter table public.quiz_sessions add column if not exists stats jsonb not null default '[]'::jsonb
  check (jsonb_typeof(stats) = 'array');

-- piece is null for somebody who played on their own.
alter table public.quiz_results add column if not exists piece smallint;
alter table public.quiz_results add column if not exists colour smallint not null default 0;
alter table public.quiz_results add column if not exists members integer not null default 1 check (members >= 0);
-- The name a team chose for itself. Null for people on their own and for teams
-- still called after one of them, because `name` is then somebody's real name.
-- The public page and Ask AI read only this one.
alter table public.quiz_results add column if not exists public_name text
  check (public_name is null or char_length(public_name) between 1 and 60);

create index if not exists quiz_sessions_public_idx on public.quiz_sessions (started_at desc) where is_public and status = 'finished';

-- quiz_session_finish, now with what happened on each question. p_stats has a
-- default so the Worker that's live while this is applied keeps working.
drop function if exists public.quiz_session_finish(uuid, jsonb, integer, jsonb);
create or replace function public.quiz_session_finish(
  p_session_id uuid, p_rounds jsonb, p_player_count integer, p_results jsonb, p_stats jsonb default '[]'::jsonb
) returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.quiz_sessions
     set status = 'finished', ended_at = coalesce(ended_at, now()), rounds = p_rounds, player_count = p_player_count, stats = p_stats
   where id = p_session_id;
  if not found then return; end if; -- The quiz was deleted while it was being played.

  delete from public.quiz_results where session_id = p_session_id;
  insert into public.quiz_results (session_id, position, place, name, total, round_points, piece, colour, members, public_name)
  select p_session_id, e.ordinality, (e.value->>'place')::integer, e.value->>'name', (e.value->>'total')::integer,
         coalesce((select array_agg(p.value::integer order by p.ordinality)
                     from jsonb_array_elements_text(e.value->'round_points') with ordinality p), '{}'),
         (e.value->>'piece')::smallint, coalesce((e.value->>'colour')::smallint, 0), coalesce((e.value->>'members')::integer, 1),
         e.value->>'public_name'
    from jsonb_array_elements(p_results) with ordinality e;
end;
$$;

-- quiz_copy again, now with the cover.
create or replace function public.quiz_copy(p_quiz_id uuid, p_name text, p_actor text)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_new uuid;
  v_round record;
  v_new_round uuid;
begin
  insert into public.quizzes (name, theme, look, question_on_phones, tie_break, cover_url, created_by, updated_by)
  select p_name, theme, look, question_on_phones, tie_break, cover_url, p_actor, p_actor
    from public.quizzes where id = p_quiz_id
  returning id into v_new;
  if v_new is null then raise exception 'quiz_not_found'; end if;

  for v_round in select * from public.quiz_rounds where quiz_id = p_quiz_id order by position loop
    insert into public.quiz_rounds (quiz_id, position, type, answer_mode, title, config)
    values (v_new, v_round.position, v_round.type, v_round.answer_mode, v_round.title, v_round.config)
    returning id into v_new_round;
    insert into public.quiz_questions (round_id, position, prompt, answer, accept, image_url, note, data)
    select v_new_round, position, prompt, answer, accept, image_url, note, data
      from public.quiz_questions where round_id = v_round.id;
  end loop;
  return v_new;
end;
$$;

-- quiz_public_results: what /leaderboard may show. Only quizzes an admin made
-- public, and never `name`: people on their own and unnamed teams come out as null.
create or replace function public.quiz_public_results(p_limit integer default 12)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(jsonb_agg(to_jsonb(t) order by t.played_at desc), '[]'::jsonb) from (
    select s.id, coalesce(case when e.is_published then e.name end, q.name) as name, q.theme, s.started_at as played_at,
           s.rounds, s.player_count as people,
           (select jsonb_agg(jsonb_build_object('place', x.place, 'name', x.public_name, 'members', x.members, 'piece', x.piece,
                                                'colour', x.colour, 'total', x.total, 'round_points', to_jsonb(x.round_points)) order by x.position)
              from public.quiz_results x where x.session_id = s.id) as standings
      from public.quiz_sessions s
      join public.quizzes q on q.id = s.quiz_id
      left join public.events e on e.id = q.event_id
     where s.is_public and s.status = 'finished'
     order by s.started_at desc
     limit least(greatest(p_limit, 1), 50)
  ) t;
$$;

do $$
declare
  f text;
begin
  foreach f in array array['quiz_copy(uuid, text, text)', 'quiz_session_finish(uuid, jsonb, integer, jsonb, jsonb)', 'quiz_public_results(integer)'] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- Ask AI. No question or answer text, and no names of people: `team_name` is
-- only ever a name a team chose for itself.
-- ---------------------------------------------------------------------------
create or replace view analytics.quizzes as
select
  q.id, q.event_id, q.name, q.theme,
  (select count(*) from public.quiz_rounds r where r.quiz_id = q.id)::integer as rounds,
  (select count(*) from public.quiz_questions x join public.quiz_rounds r on r.id = x.round_id where r.quiz_id = q.id)::integer as questions,
  q.created_at
from public.quizzes q;

create or replace view analytics.quiz_rounds as
select
  r.id, r.quiz_id, r.position as round_number, r.type, r.answer_mode,
  (select count(*) from public.quiz_questions x where x.round_id = r.id)::integer as questions
from public.quiz_rounds r;

create or replace view analytics.quiz_sessions as
select
  s.id, s.quiz_id, q.event_id, q.name as quiz_name, s.status, s.is_public, s.player_count,
  (select count(*) from public.quiz_results x where x.session_id = s.id)::integer as sides,
  (select count(*) from public.quiz_results x where x.session_id = s.id and x.piece is not null)::integer as teams,
  jsonb_array_length(s.rounds) as rounds_played,
  s.started_at, s.ended_at,
  (s.started_at at time zone 'Asia/Kolkata')::date as played_date_ist,
  round(extract(epoch from (s.ended_at - s.started_at)) / 60)::integer as minutes
from public.quiz_sessions s
join public.quizzes q on q.id = s.quiz_id;

create or replace view analytics.quiz_results as
select
  x.session_id, s.quiz_id, x.place, x.total as points, (x.piece is not null) as is_team, x.members, x.public_name as team_name
from public.quiz_results x
join public.quiz_sessions s on s.id = x.session_id;

grant select on analytics.quizzes, analytics.quiz_rounds, analytics.quiz_sessions, analytics.quiz_results to analytics_ro;
