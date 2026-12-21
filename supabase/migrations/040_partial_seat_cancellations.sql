-- 040_partial_seat_cancellations.sql
-- First-class partial seat cancellations for confirmed multi-seat bookings,
-- manual cash/UPI refund ledger posting, double-refund prevention across
-- sequential partial/full cancellations, and Ask AI analytics views.

-- ============================================================================
-- 1. EXTEND `public.registrations`
-- ============================================================================

alter table public.registrations
  add column if not exists original_seats integer,
  add column if not exists pricing_snapshot jsonb,
  add column if not exists credited_amount_inr integer not null default 0,
  add column if not exists forfeited_amount_paise integer not null default 0;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'registrations_original_seats_check'
      and conrelid = 'public.registrations'::regclass
  ) then
    alter table public.registrations
      add constraint registrations_original_seats_check
      check (original_seats is null or original_seats >= 1);
  end if;
end $$;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'registrations_credited_amount_inr_check'
      and conrelid = 'public.registrations'::regclass
  ) then
    alter table public.registrations
      add constraint registrations_credited_amount_inr_check
      check (credited_amount_inr >= 0);
  end if;
end $$;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'registrations_forfeited_amount_paise_check'
      and conrelid = 'public.registrations'::regclass
  ) then
    alter table public.registrations
      add constraint registrations_forfeited_amount_paise_check
      check (forfeited_amount_paise >= 0);
  end if;
end $$;

alter table public.registrations
  drop constraint if exists registrations_refund_status_check;

alter table public.registrations
  add constraint registrations_refund_status_check
  check (
    refund_status is null
    or refund_status in ('credit', 'partial_credit', 'refund_pending', 'partial_refund', 'full_refund')
  );

-- ============================================================================
-- 2. APPEND-ONLY AUDIT TABLE: `public.registration_seat_cancellations`
-- ============================================================================

create table if not exists public.registration_seat_cancellations (
  id uuid primary key default gen_random_uuid(),
  registration_id uuid not null references public.registrations(id) on delete cascade,
  event_id uuid not null references public.events(id) on delete cascade,
  user_id uuid references public.users(id) on delete set null,
  seats_before integer not null check (seats_before >= 2),
  seats_cancelled integer not null check (seats_cancelled >= 1 and seats_cancelled < seats_before),
  seats_after integer not null check (seats_after >= 1 and seats_after = seats_before - seats_cancelled),
  refund_mode text not null check (refund_mode in ('credit', 'razorpay_refund', 'manual_refund', 'none')),
  suggested_value_paise integer not null default 0 check (suggested_value_paise >= 0),
  credit_amount_inr integer not null default 0 check (credit_amount_inr >= 0),
  cash_refund_paise integer not null default 0 check (cash_refund_paise >= 0),
  forfeited_amount_paise integer not null default 0 check (forfeited_amount_paise >= 0),
  plus_ones_restored integer not null default 0 check (plus_ones_restored >= 0),
  promo_uses_restored integer not null default 0 check (promo_uses_restored >= 0),
  replay_passes_released jsonb not null default '[]'::jsonb,
  razorpay_refund_id text references public.razorpay_refunds(razorpay_refund_id) on delete set null,
  finance_transaction_id uuid references public.finance_transactions(id) on delete set null,
  refund_account_id uuid references public.finance_accounts(id) on delete restrict,
  refund_method text check (
    refund_method is null
    or refund_method in ('upi', 'cash', 'bank_transfer', 'card', 'other')
  ),
  refunded_on date,
  reason text,
  created_by text not null,
  created_at timestamptz not null default now()
);

create index if not exists registration_seat_cancellations_reg_idx
  on public.registration_seat_cancellations (registration_id, created_at desc);

create index if not exists registration_seat_cancellations_event_idx
  on public.registration_seat_cancellations (event_id);

create index if not exists registration_seat_cancellations_user_idx
  on public.registration_seat_cancellations (user_id)
  where user_id is not null;

create index if not exists registration_seat_cancellations_rzp_refund_idx
  on public.registration_seat_cancellations (razorpay_refund_id)
  where razorpay_refund_id is not null;

create index if not exists registration_seat_cancellations_finance_tx_idx
  on public.registration_seat_cancellations (finance_transaction_id)
  where finance_transaction_id is not null;

create index if not exists registration_seat_cancellations_account_idx
  on public.registration_seat_cancellations (refund_account_id)
  where refund_account_id is not null;

alter table public.registration_seat_cancellations enable row level security;

-- Worker-only private table (explicit grants for post-2026-10-30 Data API rules).
revoke all on public.registration_seat_cancellations from anon;
grant all on public.registration_seat_cancellations to authenticated, service_role;

-- ============================================================================
-- 3. EXTEND `public.user_credits` FOR MULTI-STEP PARTIAL CANCELLATIONS
-- ============================================================================

alter table public.user_credits
  add column if not exists seat_cancellation_id uuid
    references public.registration_seat_cancellations(id) on delete set null;

create index if not exists user_credits_seat_cancellation_id_idx
  on public.user_credits (seat_cancellation_id)
  where seat_cancellation_id is not null;

alter table public.user_credits
  drop constraint if exists user_credits_reason_check;

alter table public.user_credits
  add constraint user_credits_reason_check
  check (reason in (
    'cancellation',
    'cancellation_reversal',
    'partial_cancellation',
    'registration_use',
    'guild_use',
    'admin_adjustment',
    'payment_expired_release',
    'guild_cancellation',
    'guild_cancellation_reversal'
  ));

create unique index if not exists user_credits_one_partial_cancel_per_event
  on public.user_credits (seat_cancellation_id)
  where reason = 'partial_cancellation' and seat_cancellation_id is not null;

-- ============================================================================
-- 4. ATOMIC RPC: `public.apply_partial_seat_cancellation`
-- ============================================================================
-- Strict top-down lock order matching 031_razorpay_payments.sql:
--   registrations -> guild_path_members -> user_promos
-- Re-validates optimistic seat count, remaining refundable ticket/cash caps,
-- REPLAY claim ownership, and Finance account status under lock so concurrent
-- admin clicks can never over-refund or leave half-written state.

create or replace function public.apply_partial_seat_cancellation(
  p_registration_id uuid,
  p_expected_seats integer,
  p_seats_to_cancel integer,
  p_refund_mode text,
  p_suggested_value_paise integer default 0,
  p_credit_amount_inr integer default 0,
  p_cash_refund_paise integer default 0,
  p_forfeited_paise integer default 0,
  p_plus_ones_to_restore integer default 0,
  p_promo_uses_to_restore integer default 0,
  p_release_replay_claim_ids uuid[] default '{}',
  p_razorpay_refund_id text default null,
  p_refund_account_id uuid default null,
  p_refund_method text default null,
  p_refunded_on date default null,
  p_reason text default null,
  p_admin_email text default 'system:admin'
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_reg public.registrations%rowtype;
  v_updated_reg public.registrations%rowtype;
  v_cancel_row public.registration_seat_cancellations%rowtype;
  v_seats_after integer;
  v_original_ticket_paise integer;
  v_manual_refunded_paise integer := 0;
  v_prior_rzp_active_paise integer := 0;
  v_prior_settled_paise integer := 0;
  v_remaining_ticket_paise integer := 0;
  v_remaining_manual_cash_paise integer := 0;
  v_credit_inr integer := greatest(0, coalesce(p_credit_amount_inr, 0));
  v_cash_paise integer := greatest(0, coalesce(p_cash_refund_paise, 0));
  v_suggested_paise integer := greatest(0, coalesce(p_suggested_value_paise, 0));
  v_forfeited_paise integer := greatest(0, coalesce(p_forfeited_paise, 0));
  v_plus_ones_restored integer := 0;
  v_promo_restored integer := 0;
  v_member record;
  v_claim_ids uuid[] := coalesce(p_release_replay_claim_ids, '{}');
  v_requested_claims_count integer := coalesce(array_length(v_claim_ids, 1), 0);
  v_matched_claims_count integer := 0;
  v_total_claims_count integer := 0;
  v_released_claims_jsonb jsonb := '[]'::jsonb;
  v_refund_cat_id uuid;
  v_event_name text;
  v_finance_tx_id uuid := null;
  v_next_refund_status text;
  v_actor text := coalesce(nullif(btrim(p_admin_email), ''), 'system:admin');
  v_clean_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_credit_note text;
begin
  if p_refund_mode not in ('credit', 'razorpay_refund', 'manual_refund', 'none') then
    return jsonb_build_object('ok', false, 'status', 400, 'code', 'invalid_refund_mode', 'error', 'Invalid refund mode.');
  end if;

  select * into v_reg
  from public.registrations
  where id = p_registration_id
  for update;

  if not found then
    return jsonb_build_object('ok', false, 'status', 404, 'code', 'not_found', 'error', 'Registration not found.');
  end if;

  if v_reg.payment_status <> 'confirmed' then
    return jsonb_build_object(
      'ok', false,
      'status', 409,
      'code', 'not_confirmed',
      'error', 'Only confirmed bookings support partial seat cancellation.'
    );
  end if;

  if v_reg.seats < 2 then
    return jsonb_build_object(
      'ok', false,
      'status', 409,
      'code', 'single_seat',
      'error', 'This booking only has 1 seat left. Use full cancellation instead.'
    );
  end if;

  if p_expected_seats is not null and v_reg.seats <> p_expected_seats then
    return jsonb_build_object(
      'ok', false,
      'status', 409,
      'code', 'seats_changed',
      'current_seats', v_reg.seats,
      'error', 'Seat count changed while you were editing. Refresh and try again.'
    );
  end if;

  if p_seats_to_cancel is null or p_seats_to_cancel < 1 or p_seats_to_cancel >= v_reg.seats then
    return jsonb_build_object(
      'ok', false,
      'status', 400,
      'code', 'invalid_seats',
      'error', 'Choose between 1 and ' || (v_reg.seats - 1)::text || ' seats to cancel.'
    );
  end if;

  v_seats_after := v_reg.seats - p_seats_to_cancel;

  -- Compute authoritative remaining ticket value under lock across all 4 non-overlapping buckets.
  v_original_ticket_paise := (coalesce(v_reg.total_amount, 0) + coalesce(v_reg.credits_applied, 0)) * 100;

  select coalesce(sum(cash_refund_paise), 0) into v_manual_refunded_paise
  from public.registration_seat_cancellations
  where registration_id = v_reg.id
    and refund_mode = 'manual_refund';

  select coalesce(sum(amount_paise), 0) into v_prior_rzp_active_paise
  from public.razorpay_refunds
  where registration_id = v_reg.id
    and status in ('pending', 'processed')
    and (p_razorpay_refund_id is null or razorpay_refund_id <> p_razorpay_refund_id);

  v_prior_settled_paise :=
    coalesce(v_reg.credited_amount_inr, 0) * 100
    + coalesce(v_reg.forfeited_amount_paise, 0)
    + v_manual_refunded_paise
    + least(v_prior_rzp_active_paise, coalesce(v_reg.total_amount, 0) * 100);

  v_remaining_ticket_paise := greatest(0, v_original_ticket_paise - v_prior_settled_paise);

  if p_refund_mode = 'none' then
    v_credit_inr := 0;
    v_cash_paise := 0;
  elsif p_refund_mode = 'credit' then
    v_cash_paise := 0;
  elsif p_refund_mode = 'razorpay_refund' then
    if v_reg.payment_provider <> 'razorpay' or v_reg.razorpay_payment_id is null then
      return jsonb_build_object(
        'ok', false,
        'status', 400,
        'code', 'not_razorpay',
        'error', 'Razorpay refund is only available for confirmed Razorpay bookings.'
      );
    end if;
    if v_cash_paise > 0 and p_razorpay_refund_id is null then
      return jsonb_build_object(
        'ok', false,
        'status', 400,
        'code', 'missing_razorpay_refund',
        'error', 'Razorpay refund reference is required.'
      );
    end if;
  elsif p_refund_mode = 'manual_refund' then
    if v_reg.payment_provider = 'razorpay' and v_reg.razorpay_payment_id is not null then
      return jsonb_build_object(
        'ok', false,
        'status', 400,
        'code', 'use_razorpay_refund',
        'error', 'Use Razorpay refund for online Razorpay bookings.'
      );
    end if;
    v_remaining_manual_cash_paise := greatest(0, coalesce(v_reg.total_amount, 0) * 100 - v_manual_refunded_paise);
    if v_cash_paise > v_remaining_manual_cash_paise then
      return jsonb_build_object(
        'ok', false,
        'status', 400,
        'code', 'cash_refund_exceeds_paid',
        'error', 'Manual cash refund cannot exceed remaining cash paid on this booking.'
      );
    end if;
    if v_cash_paise > 0 then
      if p_refund_account_id is null or p_refund_method is null or p_refunded_on is null then
        return jsonb_build_object(
          'ok', false,
          'status', 400,
          'code', 'refund_details_required',
          'error', 'Choose the refund account, date, and payment method.'
        );
      end if;
      if p_refund_method not in ('upi', 'cash', 'bank_transfer', 'card', 'other') then
        return jsonb_build_object('ok', false, 'status', 400, 'code', 'invalid_refund_method', 'error', 'Choose a valid refund method.');
      end if;
      if not exists (
        select 1 from public.finance_accounts
        where id = p_refund_account_id and is_active = true
      ) then
        return jsonb_build_object('ok', false, 'status', 400, 'code', 'invalid_refund_account', 'error', 'Choose an active finance account.');
      end if;
    end if;
  end if;

  if (v_credit_inr * 100 + v_cash_paise) > v_remaining_ticket_paise then
    return jsonb_build_object(
      'ok', false,
      'status', 400,
      'code', 'refund_exceeds_remaining',
      'remaining_ticket_paise', v_remaining_ticket_paise,
      'error', 'Total refund cannot exceed the remaining booking value (₹'
        || trim(to_char(v_remaining_ticket_paise / 100.0, 'FM999999990.##')) || ').'
    );
  end if;

  -- Clamp forfeited amount so settled total never exceeds original booking value.
  v_forfeited_paise := least(
    v_forfeited_paise,
    greatest(0, v_remaining_ticket_paise - (v_credit_inr * 100 + v_cash_paise))
  );

  -- Validate REPLAY pass claims belonging to this registration.
  select count(*) into v_total_claims_count
  from public.replay_pass_claims
  where registration_id = v_reg.id;

  if v_requested_claims_count > 0 then
    select
      count(*),
      coalesce(jsonb_agg(jsonb_build_object('id', id, 'phone', phone, 'is_purchaser', is_purchaser) order by is_purchaser asc, phone asc), '[]'::jsonb)
    into v_matched_claims_count, v_released_claims_jsonb
    from public.replay_pass_claims
    where registration_id = v_reg.id
      and id = any(v_claim_ids);

    if v_matched_claims_count <> v_requested_claims_count then
      return jsonb_build_object(
        'ok', false,
        'status', 400,
        'code', 'invalid_replay_claims',
        'error', 'One or more selected REPLAY passes do not belong to this booking.'
      );
    end if;
  end if;

  if (v_total_claims_count - v_matched_claims_count) > v_seats_after then
    return jsonb_build_object(
      'ok', false,
      'status', 400,
      'code', 'too_many_replay_claims_kept',
      'error', 'Release at least ' || (v_total_claims_count - v_seats_after)::text || ' REPLAY pass(es) for the remaining seats.'
    );
  end if;

  -- Restore Guild Path tag-alongs (clamped to plus_ones_consumed on this booking).
  v_plus_ones_restored := least(
    coalesce(v_reg.plus_ones_consumed, 0),
    greatest(0, coalesce(p_plus_ones_to_restore, 0))
  );

  if v_plus_ones_restored > 0 and v_reg.user_id is not null then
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
      v_plus_ones_restored := least(v_plus_ones_restored, coalesce(v_member.plus_ones_used, 0));
      update public.guild_path_members
      set plus_ones_used = greatest(0, plus_ones_used - v_plus_ones_restored)
      where id = v_member.id;
    else
      v_plus_ones_restored := 0;
    end if;
  else
    v_plus_ones_restored := 0;
  end if;

  -- Restore Giveaway promo uses (clamped to promo_uses_consumed on this booking).
  v_promo_restored := least(
    coalesce(v_reg.promo_uses_consumed, 0),
    greatest(0, coalesce(p_promo_uses_to_restore, 0))
  );

  if v_promo_restored > 0 and v_reg.promo_id is not null then
    update public.user_promos
    set remaining_uses = remaining_uses + v_promo_restored
    where id = v_reg.promo_id;
  else
    v_promo_restored := 0;
  end if;

  -- Release selected REPLAY pass claims.
  if v_matched_claims_count > 0 then
    delete from public.replay_pass_claims
    where registration_id = v_reg.id
      and id = any(v_claim_ids);
  end if;

  -- Insert partial cancellation audit record.
  insert into public.registration_seat_cancellations (
    registration_id,
    event_id,
    user_id,
    seats_before,
    seats_cancelled,
    seats_after,
    refund_mode,
    suggested_value_paise,
    credit_amount_inr,
    cash_refund_paise,
    forfeited_amount_paise,
    plus_ones_restored,
    promo_uses_restored,
    replay_passes_released,
    razorpay_refund_id,
    refund_account_id,
    refund_method,
    refunded_on,
    reason,
    created_by
  ) values (
    v_reg.id,
    v_reg.event_id,
    v_reg.user_id,
    v_reg.seats,
    p_seats_to_cancel,
    v_seats_after,
    p_refund_mode,
    v_suggested_paise,
    v_credit_inr,
    v_cash_paise,
    v_forfeited_paise,
    v_plus_ones_restored,
    v_promo_restored,
    v_released_claims_jsonb,
    case when p_refund_mode = 'razorpay_refund' then p_razorpay_refund_id else null end,
    case when p_refund_mode = 'manual_refund' and v_cash_paise > 0 then p_refund_account_id else null end,
    case when p_refund_mode = 'manual_refund' and v_cash_paise > 0 then p_refund_method else null end,
    case when p_refund_mode = 'manual_refund' and v_cash_paise > 0 then p_refunded_on else null end,
    v_clean_reason,
    v_actor
  )
  returning * into v_cancel_row;

  -- Record Finance expense automatically for manual cash/UPI refunds.
  if p_refund_mode = 'manual_refund' and v_cash_paise > 0 then
    select id into v_refund_cat_id
    from public.finance_categories
    where transaction_type = 'expense' and name = 'Refunds'
    limit 1;

    if v_refund_cat_id is null then
      raise exception 'Finance expense category "Refunds" is missing';
    end if;

    select name into v_event_name from public.events where id = v_reg.event_id;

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
      notes,
      source,
      source_key,
      created_by,
      updated_by
    ) values (
      'expense',
      p_refunded_on,
      round(v_cash_paise / 100.0, 2),
      left(
        'Refund (' || p_seats_to_cancel::text
          || case when p_seats_to_cancel = 1 then ' seat): ' else ' seats): ' end
          || coalesce(v_event_name, 'Event') || ' — ' || coalesce(v_reg.name, 'Guest'),
        200
      ),
      v_refund_cat_id,
      p_refund_account_id,
      p_refund_method,
      v_reg.event_id,
      v_reg.id,
      'Partial seat cancellation (' || v_reg.seats::text || ' → ' || v_seats_after::text || ' seats)'
        || coalesce(' · ' || v_clean_reason, ''),
      'refund',
      'partial_cancel_refund:' || v_cancel_row.id::text,
      v_actor,
      v_actor
    )
    on conflict (source_key) where source_key is not null
    do update set
      amount = excluded.amount,
      occurred_on = excluded.occurred_on,
      updated_by = excluded.updated_by,
      updated_at = now()
    returning id into v_finance_tx_id;

    update public.registration_seat_cancellations
    set finance_transaction_id = v_finance_tx_id
    where id = v_cancel_row.id
    returning * into v_cancel_row;
  end if;

  -- Record Store Credit entry if any credit is returned (pure credit OR cash-first overflow).
  if v_credit_inr > 0 and v_reg.user_id is not null then
    v_credit_note := 'Cancelled ' || p_seats_to_cancel::text || ' of ' || v_reg.seats::text
      || case when v_reg.seats = 1 then ' seat' else ' seats' end
      || case when v_cash_paise > 0 then ' (credit portion alongside cash refund)' else '' end
      || coalesce(' · ' || v_clean_reason, '');

    insert into public.user_credits (
      user_id,
      amount,
      reason,
      registration_id,
      seat_cancellation_id,
      note,
      created_by
    ) values (
      v_reg.user_id,
      v_credit_inr,
      'partial_cancellation',
      v_reg.id,
      v_cancel_row.id,
      v_credit_note,
      v_actor
    )
    on conflict do nothing;
  end if;

  -- Determine updated refund_status without clobbering existing cash refund statuses.
  v_next_refund_status := v_reg.refund_status;
  if p_refund_mode = 'manual_refund' and v_cash_paise > 0 then
    v_next_refund_status := 'partial_refund';
  elsif p_refund_mode = 'credit' and v_credit_inr > 0 and v_reg.refund_status is null then
    v_next_refund_status := 'partial_credit';
  end if;

  -- Update the live registration row (never touches total_amount or payment columns,
  -- so registrations_finance_income trigger stays dormant and original income stays intact).
  update public.registrations
  set
    original_seats = coalesce(original_seats, v_reg.seats),
    seats = v_seats_after,
    plus_ones_consumed = greatest(0, coalesce(plus_ones_consumed, 0) - v_plus_ones_restored),
    promo_uses_consumed = greatest(0, coalesce(promo_uses_consumed, 0) - v_promo_restored),
    credited_amount_inr = coalesce(credited_amount_inr, 0) + v_credit_inr,
    forfeited_amount_paise = coalesce(forfeited_amount_paise, 0) + v_forfeited_paise,
    refunded_amount_paise = coalesce(refunded_amount_paise, 0)
      + case when p_refund_mode = 'manual_refund' then v_cash_paise else 0 end,
    refund_status = v_next_refund_status
  where id = v_reg.id
  returning * into v_updated_reg;

  return jsonb_build_object(
    'ok', true,
    'registration', to_jsonb(v_updated_reg),
    'seat_cancellation', to_jsonb(v_cancel_row),
    'finance_transaction_id', v_finance_tx_id
  );
end;
$$;

revoke all on function public.apply_partial_seat_cancellation(
  uuid, integer, integer, text, integer, integer, integer, integer, integer, integer, uuid[], text, uuid, text, date, text, text
) from public, anon, authenticated;
grant execute on function public.apply_partial_seat_cancellation(
  uuid, integer, integer, text, integer, integer, integer, integer, integer, integer, uuid[], text, uuid, text, date, text, text
) to service_role;

-- ============================================================================
-- 5. ATOMIC RPC: `public.record_manual_full_cancel_refund`
-- ============================================================================
-- Used by full cancellation (`POST /api/admin/cancel-registration`) when a full
-- admin chooses `refund_mode = 'manual_refund'` on a non-Razorpay booking.

create or replace function public.record_manual_full_cancel_refund(
  p_registration_id uuid,
  p_cash_refund_paise integer,
  p_refund_account_id uuid,
  p_refund_method text,
  p_refunded_on date,
  p_reason text default null,
  p_admin_email text default 'system:admin'
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_reg public.registrations%rowtype;
  v_refund_cat_id uuid;
  v_event_name text;
  v_tx_id uuid;
  v_prior_manual_paise integer := 0;
  v_max_cash_paise integer := 0;
  v_actor text := coalesce(nullif(btrim(p_admin_email), ''), 'system:admin');
  v_clean_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_new_total_refunded integer := 0;
begin
  if p_cash_refund_paise is null or p_cash_refund_paise <= 0 then
    return jsonb_build_object('ok', false, 'status', 400, 'error', 'Refund amount must be positive.');
  end if;

  if p_refund_account_id is null or p_refund_method is null or p_refunded_on is null then
    return jsonb_build_object('ok', false, 'status', 400, 'error', 'Choose the refund account, date, and payment method.');
  end if;

  if p_refund_method not in ('upi', 'cash', 'bank_transfer', 'card', 'other') then
    return jsonb_build_object('ok', false, 'status', 400, 'error', 'Choose a valid refund method.');
  end if;

  if not exists (
    select 1 from public.finance_accounts where id = p_refund_account_id and is_active = true
  ) then
    return jsonb_build_object('ok', false, 'status', 400, 'error', 'Choose an active finance account.');
  end if;

  select * into v_reg
  from public.registrations
  where id = p_registration_id
  for update;

  if not found then
    return jsonb_build_object('ok', false, 'status', 404, 'error', 'Registration not found.');
  end if;

  if v_reg.payment_provider = 'razorpay' and v_reg.razorpay_payment_id is not null then
    return jsonb_build_object('ok', false, 'status', 400, 'error', 'Use Razorpay refund for online Razorpay bookings.');
  end if;

  v_prior_manual_paise := coalesce(v_reg.refunded_amount_paise, 0);
  v_max_cash_paise := least(
    greatest(0, coalesce(v_reg.total_amount, 0) * 100 - v_prior_manual_paise),
    greatest(
      0,
      (coalesce(v_reg.total_amount, 0) + coalesce(v_reg.credits_applied, 0)) * 100
        - coalesce(v_reg.credited_amount_inr, 0) * 100
        - coalesce(v_reg.forfeited_amount_paise, 0)
        - v_prior_manual_paise
    )
  );

  if p_cash_refund_paise > v_max_cash_paise then
    return jsonb_build_object('ok', false, 'status', 400, 'error', 'Manual cash refund exceeds remaining cash paid on this booking.');
  end if;

  select id into v_refund_cat_id
  from public.finance_categories
  where transaction_type = 'expense' and name = 'Refunds'
  limit 1;

  if v_refund_cat_id is null then
    raise exception 'Finance expense category "Refunds" is missing';
  end if;

  select name into v_event_name from public.events where id = v_reg.event_id;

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
    notes,
    source,
    source_key,
    created_by,
    updated_by
  ) values (
    'expense',
    p_refunded_on,
    round(p_cash_refund_paise / 100.0, 2),
    left('Refund: ' || coalesce(v_event_name, 'Event') || ' — ' || coalesce(v_reg.name, 'Guest'), 200),
    v_refund_cat_id,
    p_refund_account_id,
    p_refund_method,
    v_reg.event_id,
    v_reg.id,
    'Booking cancellation refund' || coalesce(' · ' || v_clean_reason, ''),
    'refund',
    'full_cancel_refund:' || v_reg.id::text,
    v_actor,
    v_actor
  )
  on conflict (source_key) where source_key is not null
  do update set
    amount = excluded.amount,
    occurred_on = excluded.occurred_on,
    updated_by = excluded.updated_by,
    updated_at = now()
  returning id into v_tx_id;

  v_new_total_refunded := v_prior_manual_paise + p_cash_refund_paise;

  update public.registrations
  set
    refunded_amount_paise = v_new_total_refunded,
    refund_status = case
      when v_new_total_refunded >= coalesce(total_amount, 0) * 100 and v_new_total_refunded > 0 then 'full_refund'
      else 'partial_refund'
    end
  where id = v_reg.id;

  return jsonb_build_object(
    'ok', true,
    'finance_transaction_id', v_tx_id,
    'refunded_amount_paise', v_new_total_refunded
  );
end;
$$;

revoke all on function public.record_manual_full_cancel_refund(
  uuid, integer, uuid, text, date, text, text
) from public, anon, authenticated;
grant execute on function public.record_manual_full_cancel_refund(
  uuid, integer, uuid, text, date, text, text
) to service_role;

-- ============================================================================
-- 6. UPDATE ASK AI ANALYTICS VIEWS (PII-FREE, APPEND-SAFE)
-- ============================================================================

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
  (r.created_at at time zone 'Asia/Kolkata')::date as created_date_ist,
  coalesce(r.original_seats, r.seats) as original_seats,
  greatest(0, coalesce(r.original_seats, r.seats) - r.seats) as seats_cancelled_partially,
  coalesce(r.credited_amount_inr, 0) as credited_amount_inr,
  round(coalesce(r.forfeited_amount_paise, 0) / 100.0, 2) as forfeited_amount_inr
from public.registrations r;

create or replace view analytics.registration_seat_cancellations as
select
  c.id,
  c.registration_id,
  c.event_id,
  c.user_id,
  c.seats_before,
  c.seats_cancelled,
  c.seats_after,
  c.refund_mode,
  round(coalesce(c.suggested_value_paise, 0) / 100.0, 2) as suggested_value_inr,
  c.credit_amount_inr,
  round(coalesce(c.cash_refund_paise, 0) / 100.0, 2) as cash_refund_inr,
  round(coalesce(c.forfeited_amount_paise, 0) / 100.0, 2) as forfeited_amount_inr,
  c.plus_ones_restored,
  c.promo_uses_restored,
  coalesce(jsonb_array_length(c.replay_passes_released), 0) as replay_passes_released_count,
  c.razorpay_refund_id,
  c.finance_transaction_id,
  c.refund_method,
  c.refunded_on,
  c.reason,
  c.created_at,
  (c.created_at at time zone 'Asia/Kolkata')::date as created_date_ist
from public.registration_seat_cancellations c;

grant select on analytics.registrations to analytics_ro;
grant select on analytics.registration_seat_cancellations to analytics_ro;
