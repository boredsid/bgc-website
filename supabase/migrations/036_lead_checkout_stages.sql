-- 036_lead_checkout_stages.sql
-- Tracks checkout drop-off stages on `leads`, promotes abandoned Razorpay
-- checkouts into Drop-offs (preserving the cancelled `registrations` hold row
-- for late UPI reconciliation), and only bumps `users.last_registered_at` once
-- a registration is actually confirmed.

-- 1. Extend leads.last_step and add checkout context columns
alter table public.leads
  drop constraint if exists leads_last_step_check;

alter table public.leads
  add constraint leads_last_step_check
    check (last_step in (
      'phone_entered',
      'name_entered',
      'details_entered',
      'checkout_started',
      'payment_failed'
    ));

alter table public.leads
  add column if not exists checkout_amount_inr integer,
  add column if not exists payment_error text;

comment on column public.leads.checkout_amount_inr is
  'INR amount due at Razorpay checkout when the visitor reached payment.';
comment on column public.leads.payment_error is
  'Short error description from the latest failed Razorpay attempt for this lead, if any.';

-- 2. Keep users.last_registered_at synced when a pending/late registration confirms
create or replace function public.registrations_sync_user_last_registered()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.user_id is not null and new.payment_status = 'confirmed'
     and (tg_op = 'INSERT' or old.payment_status is distinct from 'confirmed') then
    update public.users
    set last_registered_at = greatest(coalesce(last_registered_at, now()), now())
    where id = new.user_id;
  end if;
  return new;
end;
$$;

drop trigger if exists registrations_sync_user_last_registered_trg on public.registrations;
create trigger registrations_sync_user_last_registered_trg
  after insert or update of payment_status on public.registrations
  for each row
  execute function public.registrations_sync_user_last_registered();

-- 3. Update release_unpaid_hold so released self-serve registration holds
--    always surface in `leads` at checkout_started / payment_failed.
create or replace function public.release_unpaid_hold(
  p_entity_type text,
  p_entity_id uuid,
  p_reason text default 'payment_expired'
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_reg record;
  v_gm record;
  v_link record;
  v_member record;
  v_order_status text;
  v_lead_step text;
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

    -- Promote self-serve abandoned checkout holds into Drop-offs (`leads`),
    -- unless the guest already has a real non-cancelled booking for this event.
    if coalesce(v_reg.source, '') <> 'admin'
       and v_reg.phone is not null
       and v_reg.event_id is not null
       and not exists (
         select 1
         from public.registrations r2
         where r2.phone = v_reg.phone
           and r2.event_id = v_reg.event_id
           and r2.id <> v_reg.id
           and r2.payment_status <> 'cancelled'
       ) then
      v_lead_step := case
        when p_reason = 'payment_failed' then 'payment_failed'
        else 'checkout_started'
      end;

      insert into public.leads (
        phone,
        event_id,
        name,
        email,
        seats,
        last_step,
        checkout_amount_inr,
        updated_at
      )
      values (
        v_reg.phone,
        v_reg.event_id,
        nullif(btrim(coalesce(v_reg.name, '')), ''),
        nullif(btrim(coalesce(v_reg.email, '')), ''),
        v_reg.seats,
        v_lead_step,
        v_reg.total_amount,
        now()
      )
      on conflict (phone, event_id) do update
      set
        last_step = case
          when public.leads.last_step = 'payment_failed' or excluded.last_step = 'payment_failed' then 'payment_failed'
          else 'checkout_started'
        end,
        name = coalesce(excluded.name, public.leads.name),
        email = coalesce(excluded.email, public.leads.email),
        seats = coalesce(excluded.seats, public.leads.seats),
        checkout_amount_inr = coalesce(excluded.checkout_amount_inr, public.leads.checkout_amount_inr),
        junk_at = null,
        updated_at = now()
      where public.leads.converted_at is null;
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

revoke all on function public.release_unpaid_hold(text, uuid, text) from public, anon, authenticated;
grant execute on function public.release_unpaid_hold(text, uuid, text) to service_role;

-- 4. Backfill existing abandoned unpaid Razorpay holds into `leads`
insert into public.leads (
  phone,
  event_id,
  name,
  email,
  seats,
  last_step,
  checkout_amount_inr,
  created_at,
  updated_at
)
select distinct on (r.phone, r.event_id)
  r.phone,
  r.event_id,
  nullif(btrim(coalesce(r.name, '')), ''),
  nullif(btrim(coalesce(r.email, '')), ''),
  r.seats,
  case when r.cancellation_reason = 'payment_failed' then 'payment_failed' else 'checkout_started' end,
  r.total_amount,
  r.created_at,
  now()
from public.registrations r
where r.payment_status = 'cancelled'
  and r.razorpay_payment_id is null
  and coalesce(r.source, '') <> 'admin'
  and r.cancellation_reason in ('payment_expired', 'payment_failed', 'user')
  and r.phone is not null
  and r.event_id is not null
  and not exists (
    select 1
    from public.registrations r2
    where r2.phone = r.phone
      and r2.event_id = r.event_id
      and r2.payment_status <> 'cancelled'
  )
order by r.phone, r.event_id, r.created_at desc
on conflict (phone, event_id) do update
set
  last_step = case
    when public.leads.last_step = 'payment_failed' or excluded.last_step = 'payment_failed' then 'payment_failed'
    else 'checkout_started'
  end,
  name = coalesce(excluded.name, public.leads.name),
  email = coalesce(excluded.email, public.leads.email),
  seats = coalesce(excluded.seats, public.leads.seats),
  checkout_amount_inr = coalesce(excluded.checkout_amount_inr, public.leads.checkout_amount_inr),
  updated_at = now()
where public.leads.converted_at is null;

-- 5. Restore users.last_registered_at where an abandoned Razorpay checkout bumped it
update public.users u
set last_registered_at = greatest(
  u.first_registered_at,
  coalesce(
    (
      select max(r.created_at)
      from public.registrations r
      where r.user_id = u.id
        and not (
          r.payment_status = 'cancelled'
          and r.razorpay_payment_id is null
          and coalesce(r.source, '') <> 'admin'
          and r.cancellation_reason in ('payment_expired', 'payment_failed', 'user')
        )
    ),
    u.first_registered_at
  )
)
where exists (
  select 1
  from public.registrations r_ab
  where r_ab.user_id = u.id
    and r_ab.payment_status = 'cancelled'
    and r_ab.razorpay_payment_id is null
    and coalesce(r_ab.source, '') <> 'admin'
    and r_ab.cancellation_reason in ('payment_expired', 'payment_failed', 'user')
);
