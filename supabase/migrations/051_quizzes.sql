-- 051_quizzes.sql
--
-- Quizzes for events: a themed run sheet of rounds, each with its questions.
-- Plan: docs/superpowers/plans/2026-12-30-quiz-organiser.md
--
-- What a question looks like (`type`) and how people answer it (`answer_mode`)
-- are separate on purpose: the same questions can be typed by everyone, buzzed
-- for, or said out loud.
--
-- Live play never touches these tables. A quiz is copied into its room (the
-- QuizRoom Durable Object in the Worker) when it starts, and only the final
-- scores come back, through quiz_session_finish.
--
-- 048 and 049 are kept for other work that this doesn't depend on.

create table if not exists public.quizzes (
  id uuid primary key default gen_random_uuid(),
  -- A quiz can be written before it has an event, and outlives a deleted one.
  event_id uuid references public.events(id) on delete set null,
  name text not null check (char_length(btrim(name)) between 1 and 120),
  theme text check (theme is null or char_length(theme) <= 120),
  look text not null default 'felt' check (look in ('felt', 'lights_down', 'sunset', 'daylight')),
  play_as text not null default 'solo' check (play_as in ('solo', 'teams')),
  -- Buzzer and out-loud questions also show on phones. Always on for online
  -- events, because a video call runs behind.
  question_on_phones boolean not null default true,
  created_by text,
  updated_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists quizzes_event_id_idx on public.quizzes (event_id) where event_id is not null;

create table if not exists public.quiz_rounds (
  id uuid primary key default gen_random_uuid(),
  quiz_id uuid not null references public.quizzes(id) on delete cascade,
  position integer not null check (position >= 1),
  -- 'open' is a free-text question. The rest of the plan's round types are added
  -- to this list when they are built.
  type text not null check (type in ('multiple_choice', 'open')),
  answer_mode text not null default 'phones' check (answer_mode in ('phones', 'buzz', 'aloud')),
  title text check (title is null or char_length(title) <= 80),
  -- { points_right, points_wrong, seconds, speed_bonus }, checked by the Worker.
  config jsonb not null default '{}'::jsonb check (jsonb_typeof(config) = 'object'),
  -- Goes up on every save, so one admin can't silently undo another's work.
  version integer not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- Deferred so a reorder can pass through duplicate positions.
  constraint quiz_rounds_position_key unique (quiz_id, position) deferrable initially deferred
);

create table if not exists public.quiz_questions (
  id uuid primary key default gen_random_uuid(),
  round_id uuid not null references public.quiz_rounds(id) on delete cascade,
  position integer not null check (position >= 1),
  prompt text not null default '' check (char_length(prompt) <= 500),
  answer text not null default '' check (char_length(answer) <= 200),
  accept text[] not null default '{}' check (cardinality(accept) <= 20),
  image_url text check (image_url is null or char_length(image_url) <= 500),
  -- Said by the host after the answer. Shown on the big screen at the reveal.
  note text check (note is null or char_length(note) <= 500),
  -- Type-specific parts. Multiple choice: { options: [..], correct: 0 }.
  data jsonb not null default '{}'::jsonb check (jsonb_typeof(data) = 'object'),
  created_at timestamptz not null default now(),
  constraint quiz_questions_position_key unique (round_id, position) deferrable initially deferred
);

-- One row per real run. Practice runs never reach the database.
create table if not exists public.quiz_sessions (
  id uuid primary key default gen_random_uuid(),
  quiz_id uuid not null references public.quizzes(id) on delete cascade,
  code text not null check (code ~ '^[A-Z]{4}$'),
  status text not null default 'open' check (status in ('open', 'finished', 'abandoned')),
  -- Round names as they were on the night, in order: ["Multiple choice", ...]
  rounds jsonb not null default '[]'::jsonb,
  player_count integer not null default 0 check (player_count >= 0),
  started_by text,
  started_at timestamptz not null default now(),
  ended_at timestamptz
);
create index if not exists quiz_sessions_quiz_id_idx on public.quiz_sessions (quiz_id, started_at desc);
create unique index if not exists quiz_sessions_one_open_idx on public.quiz_sessions (quiz_id) where status = 'open';

create table if not exists public.quiz_results (
  session_id uuid not null references public.quiz_sessions(id) on delete cascade,
  position integer not null check (position >= 1),
  -- Ties share a place: 1, 1, 3.
  place integer not null check (place >= 1),
  name text not null check (char_length(name) between 1 and 60),
  total integer not null,
  -- Points per round, in the order of quiz_sessions.rounds.
  round_points integer[] not null default '{}',
  primary key (session_id, position)
);

-- ---------------------------------------------------------------------------
-- Worker only: RLS on, no policies. The answers live here, so anon gets nothing.
-- ---------------------------------------------------------------------------
do $$
declare
  t text;
begin
  foreach t in array array['quizzes', 'quiz_rounds', 'quiz_questions', 'quiz_sessions', 'quiz_results'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon', t);
    execute format('grant all on public.%I to authenticated, service_role', t);
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- quiz_load: quizzes with their event, rounds, questions and latest runs, newest
-- first. One quiz with p_quiz_id, one event's with p_event_id, or all of them.
-- ---------------------------------------------------------------------------
create or replace function public.quiz_load(p_quiz_id uuid default null, p_event_id uuid default null)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(jsonb_agg(row order by updated_at desc), '[]'::jsonb) from (
    select q.updated_at, to_jsonb(q) || jsonb_build_object(
      'event', (select jsonb_build_object('id', e.id, 'name', e.name, 'date', e.date, 'ends_at', e.ends_at,
                                          'is_online', e.is_online, 'venue_name', e.venue_name)
                  from public.events e where e.id = q.event_id),
      'rounds', (select coalesce(jsonb_agg(to_jsonb(r) || jsonb_build_object(
                   'questions', (select coalesce(jsonb_agg(jsonb_build_object(
                       'id', x.id, 'prompt', x.prompt, 'answer', x.answer, 'accept', to_jsonb(x.accept),
                       'image_url', x.image_url, 'note', x.note, 'data', x.data) order by x.position), '[]'::jsonb)
                     from public.quiz_questions x where x.round_id = r.id)) order by r.position), '[]'::jsonb)
                   from public.quiz_rounds r where r.quiz_id = q.id),
      'sessions', (select coalesce(jsonb_agg(to_jsonb(s) order by s.started_at desc), '[]'::jsonb)
                     from (select * from public.quiz_sessions where quiz_id = q.id and status <> 'abandoned'
                            order by started_at desc limit 5) s)
    ) as row
    from public.quizzes q
    where (p_quiz_id is null or q.id = p_quiz_id) and (p_event_id is null or q.event_id = p_event_id)
    order by q.updated_at desc
    limit 200
  ) t;
$$;

-- ---------------------------------------------------------------------------
-- quiz_round_save: a round and all its questions, in one go.
--
-- Questions that keep their id are updated, the rest are added, and any left
-- out are removed. Raises 'stale' when someone saved the round in between.
-- ---------------------------------------------------------------------------
create or replace function public.quiz_round_save(
  p_round_id uuid,
  p_version integer,
  p_type text,
  p_answer_mode text,
  p_title text,
  p_config jsonb,
  p_questions jsonb,
  p_actor text
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_round public.quiz_rounds;
begin
  select * into v_round from public.quiz_rounds where id = p_round_id for update;
  if not found then raise exception 'round_not_found'; end if;
  if v_round.version <> p_version then raise exception 'stale'; end if;

  update public.quiz_rounds
     set type = p_type, answer_mode = p_answer_mode, title = nullif(btrim(p_title), ''),
         config = p_config, version = version + 1, updated_at = now()
   where id = p_round_id;

  delete from public.quiz_questions q
   where q.round_id = p_round_id
     and not exists (
       select 1 from jsonb_array_elements(p_questions) e where (e->>'id')::uuid = q.id
     );

  insert into public.quiz_questions (id, round_id, position, prompt, answer, accept, image_url, note, data)
  select coalesce((e.value->>'id')::uuid, gen_random_uuid()), p_round_id, e.ordinality,
         coalesce(e.value->>'prompt', ''), coalesce(e.value->>'answer', ''),
         coalesce((select array_agg(a.value order by a.ordinality)
                     from jsonb_array_elements_text(e.value->'accept') with ordinality a), '{}'),
         nullif(e.value->>'image_url', ''), nullif(e.value->>'note', ''),
         coalesce(e.value->'data', '{}'::jsonb)
    from jsonb_array_elements(p_questions) with ordinality e
  on conflict (id) do update
     set position = excluded.position, prompt = excluded.prompt, answer = excluded.answer,
         accept = excluded.accept, image_url = excluded.image_url, note = excluded.note, data = excluded.data
   -- An id from another round can't be pulled into this one.
   where quiz_questions.round_id = p_round_id;

  update public.quizzes set updated_at = now(), updated_by = p_actor where id = v_round.quiz_id;
  return jsonb_build_object('version', v_round.version + 1);
end;
$$;

-- quiz_rounds_reorder: p_round_ids must be every round of the quiz, in the new order.
create or replace function public.quiz_rounds_reorder(p_quiz_id uuid, p_round_ids uuid[], p_actor text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  perform 1 from public.quizzes where id = p_quiz_id for update;
  if not found then raise exception 'quiz_not_found'; end if;
  if (select coalesce(array_agg(id order by id), '{}') from public.quiz_rounds where quiz_id = p_quiz_id)
     is distinct from (select coalesce(array_agg(x order by x), '{}') from unnest(p_round_ids) x) then
    raise exception 'stale';
  end if;
  update public.quiz_rounds r set position = o.ordinality
    from unnest(p_round_ids) with ordinality o(id, ordinality) where r.id = o.id;
  update public.quizzes set updated_at = now(), updated_by = p_actor where id = p_quiz_id;
end;
$$;

-- quiz_round_add / quiz_round_delete keep positions running 1, 2, 3...
create or replace function public.quiz_round_add(
  p_quiz_id uuid, p_type text, p_answer_mode text, p_config jsonb, p_actor text
) returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid;
begin
  perform 1 from public.quizzes where id = p_quiz_id for update;
  if not found then raise exception 'quiz_not_found'; end if;
  insert into public.quiz_rounds (quiz_id, position, type, answer_mode, config)
  select p_quiz_id, coalesce(max(position), 0) + 1, p_type, p_answer_mode, p_config
    from public.quiz_rounds where quiz_id = p_quiz_id
  returning id into v_id;
  update public.quizzes set updated_at = now(), updated_by = p_actor where id = p_quiz_id;
  return v_id;
end;
$$;

create or replace function public.quiz_round_delete(p_quiz_id uuid, p_round_id uuid, p_actor text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  perform 1 from public.quizzes where id = p_quiz_id for update;
  delete from public.quiz_rounds where id = p_round_id and quiz_id = p_quiz_id;
  if not found then raise exception 'round_not_found'; end if;
  update public.quiz_rounds r set position = n.rn
    from (select id, row_number() over (order by position) as rn
            from public.quiz_rounds where quiz_id = p_quiz_id) n
   where r.id = n.id and r.position <> n.rn;
  update public.quizzes set updated_at = now(), updated_by = p_actor where id = p_quiz_id;
end;
$$;

-- quiz_copy: a new quiz with the same rounds and questions, not on any event.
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
  insert into public.quizzes (name, theme, look, play_as, question_on_phones, created_by, updated_by)
  select p_name, theme, look, play_as, question_on_phones, p_actor, p_actor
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

-- quiz_session_finish: final scores from the room. Safe to call twice.
create or replace function public.quiz_session_finish(
  p_session_id uuid, p_rounds jsonb, p_player_count integer, p_results jsonb
) returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.quiz_sessions
     set status = 'finished', ended_at = coalesce(ended_at, now()), rounds = p_rounds, player_count = p_player_count
   where id = p_session_id;
  if not found then return; end if; -- The quiz was deleted while it was being played.

  delete from public.quiz_results where session_id = p_session_id;
  insert into public.quiz_results (session_id, position, place, name, total, round_points)
  select p_session_id, e.ordinality, (e.value->>'place')::integer, e.value->>'name', (e.value->>'total')::integer,
         coalesce((select array_agg(p.value::integer order by p.ordinality)
                     from jsonb_array_elements_text(e.value->'round_points') with ordinality p), '{}')
    from jsonb_array_elements(p_results) with ordinality e;
end;
$$;

do $$
declare
  f text;
begin
  foreach f in array array[
    'quiz_load(uuid, uuid)',
    'quiz_round_save(uuid, integer, text, text, text, jsonb, jsonb, text)',
    'quiz_rounds_reorder(uuid, uuid[], text)',
    'quiz_round_add(uuid, text, text, jsonb, text)',
    'quiz_round_delete(uuid, uuid, text)',
    'quiz_copy(uuid, text, text)',
    'quiz_session_finish(uuid, jsonb, integer, jsonb)'
  ] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end $$;

-- Pictures for questions. The Worker uploads under random names; phones and the
-- big screen load them by their public address.
insert into storage.buckets (id, name, public)
values ('quiz-media', 'quiz-media', true)
on conflict (id) do nothing;
