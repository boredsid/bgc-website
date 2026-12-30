import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// Tests only: migrations 046, 047 and 052 in an in-memory Postgres, over just the columns of
// `events` and `registrations` that online events use.

export async function openOnlineEventsDb(): Promise<PGlite> {
  const db = new PGlite({ parsers: { 1184: (v: string) => v.replace(' ', 'T').replace(/([+-]\d\d)$/, '$1:00') } });
  await db.exec(`create role anon; create role authenticated; create role service_role; create role analytics_ro;
    create schema analytics; alter default privileges in schema public grant all on tables to anon;
    grant usage on schema public to anon, authenticated, service_role;
    create table events (
      id uuid primary key default gen_random_uuid(), name text not null, description text, date timestamptz not null,
      end_date timestamptz, is_all_day boolean not null default false, ends_at timestamptz, venue_name text, venue_area text,
      price integer default 0, capacity integer not null default 20, price_includes text, is_published boolean default true,
      is_collaboration boolean default false, externally_managed boolean not null default false,
      guild_path_exclusive boolean default false, replay_pass_free boolean default false, custom_questions jsonb,
      llm_notes text, external_registration_url text, google_photos_url text, created_at timestamptz default now());
    create table registrations (
      id uuid primary key default gen_random_uuid(), event_id uuid references events(id), name text not null, email text,
      seats integer not null default 1, payment_status text not null default 'confirmed', credited_amount_inr integer default 0, custom_answers jsonb,
      created_at timestamptz default clock_timestamp());`);
  for (const file of ['046_online_events.sql', '047_quiet_invite_updates.sql', '052_event_whatsapp_groups.sql']) {
    const sql = readFileSync(fileURLToPath(new URL(`../../../supabase/migrations/${file}`, import.meta.url).href), 'utf8');
    await db.exec(sql);
    await db.exec(sql); // must be safe to run twice
  }
  return db;
}
