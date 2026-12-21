-- 044_guild_promos.sql
-- Reusable site-wide Guild Path promotions (discounts + optional deferred start date).
--
-- Keeps `guild_plans` clean (no throwaway plan versions for temporary sales):
--   1. `guild_promos`: scheduled site-wide sales supporting either a uniform
--      percentage off or custom sale prices per tier, plus an optional
--      `membership_starts_at` date (e.g. 2027-01-01) so memberships purchased
--      during a quiet period start their validity clock on that date.
--   2. `guild_path_members` records `promo_id` and `promo_discount_inr` while
--      keeping `plan_id` pointed at the real plan version and `amount` as the
--      net INR charged.
--   3. `confirm_razorpay_payment` preserves future `starts_at` dates on late
--      authorizations instead of overwriting them with the capture date.
--   4. Updates PII-free `analytics.guild_promos` and `analytics.guild_members`.

-- ============================================
-- 1. GUILD PROMOS TABLE
-- ============================================
create table if not exists public.guild_promos (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(btrim(name)) between 1 and 60),
  banner_text text check (banner_text is null or char_length(btrim(banner_text)) between 1 and 140),
  -- 'percent': uniform discount_percent off every on-sale plan
  -- 'custom_prices': explicit sale price per tier in tier_prices_inr JSONB
  discount_mode text not null check (discount_mode in ('percent', 'custom_prices')),
  discount_percent integer check (discount_percent is null or discount_percent between 0 and 99),
  -- Map of tier -> integer INR sale price when discount_mode = 'custom_prices'
  -- e.g. {"initiate": 799, "adventurer": 1999, "pathfinder": 3999, "guildmaster": 6499}
  tier_prices_inr jsonb not null default '{}'::jsonb,
  -- Optional deferred start date (IST calendar date). When set and in the
  -- future, memberships bought during the sale start on this date instead of today.
  membership_starts_at date,
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  created_by text not null,
  updated_at timestamptz not null default now(),
  updated_by text not null,

  check (ends_at > starts_at),
  check (
    (discount_mode = 'percent' and discount_percent is not null)
    or (discount_mode = 'custom_prices' and jsonb_typeof(tier_prices_inr) = 'object')
  )
);

create index if not exists guild_promos_active_window_idx
  on public.guild_promos (starts_at, ends_at)
  where is_active;

-- Ensure at most one active promo covers any point in time, with a transaction-
-- scoped advisory lock so concurrent admin edits cannot race into an overlap.
create or replace function public.guild_promos_guard()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if tg_op = 'UPDATE' then
    new.updated_at := now();
  end if;

  if new.is_active then
    perform pg_advisory_xact_lock(hashtext('public.guild_promos'));

    if exists (
      select 1
      from public.guild_promos p
      where p.is_active
        and p.id is distinct from new.id
        and tstzrange(p.starts_at, p.ends_at, '[]')
            && tstzrange(new.starts_at, new.ends_at, '[]')
    ) then
      raise exception 'GUILD_PROMO_OVERLAP';
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists guild_promos_guard on public.guild_promos;
create trigger guild_promos_guard
before insert or update on public.guild_promos
for each row execute function public.guild_promos_guard();

-- New-table grants (see AGENTS.md): Worker-only, RLS on with no policies.
alter table public.guild_promos enable row level security;
grant all on public.guild_promos to authenticated, service_role;
revoke all on public.guild_promos from anon;

-- ============================================
-- 2. AUDIT COLUMNS ON GUILD MEMBERSHIPS
-- ============================================
alter table public.guild_path_members
  add column if not exists promo_id uuid references public.guild_promos(id) on delete set null,
  add column if not exists promo_discount_inr integer not null default 0
    check (promo_discount_inr >= 0);

create index if not exists guild_path_members_promo_idx
  on public.guild_path_members (promo_id)
  where promo_id is not null;

-- ============================================
-- 3. PRESERVE DEFERRED START DATES ON LATE RAZORPAY AUTH
-- ============================================
-- Same function as 033_manual_payment_links.sql, with one fix in the guild
-- branch: if a late authorization settles BEFORE a membership's deferred
-- `starts_at` (e.g. paid Dec 24 for a Jan 1 start), keep the original
-- `starts_at` and `expires_at` intact instead of pulling them back to today.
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
  v_link record;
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
  v_tx_id uuid;
  v_link_title text;
  v_link_notes text;
  v_occurred_date date;
begin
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
  elsif v_order.entity_type = 'guild' then
    select * into v_gm
    from public.guild_path_members
    where id = v_order.guild_member_id
    for update;

    if not found then
      return jsonb_build_object('outcome', 'entity_not_found', 'should_send_email', false);
    end if;
  else
    select * into v_link
    from public.manual_payment_links
    where id = v_order.manual_link_id
    for update;

    if not found then
      return jsonb_build_object('outcome', 'entity_not_found', 'should_send_email', false);
    end if;
  end if;

  select * into v_order
  from public.payment_orders
  where id = p_payment_order_id
  for update;

  if p_amount_paise < v_order.amount_paise then
    insert into public.razorpay_payments (
      payment_order_id, razorpay_payment_id, razorpay_order_id,
      entity_type, registration_id, guild_member_id, manual_link_id,
      amount_paise, convenience_fee_paise, status, method,
      vpa, bank, wallet, card_last4, card_network,
      acquirer_rrn, acquirer_upi_txn_id, fee_paise, tax_paise,
      captured_at, needs_attention, attention_reason, raw_payload
    ) values (
      v_order.id, p_razorpay_payment_id, coalesce(p_razorpay_order_id, v_order.razorpay_order_id),
      v_order.entity_type, v_order.registration_id, v_order.guild_member_id, v_order.manual_link_id,
      p_amount_paise, 0, 'captured', p_raw_method,
      p_vpa, p_bank, p_wallet, p_card_last4, p_card_network,
      p_acquirer_rrn, p_acquirer_upi_txn_id, p_fee_paise, p_tax_paise,
      coalesce(p_captured_at, now()), true, 'amount_mismatch', coalesce(p_raw_payload, '{}'::jsonb)
    )
    on conflict (razorpay_payment_id) do update set
      payment_order_id = coalesce(public.razorpay_payments.payment_order_id, excluded.payment_order_id),
      entity_type = coalesce(public.razorpay_payments.entity_type, excluded.entity_type),
      registration_id = coalesce(public.razorpay_payments.registration_id, excluded.registration_id),
      guild_member_id = coalesce(public.razorpay_payments.guild_member_id, excluded.guild_member_id),
      manual_link_id = coalesce(public.razorpay_payments.manual_link_id, excluded.manual_link_id),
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

  insert into public.razorpay_payments (
    payment_order_id, razorpay_payment_id, razorpay_order_id,
    entity_type, registration_id, guild_member_id, manual_link_id,
    amount_paise, convenience_fee_paise, status, method,
    vpa, bank, wallet, card_last4, card_network,
    acquirer_rrn, acquirer_upi_txn_id, fee_paise, tax_paise,
    captured_at, raw_payload
  ) values (
    v_order.id, p_razorpay_payment_id, coalesce(p_razorpay_order_id, v_order.razorpay_order_id),
    v_order.entity_type, v_order.registration_id, v_order.guild_member_id, v_order.manual_link_id,
    p_amount_paise, v_convenience_fee_paise, 'captured', p_raw_method,
    p_vpa, p_bank, p_wallet, p_card_last4, p_card_network,
    p_acquirer_rrn, p_acquirer_upi_txn_id, p_fee_paise, p_tax_paise,
    coalesce(p_captured_at, now()), coalesce(p_raw_payload, '{}'::jsonb)
  )
  on conflict (razorpay_payment_id) do update set
    payment_order_id = coalesce(public.razorpay_payments.payment_order_id, excluded.payment_order_id),
    entity_type = coalesce(public.razorpay_payments.entity_type, excluded.entity_type),
    registration_id = coalesce(public.razorpay_payments.registration_id, excluded.registration_id),
    guild_member_id = coalesce(public.razorpay_payments.guild_member_id, excluded.guild_member_id),
    manual_link_id = coalesce(public.razorpay_payments.manual_link_id, excluded.manual_link_id),
    status = case
      when public.razorpay_payments.status = 'refunded' then 'refunded'
      else 'captured'
    end,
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

      select coalesce(sum(seats), 0) into v_taken
      from public.registrations
      where event_id = v_reg.event_id
        and payment_status <> 'cancelled';

      if v_taken + v_reg.seats > v_event.capacity then
        v_option_blocked := true;
      end if;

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
  elsif v_order.entity_type = 'guild' then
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

    v_new_start := v_gm.starts_at;
    v_new_end := v_gm.expires_at;
    if v_gm.status = 'cancelled' and not v_gm.never_expires then
      v_occurred_date := (coalesce(p_captured_at, now()) at time zone 'Asia/Kolkata')::date;
      if v_occurred_date > v_gm.starts_at then
        v_term_days := greatest(1, v_gm.expires_at - v_gm.starts_at);
        v_new_start := v_occurred_date;
        v_new_end := v_new_start + v_term_days;
      end if;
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
  else
    -- Manual standalone payment link
    if v_link.status = 'paid' then
      update public.payment_orders set status = 'paid', updated_at = now() where id = v_order.id;
      return jsonb_build_object(
        'outcome', 'already_confirmed',
        'entity_type', 'manual',
        'entity_id', v_link.id,
        'should_send_email', false
      );
    end if;

    if v_link.status = 'cancelled' then
      update public.razorpay_payments
      set needs_attention = true,
          attention_reason = 'paid_after_cancel',
          updated_at = now()
      where razorpay_payment_id = p_razorpay_payment_id;

      update public.payment_orders set status = 'paid', updated_at = now() where id = v_order.id;

      return jsonb_build_object(
        'outcome', 'needs_admin_review',
        'attention_reason', 'paid_after_cancel',
        'entity_type', 'manual',
        'entity_id', v_link.id,
        'should_send_email', false
      );
    end if;

    v_occurred_date := (coalesce(p_captured_at, now()) at time zone 'Asia/Kolkata')::date;
    v_link_title := case
      when nullif(btrim(coalesce(v_link.customer_name, '')), '') is not null
        and position(lower(btrim(v_link.customer_name)) in lower(v_link.title)) = 0
      then left(v_link.title || ' — ' || btrim(v_link.customer_name), 200)
      else left(v_link.title, 200)
    end;
    v_link_notes := concat_ws(
      ' · ',
      'Razorpay payment link ' || coalesce(v_link.razorpay_payment_link_id, v_link.id::text),
      'Payment ' || p_razorpay_payment_id,
      case when nullif(btrim(coalesce(v_link.customer_phone, '')), '') is not null then 'Phone ' || btrim(v_link.customer_phone) end,
      nullif(btrim(coalesce(v_link.notes, '')), '')
    );

    insert into public.finance_transactions (
      transaction_type,
      occurred_on,
      amount,
      title,
      category_id,
      to_account_id,
      payment_method,
      event_id,
      corporate_event_id,
      notes,
      source,
      source_key,
      created_by,
      updated_by
    ) values (
      'income',
      v_occurred_date,
      round((v_link.amount_paise + v_convenience_fee_paise) / 100.0, 2),
      v_link_title,
      v_link.category_id,
      v_clearing_account_id,
      p_finance_method,
      v_link.event_id,
      v_link.corporate_event_id,
      v_link_notes,
      'payment_link',
      'payment_link:' || v_link.id::text,
      'system:razorpay',
      'system:razorpay'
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
      corporate_event_id = excluded.corporate_event_id,
      notes = excluded.notes,
      updated_by = 'system:razorpay',
      updated_at = now(),
      voided_at = null,
      voided_by = null,
      void_reason = null
    returning id into v_tx_id;

    update public.manual_payment_links
    set status = 'paid',
        razorpay_payment_id = p_razorpay_payment_id,
        convenience_fee_paise = v_convenience_fee_paise,
        paid_at = coalesce(p_captured_at, now()),
        payment_method = p_finance_method,
        finance_transaction_id = v_tx_id,
        updated_at = now()
    where id = v_link.id;

    update public.payment_orders
    set status = 'paid',
        updated_at = now()
    where id = v_order.id;

    return jsonb_build_object(
      'outcome', case when v_link.status = 'expired' then 'late_auth_confirmed' else 'confirmed' end,
      'entity_type', 'manual',
      'entity_id', v_link.id,
      'convenience_fee_paise', v_convenience_fee_paise,
      'finance_transaction_id', v_tx_id,
      'should_send_email', (v_link.customer_email is not null and btrim(v_link.customer_email) <> '')
    );
  end if;
end;
$$;

revoke all on function public.confirm_razorpay_payment(
  uuid, text, text, integer, text, text, text, text, text, text, text, text, text, integer, integer, timestamptz, jsonb
) from public, anon, authenticated;
grant execute on function public.confirm_razorpay_payment(
  uuid, text, text, integer, text, text, text, text, text, text, text, text, text, integer, integer, timestamptz, jsonb
) to service_role;

-- ============================================
-- 4. ASK AI ANALYTICS VIEWS (PII-FREE)
-- ============================================
create or replace view analytics.guild_promos as
select
  gp.id,
  gp.name,
  gp.banner_text,
  gp.discount_mode,
  gp.discount_percent,
  gp.tier_prices_inr,
  gp.membership_starts_at,
  gp.starts_at,
  gp.ends_at,
  gp.is_active,
  (gp.is_active and now() >= gp.starts_at and now() <= gp.ends_at) as is_live_now,
  gp.created_at
from public.guild_promos gp;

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
  (m.created_at at time zone 'Asia/Kolkata')::date as created_date_ist,
  m.promo_id,
  gp.name as promo_name,
  m.promo_discount_inr
from public.guild_path_members m
left join public.guild_plans p on p.id = m.plan_id
left join public.guild_promos gp on gp.id = m.promo_id;

grant select on analytics.guild_promos to analytics_ro;
grant select on analytics.guild_members to analytics_ro;
