import type { Env } from '../index';
import { getSupabase } from '../supabase';
import { jsonResponse } from '../validation';
import { fetchBggDetail, parseBggRef, searchBggByName } from '../bgg';

const GAME_FIELDS = [
  'title', 'player_count', 'max_players', 'avg_rating', 'weight',
  'complexity', 'play_time', 'max_play_time', 'length', 'owned_by', 'currently_with',
  'notes', 'held_since', 'bgg_id', 'image_url', 'year_published',
] as const;

type GameField = (typeof GAME_FIELDS)[number];

function pickGameFields(body: Record<string, unknown>): Partial<Record<GameField, unknown>> {
  const out: Partial<Record<GameField, unknown>> = {};
  for (const f of GAME_FIELDS) if (f in body) out[f] = body[f];
  return out;
}

function validateGamePayload(p: Partial<Record<GameField, unknown>>, requireAll: boolean): string | null {
  if (requireAll || 'title' in p) {
    if (typeof p.title !== 'string' || p.title.trim().length === 0) return 'Title is required';
  }
  if ('max_players' in p && p.max_players !== null && (typeof p.max_players !== 'number' || p.max_players < 0)) return 'Max players must be a non-negative number';
  if ('avg_rating' in p && p.avg_rating !== null && typeof p.avg_rating !== 'number') return 'Average rating must be a number';
  if ('weight' in p && p.weight !== null && typeof p.weight !== 'number') return 'Weight must be a number';
  if ('max_play_time' in p && p.max_play_time !== null && (typeof p.max_play_time !== 'number' || p.max_play_time < 0)) return 'Max play time must be a non-negative number';
  if ('notes' in p && p.notes !== null && typeof p.notes !== 'string') return 'Notes must be text';
  if ('held_since' in p && p.held_since !== null && (typeof p.held_since !== 'string' || Number.isNaN(Date.parse(p.held_since)))) {
    return 'Held since must be a valid timestamp';
  }
  if ('bgg_id' in p && p.bgg_id !== null) {
    if (typeof p.bgg_id !== 'number' || !Number.isInteger(p.bgg_id) || p.bgg_id <= 0) {
      return 'BGG ID must be a positive whole number';
    }
  }
  if ('image_url' in p && p.image_url !== null) {
    if (typeof p.image_url !== 'string' || !p.image_url.trim().startsWith('https://') || p.image_url.length > 1000) {
      return 'Image URL must start with https://';
    }
  }
  if ('year_published' in p && p.year_published !== null) {
    if (typeof p.year_published !== 'number' || !Number.isInteger(p.year_published) || p.year_published < 1800 || p.year_published > 2100) {
      return 'Year published must be a valid 4-digit year';
    }
  }
  return null;
}

function isOnShelf(currentlyWith: unknown, ownedBy: unknown): boolean {
  const holder = typeof currentlyWith === 'string' ? currentlyWith.trim() : '';
  if (!holder) return true;
  if (holder.toLowerCase() === 'bgc') return true;
  const owner = typeof ownedBy === 'string' ? ownedBy.trim() : '';
  if (owner && holder.toLowerCase() === owner.toLowerCase()) return true;
  return false;
}

export async function handleListGames(env: Env): Promise<Response> {
  const supabase = getSupabase(env);
  const { data, error } = await supabase.from('games').select('*').order('title', { ascending: true });
  if (error) return jsonResponse({ error: 'Failed to load games' }, 500);
  return jsonResponse({ games: data || [] });
}

export async function handleGetGame(id: string, env: Env): Promise<Response> {
  const supabase = getSupabase(env);
  const { data, error } = await supabase.from('games').select('*').eq('id', id).maybeSingle();
  if (error) return jsonResponse({ error: 'Failed to load game' }, 500);
  if (!data) return jsonResponse({ error: 'Game not found' }, 404);

  let tournaments: Array<{ id: string; name: string; status: string }> = [];
  try {
    const { data: tgRows } = await supabase
      .from('tournament_games')
      .select('tournaments(id, name, status)')
      .eq('game_id', id);
    const seen = new Set<string>();
    const rows = (tgRows || []) as unknown as Array<{
      tournaments?: { id: string; name: string; status: string } | Array<{ id: string; name: string; status: string }> | null;
    }>;
    for (const row of rows) {
      const list = Array.isArray(row.tournaments) ? row.tournaments : row.tournaments ? [row.tournaments] : [];
      for (const t of list) {
        if (t && !seen.has(t.id)) {
          seen.add(t.id);
          tournaments.push(t);
        }
      }
    }
  } catch {
    // Graceful fallback in unit tests or schemas without tournament_games mocked.
  }

  return jsonResponse({ game: data, tournaments });
}

export async function handleCreateGame(request: Request, env: Env): Promise<Response> {
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return jsonResponse({ error: 'Invalid request body' }, 400);
  const payload = pickGameFields(body);
  const err = validateGamePayload(payload, true);
  if (err) return jsonResponse({ error: err }, 400);
  if (!('held_since' in payload)) {
    payload.held_since = isOnShelf(payload.currently_with, payload.owned_by) ? null : new Date().toISOString();
  }
  const supabase = getSupabase(env);
  const { data, error } = await supabase.from('games').insert(payload).select('*').single();
  if (error || !data) return jsonResponse({ error: 'Failed to create game' }, 500);
  return jsonResponse({ game: data }, 201);
}

export async function handleUpdateGame(id: string, request: Request, env: Env): Promise<Response> {
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return jsonResponse({ error: 'Invalid request body' }, 400);
  const payload = pickGameFields(body);
  if (Object.keys(payload).length === 0) return jsonResponse({ error: 'No fields to update' }, 400);
  const err = validateGamePayload(payload, false);
  if (err) return jsonResponse({ error: err }, 400);
  const supabase = getSupabase(env);

  if (('currently_with' in payload || 'owned_by' in payload) && !('held_since' in payload)) {
    const { data: prior } = await supabase
      .from('games')
      .select('currently_with, owned_by')
      .eq('id', id)
      .maybeSingle();
    if (prior) {
      const nextHolder = 'currently_with' in payload ? payload.currently_with : prior.currently_with;
      const nextOwner = 'owned_by' in payload ? payload.owned_by : prior.owned_by;
      const prevHolder = (prior.currently_with ?? '').trim().toLowerCase();
      const nextHolderNorm = typeof nextHolder === 'string' ? nextHolder.trim().toLowerCase() : '';
      if (isOnShelf(nextHolder, nextOwner)) {
        payload.held_since = null;
      } else if (nextHolderNorm !== prevHolder) {
        payload.held_since = new Date().toISOString();
      }
    }
  }

  const { data, error } = await supabase.from('games').update(payload).eq('id', id).select('*').maybeSingle();
  if (error) return jsonResponse({ error: 'Failed to update game' }, 500);
  if (!data) return jsonResponse({ error: 'Game not found' }, 404);
  return jsonResponse({ game: data });
}

export interface OwnerGameRow {
  owned_by: string | null;
  currently_with: string | null;
}

export interface OwnerSummary {
  owner: string | null;
  total: number;
  with_owner: number;
  with_others: number;
  top_holders: Array<{ name: string; count: number }>;
  more_holders: number;
}

export function aggregateOwners(games: OwnerGameRow[]): OwnerSummary[] {
  const groups = new Map<
    string,
    {
      display: string | null;
      total: number;
      with_owner: number;
      with_others: number;
      holders: Map<string, number>;
    }
  >();

  for (const g of games) {
    const ownerTrim = (g.owned_by ?? '').trim();
    const key = ownerTrim === '' ? '__unowned__' : ownerTrim;
    const display = ownerTrim === '' ? null : ownerTrim;
    let group = groups.get(key);
    if (!group) {
      group = { display, total: 0, with_owner: 0, with_others: 0, holders: new Map() };
      groups.set(key, group);
    }
    group.total += 1;

    const heldTrim = (g.currently_with ?? '').trim();
    const isWithOwner = heldTrim === '' || (ownerTrim !== '' && heldTrim === ownerTrim);
    if (isWithOwner) {
      group.with_owner += 1;
    } else {
      group.with_others += 1;
      group.holders.set(heldTrim, (group.holders.get(heldTrim) ?? 0) + 1);
    }
  }

  const rows: OwnerSummary[] = [];
  for (const group of groups.values()) {
    const sortedHolders = [...group.holders.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([name, count]) => ({ name, count }));
    const top_holders = sortedHolders.slice(0, 3);
    const more_holders = sortedHolders.length - top_holders.length;
    rows.push({
      owner: group.display,
      total: group.total,
      with_owner: group.with_owner,
      with_others: group.with_others,
      top_holders,
      more_holders,
    });
  }

  rows.sort((a, b) => {
    if (b.total !== a.total) return b.total - a.total;
    // Owner asc with null sorted last
    if (a.owner === null && b.owner === null) return 0;
    if (a.owner === null) return 1;
    if (b.owner === null) return -1;
    return a.owner.localeCompare(b.owner);
  });

  return rows;
}

export async function handleOwnersSummary(env: Env): Promise<Response> {
  const supabase = getSupabase(env);
  const { data, error } = await supabase.from('games').select('owned_by, currently_with');
  if (error) return jsonResponse({ error: 'Failed to load owners summary' }, 500);
  const owners = aggregateOwners((data ?? []) as OwnerGameRow[]);
  return jsonResponse({ owners });
}

export async function handleBggSearch(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const q = (url.searchParams.get('q') ?? '').trim();
  try {
    const result = await searchBggByName(q, env.BGG_API_TOKEN);
    return jsonResponse(result);
  } catch (err) {
    const msg = err instanceof Error ? err.message : '';
    if (msg === 'bgg_auth_failed') {
      return jsonResponse({ error: 'BoardGameGeek API token was rejected. Paste a BGG game link instead.' }, 502);
    }
    return jsonResponse({ error: 'Could not reach BoardGameGeek right now. Try pasting the game link directly.' }, 502);
  }
}

export async function handleBggLookup(request: Request, env: Env): Promise<Response> {
  const body = (await request.json().catch(() => null)) as { ref?: unknown } | null;
  const bggId = parseBggRef(String(body?.ref ?? ''));
  if (!bggId) {
    return jsonResponse(
      { error: 'Paste a BoardGameGeek link (like https://boardgamegeek.com/boardgame/295947/cascadia) or a numeric BGG ID.' },
      400,
    );
  }

  let detail;
  try {
    detail = await fetchBggDetail(bggId);
  } catch (err) {
    const msg = err instanceof Error ? err.message : '';
    if (msg === 'bgg_not_found') {
      return jsonResponse({ error: 'No game found on BoardGameGeek for that ID.' }, 404);
    }
    return jsonResponse({ error: 'BoardGameGeek did not respond. Please try again in a moment.' }, 502);
  }

  let existingCopies: Array<{ id: string; title: string; owned_by: string | null; currently_with: string | null }> = [];
  try {
    const supabase = getSupabase(env);
    const { data } = await supabase
      .from('games')
      .select('id, title, owned_by, currently_with')
      .eq('bgg_id', bggId);
    existingCopies = (data ?? []) as Array<{ id: string; title: string; owned_by: string | null; currently_with: string | null }>;
  } catch {
    // Non-fatal: still return the fetched BGG details.
  }

  return jsonResponse({ detail, existing_copies: existingCopies });
}
