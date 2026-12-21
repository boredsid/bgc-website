import type { Game } from './types';

function titleKey(title: string): string {
  return title.trim().toLowerCase();
}

export function bggUrl(bggId: number | null | undefined): string | null {
  return typeof bggId === 'number' && Number.isInteger(bggId) && bggId > 0
    ? `https://boardgamegeek.com/boardgame/${bggId}`
    : null;
}

/**
 * Deduplicate physical copies into one card per title.
 * When copies disagree on BGG metadata, prefer the copy that carries box art / a BGG ID.
 */
export function dedupeGamesByTitle<
  T extends { title: string; bgg_id?: number | null; image_url?: string | null },
>(games: T[]): T[] {
  const indexByKey = new Map<string, number>();
  const out: T[] = [];
  for (const g of games) {
    const k = titleKey(g.title);
    const existingIdx = indexByKey.get(k);
    if (existingIdx === undefined) {
      indexByKey.set(k, out.length);
      out.push(g);
    } else {
      const existing = out[existingIdx];
      const existingScore = (existing.image_url ? 2 : 0) + (existing.bgg_id ? 1 : 0);
      const candidateScore = (g.image_url ? 2 : 0) + (g.bgg_id ? 1 : 0);
      if (candidateScore > existingScore) {
        out[existingIdx] = g;
      }
    }
  }
  return out;
}

export function countByTitle(games: Pick<Game, 'title'>[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const g of games) {
    const k = titleKey(g.title);
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  return counts;
}
