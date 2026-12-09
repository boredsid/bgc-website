import type { TournamentFormat, TournamentFormatConfigMap } from '../types';
import { kingOfTheHillPlugin } from './king-of-the-hill';
import { knockoutPlugin } from './knockout';
import { openPlayPlugin } from './open-play';
import { roundRobinPlugin } from './round-robin';
import { singleGameOpenPlugin } from './single-game-open';
import { tabletopTourPlugin } from './tabletop-tour';
import type {
  NextRoundGenerationResult,
  ScheduleGenerationResult,
  StandingsComputationInput,
  TournamentFormatPlugin,
} from './types';

export type {
  NextRoundGenerationResult,
  ScheduleGenerationResult,
  StandingsComputationInput,
  TournamentFormatPlugin,
};
export type { TournamentFormatConfigMap };
export {
  kingOfTheHillPlugin,
  knockoutPlugin,
  openPlayPlugin,
  roundRobinPlugin,
  singleGameOpenPlugin,
  tabletopTourPlugin,
};

export type AnyTournamentFormatPlugin = {
  [K in TournamentFormat]: TournamentFormatPlugin<TournamentFormatConfigMap[K]>;
}[TournamentFormat];

export const TOURNAMENT_FORMAT_PLUGINS: {
  readonly [K in TournamentFormat]: TournamentFormatPlugin<TournamentFormatConfigMap[K]>;
} = {
  tabletop_tour: tabletopTourPlugin,
  single_game_open: singleGameOpenPlugin,
  round_robin: roundRobinPlugin,
  king_of_the_hill: kingOfTheHillPlugin,
  open_play: openPlayPlugin,
  knockout: knockoutPlugin,
};

export function getFormatPlugin<F extends TournamentFormat>(
  format: F,
): TournamentFormatPlugin<TournamentFormatConfigMap[F]> {
  return TOURNAMENT_FORMAT_PLUGINS[format];
}

export function listFormatPlugins(): ReadonlyArray<AnyTournamentFormatPlugin> {
  return Object.values(TOURNAMENT_FORMAT_PLUGINS);
}
