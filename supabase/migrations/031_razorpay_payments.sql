-- 031_razorpay_payments.sql
-- Razorpay online payments, short-lived checkout holds, refunds, settlement
-- reconciliation, disputes, webhook idempotency, and exact decimal (paise)
-- finance ledger support.
--
-- Numbered 031 so it does not collide with 030_guild_plans.sql (Guild Path v2),
-- and written so it applies cleanly before or after 030_guild_plans.sql.

-- ============================================================================
-- 1. FINANCE ACCOUNTS, CATEGORIES & DECIMAL (PAISE) LEDGER MIGRATION
-- ============================================================================

alter table public.finance_accounts
  add column if not exists system_role text;

alter table public.finance_accounts
  drop constraint if exists finance_accounts_system_role_check;

alter table public.finance_accounts
  add constraint finance_accounts_system_role_check
  check (system_role is null or system_role in ('razorpay_clearing', 'primary_bank'));

create unique index if not exists finance_accounts_system_role_unique
  on public.finance_accounts (system_role)
  where system_role is not null;

-- Seed the Razorpay clearing account (holds unsettled online collections until
-- settlement.processed transfers net payouts to BGC's bank account).
insert into public.finance_accounts (name, account_type, is_active, is_default, system_role)
values ('Razorpay', 'organisation', true, false, 'razorpay_clearing')
on conflict (lower(name)) do update
  set system_role = coalesce(public.finance_accounts.system_role, 'razorpay_clearing'),
      account_type = 'organisation',
      is_active = true,
      updated_at = now();

insert into public.finance_categories (name, transaction_type)
values
  ('Payment Gateway Fees', 'expense'),
  ('Disputes & Chargebacks', 'expense')
on conflict do nothing;

-- Migrate finance_transactions.amount and finance_import_batches.control_total
-- from integer rupees to exact numeric(12,2) so gateway fees, GST, refunds,
-- and bank settlements reconcile to the exact paise.
alter table public.finance_transactions
  alter column amount type numeric(12,2) using amount::numeric(12,2);

alter table public.finance_import_batches
  alter column control_total type numeric(12,2) using control_total::numeric(12,2);

alter table public.finance_transactions
  drop constraint if exists finance_transactions_source_check;

alter table public.finance_transactions
  add constraint finance_transactions_source_check
  check (source in (
    'manual',
    'registration',
    'guild',
    'import',
    'adjustment',
    'refund',
    'razorpay_fee',
    'razorpay_settlement',
    'razorpay_dispute'
  ));

-- Replace the integer finance_import_transactions RPC with a numeric(12,2) version.
drop function if exists public.finance_import_transactions(text, text, integer, text, jsonb);

create or replace function public.finance_import_transactions(
  p_source_name text,
  p_source_sha256 text,
  p_control_total numeric(12,2),
  p_imported_by text,
  p_rows jsonb
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  batch_id uuid;
begin
  if jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) < 1 then
    raise exception 'Finance import requires at least one row';
  end if;

  insert into public.finance_import_batches (
    source_name,
    source_sha256,
    row_count,
    control_total,
    imported_by
  ) values (
    p_source_name,
    p_source_sha256,
    jsonb_array_length(p_rows),
    p_control_total,
    p_imported_by
  )
  returning id into batch_id;

  insert into public.finance_transactions (
    transaction_type,
    occurred_on,
    amount,
    title,
    category_id,
    from_account_id,
    to_account_id,
    payment_method,
    event_id,
    registration_id,
    guild_member_id,
    corporate_event_id,
    game_id,
    notes,
    receipt_url,
    source,
    source_key,
    import_batch_id,
    source_row,
    created_by
  )
  select
    row.transaction_type,
    row.occurred_on,
    row.amount,
    row.title,
    row.category_id,
    row.from_account_id,
    row.to_account_id,
    row.payment_method,
    row.event_id,
    row.registration_id,
    row.guild_member_id,
    row.corporate_event_id,
    row.game_id,
    row.notes,
    row.receipt_url,
    'import',
    'import:' || p_source_sha256 || ':' || row.source_row::text,
    batch_id,
    row.source_row,
    p_imported_by
  from jsonb_to_recordset(p_rows) as row (
    transaction_type text,
    occurred_on date,
    amount numeric(12,2),
    title text,
    category_id uuid,
    from_account_id uuid,
    to_account_id uuid,
    payment_method text,
    event_id uuid,
    registration_id uuid,
    guild_member_id uuid,
    corporate_event_id uuid,
    game_id uuid,
    notes text,
    receipt_url text,
    source_row integer
  );

  return batch_id;
end;
$$;

revoke all on function public.finance_import_transactions(text, text, numeric, text, jsonb) from public;
revoke all on function public.finance_import_transactions(text, text, numeric, text, jsonb) from anon, authenticated;
grant execute on function public.finance_import_transactions(text, text, numeric, text, jsonb) to service_role;

-- ============================================================================
-- 2. REGISTRATIONS, GUILD PATH MEMBERS & USER CREDITS EXTENSIONS
-- ============================================================================

alter table public.registrations
  add column if not exists payment_provider text not null default 'manual',
  add column if not exists payment_expires_at timestamptz,
  add column if not exists cancellation_reason text,
  add column if not exists razorpay_payment_id text,
  add column if not exists convenience_fee_paise integer not null default 0,
  add column if not exists refund_status text,
  add column if not exists refunded_amount_paise integer not null default 0;

alter table public.registrations
  drop constraint if exists registrations_payment_provider_check,
  add constraint registrations_payment_provider_check
    check (payment_provider in ('manual', 'razorpay'));

alter table public.registrations
  drop constraint if exists registrations_cancellation_reason_check,
  add constraint registrations_cancellation_reason_check
    check (cancellation_reason is null or cancellation_reason in ('admin', 'user', 'payment_expired', 'payment_failed'));

alter table public.registrations
  drop constraint if exists registrations_convenience_fee_paise_check,
  add constraint registrations_convenience_fee_paise_check
    check (convenience_fee_paise >= 0);

alter table public.registrations
  drop constraint if exists registrations_refund_status_check,
  add constraint registrations_refund_status_check
    check (refund_status is null or refund_status in ('credit', 'refund_pending', 'partial_refund', 'full_refund'));

alter table public.registrations
  drop constraint if exists registrations_refunded_amount_paise_check,
  add constraint registrations_refunded_amount_paise_check
    check (refunded_amount_paise >= 0);

create index if not exists registrations_pending_expiry_idx
  on public.registrations (payment_expires_at)
  where payment_status = 'pending' and payment_expires_at is not null;

create index if not exists registrations_razorpay_payment_id_idx
  on public.registrations (razorpay_payment_id)
  where razorpay_payment_id is not null;

alter table public.guild_path_members
  add column if not exists payment_provider text not null default 'manual',
  add column if not exists payment_expires_at timestamptz,
  add column if not exists cancellation_reason text,
  add column if not exists razorpay_payment_id text,
  add column if not exists convenience_fee_paise integer not null default 0,
  add column if not exists credits_applied integer not null default 0,
  add column if not exists refund_status text,
  add column if not exists refunded_amount_paise integer not null default 0,
  add column if not exists email_status text,
  add column if not exists email_sent_at timestamptz,
  add column if not exists email_error text,
  add column if not exists created_at timestamptz not null default now();

alter table public.guild_path_members
  drop constraint if exists guild_path_members_payment_provider_check,
  add constraint guild_path_members_payment_provider_check
    check (payment_provider in ('manual', 'razorpay'));

alter table public.guild_path_members
  drop constraint if exists guild_path_members_cancellation_reason_check,
  add constraint guild_path_members_cancellation_reason_check
    check (cancellation_reason is null or cancellation_reason in ('admin', 'user', 'payment_expired', 'payment_failed'));

alter table public.guild_path_members
  drop constraint if exists guild_path_members_convenience_fee_paise_check,
  add constraint guild_path_members_convenience_fee_paise_check
    check (convenience_fee_paise >= 0);

alter table public.guild_path_members
  drop constraint if exists guild_path_members_credits_applied_check,
  add constraint guild_path_members_credits_applied_check
    check (credits_applied >= 0);

alter table public.guild_path_members
  drop constraint if exists guild_path_members_refund_status_check,
  add constraint guild_path_members_refund_status_check
    check (refund_status is null or refund_status in ('credit', 'refund_pending', 'partial_refund', 'full_refund'));

alter table public.guild_path_members
  drop constraint if exists guild_path_members_refunded_amount_paise_check,
  add constraint guild_path_members_refunded_amount_paise_check
    check (refunded_amount_paise >= 0);

alter table public.guild_path_members
  drop constraint if exists guild_path_members_email_status_check,
  add constraint guild_path_members_email_status_check
    check (email_status is null or email_status in ('sending', 'sent', 'failed'));

create index if not exists guild_members_pending_expiry_idx
  on public.guild_path_members (payment_expires_at)
  where status = 'pending' and payment_expires_at is not null;

create index if not exists guild_members_razorpay_payment_id_idx
  on public.guild_path_members (razorpay_payment_id)
  where razorpay_payment_id is not null;

-- Expand user_credits reasons for expired hold release and guild cancellations.
alter table public.user_credits
  drop constraint if exists user_credits_reason_check;

alter table public.user_credits
  add constraint user_credits_reason_check
  check (reason in (
    'cancellation',
    'cancellation_reversal',
    'registration_use',
    'guild_use',
    'admin_adjustment',
    'payment_expired_release',
    'guild_cancellation',
    'guild_cancellation_reversal'
  ));

create unique index if not exists user_credits_one_expired_release_per_reg
  on public.user_credits (registration_id)
  where reason = 'payment_expired_release' and registration_id is not null;

create unique index if not exists user_credits_one_expired_release_per_guild
  on public.user_credits (guild_member_id)
  where reason = 'payment_expired_release' and guild_member_id is not null;

create unique index if not exists user_credits_one_guild_cancellation_per_member
  on public.user_credits (guild_member_id)
  where reason = 'guild_cancellation' and guild_member_id is not null;

create unique index if not exists user_credits_one_guild_reversal_per_member
  on public.user_credits (guild_member_id)
  where reason = 'guild_cancellation_reversal' and guild_member_id is not null;

-- ============================================================================
-- 3. UPDATED FINANCE INCOME TRIGGERS (IST DATE + EXACT GROSS COLLECTED)
-- ============================================================================

create or replace function public.sync_registration_finance_income()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  income_category_id uuid;
  event_name text;
  actor text;
  gross_amount numeric(12,2);
  occurred_date date;
begin
  if new.payment_status = 'confirmed'
    and (new.total_amount > 0 or coalesce(new.convenience_fee_paise, 0) > 0)
    and (
      tg_op = 'INSERT'
      or old.payment_status is distinct from 'confirmed'
      or old.total_amount is distinct from new.total_amount
      or old.convenience_fee_paise is distinct from new.convenience_fee_paise
      or old.payment_account_id is distinct from new.payment_account_id
      or old.paid_at is distinct from new.paid_at
      or old.payment_method is distinct from new.payment_method
    )
  then
    if new.payment_account_id is null or new.paid_at is null or new.payment_method is null then
      raise exception 'Payment account, payment date, and payment method are required before confirming a paid registration';
    end if;

    select id into income_category_id
    from public.finance_categories
    where transaction_type = 'income' and name = 'Event registrations';

    select name into event_name from public.events where id = new.event_id;
    actor := coalesce(new.payment_recorded_by, 'system:registration');
    gross_amount := round((new.total_amount::numeric * 100 + coalesce(new.convenience_fee_paise, 0)) / 100.0, 2);

    -- Date-only strings written by the admin UI arrive as UTC midnight (00:00:00Z).
    -- Real capture timestamps (e.g. from Razorpay) have non-midnight UTC times and
    -- must be converted to Bangalore (Asia/Kolkata) calendar date.
    if new.paid_at = date_trunc('day', new.paid_at at time zone 'UTC') at time zone 'UTC' then
      occurred_date := (new.paid_at at time zone 'UTC')::date;
    else
      occurred_date := (new.paid_at at time zone 'Asia/Kolkata')::date;
    end if;

    insert into public.finance_transactions (
      transaction_type,
      occurred_on,
      amount,
      title,
      category_id,
      to_account_id,
      payment_method,
      event_id,
      registration_id,
      source,
      source_key,
      created_by,
      updated_by,
      voided_at,
      voided_by,
      void_reason
    ) values (
      'income',
      occurred_date,
      gross_amount,
      coalesce(event_name, 'Event') || ' — ' || new.name,
      income_category_id,
      new.payment_account_id,
      new.payment_method,
      new.event_id,
      new.id,
      'registration',
      'registration:' || new.id::text,
      actor,
      actor,
      null,
      null,
      null
    )
    on conflict (source_key) where source_key is not null
    do update set
      occurred_on = excluded.occurred_on,
      amount = excluded.amount,
      title = excluded.title,
      category_id = excluded.category_id,
      to_account_id = excluded.to_account_id,
      payment_method = excluded.payment_method,
      event_id = excluded.event_id,
      registration_id = excluded.registration_id,
      updated_by = excluded.updated_by,
      updated_at = now(),
      voided_at = null,
      voided_by = null,
      void_reason = null;
  end if;

  if tg_op = 'UPDATE'
    and old.payment_status = 'confirmed'
    and new.payment_status = 'pending'
  then
    update public.finance_transactions
    set
      voided_at = now(),
      voided_by = 'system:registration',
      void_reason = 'Registration payment moved back to pending',
      updated_by = 'system:registration',
      updated_at = now()
    where source_key = 'registration:' || new.id::text
      and voided_at is null;
  end if;

  return new;
end;
$$;

drop trigger if exists registrations_finance_income on public.registrations;
create trigger registrations_finance_income
after insert or update of payment_status, total_amount, convenience_fee_paise, payment_account_id, paid_at, payment_method, payment_recorded_by
on public.registrations
for each row execute function public.sync_registration_finance_income();

create or replace function public.sync_guild_finance_income()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  income_category_id uuid;
  member_name text;
  actor text;
  gross_amount numeric(12,2);
  occurred_date date;
begin
  if new.status = 'paid'
    and (new.amount > 0 or coalesce(new.convenience_fee_paise, 0) > 0)
    and (
      tg_op = 'INSERT'
      or old.status is distinct from 'paid'
      or old.amount is distinct from new.amount
      or old.convenience_fee_paise is distinct from new.convenience_fee_paise
      or old.payment_account_id is distinct from new.payment_account_id
      or old.paid_at is distinct from new.paid_at
      or old.payment_method is distinct from new.payment_method
    )
  then
    if new.payment_account_id is null or new.paid_at is null or new.payment_method is null then
      raise exception 'Payment account, payment date, and payment method are required before marking a paid Guild membership';
    end if;

    select id into income_category_id
    from public.finance_categories
    where transaction_type = 'income' and name = 'Guild Path';

    select name into member_name from public.users where id = new.user_id;
    actor := coalesce(new.payment_recorded_by, 'system:guild');
    gross_amount := round((new.amount::numeric * 100 + coalesce(new.convenience_fee_paise, 0)) / 100.0, 2);

    if new.paid_at = date_trunc('day', new.paid_at at time zone 'UTC') at time zone 'UTC' then
      occurred_date := (new.paid_at at time zone 'UTC')::date;
    else
      occurred_date := (new.paid_at at time zone 'Asia/Kolkata')::date;
    end if;

    insert into public.finance_transactions (
      transaction_type,
      occurred_on,
      amount,
      title,
      category_id,
      to_account_id,
      payment_method,
      guild_member_id,
      source,
      source_key,
      created_by,
      updated_by,
      voided_at,
      voided_by,
      void_reason
    ) values (
      'income',
      occurred_date,
      gross_amount,
      'Guild Path — ' || coalesce(member_name, initcap(new.tier)),
      income_category_id,
      new.payment_account_id,
      new.payment_method,
      new.id,
      'guild',
      'guild:' || new.id::text,
      actor,
      actor,
      null,
      null,
      null
    )
    on conflict (source_key) where source_key is not null
    do update set
      occurred_on = excluded.occurred_on,
      amount = excluded.amount,
      title = excluded.title,
      category_id = excluded.category_id,
      to_account_id = excluded.to_account_id,
      payment_method = excluded.payment_method,
      guild_member_id = excluded.guild_member_id,
      updated_by = excluded.updated_by,
      updated_at = now(),
      voided_at = null,
      voided_by = null,
      void_reason = null;
  end if;

  if tg_op = 'UPDATE'
    and old.status = 'paid'
    and new.status = 'pending'
  then
    update public.finance_transactions
    set
      voided_at = now(),
      voided_by = 'system:guild',
      void_reason = 'Guild payment moved back to pending',
      updated_by = 'system:guild',
      updated_at = now()
    where source_key = 'guild:' || new.id::text
      and voided_at is null;
  end if;

  return new;
end;
$$;

drop trigger if exists guild_members_finance_income on public.guild_path_members;
create trigger guild_members_finance_income
after insert or update of status, amount, convenience_fee_paise, payment_account_id, paid_at, payment_method, payment_recorded_by
on public.guild_path_members
for each row execute function public.sync_guild_finance_income();

-- ============================================================================
-- 4. RAZORPAY TABLES (ALL PRIVATE, RLS ON, EXPLICIT SERVICE_ROLE GRANTS)
-- ============================================================================

create table if not exists public.payment_orders (
  id uuid primary key default uuid_generate_v4(),
  entity_type text not null check (entity_type in ('registration', 'guild')),
  registration_id uuid references public.registrations(id) on delete cascade,
  guild_member_id uuid references public.guild_path_members(id) on delete cascade,
  user_id uuid references public.users(id) on delete set null,
  channel text not null check (channel in ('web', 'mcp', 'admin', 'pay_page', 'walk_in_qr')),
  razorpay_order_id text unique,
  razorpay_payment_link_id text unique,
  razorpay_payment_link_url text,
  razorpay_qr_id text unique,
  receipt text not null unique,
  amount_paise integer not null check (amount_paise > 0),
  currency text not null default 'INR',
  status text not null default 'created'
    check (status in ('created', 'attempted', 'paid', 'failed', 'expired', 'cancelled')),
  expires_at timestamptz not null,
  created_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint payment_orders_entity_fk_check check (
    (entity_type = 'registration' and registration_id is not null and guild_member_id is null)
    or
    (entity_type = 'guild' and guild_member_id is not null and registration_id is null)
  )
);

create index if not exists payment_orders_registration_id_idx
  on public.payment_orders (registration_id) where registration_id is not null;
create index if not exists payment_orders_guild_member_id_idx
  on public.payment_orders (guild_member_id) where guild_member_id is not null;
create index if not exists payment_orders_user_id_idx
  on public.payment_orders (user_id) where user_id is not null;
create index if not exists payment_orders_open_idx
  on public.payment_orders (status, created_at)
  where status in ('created', 'attempted');

create table if not exists public.razorpay_payments (
  id uuid primary key default uuid_generate_v4(),
  payment_order_id uuid references public.payment_orders(id) on delete set null,
  razorpay_payment_id text not null unique,
  razorpay_order_id text,
  entity_type text check (entity_type in ('registration', 'guild')),
  registration_id uuid references public.registrations(id) on delete set null,
  guild_member_id uuid references public.guild_path_members(id) on delete set null,
  amount_paise integer not null check (amount_paise >= 0),
  convenience_fee_paise integer not null default 0 check (convenience_fee_paise >= 0),
  currency text not null default 'INR',
  status text not null,
  method text,
  vpa text,
  bank text,
  wallet text,
  card_last4 text,
  card_network text,
  acquirer_rrn text,
  acquirer_upi_txn_id text,
  fee_paise integer,
  tax_paise integer,
  amount_refunded_paise integer not null default 0 check (amount_refunded_paise >= 0),
  refund_status text,
  error_code text,
  error_description text,
  error_source text,
  error_reason text,
  captured_at timestamptz,
  settlement_id text,
  needs_attention boolean not null default false,
  attention_reason text,
  raw_payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists razorpay_payments_order_fk_idx
  on public.razorpay_payments (payment_order_id) where payment_order_id is not null;
create index if not exists razorpay_payments_rzp_order_id_idx
  on public.razorpay_payments (razorpay_order_id) where razorpay_order_id is not null;
create index if not exists razorpay_payments_registration_id_idx
  on public.razorpay_payments (registration_id) where registration_id is not null;
create index if not exists razorpay_payments_guild_member_id_idx
  on public.razorpay_payments (guild_member_id) where guild_member_id is not null;
create index if not exists razorpay_payments_attention_idx
  on public.razorpay_payments (created_at desc) where needs_attention = true;
create index if not exists razorpay_payments_settlement_id_idx
  on public.razorpay_payments (settlement_id) where settlement_id is not null;

create table if not exists public.razorpay_refunds (
  id uuid primary key default uuid_generate_v4(),
  razorpay_refund_id text not null unique,
  razorpay_payment_id text not null references public.razorpay_payments(razorpay_payment_id) on delete restrict,
  registration_id uuid references public.registrations(id) on delete set null,
  guild_member_id uuid references public.guild_path_members(id) on delete set null,
  amount_paise integer not null check (amount_paise > 0),
  speed_requested text not null default 'normal' check (speed_requested in ('normal', 'optimum')),
  speed_processed text,
  status text not null default 'pending' check (status in ('pending', 'processed', 'failed')),
  reason text,
  initiated_by text not null,
  finance_transaction_id uuid references public.finance_transactions(id) on delete set null,
  processed_at timestamptz,
  raw_payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists razorpay_refunds_payment_id_idx
  on public.razorpay_refunds (razorpay_payment_id);
create index if not exists razorpay_refunds_registration_id_idx
  on public.razorpay_refunds (registration_id) where registration_id is not null;
create index if not exists razorpay_refunds_guild_member_id_idx
  on public.razorpay_refunds (guild_member_id) where guild_member_id is not null;
create index if not exists razorpay_refunds_finance_tx_idx
  on public.razorpay_refunds (finance_transaction_id) where finance_transaction_id is not null;

create table if not exists public.razorpay_settlements (
  id uuid primary key default uuid_generate_v4(),
  razorpay_settlement_id text not null unique,
  utr text,
  status text not null,
  gross_paise integer not null default 0,
  fee_paise integer not null default 0,
  tax_paise integer not null default 0,
  refund_paise integer not null default 0,
  net_paise integer not null default 0,
  settled_at timestamptz,
  fee_transaction_id uuid references public.finance_transactions(id) on delete set null,
  transfer_transaction_id uuid references public.finance_transactions(id) on delete set null,
  reconciled_at timestamptz,
  raw_payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists razorpay_settlements_settled_at_idx
  on public.razorpay_settlements (settled_at desc nulls last);
create index if not exists razorpay_settlements_fee_tx_idx
  on public.razorpay_settlements (fee_transaction_id) where fee_transaction_id is not null;
create index if not exists razorpay_settlements_transfer_tx_idx
  on public.razorpay_settlements (transfer_transaction_id) where transfer_transaction_id is not null;

create table if not exists public.razorpay_disputes (
  id uuid primary key default uuid_generate_v4(),
  razorpay_dispute_id text not null unique,
  razorpay_payment_id text not null,
  registration_id uuid references public.registrations(id) on delete set null,
  guild_member_id uuid references public.guild_path_members(id) on delete set null,
  amount_paise integer not null check (amount_paise >= 0),
  currency text not null default 'INR',
  status text not null,
  reason_code text,
  phase text,
  respond_by timestamptz,
  raw_payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists razorpay_disputes_payment_id_idx
  on public.razorpay_disputes (razorpay_payment_id);
create index if not exists razorpay_disputes_registration_id_idx
  on public.razorpay_disputes (registration_id) where registration_id is not null;
create index if not exists razorpay_disputes_guild_member_id_idx
  on public.razorpay_disputes (guild_member_id) where guild_member_id is not null;
create index if not exists razorpay_disputes_status_idx
  on public.razorpay_disputes (status, created_at desc);

create table if not exists public.razorpay_webhook_events (
  id uuid primary key default uuid_generate_v4(),
  event_id text not null unique,
  event_type text not null,
  entity_id text,
  status text not null default 'processing'
    check (status in ('processing', 'processed', 'ignored', 'failed')),
  error text,
  received_at timestamptz not null default now(),
  processed_at timestamptz
);

create index if not exists razorpay_webhook_events_received_idx
  on public.razorpay_webhook_events (received_at desc);

-- RLS & PostgREST grants (required for service_role access post-2026-10-30).
alter table public.payment_orders enable row level security;
alter table public.razorpay_payments enable row level security;
alter table public.razorpay_refunds enable row level security;
alter table public.razorpay_settlements enable row level security;
alter table public.razorpay_disputes enable row level security;
alter table public.razorpay_webhook_events enable row level security;

grant all on public.payment_orders to authenticated, service_role;
grant all on public.razorpay_payments to authenticated, service_role;
grant all on public.razorpay_refunds to authenticated, service_role;
grant all on public.razorpay_settlements to authenticated, service_role;
grant all on public.razorpay_disputes to authenticated, service_role;
grant all on public.razorpay_webhook_events to authenticated, service_role;

-- Supabase's default privileges still grant anon access on new public tables;
-- revoke explicitly so Worker-only payment tables are never exposed to anon.
revoke all on public.payment_orders from anon;
revoke all on public.razorpay_payments from anon;
revoke all on public.razorpay_refunds from anon;
revoke all on public.razorpay_settlements from anon;
revoke all on public.razorpay_disputes from anon;
revoke all on public.razorpay_webhook_events from anon;

-- ============================================================================
-- 5. ATOMIC SECURITY DEFINER RPCs
-- ============================================================================

-- 5.1 Release a single unpaid hold atomically (restoring seats, REPLAY claims,
-- promos, credits, and guild plus-ones).
create or replace function public.release_unpaid_hold(
  p_entity_type text,
  p_entity_id uuid,
  p_reason text default 'payment_expired'
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_reg record;
  v_gm record;
  v_member record;
  v_order_status text;
  v_plus_ones_restored integer := 0;
begin
  if p_entity_type not in ('registration', 'guild') then
    raise exception 'Invalid entity_type: %', p_entity_type;
  end if;

  v_order_status := case
    when p_reason = 'payment_expired' then 'expired'
    when p_reason = 'payment_failed' then 'failed'
    else 'cancelled'
  end;

  if p_entity_type = 'registration' then
    select * into v_reg
    from public.registrations
    where id = p_entity_id
    for update;

    if not found then
      return jsonb_build_object('released', false, 'reason', 'not_found');
    end if;

    if v_reg.payment_status <> 'pending' then
      return jsonb_build_object('released', false, 'reason', 'not_pending', 'status', v_reg.payment_status);
    end if;

    update public.registrations
    set payment_status = 'cancelled',
        payment_expires_at = null,
        cancellation_reason = p_reason
    where id = v_reg.id;

    update public.payment_orders
    set status = v_order_status,
        updated_at = now()
    where registration_id = v_reg.id
      and status in ('created', 'attempted');

    -- Release staked REPLAY pass claims
    delete from public.replay_pass_claims where registration_id = v_reg.id;

    -- Restore giveaway promo uses
    if v_reg.promo_id is not null and coalesce(v_reg.promo_uses_consumed, 0) > 0 then
      update public.user_promos
      set remaining_uses = remaining_uses + v_reg.promo_uses_consumed
      where id = v_reg.promo_id;
    end if;

    -- Restore user credits debited for this pending hold (idempotent via unique index)
    if v_reg.user_id is not null and coalesce(v_reg.credits_applied, 0) > 0 then
      insert into public.user_credits (user_id, amount, reason, registration_id, note)
      values (
        v_reg.user_id,
        v_reg.credits_applied,
        'payment_expired_release',
        v_reg.id,
        'Released unpaid checkout hold (' || p_reason || ')'
      )
      on conflict do nothing;
    end if;

    -- Restore guild tag-alongs / plus-ones (preferring exact guild_member_id from migration 030)
    if coalesce(v_reg.plus_ones_consumed, 0) > 0 and v_reg.user_id is not null then
      if v_reg.guild_member_id is not null then
        select id, plus_ones_used into v_member
        from public.guild_path_members
        where id = v_reg.guild_member_id
        for update;
      elsif v_reg.discount_applied in ('adventurer', 'pathfinder', 'guildmaster') then
        select id, plus_ones_used into v_member
        from public.guild_path_members
        where user_id = v_reg.user_id
          and status = 'paid'
          and tier = v_reg.discount_applied
        order by starts_at desc
        limit 1
        for update;
      end if;

      if found then
        v_plus_ones_restored := least(v_member.plus_ones_used, v_reg.plus_ones_consumed);
        update public.guild_path_members
        set plus_ones_used = greatest(0, plus_ones_used - v_reg.plus_ones_consumed)
        where id = v_member.id;
      end if;
    end if;

    return jsonb_build_object(
      'released', true,
      'entity_type', 'registration',
      'entity_id', v_reg.id,
      'credits_restored', coalesce(v_reg.credits_applied, 0),
      'promo_uses_restored', coalesce(v_reg.promo_uses_consumed, 0),
      'plus_ones_restored', v_plus_ones_restored
    );
  else
    select * into v_gm
    from public.guild_path_members
    where id = p_entity_id
    for update;

    if not found then
      return jsonb_build_object('released', false, 'reason', 'not_found');
    end if;

    if v_gm.status <> 'pending' then
      return jsonb_build_object('released', false, 'reason', 'not_pending', 'status', v_gm.status);
    end if;

    update public.guild_path_members
    set status = 'cancelled',
        payment_expires_at = null,
        cancellation_reason = p_reason
    where id = v_gm.id;

    update public.payment_orders
    set status = v_order_status,
        updated_at = now()
    where guild_member_id = v_gm.id
      and status in ('created', 'attempted');

    if v_gm.user_id is not null and coalesce(v_gm.credits_applied, 0) > 0 then
      insert into public.user_credits (user_id, amount, reason, guild_member_id, note)
      values (
        v_gm.user_id,
        v_gm.credits_applied,
        'payment_expired_release',
        v_gm.id,
        'Released unpaid Guild checkout hold (' || p_reason || ')'
      )
      on conflict do nothing;
    end if;

    return jsonb_build_object(
      'released', true,
      'entity_type', 'guild',
      'entity_id', v_gm.id,
      'credits_restored', coalesce(v_gm.credits_applied, 0)
    );
  end if;
end;
$$;

revoke all on function public.release_unpaid_hold(text, uuid, text) from public;
revoke all on function public.release_unpaid_hold(text, uuid, text) from anon, authenticated;
grant execute on function public.release_unpaid_hold(text, uuid, text) to service_role;

-- 5.2 Sweep all expired pending payment holds (called by 10-min cron and lazily on capacity reads).
create or replace function public.release_expired_payment_holds()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row record;
  v_count integer := 0;
  v_res jsonb;
begin
  for v_row in
    select id
    from public.registrations
    where payment_status = 'pending'
      and payment_expires_at is not null
      and payment_expires_at < now()
    order by payment_expires_at asc
    limit 100
  loop
    v_res := public.release_unpaid_hold('registration', v_row.id, 'payment_expired');
    if (v_res->>'released')::boolean then
      v_count := v_count + 1;
    end if;
  end loop;

  for v_row in
    select id
    from public.guild_path_members
    where status = 'pending'
      and payment_expires_at is not null
      and payment_expires_at < now()
    order by payment_expires_at asc
    limit 100
  loop
    v_res := public.release_unpaid_hold('guild', v_row.id, 'payment_expired');
    if (v_res->>'released')::boolean then
      v_count := v_count + 1;
    end if;
  end loop;

  return v_count;
end;
$$;

revoke all on function public.release_expired_payment_holds() from public;
revoke all on function public.release_expired_payment_holds() from anon, authenticated;
grant execute on function public.release_expired_payment_holds() to service_role;

-- 5.3 Atomically confirm a captured Razorpay payment (called by /api/payments/verify,
-- /api/payments/callback, webhooks, and admin reconcile — strictly idempotent).
create or replace function public.confirm_razorpay_payment(
  p_payment_order_id uuid,
  p_razorpay_payment_id text,
  p_razorpay_order_id text,
  p_amount_paise integer,
  p_finance_method text,
  p_raw_method text,
  p_vpa text,
  p_bank text,
  p_wallet text,
  p_card_last4 text,
  p_card_network text,
  p_acquirer_rrn text,
  p_acquirer_upi_txn_id text,
  p_fee_paise integer,
  p_tax_paise integer,
  p_captured_at timestamptz,
  p_raw_payload jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_order record;
  v_reg record;
  v_gm record;
  v_event record;
  v_clearing_account_id uuid;
  v_convenience_fee_paise integer := 0;
  v_taken integer;
  v_option_blocked boolean := false;
  v_q jsonb;
  v_opt jsonb;
  v_ans text;
  v_opt_cap integer;
  v_opt_taken integer;
  v_has_released_perks boolean := false;
  v_term_days integer;
  v_new_start date;
  v_new_end date;
begin
  -- Read order without locking first so we always acquire row locks in strict
  -- top-down order (events -> registrations/guild_path_members -> payment_orders
  -- -> razorpay_payments), matching release_unpaid_hold and preventing deadlocks.
  select * into v_order
  from public.payment_orders
  where id = p_payment_order_id;

  if not found then
    return jsonb_build_object('outcome', 'order_not_found', 'should_send_email', false);
  end if;

  if v_order.entity_type = 'registration' then
    select * into v_reg
    from public.registrations
    where id = v_order.registration_id;

    if not found then
      return jsonb_build_object('outcome', 'entity_not_found', 'should_send_email', false);
    end if;

    select * into v_event
    from public.events
    where id = v_reg.event_id
    for update;

    select * into v_reg
    from public.registrations
    where id = v_order.registration_id
    for update;
  else
    select * into v_gm
    from public.guild_path_members
    where id = v_order.guild_member_id
    for update;

    if not found then
      return jsonb_build_object('outcome', 'entity_not_found', 'should_send_email', false);
    end if;
  end if;

  select * into v_order
  from public.payment_orders
  where id = p_payment_order_id
  for update;

  -- Customer Fee Bearer: Razorpay may capture order_amount + method-specific convenience fee.
  -- Reject only if captured amount is LESS than our base order amount.
  if p_amount_paise < v_order.amount_paise then
    insert into public.razorpay_payments (
      payment_order_id, razorpay_payment_id, razorpay_order_id,
      entity_type, registration_id, guild_member_id,
      amount_paise, convenience_fee_paise, status, method,
      vpa, bank, wallet, card_last4, card_network,
      acquirer_rrn, acquirer_upi_txn_id, fee_paise, tax_paise,
      captured_at, needs_attention, attention_reason, raw_payload
    ) values (
      v_order.id, p_razorpay_payment_id, coalesce(p_razorpay_order_id, v_order.razorpay_order_id),
      v_order.entity_type, v_order.registration_id, v_order.guild_member_id,
      p_amount_paise, 0, 'captured', p_raw_method,
      p_vpa, p_bank, p_wallet, p_card_last4, p_card_network,
      p_acquirer_rrn, p_acquirer_upi_txn_id, p_fee_paise, p_tax_paise,
      coalesce(p_captured_at, now()), true, 'amount_mismatch', coalesce(p_raw_payload, '{}'::jsonb)
    )
    on conflict (razorpay_payment_id) do update set
      needs_attention = true,
      attention_reason = 'amount_mismatch',
      fee_paise = coalesce(excluded.fee_paise, public.razorpay_payments.fee_paise),
      tax_paise = coalesce(excluded.tax_paise, public.razorpay_payments.tax_paise),
      raw_payload = excluded.raw_payload,
      updated_at = now();

    return jsonb_build_object('outcome', 'amount_mismatch', 'should_send_email', false);
  end if;

  v_convenience_fee_paise := greatest(0, p_amount_paise - v_order.amount_paise);

  select id into v_clearing_account_id
  from public.finance_accounts
  where system_role = 'razorpay_clearing' and is_active = true
  limit 1;

  if v_clearing_account_id is null then
    raise exception 'Active Razorpay clearing finance account (system_role = razorpay_clearing) is missing';
  end if;

  -- Upsert payment record first so every captured payment is persisted regardless of outcome.
  insert into public.razorpay_payments (
    payment_order_id, razorpay_payment_id, razorpay_order_id,
    entity_type, registration_id, guild_member_id,
    amount_paise, convenience_fee_paise, status, method,
    vpa, bank, wallet, card_last4, card_network,
    acquirer_rrn, acquirer_upi_txn_id, fee_paise, tax_paise,
    captured_at, raw_payload
  ) values (
    v_order.id, p_razorpay_payment_id, coalesce(p_razorpay_order_id, v_order.razorpay_order_id),
    v_order.entity_type, v_order.registration_id, v_order.guild_member_id,
    p_amount_paise, v_convenience_fee_paise, 'captured', p_raw_method,
    p_vpa, p_bank, p_wallet, p_card_last4, p_card_network,
    p_acquirer_rrn, p_acquirer_upi_txn_id, p_fee_paise, p_tax_paise,
    coalesce(p_captured_at, now()), coalesce(p_raw_payload, '{}'::jsonb)
  )
  on conflict (razorpay_payment_id) do update set
    status = 'captured',
    method = coalesce(excluded.method, public.razorpay_payments.method),
    vpa = coalesce(excluded.vpa, public.razorpay_payments.vpa),
    bank = coalesce(excluded.bank, public.razorpay_payments.bank),
    wallet = coalesce(excluded.wallet, public.razorpay_payments.wallet),
    card_last4 = coalesce(excluded.card_last4, public.razorpay_payments.card_last4),
    card_network = coalesce(excluded.card_network, public.razorpay_payments.card_network),
    acquirer_rrn = coalesce(excluded.acquirer_rrn, public.razorpay_payments.acquirer_rrn),
    acquirer_upi_txn_id = coalesce(excluded.acquirer_upi_txn_id, public.razorpay_payments.acquirer_upi_txn_id),
    fee_paise = coalesce(excluded.fee_paise, public.razorpay_payments.fee_paise),
    tax_paise = coalesce(excluded.tax_paise, public.razorpay_payments.tax_paise),
    convenience_fee_paise = greatest(public.razorpay_payments.convenience_fee_paise, excluded.convenience_fee_paise),
    captured_at = coalesce(public.razorpay_payments.captured_at, excluded.captured_at),
    raw_payload = excluded.raw_payload,
    updated_at = now();

  if v_order.entity_type = 'registration' then
    if v_reg.payment_status = 'confirmed' then
      update public.payment_orders set status = 'paid', updated_at = now() where id = v_order.id;
      return jsonb_build_object(
        'outcome', 'already_confirmed',
        'entity_type', 'registration',
        'entity_id', v_reg.id,
        'should_send_email', false
      );
    end if;

    if v_reg.payment_status = 'cancelled' then
      -- Late authorization after hold expired (or admin cancelled while payment was in flight).
      -- Only auto-recover if cancelled strictly due to payment_expired AND no perks/credits
      -- were already returned to the user AND event/option capacity still has room.
      v_has_released_perks := (
        coalesce(v_reg.credits_applied, 0) > 0
        or coalesce(v_reg.promo_uses_consumed, 0) > 0
        or coalesce(v_reg.plus_ones_consumed, 0) > 0
        or v_reg.discount_applied = 'replay_pass'
      );

      if v_reg.cancellation_reason <> 'payment_expired' or v_has_released_perks then
        update public.razorpay_payments
        set needs_attention = true,
            attention_reason = case
              when v_reg.cancellation_reason <> 'payment_expired' then 'paid_after_cancel'
              else 'late_auth_perks_released'
            end,
            updated_at = now()
        where razorpay_payment_id = p_razorpay_payment_id;

        update public.payment_orders set status = 'paid', updated_at = now() where id = v_order.id;

        return jsonb_build_object(
          'outcome', 'needs_admin_review',
          'attention_reason', case
            when v_reg.cancellation_reason <> 'payment_expired' then 'paid_after_cancel'
            else 'late_auth_perks_released'
          end,
          'entity_type', 'registration',
          'entity_id', v_reg.id,
          'should_send_email', false
        );
      end if;

      -- Check overall capacity
      select coalesce(sum(seats), 0) into v_taken
      from public.registrations
      where event_id = v_reg.event_id
        and payment_status <> 'cancelled';

      if v_taken + v_reg.seats > v_event.capacity then
        v_option_blocked := true;
      end if;

      -- Check per-option capacities if overall capacity fits
      if not v_option_blocked and v_event.custom_questions is not null and v_reg.custom_answers is not null then
        for v_q in select * from jsonb_array_elements(v_event.custom_questions) loop
          if v_q ? 'options' and jsonb_typeof(v_q->'options') = 'array' then
            v_ans := v_reg.custom_answers->>(v_q->>'id');
            if v_ans is not null and v_ans <> '' then
              for v_opt in select * from jsonb_array_elements(v_q->'options') loop
                if v_opt->>'value' = v_ans and (v_opt ? 'capacity') and (v_opt->>'capacity') is not null then
                  v_opt_cap := (v_opt->>'capacity')::integer;
                  select coalesce(sum(seats), 0) into v_opt_taken
                  from public.registrations
                  where event_id = v_reg.event_id
                    and payment_status <> 'cancelled'
                    and custom_answers->>(v_q->>'id') = v_ans;
                  if v_opt_taken + v_reg.seats > v_opt_cap then
                    v_option_blocked := true;
                  end if;
                end if;
              end loop;
            end if;
          end if;
        end loop;
      end if;

      if v_option_blocked then
        -- Hold funds for manual admin review (admin can Squeeze in & Confirm or Refund).
        update public.razorpay_payments
        set needs_attention = true,
            attention_reason = 'late_auth_sold_out',
            updated_at = now()
        where razorpay_payment_id = p_razorpay_payment_id;

        update public.payment_orders set status = 'paid', updated_at = now() where id = v_order.id;

        return jsonb_build_object(
          'outcome', 'late_auth_sold_out',
          'attention_reason', 'late_auth_sold_out',
          'entity_type', 'registration',
          'entity_id', v_reg.id,
          'should_send_email', false
        );
      end if;
    end if;

    -- Confirm the registration (triggers sync_registration_finance_income atomically)
    update public.registrations
    set payment_status = 'confirmed',
        payment_expires_at = null,
        cancellation_reason = null,
        payment_provider = 'razorpay',
        razorpay_payment_id = p_razorpay_payment_id,
        convenience_fee_paise = v_convenience_fee_paise,
        payment_account_id = v_clearing_account_id,
        paid_at = coalesce(p_captured_at, now()),
        payment_method = p_finance_method,
        payment_recorded_by = 'system:razorpay',
        email_status = case when email is not null and email <> '' then 'sending' else email_status end
    where id = v_reg.id;

    update public.payment_orders
    set status = 'paid',
        updated_at = now()
    where id = v_order.id;

    -- Convert any open lead for this phone + event now that payment succeeded.
    update public.leads
    set converted_at = now(),
        registration_id = v_reg.id,
        updated_at = now()
    where phone = v_reg.phone
      and event_id = v_reg.event_id
      and converted_at is null
      and junk_at is null;

    return jsonb_build_object(
      'outcome', case when v_reg.payment_status = 'cancelled' then 'late_auth_confirmed' else 'confirmed' end,
      'entity_type', 'registration',
      'entity_id', v_reg.id,
      'convenience_fee_paise', v_convenience_fee_paise,
      'should_send_email', (v_reg.email is not null and v_reg.email <> '')
    );
  else
    if v_gm.status = 'paid' then
      update public.payment_orders set status = 'paid', updated_at = now() where id = v_order.id;
      return jsonb_build_object(
        'outcome', 'already_confirmed',
        'entity_type', 'guild',
        'entity_id', v_gm.id,
        'should_send_email', false
      );
    end if;

    if v_gm.status = 'cancelled' and (v_gm.cancellation_reason <> 'payment_expired' or coalesce(v_gm.credits_applied, 0) > 0) then
      update public.razorpay_payments
      set needs_attention = true,
          attention_reason = case
            when v_gm.cancellation_reason <> 'payment_expired' then 'paid_after_cancel'
            else 'late_auth_perks_released'
          end,
          updated_at = now()
      where razorpay_payment_id = p_razorpay_payment_id;

      update public.payment_orders set status = 'paid', updated_at = now() where id = v_order.id;

      return jsonb_build_object(
        'outcome', 'needs_admin_review',
        'attention_reason', case
          when v_gm.cancellation_reason <> 'payment_expired' then 'paid_after_cancel'
          else 'late_auth_perks_released'
        end,
        'entity_type', 'guild',
        'entity_id', v_gm.id,
        'should_send_email', false
      );
    end if;

    -- Preserve term length if late-authorized on a later date so member gets full term.
    v_new_start := v_gm.starts_at;
    v_new_end := v_gm.expires_at;
    if v_gm.status = 'cancelled' and not v_gm.never_expires then
      v_term_days := greatest(1, v_gm.expires_at - v_gm.starts_at);
      v_new_start := (coalesce(p_captured_at, now()) at time zone 'Asia/Kolkata')::date;
      v_new_end := v_new_start + v_term_days;
    end if;

    update public.guild_path_members
    set status = 'paid',
        starts_at = v_new_start,
        expires_at = v_new_end,
        payment_expires_at = null,
        cancellation_reason = null,
        payment_provider = 'razorpay',
        razorpay_payment_id = p_razorpay_payment_id,
        convenience_fee_paise = v_convenience_fee_paise,
        payment_account_id = v_clearing_account_id,
        paid_at = coalesce(p_captured_at, now()),
        payment_method = p_finance_method,
        payment_recorded_by = 'system:razorpay',
        email_status = 'sending'
    where id = v_gm.id;

    update public.payment_orders
    set status = 'paid',
        updated_at = now()
    where id = v_order.id;

    return jsonb_build_object(
      'outcome', case when v_gm.status = 'cancelled' then 'late_auth_confirmed' else 'confirmed' end,
      'entity_type', 'guild',
      'entity_id', v_gm.id,
      'convenience_fee_paise', v_convenience_fee_paise,
      'should_send_email', true
    );
  end if;
end;
$$;

revoke all on function public.confirm_razorpay_payment(
  uuid, text, text, integer, text, text, text, text, text, text, text, text, text, integer, integer, timestamptz, jsonb
) from public;
revoke all on function public.confirm_razorpay_payment(
  uuid, text, text, integer, text, text, text, text, text, text, text, text, text, integer, integer, timestamptz, jsonb
) from anon, authenticated;
grant execute on function public.confirm_razorpay_payment(
  uuid, text, text, integer, text, text, text, text, text, text, text, text, text, integer, integer, timestamptz, jsonb
) to service_role;

-- 5.4 Admin one-tap "Squeeze in & Confirm" for a held late-authorization payment.
create or replace function public.admin_force_confirm_late_payment(
  p_razorpay_payment_id text,
  p_admin_email text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_pay record;
  v_reg record;
  v_gm record;
  v_clearing_account_id uuid;
  v_finance_method text;
begin
  -- Read payment unlocked first, then lock parent booking before payment row
  -- to preserve strict top-down lock ordering across all RPCs.
  select * into v_pay
  from public.razorpay_payments
  where razorpay_payment_id = p_razorpay_payment_id;

  if not found then
    return jsonb_build_object('ok', false, 'error', 'Payment not found');
  end if;

  if v_pay.entity_type = 'registration' and v_pay.registration_id is not null then
    select * into v_reg from public.registrations where id = v_pay.registration_id for update;
    if not found then
      return jsonb_build_object('ok', false, 'error', 'Registration not found');
    end if;
  elsif v_pay.entity_type = 'guild' and v_pay.guild_member_id is not null then
    select * into v_gm from public.guild_path_members where id = v_pay.guild_member_id for update;
    if not found then
      return jsonb_build_object('ok', false, 'error', 'Guild membership not found');
    end if;
  end if;

  select * into v_pay
  from public.razorpay_payments
  where razorpay_payment_id = p_razorpay_payment_id
  for update;

  if v_pay.status <> 'captured' then
    return jsonb_build_object('ok', false, 'error', 'Only captured payments can be force-confirmed');
  end if;

  select id into v_clearing_account_id
  from public.finance_accounts
  where system_role = 'razorpay_clearing' and is_active = true
  limit 1;

  if v_clearing_account_id is null then
    raise exception 'Active Razorpay clearing finance account is missing';
  end if;

  v_finance_method := case v_pay.method
    when 'upi' then 'upi'
    when 'card' then 'card'
    when 'netbanking' then 'bank_transfer'
    else 'other'
  end;

  if v_pay.entity_type = 'registration' and v_pay.registration_id is not null then
    update public.registrations
    set payment_status = 'confirmed',
        payment_expires_at = null,
        cancellation_reason = null,
        payment_provider = 'razorpay',
        razorpay_payment_id = v_pay.razorpay_payment_id,
        convenience_fee_paise = v_pay.convenience_fee_paise,
        payment_account_id = v_clearing_account_id,
        paid_at = coalesce(v_pay.captured_at, now()),
        payment_method = v_finance_method,
        payment_recorded_by = coalesce(p_admin_email, 'system:razorpay'),
        email_status = case when email is not null and email <> '' then 'sending' else email_status end
    where id = v_reg.id;

    update public.leads
    set converted_at = now(),
        registration_id = v_reg.id,
        updated_at = now()
    where phone = v_reg.phone
      and event_id = v_reg.event_id
      and converted_at is null
      and junk_at is null;

    update public.razorpay_payments
    set needs_attention = false,
        attention_reason = null,
        updated_at = now()
    where id = v_pay.id;

    return jsonb_build_object(
      'ok', true,
      'entity_type', 'registration',
      'entity_id', v_reg.id,
      'should_send_email', (v_reg.email is not null and v_reg.email <> '')
    );
  elsif v_pay.entity_type = 'guild' and v_pay.guild_member_id is not null then
    update public.guild_path_members
    set status = 'paid',
        payment_expires_at = null,
        cancellation_reason = null,
        payment_provider = 'razorpay',
        razorpay_payment_id = v_pay.razorpay_payment_id,
        convenience_fee_paise = v_pay.convenience_fee_paise,
        payment_account_id = v_clearing_account_id,
        paid_at = coalesce(v_pay.captured_at, now()),
        payment_method = v_finance_method,
        payment_recorded_by = coalesce(p_admin_email, 'system:razorpay'),
        email_status = 'sending'
    where id = v_gm.id;

    update public.razorpay_payments
    set needs_attention = false,
        attention_reason = null,
        updated_at = now()
    where id = v_pay.id;

    return jsonb_build_object(
      'ok', true,
      'entity_type', 'guild',
      'entity_id', v_gm.id,
      'should_send_email', true
    );
  end if;

  return jsonb_build_object('ok', false, 'error', 'Payment is not linked to a registration or Guild membership');
end;
$$;

revoke all on function public.admin_force_confirm_late_payment(text, text) from public;
revoke all on function public.admin_force_confirm_late_payment(text, text) from anon, authenticated;
grant execute on function public.admin_force_confirm_late_payment(text, text) to service_role;

-- 5.5 Record processed Razorpay refund as an exact decimal Finance expense
-- and roll up refunded_amount_paise / refund_status onto the parent booking.
create or replace function public.record_razorpay_refund_finance(
  p_razorpay_refund_id text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_ref record;
  v_pay record;
  v_reg record;
  v_gm record;
  v_event_name text;
  v_member_name text;
  v_clearing_account_id uuid;
  v_refund_category_id uuid;
  v_tx_id uuid;
  v_total_refunded_paise integer;
  v_new_refund_status text;
  v_title text;
  v_event_id uuid;
  v_occurred_date date;
begin
  select * into v_ref
  from public.razorpay_refunds
  where razorpay_refund_id = p_razorpay_refund_id
  for update;

  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  select * into v_pay
  from public.razorpay_payments
  where razorpay_payment_id = v_ref.razorpay_payment_id
  for update;

  if not found then
    return jsonb_build_object('ok', false, 'reason', 'payment_not_found');
  end if;

  -- Sum all processed refunds for this payment to keep parent status accurate.
  select coalesce(sum(amount_paise), 0) into v_total_refunded_paise
  from public.razorpay_refunds
  where razorpay_payment_id = v_pay.razorpay_payment_id
    and status = 'processed';

  v_new_refund_status := case
    when v_total_refunded_paise >= v_pay.amount_paise and v_total_refunded_paise > 0 then 'full_refund'
    when v_total_refunded_paise > 0 then 'partial_refund'
    when exists (select 1 from public.razorpay_refunds where razorpay_payment_id = v_pay.razorpay_payment_id and status = 'pending') then 'refund_pending'
    else null
  end;

  update public.razorpay_payments
  set amount_refunded_paise = v_total_refunded_paise,
      refund_status = case
        when v_total_refunded_paise >= v_pay.amount_paise and v_total_refunded_paise > 0 then 'full'
        when v_total_refunded_paise > 0 then 'partial'
        else refund_status
      end,
      status = case when v_total_refunded_paise >= v_pay.amount_paise and v_total_refunded_paise > 0 then 'refunded' else status end,
      needs_attention = case when v_total_refunded_paise >= v_pay.amount_paise then false else needs_attention end,
      attention_reason = case when v_total_refunded_paise >= v_pay.amount_paise then null else attention_reason end,
      updated_at = now()
  where id = v_pay.id;

  if v_ref.registration_id is not null then
    select * into v_reg from public.registrations where id = v_ref.registration_id;
    select name into v_event_name from public.events where id = v_reg.event_id;
    v_event_id := v_reg.event_id;
    v_title := 'Refund: ' || coalesce(v_event_name, 'Event') || ' — ' || coalesce(v_reg.name, 'Guest');

    update public.registrations
    set refunded_amount_paise = v_total_refunded_paise,
        refund_status = coalesce(v_new_refund_status, refund_status)
    where id = v_ref.registration_id;
  elsif v_ref.guild_member_id is not null then
    select * into v_gm from public.guild_path_members where id = v_ref.guild_member_id;
    select name into v_member_name from public.users where id = v_gm.user_id;
    v_title := 'Refund: Guild Path — ' || coalesce(v_member_name, initcap(coalesce(v_gm.tier, 'Member')));

    update public.guild_path_members
    set refunded_amount_paise = v_total_refunded_paise,
        refund_status = coalesce(v_new_refund_status, refund_status)
    where id = v_ref.guild_member_id;
  else
    v_title := 'Razorpay Refund — ' || v_ref.razorpay_payment_id;
  end if;

  if v_ref.status <> 'processed' then
    return jsonb_build_object('ok', true, 'posted_finance', false, 'refund_status', v_new_refund_status);
  end if;

  select id into v_clearing_account_id
  from public.finance_accounts
  where system_role = 'razorpay_clearing' and is_active = true
  limit 1;

  select id into v_refund_category_id
  from public.finance_categories
  where transaction_type = 'expense' and name = 'Refunds'
  limit 1;

  if v_clearing_account_id is null or v_refund_category_id is null then
    return jsonb_build_object('ok', true, 'posted_finance', false, 'reason', 'missing_account_or_category');
  end if;

  v_occurred_date := (coalesce(v_ref.processed_at, now()) at time zone 'Asia/Kolkata')::date;

  insert into public.finance_transactions (
    transaction_type,
    occurred_on,
    amount,
    title,
    category_id,
    from_account_id,
    payment_method,
    event_id,
    registration_id,
    guild_member_id,
    notes,
    source,
    source_key,
    created_by,
    updated_by
  ) values (
    'expense',
    v_occurred_date,
    round(v_ref.amount_paise / 100.0, 2),
    left(v_title, 200),
    v_refund_category_id,
    v_clearing_account_id,
    case v_pay.method when 'upi' then 'upi' when 'card' then 'card' when 'netbanking' then 'bank_transfer' else 'other' end,
    v_event_id,
    v_ref.registration_id,
    v_ref.guild_member_id,
    'Razorpay refund ' || v_ref.razorpay_refund_id || ' for payment ' || v_ref.razorpay_payment_id
      || coalesce(' · ' || nullif(btrim(v_ref.reason), ''), ''),
    'refund',
    'razorpay_refund:' || v_ref.razorpay_refund_id,
    coalesce(v_ref.initiated_by, 'system:razorpay'),
    'system:razorpay'
  )
  on conflict (source_key) where source_key is not null
  do update set
    amount = excluded.amount,
    occurred_on = excluded.occurred_on,
    updated_by = 'system:razorpay',
    updated_at = now()
  returning id into v_tx_id;

  update public.razorpay_refunds
  set finance_transaction_id = v_tx_id,
      updated_at = now()
  where id = v_ref.id;

  return jsonb_build_object(
    'ok', true,
    'posted_finance', true,
    'finance_transaction_id', v_tx_id,
    'refund_status', v_new_refund_status
  );
end;
$$;

revoke all on function public.record_razorpay_refund_finance(text) from public;
revoke all on function public.record_razorpay_refund_finance(text) from anon, authenticated;
grant execute on function public.record_razorpay_refund_finance(text) to service_role;

-- 5.6 Record processed Razorpay settlement into Finance:
--   1) Payment Gateway Fees expense (fee_paise + tax_paise) from Razorpay clearing account
--   2) Transfer (net_paise) from Razorpay clearing account -> primary_bank (when configured)
create or replace function public.record_razorpay_settlement_finance(
  p_razorpay_settlement_id text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_stl record;
  v_clearing_id uuid;
  v_bank_id uuid;
  v_fee_cat_id uuid;
  v_fee_total_paise integer;
  v_fee_tx_id uuid;
  v_transfer_tx_id uuid;
  v_occurred_date date;
begin
  select * into v_stl
  from public.razorpay_settlements
  where razorpay_settlement_id = p_razorpay_settlement_id
  for update;

  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  if v_stl.status <> 'processed' then
    return jsonb_build_object('ok', true, 'reconciled', false, 'reason', 'not_processed');
  end if;

  select id into v_clearing_id
  from public.finance_accounts
  where system_role = 'razorpay_clearing' and is_active = true
  limit 1;

  select id into v_bank_id
  from public.finance_accounts
  where system_role = 'primary_bank' and is_active = true
  limit 1;

  select id into v_fee_cat_id
  from public.finance_categories
  where transaction_type = 'expense' and name = 'Payment Gateway Fees'
  limit 1;

  if v_clearing_id is null then
    return jsonb_build_object('ok', false, 'reason', 'missing_clearing_account');
  end if;

  v_occurred_date := (coalesce(v_stl.settled_at, now()) at time zone 'Asia/Kolkata')::date;
  v_fee_total_paise := coalesce(v_stl.fee_paise, 0) + coalesce(v_stl.tax_paise, 0);

  if v_fee_total_paise > 0 and v_fee_cat_id is not null then
    insert into public.finance_transactions (
      transaction_type,
      occurred_on,
      amount,
      title,
      category_id,
      from_account_id,
      payment_method,
      notes,
      source,
      source_key,
      created_by,
      updated_by
    ) values (
      'expense',
      v_occurred_date,
      round(v_fee_total_paise / 100.0, 2),
      'Razorpay fees & GST — ' || coalesce(v_stl.utr, v_stl.razorpay_settlement_id),
      v_fee_cat_id,
      v_clearing_id,
      'other',
      'Settlement ' || v_stl.razorpay_settlement_id
        || coalesce(' · UTR ' || v_stl.utr, '')
        || ' · Fee ₹' || trim(to_char(coalesce(v_stl.fee_paise, 0) / 100.0, 'FM999999990.00'))
        || ' + GST ₹' || trim(to_char(coalesce(v_stl.tax_paise, 0) / 100.0, 'FM999999990.00')),
      'razorpay_fee',
      'razorpay_settlement_fee:' || v_stl.razorpay_settlement_id,
      'system:razorpay',
      'system:razorpay'
    )
    on conflict (source_key) where source_key is not null
    do update set
      amount = excluded.amount,
      occurred_on = excluded.occurred_on,
      notes = excluded.notes,
      updated_by = 'system:razorpay',
      updated_at = now()
    returning id into v_fee_tx_id;
  end if;

  if coalesce(v_stl.net_paise, 0) > 0 and v_bank_id is not null and v_bank_id <> v_clearing_id then
    insert into public.finance_transactions (
      transaction_type,
      occurred_on,
      amount,
      title,
      category_id,
      from_account_id,
      to_account_id,
      payment_method,
      notes,
      source,
      source_key,
      created_by,
      updated_by
    ) values (
      'transfer',
      v_occurred_date,
      round(v_stl.net_paise / 100.0, 2),
      'Razorpay settlement — ' || coalesce(v_stl.utr, v_stl.razorpay_settlement_id),
      null,
      v_clearing_id,
      v_bank_id,
      null,
      'Settlement ' || v_stl.razorpay_settlement_id
        || coalesce(' · UTR ' || v_stl.utr, '')
        || ' · Gross ₹' || trim(to_char(coalesce(v_stl.gross_paise, 0) / 100.0, 'FM999999990.00'))
        || ' · Net ₹' || trim(to_char(coalesce(v_stl.net_paise, 0) / 100.0, 'FM999999990.00')),
      'razorpay_settlement',
      'razorpay_settlement_transfer:' || v_stl.razorpay_settlement_id,
      'system:razorpay',
      'system:razorpay'
    )
    on conflict (source_key) where source_key is not null
    do update set
      amount = excluded.amount,
      occurred_on = excluded.occurred_on,
      to_account_id = excluded.to_account_id,
      notes = excluded.notes,
      updated_by = 'system:razorpay',
      updated_at = now()
    returning id into v_transfer_tx_id;
  end if;

  update public.razorpay_settlements
  set fee_transaction_id = coalesce(v_fee_tx_id, fee_transaction_id),
      transfer_transaction_id = coalesce(v_transfer_tx_id, transfer_transaction_id),
      reconciled_at = case when v_bank_id is not null or v_stl.net_paise <= 0 then now() else reconciled_at end,
      updated_at = now()
  where id = v_stl.id;

  return jsonb_build_object(
    'ok', true,
    'fee_transaction_id', v_fee_tx_id,
    'transfer_transaction_id', v_transfer_tx_id,
    'bank_account_configured', (v_bank_id is not null)
  );
end;
$$;

revoke all on function public.record_razorpay_settlement_finance(text) from public;
revoke all on function public.record_razorpay_settlement_finance(text) from anon, authenticated;
grant execute on function public.record_razorpay_settlement_finance(text) to service_role;
