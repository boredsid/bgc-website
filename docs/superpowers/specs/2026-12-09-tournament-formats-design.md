# BGC Tournament Manager — Multi-Format Expansion Plan

> [!IMPORTANT]
> **Goal:** Add all 5 shortlisted tournament formats — **Single-Game Open** (with optional Final Table), **Round Robin**, **King of the Hill**, **Open Play**, and **Knockout Brackets** (Single Elimination 1v1 & Multiplayer Pods + Double Elimination 1v1) — on top of the existing `tournament_*` schema, Worker API, Admin SPA, and public `/leaderboard`.
>
> **Delivery strategy:** One unified, strictly additive Supabase migration (`027_tournament_formats.sql`), shipped across **4 independently testable & deployable phases**.

---

## 1. Confirmed Product Decisions

| Topic | Confirmed Choice |
|---|---|
| **Formats to add** | `single_game_open`, `round_robin`, `king_of_the_hill`, `open_play`, `knockout` (alongside existing `tabletop_tour`). |
| **Single-Game Open** | Configurable $R$ upfront heats + **optional Final Table toggle** (seating top active players onto a championship table after Heat $R$). |
| **Round Robin** | 1v1 circle-method (single or double round robin), automatic byes for odd counts, wave splitting when copies $< \lfloor x/2 \rfloor$, Match Points (`3/1/0`) or Normalized scoring, H2H + Sonneborn–Berger tiebreakers. |
| **King of the Hill** | Round-by-round promotion/relegation across ordered tables (`Table 1 = The Hill`); **supports both ranking modes** via toggle: **Final Table Position** (default) and **Cumulative Points**. |
| **Open Play** | Ad-hoc "score-as-you-go" game logging with Normalized or Win-Points scoring, optional **Best-$K$ games**, minimum games to qualify, and repeat-game toggle. |
| **Knockout Brackets** | **Single Elimination** (1v1 + Multiplayer Pods, optional 3rd-place match) **and Double Elimination** (1v1 with Losers Bracket, Grand Final, and optional bracket reset). |
| **Rollout** | Unified 4-phase plan with a single database migration (`027`), executed phase-by-phase. |

---

## 2. Shared Architecture Overview

Right now, [`TournamentFormatPlugin`](file:///Users/siddhantnarula/Projects/bgc-website/worker/src/tournaments/formats/types.ts#L13-L29) assumes every format is upfront, shares [`TabletopTourConfig`](file:///Users/siddhantnarula/Projects/bgc-website/worker/src/tournaments/types.ts#L34-L39), and uses a single [`computeStandings`](file:///Users/siddhantnarula/Projects/bgc-website/worker/src/tournaments/scoring.ts#L422) function. Generalizing the plugin boundary lets all 6 formats share the exact same 6 tables, 5-type scoring UI, CSV export, and `/leaderboard` plumbing.

```mermaid
flowchart LR
    Admin["Admin SPA<br/>Create / Setup / Rounds / Bracket / Log Game"] -->|"CF Access JWT"| Worker["Cloudflare Worker<br/>/api/admin/tournaments*"]
    Public["Public /leaderboard<br/>Standings / Tables / Bracket"] -->|"Public GET"| LB["Worker<br/>/api/leaderboard*"]
    Worker --> Reg["Format Plugin Registry<br/>6 formats"]
    LB --> Reg
    Reg --> Score["Scoring Primitives<br/>scoring.ts"]
    Reg --> Shared["Shared Solver Helpers<br/>formats/shared.ts"]
    Worker -->|"service_role + atomic RPCs"| DB["Supabase Postgres<br/>6 tournament_* tables + meta jsonb"]
    LB -->|"service_role (read-only)"| DB
```

### Format Capability Matrix

| Format | Key | Scheduling Mode | Games | Scoring Modes | Next Round | Manual Seeding |
|---|---|---|---|---|---|---|
| **Tabletop Tour** | `tabletop_tour` | `upfront` | $1\text{–}N$ | Normalized (5 types) | No | No |
| **Single-Game Open** | `single_game_open` | `upfront` (+ optional Final) | 1 | Normalized (5 types) | Final Table only | No |
| **Round Robin** | `round_robin` | `upfront` | $1\text{–}N$ (2p capable) | Match Points (`3/1/0`) or Normalized | No | No |
| **King of the Hill** | `king_of_the_hill` | `round_by_round` | $1$ (or rotating per round) | Normalized (5 types) | Yes (Rounds $2\dots R$) | Optional |
| **Open Play** | `open_play` | `ad_hoc` | $1\text{–}N$ pool | Normalized or Win Points (`3/1`) | No (ad-hoc log) | No |
| **Knockout Brackets** | `knockout` | `round_by_round` | 1 | 5 types (+ VP cutoff tiebreaker) | Yes (bracket stages) | Optional |

---

## 3. Database Migration (`supabase/migrations/027_tournament_formats.sql`)

Strictly additive and backward-compatible with [`026_tournaments.sql`](file:///Users/siddhantnarula/Projects/bgc-website/supabase/migrations/026_tournaments.sql). All constraint changes use idempotent `DO $$` checks against `pg_constraint`, and every new RPC follows the same `security definer`, `set search_path = public`, top-down `tournaments ... for update` locking, and `service_role`-only execution grants.

### Schema Additions
1. **Expand `tournaments.format` CHECK constraint:**
   Drop the unnamed `format` check constraint on `public.tournaments` via `pg_constraint` lookup and add named constraint `tournaments_format_check`:
   ```sql
   check (format in (
     'tabletop_tour',
     'single_game_open',
     'round_robin',
     'king_of_the_hill',
     'open_play',
     'knockout'
   ))
   ```
2. **Refresh `tournaments_public_idx`:**
   Recreate the partial index with `where is_public = true and status in ('scheduled', 'in_progress', 'completed')` so `scheduled` public tournaments (already served by [`leaderboard.ts`](file:///Users/siddhantnarula/Projects/bgc-website/worker/src/leaderboard.ts#L20)) use the index.
3. **Add `tournament_players.seed`:**
   `seed integer` (nullable, idempotent check `seed is null or seed >= 1`) for manual seeding in `knockout` and `king_of_the_hill`.
4. **Add `meta jsonb` on `tournament_rounds` and `tournament_tables`:**
   - `tournament_rounds.meta`: `{ label?, is_final?, logical_round?, wave?, byes?: Array<{ player_id, bracket?, reason? }>, bracket_phase?, played_at? }`
   - `tournament_tables.meta`: `{ is_hill?, movements?: Record<playerId, 'promoted' | 'relegated' | 'stayed' | 'new'>, bracket?, match_id?, match_index?, bracket_round?, feeds_winner_to?, feeds_loser_to?, advances_count?, physical_table?, wave?, slot_order? }`

### Atomic RPC Functions
1. **Update `save_tournament_schedule`** *(same 8-param signature)*:
   Read optional `meta jsonb` from each element of `p_rounds` and `p_tables` inside `jsonb_to_recordset` and persist to `tournament_rounds.meta` / `tournament_tables.meta`. Existing `tabletop_tour` callers omit `meta` and insert `NULL` seamlessly.
2. **`append_tournament_round(p_tournament_id, p_round_number, p_round_meta, p_tables, p_assignments, p_actor)`**:
   - Locks `tournaments` `for update`.
   - Enforces `p_round_number = coalesce(max(round_number), 0) + 1` (`ROUND_SEQUENCE_MISMATCH` prevents duplicate/race generation).
   - Verifies the previous round has zero unscored tables (`PREVIOUS_ROUND_INCOMPLETE`).
   - Atomically inserts the new round, its tables (with `meta`), and player assignments.
   - Updates `tournaments.status` (`'draft'` → `'scheduled'`, preserving `'in_progress'`).
3. **`delete_last_tournament_round(p_tournament_id, p_round_id, p_force, p_actor)`**:
   - Locks `tournaments` `for update`.
   - Verifies `p_round_id` is the latest (`max(round_number)`) round (`NOT_LATEST_ROUND`).
   - Blocks unless `p_force = true` if any table in that round is scored (`ROUND_HAS_SCORES`).
   - Deletes the round (cascading tables & assignments) and reconciles `tournaments.status` (`'draft'` if 0 rounds remain, `'scheduled'` if 0 scored tables remain).
   - Powers **"Undo Last Round"** so an admin can fix a typo in Round $r$ even after generating Round $r+1$.
4. **`log_open_play_table(p_tournament_id, p_tournament_game_id, p_entries, p_notes, p_round_meta, p_table_meta, p_actor)`**:
   - Locks `tournaments` `for update` and checks `format = 'open_play'` (`INVALID_FORMAT_FOR_OPEN_PLAY`).
   - Validates game and $\ge 2$ distinct players belong to the tournament.
   - Creates a 1-table `tournament_rounds` row (`round_number = max + 1`, `status = 'completed'`), a scored `tournament_tables` row (`table_number = 1, copy_number = 1`), and all `tournament_table_players` rows with raw + computed scores in one transaction.
   - Because each logged game gets its own `round_id`, existing `unique (round_id, player_id)` and `unique (round_id, tournament_game_id, copy_number)` constraints stay 100% intact, and existing score-edit and config-recompute RPCs work untouched.
5. **`delete_open_play_table(p_tournament_id, p_table_id, p_actor)`**:
   - Locks `tournaments` `for update`, verifies `format = 'open_play'`, deletes the 1-table `tournament_rounds` row for `p_table_id` (cascading table + scores), and reconciles tournament status if zero sessions remain.

> [!NOTE]
> No new tables are introduced, so no new table grants are needed; every new RPC gets explicit `revoke all ... from public, anon, authenticated; grant execute ... to service_role;`.

---

## 4. Plugin Contract & Shared Primitives (`worker/src/tournaments/`)

### Generalized `TournamentFormatPlugin<TConfig>` ([`formats/types.ts`](file:///Users/siddhantnarula/Projects/bgc-website/worker/src/tournaments/formats/types.ts))
- **Metadata & flags:** `format`, `label`, `description`, `schedulingMode: 'upfront' | 'round_by_round' | 'ad_hoc'`, `allowsScheduleGeneration`, `allowsNextRound`, `allowsPlayerSwap`, `supportsSeeding`.
- **Config lifecycle:** `defaultConfig()`, `normalizeConfig(raw)`, `validateConfig(raw)`.
- **Feasibility:** `checkFeasibility(games, players, config)` (now receives `config` so format-specific rules like `rounds`, `pod_size`, `promote_count`, `double_round_robin` are validated pre-flight).
- **Table scoring:** `scoreTable(scoringType, entries, config, tableMeta?)` — delegates to [`scoreTable`](file:///Users/siddhantnarula/Projects/bgc-website/worker/src/tournaments/scoring.ts#L179) by default, overridden for Match Points (`round_robin`), Win Points (`open_play`), and cutoff tie validation (`knockout`).
- **Scheduling:**
  - `generateSchedule(games, players, config, seed?)` (all rounds for `upfront`, Round 1 for `round_by_round`, error for `ad_hoc`).
  - Optional `canGenerateNextRound(state)` and `generateNextRound(state, seed?)` for `round_by_round` and `single_game_open`'s Final Table.
  - Optional `canModifyRoundScores(roundNumber, state)` returning `{ ok: false, error }` (`409 downstream_round_exists`) when a dependent later round already exists.
- **Standings:** `computeStandings(state)` — single source of truth called by [`admin/tournaments.ts`](file:///Users/siddhantnarula/Projects/bgc-website/worker/src/admin/tournaments.ts), CSV export, and public [`leaderboard.ts`](file:///Users/siddhantnarula/Projects/bgc-website/worker/src/leaderboard.ts).

### Shared Solver Module (`worker/src/tournaments/formats/shared.ts`)
Extract pure, deterministic helpers from [`tabletop-tour.ts`](file:///Users/siddhantnarula/Projects/bgc-website/worker/src/tournaments/formats/tabletop-tour.ts) without altering Tabletop Tour's existing behavior or seeds:
- `pickSeed`, `createMulberry32`, `shuffleInPlace`, `sortGames`, `sortActivePlayers`
- `computeBalancedTableSizes(playerCount, minPlayers, maxPlayers, maxCopies)` → returns exact table count $c = \lceil x / p_{\max} \rceil$, balanced sizes (spread 0 or 1, larger tables first), and feasibility diagnostics.
- `minimizeRepeatsIntraRound(roundTables, numPlayers, rng, maxEvals)` → Move-A intra-round swap local search minimizing $\sum_{u < v} \max(0, \text{meet}[u][v] - 1)^3$.

### Extended `StandingRow` (backward-compatible)
Keep all existing fields on [`StandingRow`](file:///Users/siddhantnarula/Projects/bgc-website/worker/src/tournaments/types.ts#L141-L153) and add optional display/tiebreak fields:
- `ties?: number`, `losses?: number`
- `tiebreaker_value?: number | null`, `tiebreaker_label?: string | null`
- `qualified?: boolean`, `counted_round_numbers?: number[]` (Open Play)
- `current_table_number?: number | null` (King of the Hill)
- `elimination_status?: 'champion' | 'runner_up' | 'active' | 'losers_bracket' | 'eliminated'`, `eliminated_round_label?: string | null` (Knockout)

---

## 5. Detailed Design of All 5 New Formats

### 5.1 Single-Game Open (`single_game_open`)
- **Config:** `{ rounds: 3, include_final_table: false, final_table_size: null, min_score: 20, max_score: 80, bonus_multiplier: 1.5, bonus_points: 10 }`.
- **Feasibility:** Exactly 1 game; $x \ge s_{\min}$; $c = \lceil x / p_{\max} \rceil \le \text{copies}$ and $x \ge c \cdot s_{\min}$. If `include_final_table`, verify `final_table_size` (default $\min(x, p_{\max})$) $\in [s_{\min}, p_{\max}]$ and $\le x$.
- **Heats (`generateSchedule`):** Generates $R$ rounds (`meta.label = "Heat 1" … "Heat R"` when Final Table is enabled, else `"Round 1" … "Round R"`), $c$ tables per heat (`table_number = 1..c`, `copy_number = 1..c`), balanced sizes (spread $\le 1$), optimized with 4-start Move-A repeat minimization (< 0.5 ms CPU for 60 players × 5 heats).
- **Optional Final Table (`generateNextRound`):** Unlocked once all $R$ heats are scored. Picks top `final_table_size` **active** players from heat standings (skipping withdrawn no-shows) and appends Round $R + 1$ with `meta: { label: 'Final Table', is_final: true }`, 1 table (`table_number = 1`).
- **Standings:** Cumulative normalized score during heats. Once the Final Table is scored, Final Table players occupy ranks $1 \dots p$ ordered by Final Table `table_rank ASC` (tiebreaks: Final `round_score`, cumulative heat score, heat wins); remaining players occupy ranks $p+1 \dots N$ by cumulative heat score.

### 5.2 Round Robin (`round_robin`)
- **Config:** `{ double_round_robin: false, scoring_mode: 'match_points' | 'normalized', win_points: 3, draw_points: 1, loss_points: 0, bye_points: 0, min_score: 20, max_score: 80, bonus_multiplier: 1.5, bonus_points: 10 }`.
- **Feasibility:** $\ge 1$ game, every game must support 2 players (`min_players <= 2 && max_players >= 2`). Active players $x \ge 2$ (guardrails at $x \le 32$ single RR / $x \le 20$ double RR so round counts stay practical). Works even when `copies < floor(x / 2)` by splitting into waves (summary notes wave count and suggests extra copies if desired).
- **Scheduling (`generateSchedule`):**
  - Seeded shuffle → classic **Berger circle method** ($m - 1$ logical rounds for even $m$, adding a `BYE` sentinel when $x$ is odd).
  - Double RR repeats the cycle with flipped seat order.
  - Multiple games rotate cleanly across logical rounds: `games[(logicalRound - 1) % games.length]`.
  - If $\lfloor x/2 \rfloor > \text{copies}$, splits each logical round into $\lceil \lfloor x/2 \rfloor / \text{copies} \rceil$ waves (`meta: { label: "Round L · Wave w", logical_round: L, wave: w, byes }`) so `copy_number <= copies` always holds.
- **Scoring:**
  - `match_points`: evaluates `table_rank` via the game's 5-type input (`1` vs `2` = win/loss; `1.5` = draw on VP/rank ties) and awards `win_points` / `draw_points` / `loss_points` (no breakaway bonus).
  - `normalized`: standard 5-type linear + bonus scoring.
- **Standings & tiebreakers:**
  1. `total_score` DESC (sum of match/round scores + `bye_points` for completed rounds where the player had a bye)
  2. **Head-to-head** mini-table among tied players (applied when all tied pairs have played each other)
  3. **Sonneborn–Berger** DESC ($\sum \text{defeated opp scores} + 0.5 \sum \text{drawn opp scores}$)
  4. `table_wins` DESC
  5. VP differential (`sum(my_vp - opp_vp)`) DESC (or `highest_round_score` DESC)
  6. Shared competition rank.

### 5.3 King of the Hill (`king_of_the_hill`)
- **Config:** `{ rounds: 4, promote_count: 1, relegate_count: 1, ranking_mode: 'final_table_position' | 'cumulative_points', seeding: 'random' | 'manual', min_score: 20, max_score: 80, bonus_multiplier: 1.5, bonus_points: 10 }`.
- **Feasibility:** $\ge 1$ game (1 game repeats; $>1$ games rotate per round). For each game, active players $x$ must yield **$c \ge 2$** valid tables ($c \le \text{copies}$, $x \ge c \cdot s_{\min}$) so promotion/relegation is meaningful; warn/reject if `promote_count + relegate_count > min_table_size`.
- **Round 1 (`generateSchedule`):** Generates **Round 1 only**. Seats active players by `seed` (`manual`) or Mulberry32 shuffle (`random`) onto balanced Tables `1 .. c` (fuller tables first so Table 1 is premier). Table 1 carries `meta: { is_hill: true }`.
- **Rounds $2 \dots R$ (`generateNextRound`):**
  - Requires Round $r$ to be 100% scored.
  - Within each Table $t$, orders players by `table_rank ASC` → `raw_vp DESC` → cumulative `total_score DESC` → seeded coin flip (admins can always override via Swap before scoring).
  - Computes target table + movement tag (`promoted`, `stayed`, `relegated`): top `promote_count` from Table $t > 1$ target $t - 1$; bottom `relegate_count` from Table $t < c$ target $t + 1$; middle players stay on $t$.
  - **Mid-event resilience:** Excludes inactive/dropped players (`is_active === false`), appends late walk-ins at the bottom with movement `'new'`, recomputes balanced table sizes for the current active count, and fills Tables `1 .. c'` in priority order `(targetTable ASC, priorTableRank ASC)` so every table stays valid with spread $\le 1$.
  - Persists `meta.movements` on each table for `↑ Promoted` / `↓ Relegated` / `New` badges.
- **Standings:**
  - `final_table_position` (default): Ranks players by latest scored round participation → `table_number ASC` (Table 1 first) → `table_rank ASC` → cumulative `total_score DESC` → `table_wins DESC`.
  - `cumulative_points`: Standard cumulative normalized `total_score` standings (still displaying current table & `👑 Table 1` badges).

### 5.4 Open Play / Convention Ladder (`open_play`)
- **Config:** `{ scoring_mode: 'normalized' | 'win_points', win_points: 3, participation_points: 1, best_k_games: null, min_games_to_qualify: 0, allow_repeat_games: true, min_score: 20, max_score: 80, bonus_multiplier: 1.5, bonus_points: 10 }`.
- **Feasibility:** Ready when `games.length >= 1`, `activePlayers >= 2`, and at least one game satisfies `min_players <= activePlayers`.
- **Game Logging (`POST /api/admin/tournaments/:id/open-play/tables`):**
  - Picks any game from the tournament's pool, selects `min_players .. max_players` players (with quick inline walk-in add), scores via `normalized` or `win_points` (winners/tied-1st get `win_points`, others get `participation_points`), and commits atomically via `log_open_play_table` RPC.
  - Each logged table is a 1-table `tournament_rounds` row (`meta: { label: "Game #N", played_at }`), supporting existing score editing (`PATCH .../scores`), config recomputation, and mistake removal (`DELETE .../open-play/tables/:tableId`).
- **Standings:**
  - If `allow_repeat_games === false`: keeps only each player's highest-scoring play per distinct `tournament_game_id`.
  - If `best_k_games !== null`: sums only the player's top $K$ eligible `round_score`s and records `counted_round_numbers` so UI clearly marks counted vs dropped games.
  - If `min_games_to_qualify > 0`: sets `qualified = eligibleCount >= min_games_to_qualify`; qualified players rank above unqualified players (who still appear with a `"Needs X more"` badge).

### 5.5 Knockout Brackets (`knockout`)
- **Config:** `{ bracket_type: 'single_elimination' | 'double_elimination', pod_size: 2, advance_per_table: 1, third_place_match: false, bracket_reset: true, seeding: 'random' | 'manual', min_score: 20, max_score: 80, bonus_multiplier: 1.5, bonus_points: 10 }`.
- **Feasibility:**
  - Exactly 1 game, with `game.min_players <= config.pod_size <= game.max_players`.
  - `double_elimination`: requires `pod_size === 2`, `advance_per_table === 1`, $4 \le x \le 64$.
  - `single_elimination` (1v1): requires $2 \le x \le 64$, `advance_per_table === 1`.
  - `single_elimination` (Pods, `pod_size >= 3`): requires `1 <= advance_per_table < pod_size`, and **pre-simulates the entire pod tree** down to the Final Table (`remaining <= pod_size`), catching impossible intermediate counts before Round 1 (e.g. 20 players in 4p top-1 pods leaving 5 winners for a `min_players = 3` game) and suggesting exact fixes.
  - Supports `copies < matches_in_round` cleanly by recording `meta.wave` and `meta.physical_table` while keeping unique `table_number` / `copy_number` per match in that round.
- **1v1 Single Elimination:**
  - Standard bracket size $B = 2^{\lceil \log_2 x \rceil}$ with canonical tournament seeding (`1 vs B`, `2 vs B-1`, …) so top seeds meet as late as possible.
  - Top $B - x$ seeds receive Round 1 byes in `round.meta.byes` and slot directly into Round 2.
  - Round labels auto-name from the end: `"Round of 16"`, `"Quarterfinals"`, `"Semifinals"`, `"Final"`.
  - If `third_place_match === true` and $B \ge 4$, the Final round also includes a 3rd-place table (`meta.bracket = 'third_place'`) between the two Semifinal losers.
- **1v1 Double Elimination (Wave-Synchronized Stages):**
  - Maps Winners Bracket ($k = \log_2 B$ rounds) and Losers Bracket ($2(k - 1)$ rounds) onto sequential `tournament_rounds` where **every player plays at most once per round** (guaranteeing `unique (round_id, player_id)`):
    - Round 1: `WB R1` (with byes auto-advanced)
    - For $j = 2 \dots k$:
      - Stage A: `WB Rj` + `LB R(2j - 3)` (disjoint player sets; phantom-bye LB matches auto-advance into `round.meta.byes`)
      - Stage B: `LB R(2j - 2)` (LB winners vs WB R$j$ losers, alternating cross-seed order to prevent immediate rematches)
    - Next: `Grand Final` (`GF-1`: WB Champion vs LB Champion)
    - Conditional final stage: `Grand Final Reset` (`GF-2`) — offered **only** when `bracket_reset === true` and the Losers Champion wins `GF-1`.
- **Multiplayer Pod Elimination:**
  - Round 1 splits $x$ players into $t_1 = \lceil x / \text{pod\_size} \rceil$ balanced tables (seeded snake-drafted if `manual`, shuffled if `random`).
  - Each subsequent round takes the top `advance_per_table` from each table and forms balanced pods until a single **Final Table** crowns the champion.
- **Cutoff Tie Validation & Inline Tiebreaker:**
  - `knockoutPlugin.scoreTable` rejects any tie straddling the advancement cutoff (`sorted[advances - 1].table_rank === sorted[advances].table_rank`).
  - **VP tiebreaker support:** When `individual_vp` ties on raw VP across the cutoff (e.g. 78–78 in Wingspan), passing `is_winner: true` (or `manual_rank` for multi-advancer pods) resolves the tie cleanly while preserving the players' real `raw_vp` values! `TableScoreSheet` surfaces an inline one-tap **"Pick tiebreaker winner"** prompt whenever a VP cutoff tie is entered.
- **Standings:** Ranked by elimination placement (`Champion` → `Runner-Up` → `3rd Place` → `Semifinalists` → `Quarterfinalists`…; while live, active players ahead of eliminated, WB ahead of LB), broken by wins and cumulative score.

---

## 6. Worker API & Public Leaderboard Surface

### New & Updated Admin Routes ([`worker/src/index.ts`](file:///Users/siddhantnarula/Projects/bgc-website/worker/src/index.ts), [`worker/src/admin/tournaments.ts`](file:///Users/siddhantnarula/Projects/bgc-website/worker/src/admin/tournaments.ts))

| Route | Change | Purpose |
|---|---|---|
| `POST /api/admin/tournaments` | Updated | Accept all 6 formats; validate `config` via format plugin; auto-name with plugin label. |
| `GET /api/admin/tournaments/:id` | Updated | Include `round.meta`, `table.meta`, `player.seed`, `next_round`, `undo_last_round_available`, format-computed `standings` & `feasibility`. |
| `PATCH /api/admin/tournaments/:id` | Updated | Validate & recompute scores through the format plugin (`recompute_tournament_scores`). |
| `PATCH /api/admin/tournaments/:id/players/:tpId` | Updated | Support updating `seed: number \| null`. |
| `POST /api/admin/tournaments/:id/players/seeds` | **New** | Bulk-update manual seed order (`{ player_ids: string[] }`) in one request. |
| `POST /api/admin/tournaments/:id/generate` | Updated | Persist `meta` on rounds/tables; generate Round 1 for `round_by_round`; reject `open_play`. |
| `POST /api/admin/tournaments/:id/rounds/next` | **New** | Run `plugin.generateNextRound` and commit atomically via `append_tournament_round` RPC. |
| `DELETE /api/admin/tournaments/:id/rounds/:roundId` | **New** | Undo latest round via `delete_last_tournament_round` RPC (`?force=true` if scored). |
| `POST /api/admin/tournaments/:id/open-play/tables` | **New** | Validate, score, and commit an Open Play table via `log_open_play_table` RPC. |
| `DELETE /api/admin/tournaments/:id/open-play/tables/:tableId` | **New** | Remove a mislogged Open Play table via `delete_open_play_table` RPC. |
| `PATCH/DELETE .../tables/:tableId/scores` | Updated | Enforce `plugin.canModifyRoundScores` (`409 downstream_round_exists`) and score via `plugin.scoreTable`. |
| `GET /api/admin/tournaments/:id/export` | Updated | Format-aware CSV headers (round labels, W-D-L & SB, Qualified/Best-$K$, Final Table, Knockout Placement). |

### Public Leaderboard & OpenAPI ([`worker/src/leaderboard.ts`](file:///Users/siddhantnarula/Projects/bgc-website/worker/src/leaderboard.ts), [`public/openapi.json`](file:///Users/siddhantnarula/Projects/bgc-website/public/openapi.json))
- `loadPublicTournamentLeaderboard` additionally reads `tournaments.config`, `tournament_rounds.meta`, and `tournament_tables.meta`, computes standings via `getFormatPlugin(format).computeStandings(...)`, and attaches a safe, zero-PII `format_meta` summary (e.g. `best_k_games`, `min_games_to_qualify`, `ranking_mode`, `bracket_type`, `scoring_mode`) alongside `round.meta` and `table.meta`.
- Update [`public/openapi.json`](file:///Users/siddhantnarula/Projects/bgc-website/public/openapi.json#L311-L486) enum values for `format` and document the new optional fields on `TournamentSummary`, `TournamentLeaderboard`, `RoundOverview`, `RoundTable`, and `TournamentStandingRow`.

---

## 7. Admin SPA & Public UI Changes

### Admin SPA (`admin/src/`)
1. **Shared config & scoring mirror:**
   - Expand [`admin/src/lib/types.ts`](file:///Users/siddhantnarula/Projects/bgc-website/admin/src/lib/types.ts#L291-L450) and [`admin/src/lib/tournaments.ts`](file:///Users/siddhantnarula/Projects/bgc-website/admin/src/lib/tournaments.ts) with all 6 formats, format-aware `previewTableScores` (Normalized, Match Points, Win Points, Knockout VP tie detection), format-aware `isScheduleStale`, and format-aware WhatsApp export helpers.
   - New `admin/src/components/tournaments/TournamentConfigFields.tsx` shared by [`CreateTournamentDrawer.tsx`](file:///Users/siddhantnarula/Projects/bgc-website/admin/src/pages/CreateTournamentDrawer.tsx) and [`TournamentDetail.tsx`](file:///Users/siddhantnarula/Projects/bgc-website/admin/src/pages/TournamentDetail.tsx) Settings dialog — plain-English labels, sensible defaults, live point previews.
2. **Setup Tab ([`TournamentSetupTab.tsx`](file:///Users/siddhantnarula/Projects/bgc-website/admin/src/components/tournaments/TournamentSetupTab.tsx)):**
   - Format-aware game-count guidance (single-game vs multi-game pool).
   - Manual seeding up/down controls + "Shuffle seeds" button when `seeding === 'manual'`.
   - Format-specific primary CTA (`Generate Rounds & Tables` vs `Generate Round 1` vs `Start Open Play → Go to Games Log`).
3. **Rounds / Bracket / Games Log Tab ([`TournamentRoundsTab.tsx`](file:///Users/siddhantnarula/Projects/bgc-website/admin/src/components/tournaments/TournamentRoundsTab.tsx)):**
   - Uses `round.meta.label` on pills and cards; displays round **Byes** banner when present.
   - Prominent **"Start Round $r+1$" / "Generate Final Table" / "Generate Semifinals"** banner when `next_round.available` is true, plus **"Undo Last Round"** button with confirmation.
   - **King of the Hill:** `👑 Table 1 · The Hill` highlight + `↑ Promoted` / `↓ Relegated` / `New` badges.
   - **Open Play:** Primary **"+ Log a Game"** CTA opening new `LogOpenPlayModal.tsx` (pick game → tap players + inline quick walk-in → 5-type score entry & live preview), plus newest-first session cards with Edit & Delete.
   - **Knockout:** Adds **Bracket** view mode powered by new `BracketView.tsx` (Winners + Losers + Grand Final tree or Pod elimination tree; tapping any match opens `TableScoreSheet`).
4. **Score Sheet ([`TableScoreSheet.tsx`](file:///Users/siddhantnarula/Projects/bgc-website/admin/src/components/tournaments/TableScoreSheet.tsx)):**
   - Adapts live preview bar for Match Points (`3/1/0`) and Win Points (`3/1`).
   - Inline **"Pick tiebreaker winner"** prompt when Knockout VP scores tie across the advancement cutoff.
   - Clear handling for `409 downstream_round_exists`.
5. **Leaderboard Tab ([`TournamentLeaderboardTab.tsx`](file:///Users/siddhantnarula/Projects/bgc-website/admin/src/components/tournaments/TournamentLeaderboardTab.tsx)):**
   - Format-specific columns & badges: `H1..HR + Final` (Single-Game Open), `W-D-L` & `SB` (Round Robin), `Table` with 👑 (King of the Hill), `Games` + `Counted`/`Dropped` breakdown + `Needs X more` badge (Open Play — hides per-round columns), and `Placement / Stage` badge (Knockout).

### Public `/leaderboard` (`src/pages/leaderboard.astro`, `src/components/Leaderboard.tsx`)
- Update [`leaderboard.astro`](file:///Users/siddhantnarula/Projects/bgc-website/src/pages/leaderboard.astro) header tag and meta description from `"Tabletop Tour"` to `"BGC Tournaments"`.
- Show format badge pill in header card; use `round.meta.label` everywhere; render Bye badges on tables & player itineraries.
- Format-tailored views: `W-D-L` & `SB` for Round Robin; `👑 Table 1` & movement arrows for King of the Hill; `Recent Games` & Best-$K$ / qualification indicators for Open Play; neo-brutalist **Bracket** tab (`Standings` | `Bracket` | `Matches`) for Knockout.

---

## 8. Four-Phase Execution & Verification Plan

Each phase ends with full test + typecheck + build verification (`cd worker && npm test && npx tsc --noEmit`, `cd admin && npm test && npm run build`, and `npm run build` for Astro when public site files change).

### Phase 1 — Shared Foundation, Migration `027`, `single_game_open` (Heats), & `round_robin`
1. Write [`supabase/migrations/027_tournament_formats.sql`](file:///Users/siddhantnarula/Projects/bgc-website/supabase/migrations/027_tournament_formats.sql) (schema + all 5 RPCs).
2. Refactor `worker/src/tournaments/` (`types.ts`, `formats/types.ts`, `formats/shared.ts`, `formats/tabletop-tour.ts`, `formats/index.ts`) and generalize [`worker/src/admin/tournaments.ts`](file:///Users/siddhantnarula/Projects/bgc-website/worker/src/admin/tournaments.ts) + [`worker/src/leaderboard.ts`](file:///Users/siddhantnarula/Projects/bgc-website/worker/src/leaderboard.ts).
3. Implement `worker/src/tournaments/formats/single-game-open.ts` (heats) and `round-robin.ts` (Berger circle, double RR, wave splitting, Match Points & Normalized scoring, H2H + Sonneborn–Berger standings) + Vitest suites (including < 3 ms CPU benchmarks).
4. Build `TournamentConfigFields.tsx` and update Admin SPA (`CreateTournamentDrawer`, `TournamentDetail`, `TournamentSetupTab`, `TournamentRoundsTab`, `TournamentLeaderboardTab`, `TableScoreSheet`, `lib/tournaments.ts`, `lib/types.ts`) + Public `/leaderboard` (`leaderboard.astro`, `Leaderboard.tsx`, `public/openapi.json`).
5. **Verify:** Worker tests + tsc, Admin tests + build, Astro build.

### Phase 2 — Round-by-Round Progression, `king_of_the_hill`, & `single_game_open` Final Table
1. Wire `POST .../rounds/next`, `DELETE .../rounds/:roundId`, `POST .../players/seeds`, and `canModifyRoundScores` (`409 downstream_round_exists`) in [`worker/src/index.ts`](file:///Users/siddhantnarula/Projects/bgc-website/worker/src/index.ts) and [`worker/src/admin/tournaments.ts`](file:///Users/siddhantnarula/Projects/bgc-website/worker/src/admin/tournaments.ts).
2. Implement `worker/src/tournaments/formats/king-of-the-hill.ts` (Round 1 seeding, promotion/relegation with drops & late walk-ins, both `final_table_position` and `cumulative_points` standings) + comprehensive tests.
3. Add `generateNextRound` (Final Table) and Final-Table-priority standings to `single-game-open.ts` + tests.
4. Add round-by-round progression banner, Undo Last Round flow, manual seed controls in Setup, and Table 1 👑 + movement badges in Admin SPA & Public `/leaderboard`.
5. **Verify:** Worker tests + tsc, Admin tests + build, Astro build.

### Phase 3 — Ad-Hoc Play & `open_play` (Convention Ladder)
1. Wire `POST .../open-play/tables` and `DELETE .../open-play/tables/:tableId` in [`worker/src/index.ts`](file:///Users/siddhantnarula/Projects/bgc-website/worker/src/index.ts) and [`worker/src/admin/tournaments.ts`](file:///Users/siddhantnarula/Projects/bgc-website/worker/src/admin/tournaments.ts).
2. Implement `worker/src/tournaments/formats/open-play.ts` (`normalized` & `win_points`, Best-$K$, `min_games_to_qualify`, `allow_repeat_games`) + tests.
3. Build mobile-first `LogOpenPlayModal.tsx` (with inline quick walk-in add) and adapt `TournamentSetupTab`, `TournamentRoundsTab` ("Games Log"), `TournamentLeaderboardTab`, and Public `Leaderboard.tsx`.
4. **Verify:** Worker tests + tsc, Admin tests + build, Astro build.

### Phase 4 — `knockout` (1v1 & Pod Single Elim + 1v1 Double Elim), Bracket UI, & Docs
1. Implement `worker/src/tournaments/formats/knockout.ts` (1v1 Single Elim + byes + 3rd place, Multiplayer Pod tree pre-simulation & advancement, 1v1 Double Elim wave-synchronized WB/LB + bye propagation + cross-seeding + Grand Final + conditional Bracket Reset, cutoff tie validation + VP tiebreaker override, placement standings) + exhaustive Vitest suite (3–64 players, odd byes, pod trees, reset/no-reset, cutoff ties).
2. Build `BracketView.tsx` for Admin SPA and neo-brutalist Bracket view in [`Leaderboard.tsx`](file:///Users/siddhantnarula/Projects/bgc-website/src/components/Leaderboard.tsx), plus inline VP tiebreaker selector in [`TableScoreSheet.tsx`](file:///Users/siddhantnarula/Projects/bgc-website/admin/src/components/tournaments/TableScoreSheet.tsx).
3. Copy final spec to `docs/superpowers/specs/2026-12-09-tournament-formats-design.md`, update [`AGENTS.md`](file:///Users/siddhantnarula/Projects/bgc-website/AGENTS.md) and [`public/openapi.json`](file:///Users/siddhantnarula/Projects/bgc-website/public/openapi.json).
4. **Verify & Deploy Checklist:**
   - Full test suites & builds (`worker`, `admin`, Astro site).
   - Check `supabase migration list --linked` before applying `027_tournament_formats.sql` (controlled migration path per `AGENTS.md`).
   - Deploy Worker manually (`cd worker && npx wrangler deploy`), then push to `main` for Pages auto-deploy of both public site and admin SPA.
