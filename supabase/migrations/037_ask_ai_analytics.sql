-- 037_ask_ai_analytics.sql
-- Read-only Ask AI analytics layer for the BGC Admin app.
--
-- Creates:
--   1. Private `analytics` schema (not exposed to PostgREST) + `analytics_ro`
--      NOLOGIN role with SELECT-only privileges on `analytics.*` views and zero
--      access to `public`, `auth`, `storage`, or internal operational tables.
--   2. Curated read-only views in `analytics.*` that encode BGC business
--      invariants (IST dates, abandoned Razorpay hold detection, active paying
--      Guild members vs Community Host perks, void-free finance ledger, paise
--      to INR conversions, lent-out game status) and omit raw phone/email PII.
--   3. `public.run_analytics_sql(text, integer)` — STABLE, SECURITY DEFINER,
--      owned by `analytics_ro`, search_path pinned to `analytics, pg_temp`,
--      5s statement timeout, callable only by `service_role`.
--   4. `public.ai_usage_daily`, `public.ai_analytics_logs`, and atomic
--      `public.ai_record_usage(...)` RPC to enforce the 10k free daily
--      Cloudflare Workers AI neuron budget.

-- ============================================================================
-- 1. PRIVATE ANALYTICS SCHEMA & READ-ONLY ROLE
-- ============================================================================

create schema if not exists analytics;

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'analytics_ro') then
    create role analytics_ro nologin noinherit;
  end if;
end $$;

-- Allow postgres (migration runner) to transfer function ownership to analytics_ro.
grant analytics_ro to postgres;

-- Lock down privileges: analytics_ro can only use and SELECT from the private analytics schema.
revoke all on schema analytics from public, anon, authenticated;
grant usage on schema analytics to analytics_ro;

-- ============================================================================
-- 2. CURATED READ-ONLY VIEWS IN `analytics` SCHEMA (ZERO RAW PHONE / EMAIL)
-- ============================================================================

create or replace view analytics.events as
select
  e.id,
  e.name,
  e.description,
  e.date,
  e.end_date,
  e.is_all_day,
  e.ends_at,
  (e.ends_at >= now()) as is_upcoming,
  (e.date at time zone 'Asia/Kolkata')::date as event_date_ist,
  date_trunc('month', e.date at time zone 'Asia/Kolkata')::date as event_month_ist,
  trim(to_char(e.date at time zone 'Asia/Kolkata', 'Day')) as event_day_of_week_ist,
  nullif(btrim(e.venue_name), '') as venue_name,
  nullif(btrim(e.venue_area), '') as venue_area,
  e.price as price_inr,
  e.capacity,
  e.price_includes,
  e.is_published,
  e.is_collaboration,
  e.externally_managed,
  e.guild_path_exclusive,
  e.replay_pass_free,
  e.custom_questions,
  e.created_at
from public.events e;

create or replace view analytics.users as
select
  u.id,
  nullif(btrim(u.name), '') as name,
  u.is_community_host,
  u.community_host_since,
  u.source,
  u.first_registered_at,
  (u.first_registered_at at time zone 'Asia/Kolkata')::date as first_registered_date_ist,
  u.last_registered_at,
  (u.last_registered_at at time zone 'Asia/Kolkata')::date as last_registered_date_ist
from public.users u;

create or replace view analytics.registrations as
select
  r.id,
  r.event_id,
  r.user_id,
  nullif(btrim(r.name), '') as name,
  r.seats,
  r.total_amount as total_amount_inr,
  r.credits_applied as credits_applied_inr,
  r.discount_applied,
  r.guild_member_id,
  r.promo_id,
  r.promo_uses_consumed,
  r.plus_ones_consumed,
  r.is_community_host,
  r.payment_status,
  r.payment_provider,
  r.payment_method,
  r.paid_at,
  r.payment_expires_at,
  r.cancellation_reason,
  (
    r.payment_status = 'cancelled'
    and r.razorpay_payment_id is null
    and coalesce(r.source, '') <> 'admin'
    and r.cancellation_reason in ('payment_expired', 'payment_failed', 'user')
  ) as is_abandoned_checkout,
  (
    r.payment_status = 'cancelled'
    and not (
      r.razorpay_payment_id is null
      and coalesce(r.source, '') <> 'admin'
      and r.cancellation_reason in ('payment_expired', 'payment_failed', 'user')
    )
  ) as is_real_cancellation,
  round(coalesce(r.convenience_fee_paise, 0) / 100.0, 2) as convenience_fee_inr,
  r.refund_status,
  round(coalesce(r.refunded_amount_paise, 0) / 100.0, 2) as refunded_amount_inr,
  r.source,
  r.custom_answers,
  r.created_at,
  (r.created_at at time zone 'Asia/Kolkata')::date as created_date_ist
from public.registrations r;

create or replace view analytics.guild_plans as
select
  p.id,
  p.tier,
  p.kind,
  p.version,
  p.name,
  p.price_inr,
  p.term_months,
  p.event_discount_percent,
  p.tag_along_kind,
  p.tag_along_seats,
  p.tag_along_percent,
  p.replay_discount_percent,
  p.replay_discount_max_inr,
  p.seat_discount_cap_inr,
  p.on_sale,
  p.first_on_sale_at,
  p.badge,
  p.created_at
from public.guild_plans p;

create or replace view analytics.guild_members as
select
  m.id,
  m.user_id,
  m.plan_id,
  p.name as plan_name,
  p.version as plan_version,
  m.tier,
  m.amount as amount_inr,
  m.credits_applied as credits_applied_inr,
  m.status,
  m.starts_at,
  m.expires_at,
  case when m.never_expires then null else m.expires_at end as expires_at_display,
  m.never_expires,
  (m.never_expires or coalesce(m.source, '') = 'community_host') as is_host_perk,
  (
    m.status = 'cancelled'
    and m.razorpay_payment_id is null
    and coalesce(m.source, '') <> 'admin'
    and m.cancellation_reason in ('payment_expired', 'payment_failed', 'user')
  ) as is_abandoned_checkout,
  (
    m.status = 'paid'
    and m.expires_at >= (now() at time zone 'Asia/Kolkata')::date
  ) as is_active_now,
  (
    m.status = 'paid'
    and m.expires_at >= (now() at time zone 'Asia/Kolkata')::date
    and not m.never_expires
    and coalesce(m.source, '') <> 'community_host'
  ) as is_active_paid_now,
  m.plus_ones_used,
  m.payment_provider,
  m.payment_method,
  m.paid_at,
  m.source,
  m.cancellation_reason,
  round(coalesce(m.convenience_fee_paise, 0) / 100.0, 2) as convenience_fee_inr,
  m.refund_status,
  round(coalesce(m.refunded_amount_paise, 0) / 100.0, 2) as refunded_amount_inr,
  m.created_at,
  (m.created_at at time zone 'Asia/Kolkata')::date as created_date_ist
from public.guild_path_members m
left join public.guild_plans p on p.id = m.plan_id;

create or replace view analytics.finance_accounts as
select
  a.id,
  a.name,
  a.account_type,
  a.system_role,
  a.is_active,
  a.is_default
from public.finance_accounts a;

create or replace view analytics.finance_categories as
select
  c.id,
  c.name,
  c.transaction_type,
  c.is_active
from public.finance_categories c;

-- Pre-filters voided_at IS NULL so voided entries can never pollute P&L totals.
create or replace view analytics.finance_transactions as
select
  t.id,
  t.transaction_type,
  (t.transaction_type in ('income', 'expense')) as is_operating,
  t.occurred_on,
  date_trunc('month', t.occurred_on)::date as occurred_month,
  t.amount as amount_inr,
  t.title,
  t.category_id,
  c.name as category_name,
  t.from_account_id,
  fa.name as from_account_name,
  t.to_account_id,
  ta.name as to_account_name,
  t.payment_method,
  t.event_id,
  t.registration_id,
  t.guild_member_id,
  t.corporate_event_id,
  t.game_id,
  t.source,
  t.notes,
  t.created_at
from public.finance_transactions t
left join public.finance_categories c on c.id = t.category_id
left join public.finance_accounts fa on fa.id = t.from_account_id
left join public.finance_accounts ta on ta.id = t.to_account_id
where t.voided_at is null;

create or replace view analytics.leads as
select
  l.id,
  l.event_id,
  nullif(btrim(l.name), '') as name,
  l.seats,
  l.last_step,
  l.checkout_amount_inr,
  l.payment_error,
  l.source,
  l.waitlist_at,
  (l.waitlist_at is not null) as is_waitlist,
  l.converted_at,
  (l.converted_at is not null) as is_converted,
  l.registration_id,
  l.junk_at,
  (l.junk_at is not null) as is_junk,
  (
    l.converted_at is null
    and l.junk_at is null
    and l.waitlist_at is null
    and not exists (
      select 1
      from public.registrations r
      where r.phone = l.phone
        and r.event_id = l.event_id
        and r.payment_status <> 'cancelled'
    )
  ) as is_open_dropoff,
  l.created_at,
  (l.created_at at time zone 'Asia/Kolkata')::date as created_date_ist,
  l.updated_at
from public.leads l;

create or replace view analytics.user_credits as
select
  c.id,
  c.user_id,
  c.amount as amount_inr,
  c.reason,
  c.registration_id,
  c.guild_member_id,
  c.note,
  c.created_at,
  (c.created_at at time zone 'Asia/Kolkata')::date as created_date_ist
from public.user_credits c;

create or replace view analytics.user_promos as
select
  p.id,
  p.user_id,
  p.remaining_uses,
  p.max_event_price as max_event_price_inr,
  p.expires_at,
  (
    p.remaining_uses > 0
    and (p.expires_at is null or p.expires_at >= (now() at time zone 'Asia/Kolkata')::date)
  ) as is_active_now,
  p.notes,
  p.created_at
from public.user_promos p;

create or replace view analytics.games as
select
  g.id,
  g.title,
  g.player_count,
  g.max_players,
  g.avg_rating,
  g.weight,
  g.complexity,
  g.play_time,
  g.max_play_time,
  g.length,
  nullif(btrim(g.owned_by), '') as owned_by,
  nullif(btrim(g.currently_with), '') as currently_with,
  (
    nullif(btrim(coalesce(g.currently_with, '')), '') is not null
    and lower(btrim(coalesce(g.currently_with, ''))) <> 'bgc'
    and lower(btrim(coalesce(g.currently_with, ''))) is distinct from lower(btrim(coalesce(g.owned_by, '')))
  ) as is_lent_out,
  g.held_since
from public.games g;

create or replace view analytics.corporate_events as
select
  c.id,
  c.company_name,
  c.companies,
  c.title,
  c.event_date,
  date_trunc('month', c.event_date)::date as event_month,
  c.headcount,
  c.is_published,
  c.created_at
from public.corporate_events c;

create or replace view analytics.payment_orders as
select
  o.id,
  o.entity_type,
  o.registration_id,
  o.guild_member_id,
  o.manual_link_id,
  o.user_id,
  o.channel,
  round(o.amount_paise / 100.0, 2) as amount_inr,
  o.status,
  o.expires_at,
  o.created_at,
  (o.created_at at time zone 'Asia/Kolkata')::date as created_date_ist
from public.payment_orders o;

create or replace view analytics.manual_payment_links as
select
  m.id,
  m.title,
  round(m.amount_paise / 100.0, 2) as amount_inr,
  round(coalesce(m.convenience_fee_paise, 0) / 100.0, 2) as convenience_fee_inr,
  round(coalesce(m.refunded_amount_paise, 0) / 100.0, 2) as refunded_amount_inr,
  m.category_id,
  c.name as category_name,
  m.event_id,
  m.corporate_event_id,
  m.customer_name,
  m.status,
  m.payment_method,
  m.refund_status,
  m.paid_at,
  m.expires_at,
  m.created_at
from public.manual_payment_links m
left join public.finance_categories c on c.id = m.category_id;

create or replace view analytics.razorpay_payments as
select
  p.id,
  p.payment_order_id,
  p.razorpay_payment_id,
  p.entity_type,
  p.registration_id,
  p.guild_member_id,
  p.manual_link_id,
  round(p.amount_paise / 100.0, 2) as amount_inr,
  round(coalesce(p.convenience_fee_paise, 0) / 100.0, 2) as convenience_fee_inr,
  round(coalesce(p.fee_paise, 0) / 100.0, 2) as fee_inr,
  round(coalesce(p.tax_paise, 0) / 100.0, 2) as tax_inr,
  round(coalesce(p.amount_refunded_paise, 0) / 100.0, 2) as amount_refunded_inr,
  p.status,
  p.method,
  p.bank,
  p.wallet,
  p.card_network,
  p.refund_status,
  p.error_code,
  p.error_reason,
  p.needs_attention,
  p.attention_reason,
  p.settlement_id,
  p.captured_at,
  p.created_at,
  (p.created_at at time zone 'Asia/Kolkata')::date as created_date_ist
from public.razorpay_payments p;

create or replace view analytics.razorpay_refunds as
select
  r.id,
  r.razorpay_refund_id,
  r.razorpay_payment_id,
  r.registration_id,
  r.guild_member_id,
  r.manual_link_id,
  round(r.amount_paise / 100.0, 2) as amount_inr,
  r.speed_requested,
  r.speed_processed,
  r.status,
  r.reason,
  r.processed_at,
  r.created_at
from public.razorpay_refunds r;

create or replace view analytics.razorpay_settlements as
select
  s.id,
  s.razorpay_settlement_id,
  s.utr,
  s.status,
  round(s.gross_paise / 100.0, 2) as gross_inr,
  round(s.fee_paise / 100.0, 2) as fee_inr,
  round(s.tax_paise / 100.0, 2) as tax_inr,
  round(s.refund_paise / 100.0, 2) as refund_inr,
  round(s.net_paise / 100.0, 2) as net_inr,
  s.settled_at,
  s.reconciled_at,
  s.created_at
from public.razorpay_settlements s;

create or replace view analytics.razorpay_disputes as
select
  d.id,
  d.razorpay_dispute_id,
  d.razorpay_payment_id,
  d.registration_id,
  d.guild_member_id,
  d.manual_link_id,
  round(d.amount_paise / 100.0, 2) as amount_inr,
  d.status,
  d.reason_code,
  d.phase,
  d.respond_by,
  d.created_at
from public.razorpay_disputes d;

create or replace view analytics.replay_pass_claims as
select
  c.id,
  c.event_id,
  c.registration_id,
  c.is_purchaser,
  c.claimed_at
from public.replay_pass_claims c;

create or replace view analytics.tournaments as
select
  t.id,
  t.event_id,
  t.name,
  t.format,
  t.status,
  t.config,
  t.is_public,
  t.created_at
from public.tournaments t;

create or replace view analytics.tournament_games as
select
  tg.id,
  tg.tournament_id,
  tg.game_id,
  g.title as game_title,
  tg.copies,
  tg.min_players,
  tg.max_players,
  tg.scoring_type,
  tg.display_order
from public.tournament_games tg
left join public.games g on g.id = tg.game_id;

create or replace view analytics.tournament_players as
select
  tp.id,
  tp.tournament_id,
  tp.user_id,
  tp.registration_id,
  tp.seat_index,
  tp.display_name,
  tp.source,
  tp.seed,
  tp.is_active,
  tp.created_at
from public.tournament_players tp;

create or replace view analytics.tournament_rounds as
select
  tr.id,
  tr.tournament_id,
  tr.round_number,
  tr.status,
  tr.meta,
  tr.created_at
from public.tournament_rounds tr;

create or replace view analytics.tournament_tables as
select
  tt.id,
  tt.tournament_id,
  tt.round_id,
  tt.tournament_game_id,
  tt.table_number,
  tt.copy_number,
  tt.scored_at,
  tt.meta,
  tt.created_at
from public.tournament_tables tt;

create or replace view analytics.tournament_table_players as
select
  ttp.id,
  ttp.tournament_id,
  ttp.round_id,
  ttp.table_id,
  ttp.player_id,
  ttp.raw_vp,
  ttp.manual_rank,
  ttp.is_winner,
  ttp.team_label,
  ttp.effective_vp,
  ttp.table_rank,
  ttp.bonus_awarded,
  ttp.round_score
from public.tournament_table_players ttp;

grant select on all tables in schema analytics to analytics_ro;

-- ============================================================================
-- 3. READ-ONLY SQL EXECUTION RPC (OWNED BY `analytics_ro`)
-- ============================================================================
-- `analytics.exec_sql` is STABLE, SECURITY DEFINER, owned by `analytics_ro`,
-- with search_path pinned to `analytics, pg_temp` and 5s statement timeout.
-- `public.run_analytics_sql` is a thin PostgREST-callable wrapper granted ONLY
-- to `service_role` that delegates straight into `analytics.exec_sql`, so the
-- dynamic SQL always executes with `analytics_ro`'s SELECT-only privileges on
-- `analytics.*` views and zero access to `public`, `auth`, or `storage`.

create or replace function analytics.exec_sql(
  p_sql text,
  p_max_rows integer default 500
)
returns jsonb
language plpgsql
stable
security definer
set search_path = analytics, pg_temp
set statement_timeout = '5000ms'
as $$
declare
  v_clean text;
  v_no_strings text;
  v_limit integer := greatest(1, least(coalesce(p_max_rows, 500), 500));
  v_start timestamptz := clock_timestamp();
  v_raw json;
  v_rows json;
  v_columns text[] := '{}'::text[];
  v_fetched integer := 0;
  v_truncated boolean := false;
  v_duration_ms integer;
begin
  if p_sql is null or char_length(btrim(p_sql)) = 0 then
    raise exception 'ANALYTICS_SQL_EMPTY';
  end if;

  if char_length(p_sql) > 4000 then
    raise exception 'ANALYTICS_SQL_TOO_LONG';
  end if;

  -- Trim whitespace and allow at most a single trailing semicolon.
  v_clean := regexp_replace(btrim(p_sql), ';\s*$', '');

  -- Strip single-quoted string literals before structural keyword checks so
  -- searches like ILIKE '%Drop-in%' or '%Update%' never false-positive.
  v_no_strings := regexp_replace(v_clean, '''([^'']|'''')*''', '''''', 'g');

  if position(';' in v_no_strings) > 0 then
    raise exception 'ANALYTICS_SQL_MULTI_STATEMENT';
  end if;

  if v_no_strings ~ '(--|/\*|\*/)' then
    raise exception 'ANALYTICS_SQL_COMMENTS_NOT_ALLOWED';
  end if;

  if v_no_strings !~* '^(select|with)\s' then
    raise exception 'ANALYTICS_SQL_SELECT_ONLY';
  end if;

  if v_no_strings ~* '\m(insert|update|delete|merge|drop|alter|create|truncate|grant|revoke|copy|call|execute|prepare|deallocate|vacuum|reindex|cluster|listen|notify|set_config|pg_sleep|pg_read_file|pg_read_binary_file|pg_ls_dir|pg_stat_file|pg_terminate_backend|pg_cancel_backend|dblink|lo_import|lo_export|lo_unlink)\M' then
    raise exception 'ANALYTICS_SQL_FORBIDDEN_KEYWORD';
  end if;

  -- Fetch v_limit + 1 rows in one pass to detect truncation while preserving
  -- exact SELECT column order via row_to_json().
  execute format(
    'select coalesce(json_agg(row_to_json(_lim)), ''[]''::json) from (select * from (%s) as _src limit %s) as _lim',
    v_clean,
    v_limit + 1
  ) into v_raw;

  v_fetched := coalesce(json_array_length(v_raw), 0);
  v_truncated := v_fetched > v_limit;

  if v_truncated then
    select coalesce(json_agg(t.el order by t.ord), '[]'::json)
    into v_rows
    from json_array_elements(v_raw) with ordinality as t(el, ord)
    where t.ord <= v_limit;
  else
    v_rows := coalesce(v_raw, '[]'::json);
  end if;

  if coalesce(json_array_length(v_rows), 0) > 0 then
    select coalesce(array_agg(k order by ord), '{}'::text[])
    into v_columns
    from json_object_keys(v_rows -> 0) with ordinality as t(k, ord);
  end if;

  v_duration_ms := greatest(0, floor(extract(epoch from (clock_timestamp() - v_start)) * 1000)::integer);

  return json_build_object(
    'rows', v_rows,
    'columns', to_json(v_columns),
    'row_count', coalesce(json_array_length(v_rows), 0),
    'truncated', v_truncated,
    'duration_ms', v_duration_ms
  )::jsonb;
end;
$$;

-- Temporarily grant CREATE on `analytics` only to transfer function ownership,
-- then immediately revoke it so `analytics_ro` remains strictly SELECT-only.
grant create on schema analytics to analytics_ro;
alter function analytics.exec_sql(text, integer) owner to analytics_ro;
revoke create on schema analytics from analytics_ro;

revoke all on function analytics.exec_sql(text, integer) from public, anon, authenticated;
grant execute on function analytics.exec_sql(text, integer) to postgres, service_role;

create or replace function public.run_analytics_sql(
  p_sql text,
  p_max_rows integer default 500
)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select analytics.exec_sql(p_sql, p_max_rows);
$$;

revoke all on function public.run_analytics_sql(text, integer) from public, anon, authenticated;
grant execute on function public.run_analytics_sql(text, integer) to service_role;

-- ============================================================================
-- 4. DAILY NEURON BUDGET LEDGER & AUDIT LOGS (WORKER-ONLY)
-- ============================================================================

create table if not exists public.ai_usage_daily (
  utc_day date primary key,
  neurons_used integer not null default 0 check (neurons_used >= 0),
  input_tokens integer not null default 0 check (input_tokens >= 0),
  output_tokens integer not null default 0 check (output_tokens >= 0),
  request_count integer not null default 0 check (request_count >= 0),
  updated_at timestamptz not null default now()
);

create table if not exists public.ai_analytics_logs (
  id uuid primary key default gen_random_uuid(),
  admin_email text not null,
  question text not null,
  model text not null,
  reasoning_effort text not null,
  sql_queries jsonb not null default '[]'::jsonb,
  status text not null check (status in ('ok', 'unsupported', 'error', 'budget_exceeded')),
  error_message text,
  input_tokens integer not null default 0 check (input_tokens >= 0),
  output_tokens integer not null default 0 check (output_tokens >= 0),
  neurons_used integer not null default 0 check (neurons_used >= 0),
  duration_ms integer not null default 0 check (duration_ms >= 0),
  created_at timestamptz not null default now()
);

create index if not exists ai_analytics_logs_created_at_idx
  on public.ai_analytics_logs (created_at desc);

alter table public.ai_usage_daily enable row level security;
alter table public.ai_analytics_logs enable row level security;

-- Explicit grants per AGENTS.md (Worker-only: service_role + authenticated, zero anon).
revoke all on public.ai_usage_daily from anon;
revoke all on public.ai_analytics_logs from anon;
grant all on public.ai_usage_daily to authenticated, service_role;
grant all on public.ai_analytics_logs to authenticated, service_role;

create or replace function public.ai_record_usage(
  p_utc_day date,
  p_neurons integer,
  p_input_tokens integer,
  p_output_tokens integer,
  p_requests integer default 1
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row public.ai_usage_daily%rowtype;
begin
  insert into public.ai_usage_daily (
    utc_day,
    neurons_used,
    input_tokens,
    output_tokens,
    request_count,
    updated_at
  )
  values (
    p_utc_day,
    greatest(0, coalesce(p_neurons, 0)),
    greatest(0, coalesce(p_input_tokens, 0)),
    greatest(0, coalesce(p_output_tokens, 0)),
    greatest(0, coalesce(p_requests, 0)),
    now()
  )
  on conflict (utc_day) do update
  set
    neurons_used = public.ai_usage_daily.neurons_used + greatest(0, coalesce(p_neurons, 0)),
    input_tokens = public.ai_usage_daily.input_tokens + greatest(0, coalesce(p_input_tokens, 0)),
    output_tokens = public.ai_usage_daily.output_tokens + greatest(0, coalesce(p_output_tokens, 0)),
    request_count = public.ai_usage_daily.request_count + greatest(0, coalesce(p_requests, 0)),
    updated_at = now()
  returning * into v_row;

  return to_jsonb(v_row);
end;
$$;

revoke all on function public.ai_record_usage(date, integer, integer, integer, integer) from public, anon, authenticated;
grant execute on function public.ai_record_usage(date, integer, integer, integer, integer) to service_role;
