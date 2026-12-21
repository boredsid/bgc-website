-- 042_games_bgg_fields.sql
-- Adds BoardGameGeek metadata columns to `public.games`:
--   - bgg_id: positive BoardGameGeek object ID (used to link cards to boardgamegeek.com/boardgame/<id>)
--   - image_url: HTTPS box-art thumbnail URL from BGG (cf.geekdo-images.com)
--   - year_published: publication year from BGG
--
-- Unlike owned_by, currently_with, notes, and held_since, these are public
-- library catalog fields safe to expose on boardgamecompany.in/library.

alter table public.games
  add column if not exists bgg_id integer,
  add column if not exists image_url text,
  add column if not exists year_published integer;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'games_bgg_id_positive' and conrelid = 'public.games'::regclass
  ) then
    alter table public.games
      add constraint games_bgg_id_positive
      check (bgg_id is null or bgg_id > 0);
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'games_image_url_https' and conrelid = 'public.games'::regclass
  ) then
    alter table public.games
      add constraint games_image_url_https
      check (image_url is null or image_url ~ '^https://');
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'games_year_published_valid' and conrelid = 'public.games'::regclass
  ) then
    alter table public.games
      add constraint games_year_published_valid
      check (year_published is null or (year_published >= 1800 and year_published <= 2100));
  end if;
end $$;

-- Non-unique partial index: BGC stores one row per physical copy, so multiple
-- copies of the same game (e.g. Codenames, Splendor) share a bgg_id.
create index if not exists games_bgg_id_idx
  on public.games (bgg_id)
  where bgg_id is not null;

comment on column public.games.bgg_id is
  'BoardGameGeek thing/object ID for linking to https://boardgamegeek.com/boardgame/<id>. Publicly readable.';

comment on column public.games.image_url is
  'HTTPS box-art thumbnail URL sourced from BoardGameGeek (cf.geekdo-images.com). Publicly readable.';

comment on column public.games.year_published is
  'Publication year sourced from BoardGameGeek. Publicly readable.';

-- Refresh analytics.games view so Ask AI can also inspect BGG coverage.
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
  g.held_since,
  g.bgg_id,
  (g.bgg_id is not null) as has_bgg_link,
  g.year_published
from public.games g;

grant select on analytics.games to analytics_ro;
