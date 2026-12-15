-- 032_razorpay_payment_entity_link_fix.sql
-- Ensure confirm_razorpay_payment always backfills entity_type, registration_id,
-- guild_member_id, and payment_order_id when an earlier payment.authorized or
-- payment.failed webhook created the razorpay_payments row first, and let
-- record_razorpay_refund_finance fall back to razorpay_payments linkage + refresh
-- Finance title/links on conflict.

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
      payment_order_id = coalesce(public.razorpay_payments.payment_order_id, excluded.payment_order_id),
      entity_type = coalesce(public.razorpay_payments.entity_type, excluded.entity_type),
      registration_id = coalesce(public.razorpay_payments.registration_id, excluded.registration_id),
      guild_member_id = coalesce(public.razorpay_payments.guild_member_id, excluded.guild_member_id),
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
    payment_order_id = coalesce(public.razorpay_payments.payment_order_id, excluded.payment_order_id),
    entity_type = coalesce(public.razorpay_payments.entity_type, excluded.entity_type),
    registration_id = coalesce(public.razorpay_payments.registration_id, excluded.registration_id),
    guild_member_id = coalesce(public.razorpay_payments.guild_member_id, excluded.guild_member_id),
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
  v_reg_id uuid;
  v_gm_id uuid;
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

  v_reg_id := coalesce(v_ref.registration_id, v_pay.registration_id);
  v_gm_id := coalesce(v_ref.guild_member_id, v_pay.guild_member_id);

  if (v_ref.registration_id is null and v_reg_id is not null)
    or (v_ref.guild_member_id is null and v_gm_id is not null)
  then
    update public.razorpay_refunds
    set registration_id = v_reg_id,
        guild_member_id = v_gm_id,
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
    v_reg_id,
    v_gm_id,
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
