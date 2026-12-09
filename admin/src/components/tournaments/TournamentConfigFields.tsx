import { useEffect, useState } from 'react';
import { AlertTriangle, ChevronDown, ChevronRight } from 'lucide-react';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { NumberInput } from '@/components/NumberInput';
import {
  formatFourPlayerBreakdown,
  formatScore,
  normalizeConfigForFormat,
} from '@/lib/tournaments';
import { cn } from '@/lib/utils';
import type {
  KingOfTheHillConfig,
  KnockoutConfig,
  NormalizedScoringConfig,
  OpenPlayConfig,
  RoundRobinConfig,
  SingleGameOpenConfig,
  TournamentConfig,
  TournamentFormat,
} from '@/lib/types';

export interface TournamentConfigFieldsProps {
  format: TournamentFormat;
  value: TournamentConfig;
  onChange: (next: TournamentConfig) => void;
  error?: string | null;
  defaultRulesOpen?: boolean;
  showRecomputeWarning?: boolean;
  scoredTablesCount?: number;
}

function SegmentedToggle<T extends string>({
  label,
  options,
  value,
  onChange,
  disabled,
  hint,
}: {
  label: string;
  options: Array<{ value: T; label: string; disabled?: boolean }>;
  value: T;
  onChange: (next: T) => void;
  disabled?: boolean;
  hint?: string;
}) {
  return (
    <div className="space-y-1.5">
      <Label className="text-xs font-medium">{label}</Label>
      <div
        role="group"
        aria-label={label}
        className="grid grid-cols-2 rounded-md border bg-muted/40 p-0.5 gap-0.5"
      >
        {options.map((opt) => {
          const active = value === opt.value;
          const isDisabled = disabled || opt.disabled;
          return (
            <button
              key={opt.value}
              type="button"
              disabled={isDisabled}
              aria-pressed={active}
              onClick={() => onChange(opt.value)}
              className={cn(
                'px-2.5 py-1.5 text-xs font-medium rounded-sm transition-colors',
                active
                  ? 'bg-card text-foreground shadow-2xs'
                  : 'text-muted-foreground hover:text-foreground',
                isDisabled && 'opacity-50 cursor-not-allowed hover:text-muted-foreground',
              )}
            >
              {opt.label}
            </button>
          );
        })}
      </div>
      {hint && <p className="text-[11px] text-muted-foreground">{hint}</p>}
    </div>
  );
}

function NormalizedScoringSection({
  config,
  onChange,
  defaultOpen,
  idPrefix,
}: {
  config: NormalizedScoringConfig;
  onChange: (patch: Partial<NormalizedScoringConfig>) => void;
  defaultOpen?: boolean;
  idPrefix: string;
}) {
  const [open, setOpen] = useState(Boolean(defaultOpen));

  useEffect(() => {
    if (defaultOpen) setOpen(true);
  }, [defaultOpen]);

  return (
    <div className="rounded-md border bg-card">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="w-full flex items-center justify-between px-3 py-2.5 text-sm font-medium text-left hover:bg-muted/40 rounded-md"
        aria-expanded={open}
      >
        <span className="flex items-center gap-1.5">
          {open ? (
            <ChevronDown className="h-4 w-4 text-muted-foreground" />
          ) : (
            <ChevronRight className="h-4 w-4 text-muted-foreground" />
          )}
          Normalized scoring rules
        </span>
        <span className="text-xs font-normal text-muted-foreground">
          {formatScore(config.min_score)}–{formatScore(config.max_score)} pts · +
          {formatScore(config.bonus_points)} at {formatScore(config.bonus_multiplier)}×
        </span>
      </button>

      <div className="px-3 pb-2.5 text-xs text-muted-foreground border-t pt-2 bg-muted/20">
        4-player table preview:{' '}
        <span className="text-foreground font-medium">
          {formatFourPlayerBreakdown(config)}
        </span>
      </div>

      {open && (
        <div className="px-3 pb-3 pt-2 border-t grid grid-cols-2 gap-3">
          <div>
            <Label htmlFor={`${idPrefix}-max-score`} className="text-xs">
              1st place points (max)
            </Label>
            <NumberInput
              id={`${idPrefix}-max-score`}
              value={config.max_score}
              onChange={(v) => {
                if (v !== null) onChange({ max_score: v });
              }}
              className="mt-1"
            />
          </div>
          <div>
            <Label htmlFor={`${idPrefix}-min-score`} className="text-xs">
              Last place points (min)
            </Label>
            <NumberInput
              id={`${idPrefix}-min-score`}
              value={config.min_score}
              onChange={(v) => {
                if (v !== null) onChange({ min_score: v });
              }}
              className="mt-1"
            />
          </div>
          <div>
            <Label htmlFor={`${idPrefix}-bonus-mult`} className="text-xs">
              Bonus threshold (× table avg)
            </Label>
            <NumberInput
              id={`${idPrefix}-bonus-mult`}
              value={config.bonus_multiplier}
              onChange={(v) => {
                if (v !== null) onChange({ bonus_multiplier: v });
              }}
              className="mt-1"
            />
          </div>
          <div>
            <Label htmlFor={`${idPrefix}-bonus-pts`} className="text-xs">
              Bonus points (+)
            </Label>
            <NumberInput
              id={`${idPrefix}-bonus-pts`}
              value={config.bonus_points}
              onChange={(v) => {
                if (v !== null) onChange({ bonus_points: v });
              }}
              className="mt-1"
            />
          </div>
        </div>
      )}
    </div>
  );
}

export function TournamentConfigFields({
  format,
  value,
  onChange,
  error,
  defaultRulesOpen = false,
  showRecomputeWarning = false,
  scoredTablesCount = 0,
}: TournamentConfigFieldsProps) {
  const recomputeBanner = showRecomputeWarning && scoredTablesCount > 0 && (
    <div className="rounded-md bg-amber-50 border border-amber-200 p-2.5 text-xs text-amber-950 flex items-start gap-2">
      <AlertTriangle className="h-3.5 w-3.5 text-amber-700 shrink-0 mt-0.5" />
      <span>
        Saving updated scoring rules will automatically recompute scores for all{' '}
        {scoredTablesCount} already-scored {scoredTablesCount === 1 ? 'table' : 'tables'} and update
        the leaderboard.
      </span>
    </div>
  );

  if (format === 'tabletop_tour') {
    const cfg = normalizeConfigForFormat('tabletop_tour', value);
    return (
      <div className="space-y-3">
        <NormalizedScoringSection
          config={cfg}
          onChange={(patch) => onChange({ ...cfg, ...patch })}
          defaultOpen={defaultRulesOpen || Boolean(error)}
          idPrefix="cfg-tour"
        />
        {error && <p className="text-xs text-destructive">{error}</p>}
        {recomputeBanner}
      </div>
    );
  }

  if (format === 'single_game_open') {
    const cfg: SingleGameOpenConfig = normalizeConfigForFormat('single_game_open', value);
    const update = (patch: Partial<SingleGameOpenConfig>) => onChange({ ...cfg, ...patch });

    return (
      <div className="space-y-3">
        <div className="rounded-md border bg-card p-3 space-y-3">
          <div className="text-sm font-medium">Heats &amp; Final Table</div>

          <div>
            <Label htmlFor="cfg-sgo-rounds" className="text-xs">
              Number of heats (1–12)
            </Label>
            <NumberInput
              id="cfg-sgo-rounds"
              value={cfg.rounds}
              onChange={(v) => {
                if (v !== null) update({ rounds: Math.round(v) });
              }}
              className="mt-1 max-w-36"
            />
            <p className="text-[11px] text-muted-foreground mt-1">
              Everyone plays this many preliminary rounds of the same game.
            </p>
          </div>

          <div className="flex items-start gap-2.5 pt-1">
            <Switch
              id="cfg-sgo-final"
              checked={cfg.include_final_table}
              onCheckedChange={(checked) =>
                update({
                  include_final_table: checked,
                  final_table_size: checked ? cfg.final_table_size : null,
                })
              }
              className="mt-0.5"
            />
            <div>
              <Label htmlFor="cfg-sgo-final" className="text-xs font-medium cursor-pointer">
                Include championship Final Table
              </Label>
              <p className="text-[11px] text-muted-foreground mt-0.5">
                After all heats finish, seat the top players at a decisive Final Table.
              </p>
            </div>
          </div>

          {cfg.include_final_table && (
            <div className="pl-11">
              <Label htmlFor="cfg-sgo-final-size" className="text-xs">
                Final Table size (optional)
              </Label>
              <NumberInput
                id="cfg-sgo-final-size"
                value={cfg.final_table_size}
                placeholder="Auto (game max)"
                onChange={(v) =>
                  update({ final_table_size: v === null ? null : Math.round(v) })
                }
                className="mt-1 max-w-44"
              />
              <p className="text-[11px] text-muted-foreground mt-1">
                Leave blank to automatically seat up to the game’s max players.
              </p>
            </div>
          )}
        </div>

        <NormalizedScoringSection
          config={cfg}
          onChange={update}
          defaultOpen={defaultRulesOpen}
          idPrefix="cfg-sgo"
        />

        {error && <p className="text-xs text-destructive">{error}</p>}
        {recomputeBanner}
      </div>
    );
  }

  if (format === 'round_robin') {
    const cfg: RoundRobinConfig = normalizeConfigForFormat('round_robin', value);
    const update = (patch: Partial<RoundRobinConfig>) => onChange({ ...cfg, ...patch });

    return (
      <div className="space-y-3">
        <div className="rounded-md border bg-card p-3 space-y-3">
          <div className="text-sm font-medium">Round Robin settings</div>

          <div className="flex items-start gap-2.5">
            <Switch
              id="cfg-rr-double"
              checked={cfg.double_round_robin}
              onCheckedChange={(checked) => update({ double_round_robin: checked })}
              className="mt-0.5"
            />
            <div>
              <Label htmlFor="cfg-rr-double" className="text-xs font-medium cursor-pointer">
                Double Round Robin (play everyone twice)
              </Label>
              <p className="text-[11px] text-muted-foreground mt-0.5">
                Each pair meets twice with swapped first-player order (supports up to 20 players; single supports up to 32).
              </p>
            </div>
          </div>

          <SegmentedToggle<'match_points' | 'normalized'>
            label="Scoring mode"
            value={cfg.scoring_mode}
            onChange={(mode) => update({ scoring_mode: mode })}
            options={[
              { value: 'match_points', label: 'Match Points' },
              { value: 'normalized', label: 'Normalized Points' },
            ]}
          />

          {cfg.scoring_mode === 'match_points' && (
            <div className="grid grid-cols-2 gap-3 pt-1">
              <div>
                <Label htmlFor="cfg-rr-win" className="text-xs">
                  Win points
                </Label>
                <NumberInput
                  id="cfg-rr-win"
                  value={cfg.win_points}
                  onChange={(v) => {
                    if (v !== null) update({ win_points: v });
                  }}
                  className="mt-1"
                />
              </div>
              <div>
                <Label htmlFor="cfg-rr-draw" className="text-xs">
                  Draw points
                </Label>
                <NumberInput
                  id="cfg-rr-draw"
                  value={cfg.draw_points}
                  onChange={(v) => {
                    if (v !== null) update({ draw_points: v });
                  }}
                  className="mt-1"
                />
              </div>
              <div>
                <Label htmlFor="cfg-rr-loss" className="text-xs">
                  Loss points
                </Label>
                <NumberInput
                  id="cfg-rr-loss"
                  value={cfg.loss_points}
                  onChange={(v) => {
                    if (v !== null) update({ loss_points: v });
                  }}
                  className="mt-1"
                />
              </div>
              <div>
                <Label htmlFor="cfg-rr-bye" className="text-xs">
                  Bye points
                </Label>
                <NumberInput
                  id="cfg-rr-bye"
                  value={cfg.bye_points}
                  onChange={(v) => {
                    if (v !== null) update({ bye_points: v });
                  }}
                  className="mt-1"
                />
              </div>
            </div>
          )}
        </div>

        {cfg.scoring_mode === 'normalized' && (
          <NormalizedScoringSection
            config={cfg}
            onChange={update}
            defaultOpen={defaultRulesOpen}
            idPrefix="cfg-rr"
          />
        )}

        {error && <p className="text-xs text-destructive">{error}</p>}
        {recomputeBanner}
      </div>
    );
  }

  if (format === 'king_of_the_hill') {
    const cfg: KingOfTheHillConfig = normalizeConfigForFormat('king_of_the_hill', value);
    const update = (patch: Partial<KingOfTheHillConfig>) => onChange({ ...cfg, ...patch });

    return (
      <div className="space-y-3">
        <div className="rounded-md border bg-card p-3 space-y-3">
          <div className="text-sm font-medium">King of the Hill rules</div>

          <div className="grid grid-cols-3 gap-2.5">
            <div>
              <Label htmlFor="cfg-koth-rounds" className="text-xs">
                Rounds (2–15)
              </Label>
              <NumberInput
                id="cfg-koth-rounds"
                value={cfg.rounds}
                onChange={(v) => {
                  if (v !== null) update({ rounds: Math.round(v) });
                }}
                className="mt-1"
              />
            </div>
            <div>
              <Label htmlFor="cfg-koth-promote" className="text-xs">
                Promote (1–3)
              </Label>
              <NumberInput
                id="cfg-koth-promote"
                value={cfg.promote_count}
                onChange={(v) => {
                  if (v !== null) update({ promote_count: Math.round(v) });
                }}
                className="mt-1"
              />
            </div>
            <div>
              <Label htmlFor="cfg-koth-relegate" className="text-xs">
                Relegate (1–3)
              </Label>
              <NumberInput
                id="cfg-koth-relegate"
                value={cfg.relegate_count}
                onChange={(v) => {
                  if (v !== null) update({ relegate_count: Math.round(v) });
                }}
                className="mt-1"
              />
            </div>
          </div>

          <div>
            <Label htmlFor="cfg-koth-ranking" className="text-xs">
              Ranking rule
            </Label>
            <Select
              value={cfg.ranking_mode}
              onValueChange={(v) =>
                update({
                  ranking_mode: v as KingOfTheHillConfig['ranking_mode'],
                })
              }
            >
              <SelectTrigger id="cfg-koth-ranking" className="w-full mt-1">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="final_table_position">
                  Final Table Position — classic King of the Hill
                </SelectItem>
                <SelectItem value="cumulative_points">
                  Cumulative Points across all rounds
                </SelectItem>
              </SelectContent>
            </Select>
          </div>

          <SegmentedToggle<'random' | 'manual'>
            label="Round 1 seeding"
            value={cfg.seeding}
            onChange={(seeding) => update({ seeding })}
            options={[
              { value: 'random', label: 'Random' },
              { value: 'manual', label: 'Manual' },
            ]}
            hint={
              cfg.seeding === 'manual'
                ? 'Set seed order on the Setup tab so top seeds start on Table 1.'
                : 'Players are shuffled randomly into Round 1 tables.'
            }
          />
        </div>

        <NormalizedScoringSection
          config={cfg}
          onChange={update}
          defaultOpen={defaultRulesOpen}
          idPrefix="cfg-koth"
        />

        {error && <p className="text-xs text-destructive">{error}</p>}
        {recomputeBanner}
      </div>
    );
  }

  if (format === 'open_play') {
    const cfg: OpenPlayConfig = normalizeConfigForFormat('open_play', value);
    const update = (patch: Partial<OpenPlayConfig>) => onChange({ ...cfg, ...patch });

    return (
      <div className="space-y-3">
        <div className="rounded-md border bg-card p-3 space-y-3">
          <div className="text-sm font-medium">Open Play ladder rules</div>

          <SegmentedToggle<'normalized' | 'win_points'>
            label="Scoring mode"
            value={cfg.scoring_mode}
            onChange={(scoring_mode) => update({ scoring_mode })}
            options={[
              { value: 'normalized', label: 'Normalized Points' },
              { value: 'win_points', label: 'Win Points' },
            ]}
          />

          {cfg.scoring_mode === 'win_points' && (
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label htmlFor="cfg-op-win" className="text-xs">
                  Win points
                </Label>
                <NumberInput
                  id="cfg-op-win"
                  value={cfg.win_points}
                  onChange={(v) => {
                    if (v !== null) update({ win_points: v });
                  }}
                  className="mt-1"
                />
              </div>
              <div>
                <Label htmlFor="cfg-op-part" className="text-xs">
                  Participation points
                </Label>
                <NumberInput
                  id="cfg-op-part"
                  value={cfg.participation_points}
                  onChange={(v) => {
                    if (v !== null) update({ participation_points: v });
                  }}
                  className="mt-1"
                />
              </div>
            </div>
          )}

          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label htmlFor="cfg-op-bestk" className="text-xs">
                Best-K games (optional)
              </Label>
              <NumberInput
                id="cfg-op-bestk"
                value={cfg.best_k_games}
                placeholder="All games"
                onChange={(v) => update({ best_k_games: v === null ? null : Math.round(v) })}
                className="mt-1"
              />
              <p className="text-[11px] text-muted-foreground mt-1">
                Leave blank to count all games.
              </p>
            </div>
            <div>
              <Label htmlFor="cfg-op-minq" className="text-xs">
                Minimum games to qualify
              </Label>
              <NumberInput
                id="cfg-op-minq"
                value={cfg.min_games_to_qualify}
                onChange={(v) => {
                  if (v !== null) update({ min_games_to_qualify: Math.round(v) });
                }}
                className="mt-1"
              />
              <p className="text-[11px] text-muted-foreground mt-1">0 = no minimum.</p>
            </div>
          </div>

          <div className="flex items-start gap-2.5 pt-1">
            <Switch
              id="cfg-op-repeat"
              checked={cfg.allow_repeat_games}
              onCheckedChange={(checked) => update({ allow_repeat_games: checked })}
              className="mt-0.5"
            />
            <div>
              <Label htmlFor="cfg-op-repeat" className="text-xs font-medium cursor-pointer">
                Allow repeat plays of the same game
              </Label>
              <p className="text-[11px] text-muted-foreground mt-0.5">
                When off, only each player’s highest score per game counts toward standings.
              </p>
            </div>
          </div>
        </div>

        {cfg.scoring_mode === 'normalized' && (
          <NormalizedScoringSection
            config={cfg}
            onChange={update}
            defaultOpen={defaultRulesOpen}
            idPrefix="cfg-op"
          />
        )}

        {error && <p className="text-xs text-destructive">{error}</p>}
        {recomputeBanner}
      </div>
    );
  }

  // knockout
  const cfg: KnockoutConfig = normalizeConfigForFormat('knockout', value);
  const isDouble = cfg.bracket_type === 'double_elimination';
  const matchStyle: '1v1' | 'pods' = !isDouble && cfg.pod_size > 2 ? 'pods' : '1v1';
  const update = (patch: Partial<KnockoutConfig>) => onChange({ ...cfg, ...patch });

  return (
    <div className="space-y-3">
      <div className="rounded-md border bg-card p-3 space-y-3">
        <div className="text-sm font-medium">Bracket rules</div>

        <SegmentedToggle<'single_elimination' | 'double_elimination'>
          label="Bracket type"
          value={cfg.bracket_type}
          onChange={(bracket_type) => {
            if (bracket_type === 'double_elimination') {
              update({
                bracket_type,
                pod_size: 2,
                advance_per_table: 1,
                third_place_match: false,
              });
            } else {
              update({ bracket_type });
            }
          }}
          options={[
            { value: 'single_elimination', label: 'Single Elimination' },
            { value: 'double_elimination', label: 'Double Elimination' },
          ]}
        />

        <SegmentedToggle<'1v1' | 'pods'>
          label="Match style"
          value={matchStyle}
          disabled={isDouble}
          onChange={(style) => {
            if (style === '1v1') {
              update({ pod_size: 2, advance_per_table: 1 });
            } else {
              update({
                pod_size: cfg.pod_size > 2 ? cfg.pod_size : 4,
                advance_per_table: cfg.pod_size > 2 ? cfg.advance_per_table : 2,
                third_place_match: false,
              });
            }
          }}
          options={[
            { value: '1v1', label: '1v1 Matches' },
            { value: 'pods', label: 'Multiplayer Pods', disabled: isDouble },
          ]}
          hint={
            isDouble
              ? 'Double Elimination uses 1v1 brackets (2 players per match, winner advances).'
              : matchStyle === 'pods'
                ? 'Players compete in multiplayer pods; top finishers from each pod advance.'
                : 'Classic head-to-head elimination bracket with automatic first-round byes.'
          }
        />

        {matchStyle === 'pods' && (
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label htmlFor="cfg-ko-pod-size" className="text-xs">
                Pod size (3–6)
              </Label>
              <NumberInput
                id="cfg-ko-pod-size"
                value={cfg.pod_size}
                onChange={(v) => {
                  if (v === null) return;
                  const nextPod = Math.round(v);
                  const nextAdv =
                    cfg.advance_per_table >= nextPod
                      ? Math.max(1, nextPod - 1)
                      : cfg.advance_per_table;
                  update({ pod_size: nextPod, advance_per_table: nextAdv });
                }}
                className="mt-1"
              />
            </div>
            <div>
              <Label htmlFor="cfg-ko-advance" className="text-xs">
                Advance per table (1–{Math.max(1, cfg.pod_size - 1)})
              </Label>
              <NumberInput
                id="cfg-ko-advance"
                value={cfg.advance_per_table}
                onChange={(v) => {
                  if (v !== null) update({ advance_per_table: Math.round(v) });
                }}
                className="mt-1"
              />
            </div>
          </div>
        )}

        {!isDouble && matchStyle === '1v1' && (
          <div className="flex items-start gap-2.5 pt-1">
            <Switch
              id="cfg-ko-third"
              checked={cfg.third_place_match}
              onCheckedChange={(checked) => update({ third_place_match: checked })}
              className="mt-0.5"
            />
            <div>
              <Label htmlFor="cfg-ko-third" className="text-xs font-medium cursor-pointer">
                Include 3rd-place match
              </Label>
              <p className="text-[11px] text-muted-foreground mt-0.5">
                Semifinal losers face off for 3rd place alongside the Final.
              </p>
            </div>
          </div>
        )}

        {isDouble && (
          <div className="flex items-start gap-2.5 pt-1">
            <Switch
              id="cfg-ko-reset"
              checked={cfg.bracket_reset}
              onCheckedChange={(checked) => update({ bracket_reset: checked })}
              className="mt-0.5"
            />
            <div>
              <Label htmlFor="cfg-ko-reset" className="text-xs font-medium cursor-pointer">
                Grand Final bracket reset
              </Label>
              <p className="text-[11px] text-muted-foreground mt-0.5">
                If the Losers Bracket winner wins the Grand Final, play a decisive reset match.
              </p>
            </div>
          </div>
        )}

        <SegmentedToggle<'random' | 'manual'>
          label="Seeding"
          value={cfg.seeding}
          onChange={(seeding) => update({ seeding })}
          options={[
            { value: 'random', label: 'Random' },
            { value: 'manual', label: 'Manual' },
          ]}
          hint={
            cfg.seeding === 'manual'
              ? 'Arrange seeds in Setup before generating Round 1 (#1 vs lowest seed, top seeds get byes).'
              : 'Players are shuffled randomly into bracket slots.'
          }
        />
      </div>

      {error && <p className="text-xs text-destructive">{error}</p>}
      {recomputeBanner}
    </div>
  );
}
