import type { TabletopTourConfig, TournamentFormat } from '../types';
import { tabletopTourPlugin } from './tabletop-tour';
import type { ScheduleGenerationResult, TournamentFormatPlugin } from './types';

export type { ScheduleGenerationResult, TournamentFormatPlugin };
export { tabletopTourPlugin };

export interface TournamentFormatConfigMap {
  tabletop_tour: TabletopTourConfig;
}

export type AnyTournamentFormatPlugin = {
  [K in TournamentFormat]: TournamentFormatPlugin<TournamentFormatConfigMap[K]>;
}[TournamentFormat];

export const TOURNAMENT_FORMAT_PLUGINS: {
  readonly [K in TournamentFormat]: TournamentFormatPlugin<TournamentFormatConfigMap[K]>;
} = {
  tabletop_tour: tabletopTourPlugin,
};

export function getFormatPlugin<F extends TournamentFormat>(
  format: F,
): TournamentFormatPlugin<TournamentFormatConfigMap[F]> {
  return TOURNAMENT_FORMAT_PLUGINS[format];
}

export function listFormatPlugins(): ReadonlyArray<AnyTournamentFormatPlugin> {
  return Object.values(TOURNAMENT_FORMAT_PLUGINS);
}
