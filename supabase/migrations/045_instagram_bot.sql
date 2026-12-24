-- 045_instagram_bot.sql
-- The Instagram DM bot, moved here from its own repo (boredsid/bgc-instagram).
--
-- Everything an admin may want to change (on/off, tone, answers, limits, links)
-- is a row here, not text in code. Facts the site already knows (events, spots,
-- prices, plans, games) are deliberately NOT copied into these tables: the
-- Worker reads them live.
--
--   1. community_details          one row: links, contact, player count (shared with MCP)
--   2. instagram_bot_settings     one row: mode, tone, limits, alerts
--   3. instagram_bot_answers      what to say, what to hand to a person
--   4. instagram_connection       one row: encrypted Instagram token + health
--   5. instagram_oauth_states     single-use sign-in states
--   6. instagram_threads          one per person who messages us
--   7. instagram_messages         messages in and out; text is deleted after a few days
--   8. instagram_usage_daily      totals that outlive the messages
--   9. functions                  every step that must not race takes the thread lock
--  10. analytics.instagram_daily  totals only, for Ask AI
--
-- The bot ships switched off (mode = 'off').

-- ============================================
-- 0. SHARED: version + updated_at on every edit
-- ============================================
-- Admin saves send the version they loaded; a mismatch means someone else
-- saved first.
create or replace function public.touch_versioned_row()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.version := old.version + 1;
  new.updated_at := now();
  return new;
end;
$$;

-- ============================================
-- 1. COMMUNITY DETAILS
-- ============================================
create table if not exists public.community_details (
  id boolean primary key default true check (id),
  whatsapp_group_url text not null
    check (whatsapp_group_url ~ '^https://chat\.whatsapp\.com/\S+$'),
  -- Country code + number, digits only (used in wa.me links).
  contact_whatsapp text not null check (contact_whatsapp ~ '^[1-9][0-9]{9,14}$'),
  instagram_url text not null check (instagram_url ~ '^https://\S+$'),
  discord_url text check (discord_url is null or discord_url ~ '^https://\S+$'),
  -- As it should read in a sentence, e.g. "4k+".
  player_count_label text not null
    check (char_length(btrim(player_count_label)) between 1 and 20),
  about text not null check (char_length(btrim(about)) between 1 and 600),
  version integer not null default 1,
  updated_at timestamptz not null default now(),
  updated_by text
);

insert into public.community_details
  (whatsapp_group_url, contact_whatsapp, instagram_url, discord_url, player_count_label, about)
values (
  'https://chat.whatsapp.com/GL1h4jipksfCW4vm7OtZjp',
  '919606598024',
  'https://instagram.com/boardgamecompany',
  'https://discord.gg/7ck6U59UuJ',
  '4k+',
  'Board Game Company (BGC) is Bangalore''s tabletop gaming community, with weekly sessions across the city.'
)
on conflict (id) do nothing;

drop trigger if exists community_details_touch on public.community_details;
create trigger community_details_touch
before update on public.community_details
for each row execute function public.touch_versioned_row();

-- ============================================
-- 2. BOT SETTINGS
-- ============================================
create table if not exists public.instagram_bot_settings (
  id boolean primary key default true check (id),
  -- off: save messages, never reply. draft: write replies for an admin to send.
  -- live: reply on its own.
  mode text not null default 'off' check (mode in ('off', 'draft', 'live')),
  voice_notes text not null check (char_length(voice_notes) <= 2000),
  intro_enabled boolean not null default true,
  intro_line text not null check (char_length(btrim(intro_line)) between 1 and 200),
  reply_wait_seconds integer not null default 8 check (reply_wait_seconds between 3 and 10),
  human_pause_hours integer not null default 24 check (human_pause_hours between 1 and 168),
  max_replies_per_person_per_day integer not null default 20
    check (max_replies_per_person_per_day between 1 and 100),
  daily_budget_usd numeric(6, 2) not null default 0.50
    check (daily_budget_usd between 0.05 and 20),
  retention_days integer not null default 7 check (retention_days between 1 and 30),
  -- Empty means "everyone in ADMIN_EMAILS".
  alert_emails text[] not null default '{}' check (cardinality(alert_emails) <= 10),
  quality text not null default 'standard' check (quality in ('standard', 'higher')),
  version integer not null default 1,
  updated_at timestamptz not null default now(),
  updated_by text
);

insert into public.instagram_bot_settings (voice_notes, intro_line)
values (
  'Sound like a friendly Bangalore local who runs the games: direct, warm, no corporate fluff.
Keep it to 1-3 short sentences, like a DM.
Start with the answer. Skip openers like "Hey", "Sure" or "Great question".
Only use an emoji if they used one first.
Sell the experience, not the spec sheet, and leave an opening like "want me to send the link?" instead of sending everything at once.',
  'I''m BGC''s bot. A human picks up anything I can''t answer.'
)
on conflict (id) do nothing;

drop trigger if exists instagram_bot_settings_touch on public.instagram_bot_settings;
create trigger instagram_bot_settings_touch
before update on public.instagram_bot_settings
for each row execute function public.touch_versioned_row();

-- ============================================
-- 3. ANSWERS
-- ============================================
create table if not exists public.instagram_bot_answers (
  id uuid primary key default gen_random_uuid(),
  title text not null check (char_length(btrim(title)) between 1 and 80),
  -- Example questions, in the words people actually use.
  asks text[] not null default '{}' check (cardinality(asks) <= 20),
  -- answer: say this. hand_off: always goes to a person.
  -- only_when_asked: don't bring it up unprompted.
  action text not null check (action in ('answer', 'hand_off', 'only_when_asked')),
  -- May use {whatsapp_group} {contact_whatsapp} {website} {game_count} {player_count}.
  answer text check (answer is null or char_length(answer) <= 1000),
  is_enabled boolean not null default true,
  sort_order integer not null default 0,
  version integer not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  updated_by text,
  check (action = 'hand_off' or char_length(btrim(coalesce(answer, ''))) > 0)
);

drop trigger if exists instagram_bot_answers_touch on public.instagram_bot_answers;
create trigger instagram_bot_answers_touch
before update on public.instagram_bot_answers
for each row execute function public.touch_versioned_row();

-- Starting set, from the old bot's prompt. No prices, plans or perks here:
-- those are read live.
insert into public.instagram_bot_answers (title, asks, action, answer, sort_order)
select v.title, v.asks, v.action, v.answer, v.sort_order
from (values
  ('New to board games',
   array['I''ve never played before', 'Can a beginner come?', 'What should I know before I come?'],
   'answer',
   'Always yes, no prep needed. We teach all the rules at the table, and most people who walk in haven''t played the games before.',
   10),
  ('Coming alone',
   array['Can I come alone?', 'Do I need a team?', 'I don''t have anyone to come with'],
   'answer',
   'Always yes. Coming solo is the most common way people show up. We seat everyone and get groups going.',
   20),
  ('What the cover charge means',
   array['Is food included?', 'What does the redeemable amount mean?'],
   'answer',
   'When an event''s price note mentions a redeemable amount, that part of the ticket is credit to spend on food and drinks at the venue. It is not a free or included meal.',
   30),
  ('WhatsApp community',
   array['Do you have a WhatsApp group?', 'How do I join the community?'],
   'answer',
   'Share the group link: {whatsapp_group}',
   40),
  ('Game library',
   array['What games do you have?', 'Do you have Catan?'],
   'answer',
   'We have {game_count} games. Check the library list for a specific title, and share {website}/library if they want to browse. A game being in the library doesn''t mean it will be at a particular event.',
   50),
  ('Price',
   array['How much is it?', 'Is it free?', 'Entry fee?'],
   'only_when_asked',
   'Give the price from the event''s details, with its price note if it has one.',
   60),
  ('Booking link',
   array['How do I register?', 'I''m in', 'Send the link'],
   'only_when_asked',
   'Share that event''s booking link once they say they''re interested or ask how to book.',
   70),
  ('Other events',
   array['What else is on?', 'Any other events this month?'],
   'only_when_asked',
   'Mention other upcoming events, or share {website}/calendar for the full list.',
   80),
  ('Guild Path',
   array['Do you have a membership?', 'Any discounts for regulars?'],
   'only_when_asked',
   'Explain the plan that fits what they asked, and share the Guild Path link.',
   90),
  ('A specific booking or payment',
   array['I paid but didn''t get a confirmation', 'Can you check my booking?', 'Is my membership active?'],
   'hand_off', null, 100),
  ('Refunds and complaints',
   array['I want a refund', 'I had a bad experience'],
   'hand_off', null, 110),
  ('Partnerships and press',
   array['We''d like to collaborate', 'Can we sponsor an event?'],
   'hand_off', null, 120),
  ('Private or corporate bookings',
   array['Can you host a birthday?', 'We want a team event'],
   'hand_off', null, 130),
  ('Lost and found',
   array['I left my bottle at the venue'],
   'hand_off', null, 140),
  ('Asking for a special discount',
   array['Can you give me a better price?', 'Any student discount?'],
   'hand_off', null, 150)
) as v(title, asks, action, answer, sort_order)
where not exists (select 1 from public.instagram_bot_answers);

-- ============================================
-- 4. INSTAGRAM CONNECTION
-- ============================================
create table if not exists public.instagram_connection (
  id boolean primary key default true check (id),
  account_id text,
  username text,
  -- AES-GCM, keyed by a Worker secret. No endpoint ever returns these.
  token_ciphertext text,
  token_iv text,
  token_expires_at timestamptz,
  token_refreshed_at timestamptz,
  status text not null default 'not_connected'
    check (status in ('not_connected', 'connected', 'needs_reconnect')),
  last_error text check (last_error is null or char_length(last_error) <= 500),
  connected_by text,
  connected_at timestamptz,
  updated_at timestamptz not null default now(),
  check (
    status <> 'connected'
    or (account_id is not null and token_ciphertext is not null
        and token_iv is not null and token_expires_at is not null)
  )
);

insert into public.instagram_connection (id) values (true) on conflict (id) do nothing;

-- ============================================
-- 5. SIGN-IN STATES
-- ============================================
create table if not exists public.instagram_oauth_states (
  -- SHA-256 of the state sent to Instagram, so a leaked row can't be replayed.
  state_hash text primary key,
  created_by text not null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '10 minutes',
  used_at timestamptz
);

-- ============================================
-- 6. THREADS
-- ============================================
create table if not exists public.instagram_threads (
  id uuid primary key default gen_random_uuid(),
  -- Instagram-scoped ID: only meaningful to our own Instagram app.
  ig_user_id text not null unique,
  username text,
  -- bot: the bot may reply. needs_human: waiting for us.
  -- human: a teammate has it; paused_until null means until handed back.
  status text not null default 'bot' check (status in ('bot', 'needs_human', 'human')),
  reason_code text check (reason_code is null or reason_code in (
    'booking_or_payment', 'refund_or_complaint', 'partnership_or_press', 'private_event',
    'lost_and_found', 'discount_request', 'unsure', 'attachment', 'info_unavailable',
    'reply_check_failed', 'limit_reached', 'not_connected', 'send_failed', 'system_error', 'other'
  )),
  -- Short note for the team; may paraphrase the message, so it is deleted with it.
  reason text check (reason is null or char_length(reason) <= 300),
  paused_until timestamptz,
  last_customer_at timestamptz,
  last_human_at timestamptz,
  last_bot_at timestamptz,
  -- After this, Instagram only accepts replies typed in its own app.
  reply_window_ends_at timestamptz,
  -- The ad or story they came from.
  referral jsonb,
  history_loaded_at timestamptz,
  needs_human_since timestamptz,
  alerted_at timestamptz,
  handled_at timestamptz,
  handled_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check ((status = 'needs_human') = (needs_human_since is not null))
);

create index if not exists instagram_threads_waiting_idx
  on public.instagram_threads (needs_human_since)
  where status = 'needs_human';

-- ============================================
-- 7. MESSAGES
-- ============================================
create table if not exists public.instagram_messages (
  id uuid primary key default gen_random_uuid(),
  -- Arrival order. Instagram's own timestamps can repeat or arrive shuffled.
  seq bigint generated always as identity,
  thread_id uuid not null references public.instagram_threads(id) on delete cascade,
  -- Instagram's message ID. Unique, so a repeated delivery is dropped.
  mid text unique,
  -- IDs of the pieces when one reply went out as more than one message.
  part_mids text[] not null default '{}',
  direction text not null check (direction in ('in', 'out')),
  author text not null check (author in ('customer', 'bot', 'teammate')),
  kind text not null default 'text' check (kind in ('text', 'media', 'story', 'unsupported')),
  text text,
  status text not null check (status in (
    'received', 'answered', 'handed_off', 'ignored',
    'generating', 'draft', 'sending', 'sent', 'failed', 'unclear', 'discarded'
  )),
  -- Bot replies only. Unique, so one message can never get two replies.
  answers_message_id uuid unique references public.instagram_messages(id) on delete set null,
  attempts integer not null default 0,
  -- The admin who sent or approved it from Admin.
  sent_by text,
  sent_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check ((direction = 'in') = (author = 'customer')),
  check (
    (direction = 'in' and status in ('received', 'answered', 'handed_off', 'ignored'))
    or (direction = 'out' and status in
        ('generating', 'draft', 'sending', 'sent', 'failed', 'unclear', 'discarded'))
  )
);

create index if not exists instagram_messages_thread_idx
  on public.instagram_messages (thread_id, seq desc);
create index if not exists instagram_messages_open_idx
  on public.instagram_messages (created_at)
  where status in ('received', 'generating', 'sending');

-- ============================================
-- 8. DAILY TOTALS
-- ============================================
create table if not exists public.instagram_usage_daily (
  day date primary key,
  messages_in integer not null default 0,
  replies_sent integer not null default 0,
  drafts integer not null default 0,
  hand_offs integer not null default 0,
  -- {reason_code: count}
  hand_off_reasons jsonb not null default '{}'::jsonb,
  input_tokens bigint not null default 0,
  cached_tokens bigint not null default 0,
  output_tokens bigint not null default 0,
  cost_usd numeric(10, 6) not null default 0,
  -- Alert kinds already emailed today (at most one of each per day).
  alerts_sent text[] not null default '{}'
);

-- Grants (see AGENTS.md): Worker-only. RLS on with no policies.
do $$
declare t text;
begin
  foreach t in array array[
    'community_details', 'instagram_bot_settings', 'instagram_bot_answers',
    'instagram_connection', 'instagram_oauth_states', 'instagram_threads',
    'instagram_messages', 'instagram_usage_daily'
  ] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('grant all on public.%I to authenticated, service_role', t);
    execute format('revoke all on public.%I from anon', t);
  end loop;
end;
$$;

-- ============================================
-- 9. FUNCTIONS
-- ============================================
-- Lock order everywhere: thread row, then its messages, then today's totals.

create or replace function public.instagram_today()
returns date
language sql
stable
set search_path = public
as $$ select (now() at time zone 'Asia/Kolkata')::date $$;

-- Save a customer's message. is_new = false means Instagram delivered it twice.
create or replace function public.instagram_record_customer_message(
  p_ig_user_id text,
  p_mid text,
  p_kind text,
  p_text text,
  p_sent_at timestamptz,
  p_referral jsonb default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_thread_id uuid;
  v_message_id uuid;
begin
  -- The upsert also takes the thread lock.
  insert into instagram_threads (ig_user_id) values (p_ig_user_id)
  on conflict (ig_user_id) do update set updated_at = now()
  returning id into v_thread_id;

  insert into instagram_messages (thread_id, mid, direction, author, kind, text, status, sent_at)
  values (v_thread_id, p_mid, 'in', 'customer', p_kind, p_text, 'received', p_sent_at)
  on conflict (mid) do nothing
  returning id into v_message_id;

  if v_message_id is null then
    select id into v_message_id from instagram_messages where mid = p_mid;
    return jsonb_build_object('thread_id', v_thread_id, 'message_id', v_message_id, 'is_new', false);
  end if;

  update instagram_threads set
    last_customer_at = greatest(last_customer_at, p_sent_at),
    reply_window_ends_at = greatest(reply_window_ends_at, p_sent_at + interval '24 hours'),
    referral = coalesce(p_referral, referral)
  where id = v_thread_id;

  insert into instagram_usage_daily (day, messages_in) values (instagram_today(), 1)
  on conflict (day) do update set messages_in = instagram_usage_daily.messages_in + 1;

  return jsonb_build_object('thread_id', v_thread_id, 'message_id', v_message_id, 'is_new', true);
end;
$$;

-- Why the bot must not answer this message now, or null if it may.
-- Internal: callers already hold the thread lock.
create or replace function public.instagram_turn_block(
  p_thread instagram_threads,
  p_message instagram_messages
)
returns text
language plpgsql
stable
set search_path = public
as $$
begin
  if exists (
    select 1 from instagram_messages m
    where m.thread_id = p_thread.id and m.direction = 'in' and m.seq > p_message.seq
      and m.status <> 'ignored'
  ) then
    return 'newer_message';
  end if;
  if p_thread.last_human_at is not null and p_thread.last_human_at >= p_message.sent_at then
    return 'teammate_replied';
  end if;
  if p_thread.status = 'needs_human' then
    return 'waiting_for_human';
  end if;
  if p_thread.status = 'human'
     and (p_thread.paused_until is null or p_thread.paused_until > now()) then
    return 'paused';
  end if;
  if p_thread.reply_window_ends_at is null or p_thread.reply_window_ends_at <= now() then
    return 'window_closed';
  end if;
  return null;
end;
$$;

-- Take the right to answer one message. Only 'claimed' may go on to Claude.
create or replace function public.instagram_claim_turn(p_message_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_settings instagram_bot_settings;
  v_thread instagram_threads;
  v_message instagram_messages;
  v_reply instagram_messages;
  v_block text;
begin
  select t.* into v_thread
  from instagram_threads t
  where t.id = (select thread_id from instagram_messages where id = p_message_id)
  for update;
  if not found then
    return jsonb_build_object('outcome', 'not_found');
  end if;
  -- Read after the lock, so a message handled while we waited is seen.
  select * into v_message from instagram_messages where id = p_message_id;
  if v_message.status is distinct from 'received' then
    return jsonb_build_object('outcome', 'already_handled', 'thread_id', v_thread.id);
  end if;

  select * into strict v_settings from instagram_bot_settings;
  if v_settings.mode = 'off' then
    return jsonb_build_object('outcome', 'off', 'thread_id', v_thread.id);
  end if;

  v_block := instagram_turn_block(v_thread, v_message);
  if v_block is not null then
    return jsonb_build_object('outcome', v_block, 'thread_id', v_thread.id);
  end if;

  select * into v_reply from instagram_messages where answers_message_id = p_message_id;
  if found then
    -- Only a reply whose worker died mid-way may be picked up again.
    if v_reply.status <> 'generating' or v_reply.updated_at > now() - interval '2 minutes' then
      return jsonb_build_object('outcome', 'already_handled', 'thread_id', v_thread.id);
    end if;
    if v_reply.attempts >= 3 then
      return jsonb_build_object('outcome', 'gave_up', 'thread_id', v_thread.id);
    end if;
  end if;

  if (
    select count(*) from instagram_messages m
    where m.thread_id = v_thread.id and m.author = 'bot'
      and m.status in ('draft', 'sending', 'sent', 'unclear')
      and (m.created_at at time zone 'Asia/Kolkata')::date = instagram_today()
  ) >= v_settings.max_replies_per_person_per_day then
    return jsonb_build_object('outcome', 'person_limit', 'thread_id', v_thread.id);
  end if;
  if coalesce((select cost_usd from instagram_usage_daily where day = instagram_today()), 0)
     >= v_settings.daily_budget_usd then
    return jsonb_build_object('outcome', 'budget', 'thread_id', v_thread.id);
  end if;

  -- An unsent reply to an earlier message is out of date now.
  update instagram_messages set status = 'discarded', updated_at = now()
  where thread_id = v_thread.id and author = 'bot' and status in ('generating', 'draft')
    and answers_message_id is distinct from p_message_id;

  -- A pause that has run out ends here.
  if v_thread.status = 'human' then
    update instagram_threads set status = 'bot', paused_until = null, updated_at = now()
    where id = v_thread.id;
  end if;

  insert into instagram_messages
    (thread_id, direction, author, status, answers_message_id, attempts)
  values (v_thread.id, 'out', 'bot', 'generating', p_message_id, 1)
  on conflict (answers_message_id) do update set
    attempts = instagram_messages.attempts + 1,
    updated_at = now()
  returning * into v_reply;

  return jsonb_build_object(
    'outcome', 'claimed', 'thread_id', v_thread.id, 'reply_id', v_reply.id,
    'mode', v_settings.mode, 'attempt', v_reply.attempts
  );
end;
$$;

-- Last check before anything leaves. In draft mode the reply is parked for an
-- admin; passing p_sent_by is that admin pressing Send. Only 'send' may send.
create or replace function public.instagram_begin_send(
  p_reply_id uuid,
  p_text text,
  p_sent_by text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_mode text;
  v_thread instagram_threads;
  v_reply instagram_messages;
  v_message instagram_messages;
  v_block text;
begin
  if char_length(btrim(coalesce(p_text, ''))) = 0 then
    raise exception 'EMPTY_REPLY';
  end if;

  select t.* into v_thread
  from instagram_threads t
  where t.id = (select thread_id from instagram_messages where id = p_reply_id)
  for update;
  if not found then
    return jsonb_build_object('outcome', 'not_found');
  end if;
  select * into v_reply from instagram_messages where id = p_reply_id;
  if v_reply.author <> 'bot'
     or v_reply.status <> (case when p_sent_by is null then 'generating' else 'draft' end) then
    return jsonb_build_object('outcome', 'already_handled', 'thread_id', v_thread.id);
  end if;

  select mode into strict v_mode from instagram_bot_settings;
  select * into v_message from instagram_messages where id = v_reply.answers_message_id;
  if v_mode = 'off' and p_sent_by is null then
    v_block := 'off';
  elsif v_message.id is null then
    v_block := 'message_gone';
  else
    v_block := instagram_turn_block(v_thread, v_message);
  end if;
  if v_block is not null then
    update instagram_messages set status = 'discarded', updated_at = now() where id = p_reply_id;
    return jsonb_build_object('outcome', v_block, 'thread_id', v_thread.id);
  end if;

  if v_mode = 'draft' and p_sent_by is null then
    update instagram_messages set status = 'draft', text = p_text, updated_at = now()
    where id = p_reply_id;
    insert into instagram_usage_daily (day, drafts) values (instagram_today(), 1)
    on conflict (day) do update set drafts = instagram_usage_daily.drafts + 1;
    return jsonb_build_object('outcome', 'draft', 'thread_id', v_thread.id);
  end if;

  update instagram_messages set
    status = 'sending', text = p_text, sent_by = p_sent_by, updated_at = now()
  where id = p_reply_id;
  return jsonb_build_object(
    'outcome', 'send', 'thread_id', v_thread.id, 'ig_user_id', v_thread.ig_user_id
  );
end;
$$;

-- A chat goes to a person. No-op (false) if a teammate already answered, or it
-- is already waiting.
create or replace function public.instagram_hand_off(
  p_message_id uuid,
  p_reason_code text,
  p_reason text default null
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_thread instagram_threads;
  v_message instagram_messages;
begin
  select t.* into v_thread
  from instagram_threads t
  where t.id = (select thread_id from instagram_messages where id = p_message_id)
  for update;
  if not found then return false; end if;
  select * into v_message from instagram_messages where id = p_message_id;

  update instagram_messages set status = 'discarded', updated_at = now()
  where thread_id = v_thread.id and author = 'bot' and status in ('generating', 'draft');

  if v_thread.last_human_at is not null and v_thread.last_human_at >= v_message.sent_at then
    return false;
  end if;

  update instagram_messages set status = 'handed_off', updated_at = now()
  where thread_id = v_thread.id and direction = 'in' and status = 'received';

  if v_thread.status = 'needs_human' then return false; end if;

  update instagram_threads set
    status = 'needs_human', reason_code = p_reason_code, reason = left(p_reason, 300),
    paused_until = null, needs_human_since = now(), alerted_at = null,
    handled_at = null, handled_by = null, updated_at = now()
  where id = v_thread.id;

  insert into instagram_usage_daily (day, hand_offs, hand_off_reasons)
  values (instagram_today(), 1, jsonb_build_object(p_reason_code, 1))
  on conflict (day) do update set
    hand_offs = instagram_usage_daily.hand_offs + 1,
    hand_off_reasons = instagram_usage_daily.hand_off_reasons || jsonb_build_object(
      p_reason_code,
      coalesce((instagram_usage_daily.hand_off_reasons ->> p_reason_code)::integer, 0) + 1
    );
  return true;
end;
$$;

-- A person answered: clear the flag, go quiet, drop anything the bot had ready.
-- Internal: callers already hold the thread lock.
create or replace function public.instagram_apply_teammate_reply(
  p_thread_id uuid,
  p_sent_at timestamptz
)
returns void
language plpgsql
set search_path = public
as $$
declare
  v_hours integer;
begin
  select human_pause_hours into strict v_hours from instagram_bot_settings;

  update instagram_messages set status = 'discarded', updated_at = now()
  where thread_id = p_thread_id and author = 'bot' and status in ('generating', 'draft');
  update instagram_messages set status = 'answered', updated_at = now()
  where thread_id = p_thread_id and direction = 'in' and status in ('received', 'handed_off')
    and sent_at <= p_sent_at;

  update instagram_threads set
    -- "Pause bot here" (human with no end time) stays until handed back.
    paused_until = case
      when status = 'human' and paused_until is null then null
      else greatest(paused_until, p_sent_at + make_interval(hours => v_hours))
    end,
    status = 'human',
    last_human_at = greatest(last_human_at, p_sent_at),
    needs_human_since = null, alerted_at = null, reason_code = null, reason = null,
    updated_at = now()
  where id = p_thread_id;
end;
$$;

-- Record what Instagram said about a send. p_status: sent | failed | unclear.
-- 'unclear' (timed out after sending) is never retried.
create or replace function public.instagram_finish_send(
  p_reply_id uuid,
  p_status text,
  p_mids text[] default '{}'
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_thread_id uuid;
  v_reply instagram_messages;
  v_echo_at timestamptz;
begin
  if p_status not in ('sent', 'failed', 'unclear') then
    raise exception 'INVALID_SEND_STATUS';
  end if;
  select id into v_thread_id from instagram_threads
  where id = (select thread_id from instagram_messages where id = p_reply_id)
  for update;
  if not found then return false; end if;
  select * into v_reply from instagram_messages where id = p_reply_id;
  -- 'sent' is allowed here because the echo can confirm it before we do.
  if v_reply.status not in ('sending', 'unclear', 'sent') then return false; end if;
  if v_reply.status = 'sent' and p_status <> 'sent' then return false; end if;
  -- An echo already proved it arrived, whatever our own request reported.
  if p_status = 'unclear' and cardinality(v_reply.part_mids) > 0 then
    p_status := 'sent';
  end if;

  if p_status = 'sent' and v_reply.author = 'bot' then
    -- Our own echo may have been taken for a teammate's reply; undo that.
    with gone as (
      delete from instagram_messages
      where thread_id = v_thread_id and author = 'teammate' and id <> p_reply_id
        and sent_by is null and mid = any(p_mids)
      returning sent_at
    )
    select max(sent_at) into v_echo_at from gone;
    if v_echo_at is not null then
      update instagram_threads set
        status = 'bot', paused_until = null,
        last_human_at = (
          select max(sent_at) from instagram_messages
          where thread_id = v_thread_id and author = 'teammate' and status = 'sent'
        )
      where id = v_thread_id and status = 'human' and last_human_at = v_echo_at;
    end if;
  end if;

  update instagram_messages set
    status = p_status,
    part_mids = (select coalesce(array_agg(distinct x), '{}') from unnest(part_mids || p_mids) x),
    sent_at = case when p_status = 'sent' and status <> 'sent' then now() else sent_at end,
    updated_at = now()
  where id = p_reply_id;

  if p_status <> 'sent' then return true; end if;

  if v_reply.author = 'teammate' then
    perform instagram_apply_teammate_reply(v_thread_id, now());
    return true;
  end if;

  -- One reply covers everything they had sent up to the message it answers.
  update instagram_messages set status = 'answered', updated_at = now()
  where thread_id = v_thread_id and direction = 'in'
    and (status = 'received' or (status = 'handed_off' and v_reply.status = 'unclear'))
    and seq <= (select seq from instagram_messages where id = v_reply.answers_message_id);
  update instagram_threads set last_bot_at = now(), updated_at = now() where id = v_thread_id;
  -- It was handed over only because we weren't sure it had gone out.
  if v_reply.status = 'unclear' then
    update instagram_threads set
      status = 'bot', needs_human_since = null, alerted_at = null, reason_code = null, reason = null
    where id = v_thread_id and status = 'needs_human' and reason_code = 'send_failed';
  end if;

  if v_reply.status <> 'sent' then
    insert into instagram_usage_daily (day, replies_sent) values (instagram_today(), 1)
    on conflict (day) do update set replies_sent = instagram_usage_daily.replies_sent + 1;
  end if;
  return true;
end;
$$;

-- Instagram echoes every outgoing message, whoever wrote it. Returns 'ours' for
-- one we sent, else saves it as a teammate's reply and returns 'teammate'.
create or replace function public.instagram_record_echo(
  p_ig_user_id text,
  p_mid text,
  p_kind text,
  p_text text,
  p_sent_at timestamptz
)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_thread_id uuid;
  v_match uuid;
  v_match_status text;
  v_text text := btrim(regexp_replace(coalesce(p_text, ''), '\s+', ' ', 'g'));
begin
  insert into instagram_threads (ig_user_id) values (p_ig_user_id)
  on conflict (ig_user_id) do update set updated_at = now()
  returning id into v_thread_id;

  -- Already filed: our own confirmed send, or a repeated echo.
  select id into v_match from instagram_messages
  where thread_id = v_thread_id and (mid = p_mid or p_mid = any(part_mids));
  if found then
    return case
      when exists (
        select 1 from instagram_messages
        where id = v_match and author = 'teammate' and sent_by is null
      ) then 'teammate' else 'ours' end;
  end if;

  -- The echo can beat the send's own response. Match on text: the whole reply,
  -- or a long enough piece of one that went out in parts.
  if v_text <> '' then
    select m.id, m.status into v_match, v_match_status from instagram_messages m
    where m.thread_id = v_thread_id and m.direction = 'out'
      and m.status in ('sending', 'unclear', 'sent')
      and m.updated_at > now() - interval '15 minutes'
      and (
        (m.status <> 'sent' and btrim(regexp_replace(m.text, '\s+', ' ', 'g')) = v_text)
        or (char_length(v_text) >= 20
            and btrim(regexp_replace(m.text, '\s+', ' ', 'g')) <> v_text
            and position(v_text in regexp_replace(m.text, '\s+', ' ', 'g')) > 0)
      )
    order by m.seq desc
    limit 1;
    if found then
      if v_match_status = 'sending' then
        -- Still going out: note the ID and let the send report its own result.
        update instagram_messages set part_mids = array_append(part_mids, p_mid), updated_at = now()
        where id = v_match;
      else
        perform instagram_finish_send(v_match, 'sent', array[p_mid]);
      end if;
      return 'ours';
    end if;
  end if;

  insert into instagram_messages
    (thread_id, mid, direction, author, kind, text, status, sent_at)
  values (v_thread_id, p_mid, 'out', 'teammate', p_kind, p_text, 'sent', p_sent_at)
  on conflict (mid) do nothing;
  perform instagram_apply_teammate_reply(v_thread_id, p_sent_at);
  return 'teammate';
end;
$$;

-- Add one Claude call to today's totals. Returns today's spend so far.
create or replace function public.instagram_record_usage(
  p_input_tokens integer,
  p_cached_tokens integer,
  p_output_tokens integer,
  p_cost_usd numeric
)
returns numeric
language sql
security definer
set search_path = public
as $$
  insert into instagram_usage_daily (day, input_tokens, cached_tokens, output_tokens, cost_usd)
  values (instagram_today(), p_input_tokens, p_cached_tokens, p_output_tokens, p_cost_usd)
  on conflict (day) do update set
    input_tokens = instagram_usage_daily.input_tokens + excluded.input_tokens,
    cached_tokens = instagram_usage_daily.cached_tokens + excluded.cached_tokens,
    output_tokens = instagram_usage_daily.output_tokens + excluded.output_tokens,
    cost_usd = instagram_usage_daily.cost_usd + excluded.cost_usd
  returning cost_usd;
$$;

-- True the first time a kind of alert is raised today, false after that.
create or replace function public.instagram_mark_alert(p_kind text)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into instagram_usage_daily (day) values (instagram_today()) on conflict (day) do nothing;
  update instagram_usage_daily set alerts_sent = array_append(alerts_sent, p_kind)
  where day = instagram_today() and not (p_kind = any(alerts_sent));
  return found;
end;
$$;

-- Daily clean-up. Never touches a chat still waiting for a person.
create or replace function public.instagram_purge()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_cutoff timestamptz;
  v_messages integer;
  v_threads integer;
begin
  select now() - make_interval(days => retention_days) into strict v_cutoff
  from instagram_bot_settings;

  delete from instagram_messages m
  using instagram_threads t
  where t.id = m.thread_id and t.status <> 'needs_human' and m.created_at < v_cutoff;
  get diagnostics v_messages = row_count;

  -- Nothing left in it: forget who they were, unless the bot is paused there.
  delete from instagram_threads t
  where t.status <> 'needs_human'
    and t.created_at < v_cutoff
    and not (t.status = 'human' and (t.paused_until is null or t.paused_until > now()))
    and not exists (select 1 from instagram_messages m where m.thread_id = t.id);
  get diagnostics v_threads = row_count;

  delete from instagram_oauth_states where expires_at < now() - interval '1 day';

  return jsonb_build_object('messages', v_messages, 'threads', v_threads);
end;
$$;

-- Worker only.
do $$
declare f regprocedure;
begin
  for f in
    select p.oid::regprocedure from pg_proc p
    where p.pronamespace = 'public'::regnamespace and p.proname in (
      'instagram_today', 'instagram_record_customer_message', 'instagram_turn_block',
      'instagram_claim_turn', 'instagram_begin_send', 'instagram_hand_off',
      'instagram_apply_teammate_reply', 'instagram_finish_send', 'instagram_record_echo',
      'instagram_record_usage', 'instagram_mark_alert', 'instagram_purge'
    )
  loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end;
$$;

-- ============================================
-- 10. ASK AI: TOTALS ONLY
-- ============================================
-- No usernames, Instagram IDs or message text.
create or replace view analytics.instagram_daily as
select
  u.day,
  date_trunc('month', u.day)::date as month,
  u.messages_in,
  u.replies_sent,
  u.drafts,
  u.hand_offs,
  u.hand_off_reasons,
  u.cost_usd
from public.instagram_usage_daily u;

grant select on analytics.instagram_daily to analytics_ro;
