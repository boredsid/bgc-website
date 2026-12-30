// The connecting wall: sixteen tiles, four groups of four, one wall per side.
// Pure rules, like engine.ts, which decides when each part starts and ends.
import { markTyped } from './marking';
import { wallTiles, WALL_TRIES, type QuizQuestion } from './protocol';

export interface WallState {
  /** Tiles tapped so far, by place on the wall. Shared by the whole side. */
  picked: number[];
  /** Groups found, in the order they were found. */
  found: number[];
  /** Only counts down once two groups are left. */
  tries: number;
  misses: number;
  last: { by: string; tile: number; on: boolean } | null;
  /** What they typed for each group. */
  links: string[];
  /** Null while it waits for the host. */
  marks: Array<boolean | null>;
  /** Marked by the host rather than the room. */
  hand: boolean[];
  locked_at: number | null;
  by: string;
}

export const newWall = (): WallState => ({
  picked: [], found: [], tries: WALL_TRIES, misses: 0, last: null, links: ['', '', '', ''], marks: [false, false, false, false], hand: [false, false, false, false], locked_at: null, by: '',
});

export const solved = (w: WallState): boolean => w.found.length === 4;
export const stuck = (w: WallState): boolean => !solved(w) && w.tries === 0;

/** Taps a tile on or off. The fourth is checked at once. */
export function tapTile(w: WallState, wanted: QuizQuestion, tile: number, by: string): 'nothing' | 'tapped' | 'changed' {
  const tiles = wallTiles(wanted);
  if (!tiles[tile] || solved(w) || stuck(w) || w.found.includes(tiles[tile].group)) return 'nothing';
  const on = !w.picked.includes(tile);
  w.picked = on ? [...w.picked, tile] : w.picked.filter((t) => t !== tile);
  w.last = { by, tile, on };
  if (w.picked.length < 4) return 'tapped';

  const [group, ...rest] = w.picked.map((t) => tiles[t].group);
  w.picked = [];
  if (rest.every((g) => g === group)) {
    w.found.push(group);
    // Three found leaves only one way to do the last.
    if (w.found.length === 3) w.found.push([0, 1, 2, 3].find((g) => !w.found.includes(g))!);
    return 'changed';
  }
  w.misses++;
  if (w.found.length === 2) w.tries--;
  return w.tries === 0 ? 'changed' : 'tapped';
}

export function markLinks(w: WallState, wanted: QuizQuestion): void {
  (wanted.data.groups ?? []).forEach((g, i) => {
    if (w.hand[i]) return;
    w.marks[i] = w.links[i].trim() ? markTyped(w.links[i], g.link, g.accept ?? []) : false;
  });
}

export function wallPoints(w: WallState, config: { points_right: number; points_link?: number; points_all?: number }): number {
  const links = w.marks.filter((m) => m === true).length;
  return w.found.length * config.points_right + links * (config.points_link ?? 0) + (solved(w) && links === 4 ? (config.points_all ?? 0) : 0);
}
