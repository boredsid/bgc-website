-- 033_manual_payment_links.sql
-- Standalone/manual Razorpay Payment Links created by full BGC admins to collect
-- ad-hoc payments from anyone (corporate invoices, game sales, deposits, etc.),
-- automatically posting exact-paise income to the Razorpay clearing account on
-- capture and supporting refunds + settlement reconciliation end-to-end.

-- ============================================================================
-- 1. MANUAL PAYMENT LINKS TABLE (PRIVATE, RLS ON, SERVICE_ROLE ONLY)
-- ============================================================================

create table if not exists public.manual_payment_links (
  id uuid primary key default uuid_generate_v4(),
  title text not null check (length(btrim(title)) between 1 and 200),
  amount_paise integer not null check (amount_paise >= 100),
  currency text not null default 'INR',
  category_id uuid not null references public.finance_categories(id) on delete restrict,
  event_id uuid references public.events(id) on delete set null,
  corporate_event_id uuid references public.corporate_events(id) on delete set null,
  customer_name text,
  customer_phone text,
  customer_email text,
  notes text,
  status text not null default 'pending'
    check (status in ('pending', 'paid', 'expired', 'cancelled')),
  expires_at timestamptz,
  razorpay_payment_link_id text unique,
  razorpay_payment_link_url text,
  razorpay_payment_id text,
  convenience_fee_paise integer not null default 0 check (convenience_fee_paise >= 0),
  paid_at timestamptz,
  payment_method text,
  refund_status text
    check (refund_status is null or refund_status in ('refund_pending', 'partial_refund', 'full_refund')),
  refunded_amount_paise integer not null default 0 check (refunded_amount_paise >= 0),
  finance_transaction_id uuid references public.finance_transactions(id) on delete set null,
  created_by text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists manual_payment_links_status_created_idx
  on public.manual_payment_links (status, created_at desc);
create index if not exists manual_payment_links_category_id_idx
  on public.manual_payment_links (category_id);
create index if not exists manual_payment_links_event_id_idx
  on public.manual_payment_links (event_id) where event_id is not null;
create index if not exists manual_payment_links_corporate_event_id_idx
  on public.manual_payment_links (corporate_event_id) where corporate_event_id is not null;
create index if not exists manual_payment_links_finance_tx_idx
  on public.manual_payment_links (finance_transaction_id) where finance_transaction_id is not null;
create index if not exists manual_payment_links_pending_expiry_idx
  on public.manual_payment_links (expires_at)
  where status = 'pending' and expires_at is not null;
create index if not exists manual_payment_links_rzp_payment_id_idx
  on public.manual_payment_links (razorpay_payment_id)
  where razorpay_payment_id is not null;

alter table public.manual_payment_links enable row level security;
grant all on public.manual_payment_links to authenticated, service_role;
revoke all on public.manual_payment_links from anon;

-- ============================================================================
-- 2. LINK EXISTING RAZORPAY & FINANCE TABLES TO MANUAL PAYMENT LINKS
-- ============================================================================

alter table public.payment_orders
  add column if not exists manual_link_id uuid references public.manual_payment_links(id) on delete cascade;

create index if not exists payment_orders_manual_link_id_idx
  on public.payment_orders (manual_link_id) where manual_link_id is not null;

alter table public.payment_orders
  alter column expires_at drop not null;

alter table public.payment_orders
  drop constraint if exists payment_orders_entity_type_check,
  add constraint payment_orders_entity_type_check
    check (entity_type in ('registration', 'guild', 'manual'));

alter table public.payment_orders
  drop constraint if exists payment_orders_entity_fk_check,
  add constraint payment_orders_entity_fk_check check (
    (entity_type = 'registration' and registration_id is not null and guild_member_id is null and manual_link_id is null)
    or
    (entity_type = 'guild' and guild_member_id is not null and registration_id is null and manual_link_id is null)
    or
    (entity_type = 'manual' and manual_link_id is not null and registration_id is null and guild_member_id is null)
  );

alter table public.razorpay_payments
  add column if not exists manual_link_id uuid references public.manual_payment_links(id) on delete set null;

create index if not exists razorpay_payments_manual_link_id_idx
  on public.razorpay_payments (manual_link_id) where manual_link_id is not null;

alter table public.razorpay_payments
  drop constraint if exists razorpay_payments_entity_type_check,
  add constraint razorpay_payments_entity_type_check
    check (entity_type in ('registration', 'guild', 'manual'));

alter table public.razorpay_refunds
  add column if not exists manual_link_id uuid references public.manual_payment_links(id) on delete set null;

create index if not exists razorpay_refunds_manual_link_id_idx
  on public.razorpay_refunds (manual_link_id) where manual_link_id is not null;

alter table public.razorpay_disputes
  add column if not exists manual_link_id uuid references public.manual_payment_links(id) on delete set null;

create index if not exists razorpay_disputes_manual_link_id_idx
  on public.razorpay_disputes (manual_link_id) where manual_link_id is not null;

alter table public.finance_transactions
  drop constraint if exists finance_transactions_source_check,
  add constraint finance_transactions_source_check
    check (source in (
      'manual',
      'registration',
      'guild',
      'payment_link',
      'import',
      'adjustment',
      'refund',
      'razorpay_fee',
      'razorpay_settlement',
      'razorpay_dispute'
    ));

-- ============================================================================
-- 3. UPDATED ATOMIC RPCs TO SUPPORT entity_type = 'manual'
-- ============================================================================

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
  v_link record;
  v_member record;
  v_order_status text;
  v_plus_ones_restored integer := 0;
begin
  if p_entity_type not in ('registration', 'guild', 'manual') then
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

    delete from public.replay_pass_claims where registration_id = v_reg.id;

    if v_reg.promo_id is not null and coalesce(v_reg.promo_uses_consumed, 0) > 0 then
      update public.user_promos
      set remaining_uses = remaining_uses + v_reg.promo_uses_consumed
      where id = v_reg.promo_id;
    end if;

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
  elsif p_entity_type = 'guild' then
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
  else
    select * into v_link
    from public.manual_payment_links
    where id = p_entity_id
    for update;

    if not found then
      return jsonb_build_object('released', false, 'reason', 'not_found');
    end if;

    if v_link.status <> 'pending' then
      return jsonb_build_object('released', false, 'reason', 'not_pending', 'status', v_link.status);
    end if;

    update public.manual_payment_links
    set status = case when p_reason = 'payment_expired' then 'expired' else 'cancelled' end,
        updated_at = now()
    where id = v_link.id;

    update public.payment_orders
    set status = v_order_status,
        updated_at = now()
    where manual_link_id = v_link.id
      and status in ('created', 'attempted');

    return jsonb_build_object(
      'released', true,
      'entity_type', 'manual',
      'entity_id', v_link.id
    );
  end if;
end;
$$;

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

  for v_row in
    select id
    from public.manual_payment_links
    where status = 'pending'
      and expires_at is not null
      and expires_at < now()
    order by expires_at asc
    limit 100
  loop
    v_res := public.release_unpaid_hold('manual', v_row.id, 'payment_expired');
    if (v_res->>'released')::boolean then
      v_count := v_count + 1;
    end if;
  end loop;

  return v_count;
end;
$$;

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
  v_link record;
  v_clearing_account_id uuid;
  v_finance_method text;
  v_tx_id uuid;
  v_link_title text;
  v_occurred_date date;
begin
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
  elsif v_pay.entity_type = 'manual' and v_pay.manual_link_id is not null then
    select * into v_link from public.manual_payment_links where id = v_pay.manual_link_id for update;
    if not found then
      return jsonb_build_object('ok', false, 'error', 'Payment link not found');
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
  elsif v_pay.entity_type = 'manual' and v_pay.manual_link_id is not null then
    v_occurred_date := (coalesce(v_pay.captured_at, now()) at time zone 'Asia/Kolkata')::date;
    v_link_title := case
      when nullif(btrim(coalesce(v_link.customer_name, '')), '') is not null
        and position(lower(btrim(v_link.customer_name)) in lower(v_link.title)) = 0
      then left(v_link.title || ' — ' || btrim(v_link.customer_name), 200)
      else left(v_link.title, 200)
    end;

    insert into public.finance_transactions (
      transaction_type, occurred_on, amount, title, category_id, to_account_id,
      payment_method, event_id, corporate_event_id, notes, source, source_key,
      created_by, updated_by
    ) values (
      'income', v_occurred_date, round(v_pay.amount_paise / 100.0, 2), v_link_title,
      v_link.category_id, v_clearing_account_id, v_finance_method,
      v_link.event_id, v_link.corporate_event_id,
      'Razorpay payment link ' || coalesce(v_link.razorpay_payment_link_id, v_link.id::text) || ' · Payment ' || v_pay.razorpay_payment_id,
      'payment_link', 'payment_link:' || v_link.id::text,
      coalesce(p_admin_email, 'system:razorpay'), coalesce(p_admin_email, 'system:razorpay')
    )
    on conflict (source_key) where source_key is not null
    do update set
      amount = excluded.amount,
      occurred_on = excluded.occurred_on,
      title = excluded.title,
      updated_by = excluded.updated_by,
      updated_at = now(),
      voided_at = null, voided_by = null, void_reason = null
    returning id into v_tx_id;

    update public.manual_payment_links
    set status = 'paid',
        razorpay_payment_id = v_pay.razorpay_payment_id,
        convenience_fee_paise = v_pay.convenience_fee_paise,
        paid_at = coalesce(v_pay.captured_at, now()),
        payment_method = v_finance_method,
        finance_transaction_id = v_tx_id,
        updated_at = now()
    where id = v_link.id;

    update public.razorpay_payments
    set needs_attention = false,
        attention_reason = null,
        updated_at = now()
    where id = v_pay.id;

    return jsonb_build_object(
      'ok', true,
      'entity_type', 'manual',
      'entity_id', v_link.id,
      'should_send_email', (v_link.customer_email is not null and btrim(v_link.customer_email) <> '')
    );
  end if;

  return jsonb_build_object('ok', false, 'error', 'Payment is not linked to a booking or payment link');
end;
$$;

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
  v_link record;
  v_reg_id uuid;
  v_gm_id uuid;
  v_link_id uuid;
  v_event_name text;
  v_member_name text;
  v_clearing_account_id uuid;
  v_refund_category_id uuid;
  v_tx_id uuid;
  v_total_refunded_paise integer;
  v_new_refund_status text;
  v_title text;
  v_event_id uuid;
  v_corp_event_id uuid;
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

  v_reg_id := coalesce(v_ref.registration_id, v_pay.registration_id);
  v_gm_id := coalesce(v_ref.guild_member_id, v_pay.guild_member_id);
  v_link_id := coalesce(v_ref.manual_link_id, v_pay.manual_link_id);

  if (v_ref.registration_id is null and v_reg_id is not null)
    or (v_ref.guild_member_id is null and v_gm_id is not null)
    or (v_ref.manual_link_id is null and v_link_id is not null)
  then
    update public.razorpay_refunds
    set registration_id = v_reg_id,
        guild_member_id = v_gm_id,
        manual_link_id = v_link_id,
        updated_at = now()
    where id = v_ref.id;
  end if;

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

  if v_reg_id is not null then
    select * into v_reg from public.registrations where id = v_reg_id;
    select name into v_event_name from public.events where id = v_reg.event_id;
    v_event_id := v_reg.event_id;
    v_title := 'Refund: ' || coalesce(v_event_name, 'Event') || ' — ' || coalesce(v_reg.name, 'Guest');

    update public.registrations
    set refunded_amount_paise = v_total_refunded_paise,
        refund_status = coalesce(v_new_refund_status, refund_status)
    where id = v_reg_id;
  elsif v_gm_id is not null then
    select * into v_gm from public.guild_path_members where id = v_gm_id;
    select name into v_member_name from public.users where id = v_gm.user_id;
    v_title := 'Refund: Guild Path — ' || coalesce(v_member_name, initcap(coalesce(v_gm.tier, 'Member')));

    update public.guild_path_members
    set refunded_amount_paise = v_total_refunded_paise,
        refund_status = coalesce(v_new_refund_status, refund_status)
    where id = v_gm_id;
  elsif v_link_id is not null then
    select * into v_link from public.manual_payment_links where id = v_link_id;
    v_event_id := v_link.event_id;
    v_corp_event_id := v_link.corporate_event_id;
    v_title := 'Refund: ' || coalesce(v_link.title, 'Payment link');

    update public.manual_payment_links
    set refunded_amount_paise = v_total_refunded_paise,
        refund_status = coalesce(v_new_refund_status, refund_status),
        updated_at = now()
    where id = v_link_id;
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
    corporate_event_id,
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
    v_reg_id,
    v_gm_id,
    v_corp_event_id,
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
    title = excluded.title,
    event_id = coalesce(excluded.event_id, public.finance_transactions.event_id),
    registration_id = coalesce(excluded.registration_id, public.finance_transactions.registration_id),
    guild_member_id = coalesce(excluded.guild_member_id, public.finance_transactions.guild_member_id),
    corporate_event_id = coalesce(excluded.corporate_event_id, public.finance_transactions.corporate_event_id),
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
