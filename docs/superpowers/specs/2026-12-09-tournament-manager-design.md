# BGC Tournament Manager — Design Spec & Implementation Plan

> [!IMPORTANT]
> **Scope:** Full-admin Tournament Manager in `admin.boardgamecompany.in` + Worker API (`api.boardgamecompany.in`) + Supabase migration `026_tournaments.sql`, starting with the **Tabletop Tour** format and architected for future tournament styles and the upcoming public `boardgamecompany.in/leaderboard`.

---

## 1. Confirmed Design Decisions

| Topic | Confirmed Choice |
|---|---|
| **Scoring types** | **5 types**: Individual VP, Individual Ranking, Single Winner, Team VP, Team Win/Loss ("6" was a typo). |
| **Ties & breakaway bonus** | **Average/fractional rank** for all ties (keeps total base points on every table equal to $\frac{n}{2}(\text{max} + \text{min})$). Breakaway bonus (`vp >= mul * average_vp`) applies to **Types i, ii, and iv** whenever `average_vp > 0`. |
| **Table numbering & sorting priority** | **Fixed physical table number per game copy** (games stay put; players rotate). Optimization priority: **(1) hard constraints** (a–d + min/max per table) → **(2) min copies used** (f: peak copies, then total table-sessions) → **(3) min table-size spread** (g: always 0 or 1) → **(4) min repeat tablemates** (e). |
| **Roster import from event** | Auto-import **confirmed non-host registrations**, expand `seats > 1` into editable placeholders (`"Priya"`, `"Priya +1"`), and allow toggling community hosts/pending registrants, adding walk-ins (phone-first), renaming/linking companions, or excluding no-shows before sorting. |
| **Access control** | **Full BGC admins only** (same as Events, Games, and Finance; guest admins remain isolated and receive `403`). |

---

## 2. Architecture Overview

```mermaid
flowchart LR
    AdminUI["Admin SPA (React 19 + shadcn)<br/>/tournaments & /tournaments/:id"] -->|"fetchAdmin (CF Access JWT)"| Worker["Cloudflare Worker<br/>/api/admin/tournaments*"]
    Worker --> FormatReg["Format Registry<br/>formats/tabletop-tour.ts"]
    Worker --> Scoring["Scoring & Standings Engine<br/>tournaments/scoring.ts"]
    Worker -->|"service_role + atomic RPCs"| DB["Supabase Postgres<br/>6 tournament_* tables"]
    DB -.->|"Future: is_public=true<br/>+ user_id links"| FutureLB["Future: boardgamecompany.in/leaderboard<br/>via public Worker /api/leaderboard"]
```

### Extensibility for Future Tournament Formats
- `tournaments.format` uses a `text + CHECK` column (currently `'tabletop_tour'`, easily extended later with `'swiss'`, `'single_elimination'`, `'round_robin'`, etc.).
- `tournaments.config` (`jsonb`) stores format-specific settings (for Tabletop Tour: `{ min_score, max_score, bonus_multiplier, bonus_points }`).
- Both Worker (`worker/src/tournaments/formats/`) and Admin UI isolate format-specific scheduling & config behind a `TournamentFormatPlugin` interface, while sharing generic tournament primitives (event linkage, player roster, rounds, tables, 5-type scoring, standings, CSV export).

### Readiness for Future `boardgamecompany.in/leaderboard`
- `tournaments.is_public` (`boolean default false`) controls whether a tournament is eligible to appear publicly.
- `tournament_players.user_id` links each participant to `users(id)` (automatically for registered primary attendees, and optionally via phone lookup for companions and walk-ins) — enabling cross-tournament/season leaderboards without exposing private `phone`/`email` columns.
- Both **raw inputs** and **computed `round_score`s** are persisted on `tournament_table_players`, so a future public `GET /api/leaderboard` Worker endpoint can serve sanitized standings without duplicating scoring math on the Astro site.

---

## 3. Database Schema (`supabase/migrations/026_tournaments.sql`)

Follows all existing repo conventions: `uuid_generate_v4()` PKs, `text + CHECK` instead of Postgres enums, RLS enabled with zero anon policies (private/worker-only), explicit `grant all on public.<table> to authenticated, service_role;` on every new table (required before Supabase's 2026-10-30 auto-exposure cutoff), and explicit indexes on every foreign key.

### Entity Relationship

```mermaid
erDiagram
    events ||--o{ tournaments : "hosts (RESTRICT)"
    tournaments ||--o{ tournament_games : "includes (CASCADE)"
    games ||--o{ tournament_games : "selected from (RESTRICT)"
    tournaments ||--o{ tournament_players : "roster (CASCADE)"
    users |o--o{ tournament_players : "linked identity (SET NULL)"
    registrations |o--o{ tournament_players : "imported from (SET NULL)"
    tournaments ||--o{ tournament_rounds : "rounds (CASCADE)"
    tournament_rounds ||--o{ tournament_tables : "tables (CASCADE)"
    tournament_games ||--o{ tournament_tables : "copy played (CASCADE)"
    tournament_tables ||--o{ tournament_table_players : "seated (CASCADE)"
    tournament_players ||--o{ tournament_table_players : "plays at (CASCADE)"
```

### Tables

1. **`tournaments`**
   - `id uuid primary key default uuid_generate_v4()`
   - `event_id uuid not null references events(id) on delete restrict` *(allows multiple tournaments per event; `getEventDeletability` in `worker/src/admin/events.ts` will also guard against deleting events with tournaments)*
   - `name text not null check (char_length(btrim(name)) between 1 and 200)`
   - `format text not null default 'tabletop_tour' check (format in ('tabletop_tour'))`
   - `status text not null default 'draft' check (status in ('draft', 'scheduled', 'in_progress', 'completed', 'cancelled'))`
   - `config jsonb not null default '{"min_score":20,"max_score":80,"bonus_multiplier":1.5,"bonus_points":10}'::jsonb`
   - `schedule_seed integer`
   - `schedule_metrics jsonb` *(e.g. `{ total_tables_used, total_copies_available, max_table_spread, total_repeat_pairings, max_pair_meetings }`)*
   - `is_public boolean not null default false`
   - `notes text`
   - `created_by text`, `updated_by text`, `created_at timestamptz not null default now()`, `updated_at timestamptz not null default now()`
   - Indexes: `(event_id)`, `(status)`, partial `(created_at desc) where is_public = true and status in ('in_progress', 'completed')`.

2. **`tournament_games`** *(the $n$ games with $k_i, s_i, p_i$ and scoring type — since `games` only has `player_count text` and `max_players int`, no `min_players` or `copies`)*
   - `id uuid primary key default uuid_generate_v4()`
   - `tournament_id uuid not null references tournaments(id) on delete cascade`
   - `game_id uuid not null references games(id) on delete restrict`
   - `copies integer not null default 1 check (copies >= 1)` — $k_i$
   - `min_players integer not null check (min_players >= 2)` — $s_i$ *(required $\ge 2$ so $1 - n \ne 0$ and $n - 1 \ne 0$)*
   - `max_players integer not null check (max_players >= min_players)` — $p_i$
   - `scoring_type text not null default 'individual_vp' check (scoring_type in ('individual_vp', 'individual_rank', 'single_winner', 'team_vp', 'team_win_loss'))`
   - `display_order integer not null default 0`
   - `created_at timestamptz not null default now()`
   - Constraints & indexes: `unique (tournament_id, game_id)`, index `(tournament_id)`, index `(game_id)`.

3. **`tournament_players`** *(synced from event registrations + editable)*
   - `id uuid primary key default uuid_generate_v4()`
   - `tournament_id uuid not null references tournaments(id) on delete cascade`
   - `user_id uuid references users(id) on delete set null`
   - `registration_id uuid references registrations(id) on delete set null`
   - `seat_index integer not null default 1 check (seat_index >= 1)` *(1 = primary registrant, 2..seats = companion placeholders)*
   - `display_name text not null check (char_length(btrim(display_name)) between 1 and 120)`
   - `phone text`
   - `source text not null default 'registration' check (source in ('registration', 'walk_in'))`
   - `is_active boolean not null default true` *(false = excluded no-show or dropped; kept so re-syncing registrations never resurrects an excluded player)*
   - `created_at timestamptz not null default now()`, `updated_at timestamptz not null default now()`
   - Partial unique index: `(tournament_id, registration_id, seat_index) where registration_id is not null`
   - Indexes: `(tournament_id)`, `(user_id) where user_id is not null`, `(registration_id) where registration_id is not null`.

4. **`tournament_rounds`**
   - `id uuid primary key default uuid_generate_v4()`
   - `tournament_id uuid not null references tournaments(id) on delete cascade`
   - `round_number integer not null check (round_number >= 1)`
   - `status text not null default 'pending' check (status in ('pending', 'in_progress', 'completed'))`
   - `created_at timestamptz not null default now()`
   - `unique (tournament_id, round_number)`, index `(tournament_id)`.

5. **`tournament_tables`**
   - `id uuid primary key default uuid_generate_v4()`
   - `tournament_id uuid not null references tournaments(id) on delete cascade`
   - `round_id uuid not null references tournament_rounds(id) on delete cascade`
   - `tournament_game_id uuid not null references tournament_games(id) on delete cascade`
   - `table_number integer not null check (table_number >= 1)` *(fixed physical table per game copy across all rounds)*
   - `copy_number integer not null check (copy_number >= 1)` *(1..$k_i$)*
   - `scored_at timestamptz`, `scored_by text`, `notes text`
   - `created_at timestamptz not null default now()`, `updated_at timestamptz not null default now()`
   - `unique (round_id, table_number)`, `unique (round_id, tournament_game_id, copy_number)`
   - Indexes: `(tournament_id)`, `(round_id)`, `(tournament_game_id)`.

6. **`tournament_table_players`** *(player seat + raw inputs + computed scores)*
   - `id uuid primary key default uuid_generate_v4()`
   - `tournament_id uuid not null references tournaments(id) on delete cascade`
   - `round_id uuid not null references tournament_rounds(id) on delete cascade`
   - `table_id uuid not null references tournament_tables(id) on delete cascade`
   - `player_id uuid not null references tournament_players(id) on delete cascade`
   - Raw inputs: `raw_vp numeric(10, 2)`, `manual_rank numeric(6, 2)`, `is_winner boolean`, `team_label text`
   - Computed outputs: `effective_vp numeric(10, 4)`, `table_rank numeric(6, 2)`, `bonus_awarded boolean not null default false`, `round_score numeric(10, 4)`
   - `created_at timestamptz not null default now()`, `updated_at timestamptz not null default now()`
   - Constraints: `unique (round_id, player_id)` *(DB-level guarantee: 1 game per player per round)*, `unique (table_id, player_id)`.
   - Indexes: `(tournament_id)`, `(round_id)`, `(table_id)`, `(player_id)`.

### Atomic Postgres RPCs (`security definer`, `set search_path = public`, execute granted only to `service_role`)
Because Cloudflare Workers Free limits requests to 50 outbound subrequests and stateless isolates can receive concurrent writes, multi-row mutations use single-round-trip atomic RPCs (matching `finance_import_transactions` in migration `019`):
1. `save_tournament_schedule(p_tournament_id, p_seed, p_metrics, p_rounds, p_tables, p_assignments, p_force, p_actor)` — locks tournament row (`FOR UPDATE`), rejects if scored tables exist and `not p_force`, replaces rounds/tables/assignments atomically, updates status to `'scheduled'`.
2. `save_tournament_table_scores(p_table_id, p_entries, p_notes, p_actor)` — updates all seated players' raw & computed columns on that table, stamps `scored_at`/`scored_by`, recalculates `tournament_rounds.status`, and promotes `tournaments.status` from `'scheduled'` to `'in_progress'`.
3. `recompute_tournament_scores(p_tournament_id, p_config, p_entries, p_actor)` — updates `tournaments.config` and batch-updates every already-scored `tournament_table_players` row in one transaction so changing `min_score`/`max_score`/`mul`/`bonus` never drifts.
4. `swap_tournament_table_players(p_round_id, p_player_a, p_player_b)` — verifies neither player's table in `p_round_id` is scored and swaps their `table_id`s atomically.

---

## 4. Tabletop Tour Sorting Algorithm (`worker/src/tournaments/formats/tabletop-tour.ts`)

> [!NOTE]
> **Cloudflare Workers CPU budget:** `wrangler.toml` sets no `[limits]` override, so Workers Free enforces a **10 ms CPU cap**. The solver is designed to run in **< 2–3 ms** in pure ES2022 TypeScript with deterministic seeded RNG (Mulberry32) and strict bounded iteration budgets, verified by Vitest benchmarks.

### Mathematical Foundation
Let $x$ be the number of active players and $n$ the number of games, with game $i$ having copies $k_i$, min players $s_i \ge 2$, max players $p_i \ge s_i$.

- **Valid per-round player counts for game $i$:**
  An integer $m > 0$ is valid for game $i$ **if and only if** $c_i(m) = \lceil m / p_i \rceil \le k_i$ and $m \ge c_i(m) \cdot s_i$. *(Adding extra copies $c' > c_i(m)$ can never fix a violation of $m < c_i(m) s_i$, and always uses more copies.)* Including $m = 0$ (0 copies used in that round) gives the exact feasible set $V_i$.
  With $c = c_i(m)$ copies, splitting $m$ players evenly across $c$ tables yields sizes $\lfloor m/c \rfloor$ and $\lceil m/c \rceil$, so `max_size - min_size` is **always 0 (when $c \mid m$) or 1 (otherwise)**.

- **Existence Theorem (Kőnig's Line Coloring / Birkhoff–von Neumann):**
  A schedule satisfying (3a) $n$ rounds, (3b) capacity & min/max per table, (3c) each player plays each game once, and (3d) each player plays 1 game every round exists **if and only if** there exists an $n \times n$ integer matrix $M = (m_{r,i})$ with:
  1. $m_{r,i} \in V_i$ for all $r, i$
  2. $\sum_{i} m_{r,i} = x$ for all rounds $r$ (every player plays every round)
  3. $\sum_{r} m_{r,i} = x$ for all games $i$ (every player plays every game once)

  Any such matrix represents an $x$-regular bipartite multigraph between rounds and games, which **always** decomposes cleanly into $x$ edge-disjoint perfect matchings (one per player).

### Four-Phase Solver

1. **Phase 0 — Fast Pre-flight Feasibility & Plain-English Diagnostics**
   - Checks $n \ge 1$, $x \ge 2$, $x \ge s_i$ for all $i$, $x \le n \cdot p_i \cdot k_i$ for all $i$, $\sum_i p_i k_i \ge x$, and per-game subset-sum DP verifying $n$ values from $V_i$ can sum to $x$.
   - On failure, returns actionable suggestions (e.g., *"Catan (max 4 × 1 copy) can host at most 16 players across 4 rounds, but you have 20 active players. Add 1 more copy of Catan, add another game, or reduce players to 16."*).

2. **Phase 1 — Optimal Headcount Matrix $M$ (Optimizing 3f then 3g)**
   - Minimizes lexicographically:
     1. **Peak physical copies** $\sum_i \max_r c_i(m_{r,i})$ *(fewest game boxes & tables to set up at the venue)*
     2. **Total table-sessions** $\sum_{r,i} c_i(m_{r,i})$ *(fewest tables played overall)*
     3. **Spread count** $\sum_{r,i} \mathbb{1}[m_{r,i} > 0 \text{ and } c_i(m_{r,i}) \nmid m_{r,i}]$ *(maximizes 0-spread rounds)*
   - Uses column-wise DP lower bounds + symmetry-broken Branch-and-Bound (ordered most-constrained game first, e.g., 2-player even-only games first; last game forced by remaining row sums) with a strict 15,000-node cap, plus a row-repair + 2×2 alternating-rectangle local search fallback for unusually large $n \ge 9$.
   - Assigns fixed physical table numbers sequentially per game: Game 0 gets `1 .. peak[0]`, Game 1 gets `peak[0]+1 .. peak[0]+peak[1]`, etc.

3. **Phase 2 — Exact Kőnig Decomposition + Greedy Initial Seating**
   - Extracts $x$ perfect matchings via DFS augmenting paths ($O(x \cdot n^2)$) using shuffled adjacency from the seeded PRNG, guaranteeing every player plays every game once and 1 game per round.
   - Within each `(round, game)` with $c_{r,i} \ge 2$ tables, seats players greedily onto the non-full table minimizing incremental repeat meetings.

4. **Phase 3 — Bounded Local Search for Repeat-Tablemate Minimization (3e)**
   - Tracks symmetric matrix `meet[u][v]` and minimizes convex repeat penalty $E = \sum_{u < v} \max(0, \text{meet}[u][v] - 1)^3$ *(0 repeats → $E = 0$, stops immediately; strictly prioritizes eliminating 3+ meetings over 2-meetings, and minimizes total 2-meetings)*.
   - Applies two constraint-preserving moves with $O(p_{\max})$ / $O(n \cdot p_{\max})$ incremental delta evaluation:
     - **Move A (Intra-game Table Swap):** swap two players across two tables of the same game in the same round.
     - **Move B (Alternating-Cycle Game Swap):** pick two players $u, v$ and a round $r_0$ where they play different games; trace the disjoint cycle in $\pi_v^{-1} \circ \pi_u$ (length $2 \dots n$) and swap their `(game, table)` seats across all rounds in the cycle. Preserves every player's game coverage and every table's exact headcount!
   - Runs 4 multi-start passes × 1,200 moves (early exit at $E = 0$) and returns the best schedule alongside quality metrics (`total_tables_used`, `max_table_spread`, `total_repeat_pairings`, `max_pair_meetings`).

---

## 5. Scoring & Standings Engine (`worker/src/tournaments/scoring.ts`)

Given table size $n \ge 2$ and tournament config `(min_score, max_score, mul, bonus)` (defaults: `20, 80, 1.5, 10`):

$$\text{base}(r) = \text{min\_score} + \frac{(r - n)(\text{max\_score} - \text{min\_score})}{1 - n}$$

Bonus rule (for VP-bearing types i, ii, iv): let $S = \sum_{j=1}^n \text{vp}_j$. Bonus is awarded iff $S > 0$ and $\text{vp}_i \cdot n + 10^{-9} \ge \text{mul} \cdot S$ *(multiplying by $n$ with $10^{-9}$ epsilon eliminates IEEE-754 division drift on exact boundaries like `1.5 * (40 / 3)`)*.

| Type | Key | Admin Input | Rank & VP Calculation | Round Score |
|---|---|---|---|---|
| **i** | `individual_vp` | `raw_vp` per player | `effective_vp = raw_vp`; descending fractional rank (`1.5` for 2-way tie for 1st) | `base(table_rank) + bonus_if_triggered` |
| **ii** | `individual_rank` | `manual_rank` ($1 \dots n$, ties allowed) | Normalize ascending into fractional `table_rank`; `effective_vp = n - (table_rank - 1)` | `base(table_rank) + bonus_if_triggered` |
| **iii** | `single_winner` | `is_winner` (exactly 1 player) | Winner `table_rank = 1`; others `(2 + n) / 2`; `effective_vp = null`, no bonus | Winner: `max_score`; others: $\frac{\frac{n}{2}(\max + \min) - \max}{n - 1}$ |
| **iv** | `team_vp` | `raw_vp` per player (or per team UI auto-filling teammates) | `effective_vp = raw_vp`; descending fractional rank (teammates tie automatically and share exact rank/score) | `base(table_rank) + bonus_if_triggered` |
| **v** | `team_win_loss` | `is_winner` for $k$ winning-team players ($1 \le k \le n - 1$) | Winners `table_rank = (1 + k) / 2`; losers `(k + 1 + n) / 2`; `effective_vp = null`, no bonus | Winners: `max_score`; losers: $\frac{\frac{n}{2}(\max + \min) - \max \cdot k}{n - k}$ |

### Dynamic Tournament Standings & Tiebreakers
- `tournament_score = sum(round_score)` across all scored rounds for each player (stored as `numeric(10, 4)`, displayed trimmed to up to 2 decimal places e.g. `80`, `42.5`, `33.33`).
- Ranking tiebreakers:
  1. Highest `tournament_score`
  2. Most table wins (1st-place finish or winning team)
  3. Highest single `round_score`
  4. Most breakaway bonuses earned
  5. Shared competition rank if still tied

---

## 6. Worker API Surface (`worker/src/admin/tournaments.ts`)

All routes live under `/api/admin/tournaments*` in `worker/src/index.ts` (full-admin branch only; uses `GET, POST, PATCH, DELETE` matching existing CORS headers — no `PUT`).

| Endpoint | Purpose |
|---|---|
| `GET /api/admin/tournaments` | List tournaments with linked event summary, player/game counts, rounds progress |
| `POST /api/admin/tournaments` | Create tournament for `event_id` + auto-import confirmed non-host registrations |
| `GET /api/admin/tournaments/:id` | Cohesive detail fetch: `{ tournament, event, games, players, rounds, tables, standings, feasibility }` |
| `PATCH /api/admin/tournaments/:id` | Update metadata/status/`is_public`/`config`; if `config` changes, atomically recomputes all scored tables via `recompute_tournament_scores` RPC |
| `DELETE /api/admin/tournaments/:id` | Delete tournament (requires `?force=true` if `in_progress` or `completed`) |
| `POST /api/admin/tournaments/:id/games` | Add game from library with `copies`, `min_players`, `max_players`, `scoring_type` |
| `PATCH /api/admin/tournaments/:id/games/:tgId` | Update game settings (409 if changing `scoring_type` on a game with existing scores) |
| `DELETE /api/admin/tournaments/:id/games/:tgId` | Remove game (blocked once scores exist for it) |
| `POST /api/admin/tournaments/:id/players/sync` | Idempotently sync new registrations (`include_hosts`, `include_pending` flags) & flag cancelled registrations |
| `POST /api/admin/tournaments/:id/players` | Add walk-in player (auto-links `user_id` if `phone` matches `users`) |
| `PATCH /api/admin/tournaments/:id/players/:tpId` | Edit `display_name`, link `phone`/`user_id`, toggle `is_active` |
| `DELETE /api/admin/tournaments/:id/players/:tpId` | Remove unscheduled player |
| `POST /api/admin/tournaments/:id/generate` | Validate & run Tabletop Tour solver (optional `seed`, `force`); persists atomically via `save_tournament_schedule` RPC; returns `422` with structured plain-English suggestions if infeasible |
| `POST /api/admin/tournaments/:id/rounds/:roundId/swap` | Swap two players between unscored tables in the same round via `swap_tournament_table_players` RPC |
| `PATCH /api/admin/tournaments/:id/tables/:tableId/scores` | Validate & compute scores via `scoring.ts`, persist atomically via `save_tournament_table_scores` RPC, return updated table + refreshed `standings` |
| `DELETE /api/admin/tournaments/:id/tables/:tableId/scores` | Clear scores for a table (resets `scored_at` and player scores) |
| `GET /api/admin/tournaments/:id/export` | Download CSV of standings + round-by-round breakdown |

Also update `getEventDeletability` in `worker/src/admin/events.ts` to block deleting an event that has a linked tournament with a clear plain-English message.

---

## 7. Admin SPA Design (`admin/src/`)

Follows all BGC Admin UX guidelines (shadcn `new-york`, Tailwind v4 Orange Energy theme, dual desktop `DataTable` / mobile `MobileCardList`, phone-first autofill, plain-English validation, zero raw JSON):

### Navigation & Routes
- Add **Tournaments** (`Trophy` icon) to `Sidebar.tsx` and mobile `BottomTabBar.tsx` ("More" sheet).
- Routes in `App.tsx`:
  - `/tournaments` → `TournamentsList`
  - `/tournaments/new` → `TournamentsList` + `CreateTournamentDrawer` (`FormDrawer`)
  - `/tournaments/:id` → `TournamentDetail` (full workspace with URL-synced tabs `?tab=setup|rounds|leaderboard`)
- Add a quick **"Create / View Tournament"** shortcut inside `EventDrawer.tsx`.

### Key Flows & Components
1. **`CreateTournamentDrawer`**: Select event (Upcoming/Past grouped, pre-selected via `?event=` if launched from an event) → auto-fills tournament name → select format (`Tabletop Tour`) → collapsible scoring config with live 4-player table point preview → creates tournament + imports players → redirects to `/tournaments/:id?tab=setup`.
2. **`GameSearchPicker`** *(new reusable searchable picker component)*: Live-filters `/api/admin/games` by title, displays `player_count` & `complexity`, hides already-added games, and pre-fills `min_players` / `max_players` by parsing `games.player_count` and `games.max_players`.
3. **Setup Tab (`?tab=setup`)**:
   - **Games list**: add via `GameSearchPicker`, reorder (controls table numbers), inline steppers/selects for copies ($k_i$), min ($s_i$), max ($p_i$), and plain-English scoring type dropdown, plus live per-game capacity summary.
   - **Players roster**: shows active count, "Sync from event" (with optional include hosts/pending), "+ Add walk-in" (phone-first lookup via `/api/admin/lookup-phone`), inline rename & phone-link for multi-seat placeholders (`"Priya +1"`), amber badge if source registration was cancelled, and one-tap exclude/restore toggle for no-shows.
   - **Feasibility & Generate bar**: live green/amber readiness summary with actionable fixes; "Generate Rounds & Tables" / "Re-shuffle Schedule" button; displays Sort Quality Summary (copies used, max spread, repeat tablemates).
4. **Rounds & Tables Tab (`?tab=rounds`)**:
   - Horizontal round pills (`Round 1` … `Round N`) with `scored/total` badges.
   - View toggle: **By Table** (cards showing Table #, Game, Copy, Players, Scored/Pending status, single-tap "Enter Scores" / "Swap player") and **By Player** (instant search showing any player's full table itinerary across all rounds).
   - **"Copy Round for WhatsApp"** button for instant venue group announcements.
5. **`TableScoreSheet`** *(responsive bottom sheet on mobile / right drawer on desktop)*:
   - Tailored inputs per `scoring_type`: numeric VP keypad (`individual_vp`), single-tap `1..n` rank buttons (`individual_rank`), single-tap winner radio cards (`single_winner`), "By Team" or "Per Player" toggle (`team_vp`), and winning-team multi-select cards (`team_win_loss`).
   - Live client-side preview (mirroring `scoring.ts`) displays exact Rank, Table Average / Bonus Threshold, Bonus star (`★ +10`), and `Round Score` before saving!
6. **Leaderboard Tab (`?tab=leaderboard`)**:
   - KPI summary strip + "Copy Standings for WhatsApp" + "Export CSV" + "Mark Completed" + "Ready for public leaderboard (`is_public`)" toggle.
   - Standings table (desktop) / expandable cards (mobile) with rank badges, per-round score cells (with bonus indicator), table wins, and bold `Total Score`; tapping any player expands their round-by-round breakdown.

---

## 8. Staged Subagent Implementation Plan

Once approved, we will execute development in 3 clean stages using parallel subagents:

### Stage 1 — Database & Core Domain Engines (2 subagents in parallel)
- **Subagent A (Database Migration):**
  - Write `supabase/migrations/026_tournaments.sql` (6 tables, constraints, FK indexes, RLS, `authenticated, service_role` grants, and 4 atomic RPCs).
  - Double-check all SQL constraints, idempotency, and `search_path` security.
- **Subagent B (Scoring & Tabletop Tour Solver + Tests):**
  - Implement `worker/src/tournaments/types.ts`, `scoring.ts`, `formats/types.ts`, `formats/tabletop-tour.ts`, `formats/index.ts`.
  - Write thorough Vitest suites (`scoring.test.ts` covering all 5 types, ties, bonus precision, standings tiebreakers; `tabletop-tour.test.ts` covering feasibility diagnostics, optimal copies/spread, heterogeneous games, repeat minimization, determinism, and < 5 ms performance benchmarks).

### Stage 2 — Worker API & Admin SPA (2 subagents in parallel)
- **Subagent C (Worker API & Event Guard):**
  - Implement `worker/src/admin/tournaments.ts` and wire routes in `worker/src/index.ts`.
  - Update `getEventDeletability` in `worker/src/admin/events.ts` to check linked tournaments.
  - Write `worker/src/admin/tournaments.test.ts` + update `worker/src/admin/events.test.ts`.
- **Subagent D (Admin SPA UI & Tests):**
  - Add tournament types in `admin/src/lib/types.ts` and client scoring/formatting helpers in `admin/src/lib/tournaments.ts` (+ tests).
  - Build `GameSearchPicker.tsx`, `TournamentsList.tsx`, `CreateTournamentDrawer.tsx`, `TournamentDetail.tsx`, `TournamentSetupTab.tsx`, `TournamentRoundsTab.tsx`, `TournamentLeaderboardTab.tsx`, `TableScoreSheet.tsx`.
  - Wire routes & nav in `App.tsx`, `Sidebar.tsx`, `BottomTabBar.tsx`, and `EventDrawer.tsx`.
  - Write RTL tests for key flows (`TournamentsList`, `TableScoreSheet`, `GameSearchPicker`, client scoring mirror).

### Stage 3 — Integration, Verification & Docs
- Run full test suites & builds:
  - `cd worker && npm test && npx tsc --noEmit`
  - `cd admin && npm test && npm run build`
- Save final spec to `docs/superpowers/specs/2026-12-09-tournament-manager-design.md` and update `AGENTS.md` with migration `026`, new tables, and `/api/admin/tournaments*` endpoints.
- Provide controlled deployment checklist: inspect `supabase migration list --linked` before applying migration `026` (due to numeric vs timestamp ID divergence), run `cd worker && npx wrangler deploy`, and push to `main` for Pages deploy.
