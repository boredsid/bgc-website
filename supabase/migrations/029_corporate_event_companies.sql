-- 029_corporate_event_companies.sql
-- A corporate event can involve several companies (e.g. a Basecamp-week
-- session for Wispr Flow), each with its own logo. `companies` is now the
-- source of truth:
--
--   companies = [{ "name": "Basecamp", "logo_url": "https://…" | null }, …]
--
-- `company_name` and `logo_url` stay as derived columns so existing readers
-- (finance transaction links, exports, older admin builds) keep working:
-- company_name = names joined with " × ", logo_url = first company's logo.
-- A trigger keeps them in sync on every write.

alter table corporate_events
  add column companies jsonb not null default '[]'::jsonb;

alter table corporate_events
  add constraint corporate_events_companies_is_array
  check (jsonb_typeof(companies) = 'array');

-- Backfill: every existing row becomes a one-company list.
update corporate_events
set companies = jsonb_build_array(jsonb_build_object('name', company_name, 'logo_url', logo_url))
where companies = '[]'::jsonb;

create or replace function corporate_events_sync_companies()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  -- A write that only sets the legacy columns (no companies) becomes a
  -- one-company list, so both shapes stay consistent.
  if jsonb_array_length(new.companies) = 0 then
    if new.company_name is not null and btrim(new.company_name) <> '' then
      new.companies := jsonb_build_array(
        jsonb_build_object('name', btrim(new.company_name), 'logo_url', nullif(btrim(coalesce(new.logo_url, '')), ''))
      );
    end if;
    return new;
  end if;

  select
    string_agg(btrim(c.value->>'name'), ' × ' order by c.ord),
    (array_agg(nullif(btrim(coalesce(c.value->>'logo_url', '')), '') order by c.ord))[1]
  into new.company_name, new.logo_url
  from jsonb_array_elements(new.companies) with ordinality as c(value, ord);

  return new;
end;
$$;

create trigger corporate_events_sync_companies
  before insert or update on corporate_events
  for each row execute function corporate_events_sync_companies();
