-- 038_ask_ai_threads.sql
-- Persistent multi-turn conversation threads for Ask AI Analytics.
--
-- Stores full conversation history (questions, answers, chart specs, SQL,
-- assumptions, action buttons, and result snapshots) so admins can reopen
-- past chats or share `/ask?thread=<id>` links at zero neuron cost and
-- continue multi-turn follow-ups seamlessly.

create table if not exists public.ai_analytics_threads (
  id uuid primary key default gen_random_uuid(),
  admin_email text not null,
  title text not null check (char_length(btrim(title)) between 1 and 200),
  message_count integer not null default 0 check (message_count >= 0),
  total_neurons integer not null default 0 check (total_neurons >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists ai_analytics_threads_updated_at_idx
  on public.ai_analytics_threads (updated_at desc);

create table if not exists public.ai_analytics_messages (
  id uuid primary key default gen_random_uuid(),
  thread_id uuid not null references public.ai_analytics_threads(id) on delete cascade,
  turn_index integer not null check (turn_index >= 1),
  admin_email text not null,
  question text not null,
  kind text not null check (kind in ('answer', 'unsupported')),
  answer text not null,
  assumptions jsonb not null default '[]'::jsonb,
  suggested_actions jsonb not null default '[]'::jsonb,
  sql_queries jsonb not null default '[]'::jsonb,
  columns jsonb not null default '[]'::jsonb,
  rows jsonb not null default '[]'::jsonb,
  row_count integer not null default 0 check (row_count >= 0),
  truncated boolean not null default false,
  chart jsonb,
  input_tokens integer not null default 0 check (input_tokens >= 0),
  output_tokens integer not null default 0 check (output_tokens >= 0),
  neurons_used integer not null default 0 check (neurons_used >= 0),
  duration_ms integer not null default 0 check (duration_ms >= 0),
  created_at timestamptz not null default now(),
  unique (thread_id, turn_index)
);

create index if not exists ai_analytics_messages_thread_turn_idx
  on public.ai_analytics_messages (thread_id, turn_index asc);

alter table public.ai_analytics_logs
  add column if not exists thread_id uuid references public.ai_analytics_threads(id) on delete set null;

create index if not exists ai_analytics_logs_thread_id_idx
  on public.ai_analytics_logs (thread_id)
  where thread_id is not null;

-- Worker-only tables (per AGENTS.md): RLS on with no policies, revoke anon, grant authenticated + service_role.
alter table public.ai_analytics_threads enable row level security;
alter table public.ai_analytics_messages enable row level security;

revoke all on public.ai_analytics_threads from anon;
revoke all on public.ai_analytics_messages from anon;
grant all on public.ai_analytics_threads to authenticated, service_role;
grant all on public.ai_analytics_messages to authenticated, service_role;

-- Atomic helper to create/update a thread and append the next turn without
-- turn_index race conditions.
create or replace function public.ai_append_thread_message(
  p_thread_id uuid,
  p_admin_email text,
  p_question text,
  p_kind text,
  p_answer text,
  p_assumptions jsonb default '[]'::jsonb,
  p_suggested_actions jsonb default '[]'::jsonb,
  p_sql_queries jsonb default '[]'::jsonb,
  p_columns jsonb default '[]'::jsonb,
  p_rows jsonb default '[]'::jsonb,
  p_row_count integer default 0,
  p_truncated boolean default false,
  p_chart jsonb default null,
  p_input_tokens integer default 0,
  p_output_tokens integer default 0,
  p_neurons_used integer default 0,
  p_duration_ms integer default 0
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_thread_id uuid := p_thread_id;
  v_next_turn integer;
  v_msg_id uuid;
  v_title text := left(btrim(coalesce(p_question, 'Untitled chat')), 160);
begin
  if v_title = '' then
    v_title := 'Untitled chat';
  end if;

  if v_thread_id is not null then
    perform 1
    from public.ai_analytics_threads
    where id = v_thread_id
    for update;

    if not found then
      v_thread_id := null;
    end if;
  end if;

  if v_thread_id is null then
    insert into public.ai_analytics_threads (
      admin_email,
      title,
      message_count,
      total_neurons,
      created_at,
      updated_at
    )
    values (
      p_admin_email,
      v_title,
      0,
      0,
      now(),
      now()
    )
    returning id into v_thread_id;
    v_next_turn := 1;
  else
    select coalesce(max(turn_index), 0) + 1
    into v_next_turn
    from public.ai_analytics_messages
    where thread_id = v_thread_id;
  end if;

  insert into public.ai_analytics_messages (
    thread_id,
    turn_index,
    admin_email,
    question,
    kind,
    answer,
    assumptions,
    suggested_actions,
    sql_queries,
    columns,
    rows,
    row_count,
    truncated,
    chart,
    input_tokens,
    output_tokens,
    neurons_used,
    duration_ms
  )
  values (
    v_thread_id,
    v_next_turn,
    p_admin_email,
    p_question,
    p_kind,
    p_answer,
    coalesce(p_assumptions, '[]'::jsonb),
    coalesce(p_suggested_actions, '[]'::jsonb),
    coalesce(p_sql_queries, '[]'::jsonb),
    coalesce(p_columns, '[]'::jsonb),
    coalesce(p_rows, '[]'::jsonb),
    greatest(0, coalesce(p_row_count, 0)),
    coalesce(p_truncated, false),
    p_chart,
    greatest(0, coalesce(p_input_tokens, 0)),
    greatest(0, coalesce(p_output_tokens, 0)),
    greatest(0, coalesce(p_neurons_used, 0)),
    greatest(0, coalesce(p_duration_ms, 0))
  )
  returning id into v_msg_id;

  update public.ai_analytics_threads
  set
    message_count = message_count + 1,
    total_neurons = total_neurons + greatest(0, coalesce(p_neurons_used, 0)),
    updated_at = now()
  where id = v_thread_id;

  return jsonb_build_object(
    'thread_id', v_thread_id,
    'message_id', v_msg_id,
    'turn_index', v_next_turn
  );
end;
$$;

revoke all on function public.ai_append_thread_message(
  uuid, text, text, text, text, jsonb, jsonb, jsonb, jsonb, jsonb, integer, boolean, jsonb, integer, integer, integer, integer
) from public, anon, authenticated;

grant execute on function public.ai_append_thread_message(
  uuid, text, text, text, text, jsonb, jsonb, jsonb, jsonb, jsonb, integer, boolean, jsonb, integer, integer, integer, integer
) to service_role;
