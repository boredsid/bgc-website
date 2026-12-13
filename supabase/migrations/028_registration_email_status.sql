-- Track confirmation email delivery state on registrations so admins can see
-- at a glance whether a registrant's email was sent, is in progress, or failed.
--
-- Pre-migration rows and manual registrations created without an email keep
-- email_status = null.

alter table public.registrations
  add column if not exists email_status text,
  add column if not exists email_sent_at timestamptz,
  add column if not exists email_error text;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'registrations_email_status_check'
      and conrelid = 'public.registrations'::regclass
  ) then
    alter table public.registrations
      add constraint registrations_email_status_check
      check (email_status is null or email_status in ('sending', 'sent', 'failed'));
  end if;
end $$;

comment on column public.registrations.email_status is
  'Delivery state of the confirmation email: sending, sent, failed, or null when not tracked / no email.';

comment on column public.registrations.email_sent_at is
  'Timestamp when the confirmation email was accepted by the email provider.';

comment on column public.registrations.email_error is
  'Short redacted error summary when email_status is failed.';
