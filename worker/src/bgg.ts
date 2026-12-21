// BoardGameGeek client for the BGC Worker.
//
// Per-game lookup uses the two unauthenticated JSON endpoints that REPLAY also
// relies on (verified live on 2026-12-21):
//   - https://api.geekdo.com/api/geekitems?objectid=<id>&objecttype=thing&subtype=boardgame
//   - https://api.geekdo.com/api/dynamicinfo?objectid=<id>&objecttype=thing
//
// Search by name uses BGG's official XML API2 when `BGG_API_TOKEN` is set as a
// Worker secret (`Authorization: Bearer <token>`), since BGG closed
// unauthenticated XML API2 access (401) and put Cloudflare bot challenges (403)
// in front of `geeksearch.php`. Without a token, `searchBggByName` returns
// `{ configured: false, results: [] }` so the Admin UI falls back cleanly to
// direct BGG link/ID paste + a one-click BGG search helper.

export interface BggGameDetail {
  bgg_id: number;
  bgg_url: string;
  title: string;
  year_published: number | null;
  image_url: string | null;
  min_players: number | null;
  max_players: number | null;
  player_count: string | null;
  min_play_time: number | null;
  max_play_time: number | null;
  play_time: string | null;
  avg_rating: number | null;
  weight: number | null;
  complexity: 'Light' | 'Medium' | 'Heavy' | null;
  length: 'Quick' | 'Mid-Length' | 'Long' | 'Very Long' | null;
}

export interface BggSearchResult {
  bgg_id: number;
  title: string;
  year_published: number | null;
  type: 'boardgame' | 'boardgameexpansion';
  image_url: string | null;
}

const USER_AGENT = 'boardgamecompany.in library (hello@boardgamecompany.in)';
const DETAIL_TIMEOUT_MS = 8000;
const SEARCH_TIMEOUT_MS = 8000;
const THUMB_ENRICH_TIMEOUT_MS = 4000;

export function bggBoardGameUrl(bggId: number): string {
  return `https://boardgamegeek.com/boardgame/${bggId}`;
}

function positiveNum(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function round1(value: number | null): number | null {
  return value === null ? null : Math.round(value * 10) / 10;
}

function round2(value: number | null): number | null {
  return value === null ? null : Math.round(value * 100) / 100;
}

export function formatRange(min: number | null, max: number | null): string | null {
  if (min === null && max === null) return null;
  if (min !== null && max !== null) {
    return min === max ? `${min}` : `${min}-${max}`;
  }
  return `${max ?? min}`;
}

export function complexityFromWeight(weight: number | null): 'Light' | 'Medium' | 'Heavy' | null {
  if (weight === null || !Number.isFinite(weight) || weight <= 0) return null;
  if (weight < 2) return 'Light';
  if (weight < 3) return 'Medium';
  return 'Heavy';
}

export function lengthFromMinutes(maxMinutes: number | null): 'Quick' | 'Mid-Length' | 'Long' | 'Very Long' | null {
  if (maxMinutes === null || !Number.isFinite(maxMinutes) || maxMinutes <= 0) return null;
  if (maxMinutes <= 30) return 'Quick';
  if (maxMinutes <= 60) return 'Mid-Length';
  if (maxMinutes <= 120) return 'Long';
  return 'Very Long';
}

/**
 * Extract a numeric BoardGameGeek object ID from a pasted BGG link or bare ID.
 * Supports boardgame, boardgameexpansion, rpgitem, and `?objectid=` URLs.
 */
export function parseBggRef(input: string): number | null {
  const trimmed = (input ?? '').trim();
  if (!trimmed) return null;
  if (/^\d+$/.test(trimmed)) {
    const id = Number(trimmed);
    return Number.isSafeInteger(id) && id > 0 ? id : null;
  }
  const fromPath = trimmed.match(/(?:^|\/\/)(?:[a-z0-9-]+\.)?boardgamegeek\.com\/[a-z]+\/(\d+)/i);
  if (fromPath) {
    const id = Number(fromPath[1]);
    return Number.isSafeInteger(id) && id > 0 ? id : null;
  }
  const fromQuery = trimmed.match(/(?:boardgamegeek|geekdo)\.com\/[^\s]*[?&]objectid=(\d+)/i);
  if (fromQuery) {
    const id = Number(fromQuery[1]);
    return Number.isSafeInteger(id) && id > 0 ? id : null;
  }
  return null;
}

function sanitizeImageUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed.startsWith('https://')) return null;
  return trimmed;
}

function validYear(value: unknown): number | null {
  const n = positiveNum(value);
  if (n === null || !Number.isInteger(n)) return null;
  return n >= 1800 && n <= 2100 ? n : null;
}

/** Pure mapper from `geekitems` + `dynamicinfo` responses to BGC's game shape. */
export function toBggGameDetail(bggId: number, item: unknown, dynamic: unknown): BggGameDetail {
  const box = ((item as { item?: Record<string, unknown> })?.item ?? {}) as Record<string, unknown>;
  const dyn = ((dynamic as { item?: Record<string, unknown> })?.item ?? {}) as Record<string, unknown>;
  const stats = (dyn.stats ?? {}) as Record<string, unknown>;
  const images = (box.images ?? {}) as Record<string, unknown>;

  const minPlayers = positiveNum(box.minplayers);
  const maxPlayers = positiveNum(box.maxplayers) ?? minPlayers;
  const minTime = positiveNum(box.minplaytime);
  const maxTime = positiveNum(box.maxplaytime) ?? minTime;
  const rating = round1(positiveNum(stats.average));
  const weight = round2(positiveNum(stats.avgweight));

  return {
    bgg_id: bggId,
    bgg_url: bggBoardGameUrl(bggId),
    title: typeof box.name === 'string' ? box.name.trim() : '',
    year_published: validYear(box.yearpublished),
    image_url: sanitizeImageUrl(images.thumb) ?? sanitizeImageUrl(images.square200) ?? sanitizeImageUrl(images.original),
    min_players: minPlayers,
    max_players: maxPlayers,
    player_count: formatRange(minPlayers, maxPlayers),
    min_play_time: minTime,
    max_play_time: maxTime,
    play_time: formatRange(minTime, maxTime),
    avg_rating: rating,
    weight,
    complexity: complexityFromWeight(weight),
    length: lengthFromMinutes(maxTime),
  };
}

async function fetchJsonWithTimeout(url: string, timeoutMs: number, fetcher: typeof fetch): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetcher(url, {
      headers: { Accept: 'application/json', 'User-Agent': USER_AGENT },
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`bgg_http_${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchBggDetail(bggId: number, fetcher: typeof fetch = fetch): Promise<BggGameDetail> {
  const [item, dynamic] = await Promise.all([
    fetchJsonWithTimeout(
      `https://api.geekdo.com/api/geekitems?objectid=${bggId}&objecttype=thing&subtype=boardgame`,
      DETAIL_TIMEOUT_MS,
      fetcher,
    ),
    fetchJsonWithTimeout(
      `https://api.geekdo.com/api/dynamicinfo?objectid=${bggId}&objecttype=thing`,
      DETAIL_TIMEOUT_MS,
      fetcher,
    ),
  ]);
  const detail = toBggGameDetail(bggId, item, dynamic);
  if (!detail.title) throw new Error('bgg_not_found');
  return detail;
}

export function decodeXmlEntities(raw: string): string {
  return raw
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : _;
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : _;
    })
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function readAttr(tag: string, name: string): string | null {
  const m = tag.match(new RegExp(`\\b${name}=(["'])([\\s\\S]*?)\\1`, 'i'));
  return m ? decodeXmlEntities(m[2]) : null;
}

/**
 * Parse BGG XML API2 `/search` output into ranked board game matches.
 */
export function parseBggSearchXml(xml: string, query: string, limit = 12): BggSearchResult[] {
  const qNorm = query.trim().toLowerCase();
  const byId = new Map<number, BggSearchResult>();

  const itemRegex = /<item\b([^>]*)>([\s\S]*?)<\/item>/gi;
  let match: RegExpExecArray | null;
  while ((match = itemRegex.exec(xml)) !== null) {
    const attrs = match[1];
    const inner = match[2];
    const rawType = readAttr(attrs, 'type');
    if (rawType !== 'boardgame' && rawType !== 'boardgameexpansion') continue;
    const rawId = readAttr(attrs, 'id');
    const id = rawId && /^\d+$/.test(rawId) ? Number(rawId) : null;
    if (!id || id <= 0) continue;

    // Prefer <name type="primary" value="..."/>; fall back to first <name value="..."/>.
    let title: string | null = null;
    const nameRegex = /<name\b([^>]*)\/?>/gi;
    let nameMatch: RegExpExecArray | null;
    while ((nameMatch = nameRegex.exec(inner)) !== null) {
      const nameAttrs = nameMatch[1];
      const val = readAttr(nameAttrs, 'value');
      if (!val) continue;
      const nameType = readAttr(nameAttrs, 'type');
      if (nameType === 'primary') {
        title = val.trim();
        break;
      }
      if (!title) title = val.trim();
    }
    if (!title) continue;

    const yearMatch = inner.match(/<yearpublished\b([^>]*)\/?>/i);
    const year = yearMatch ? validYear(readAttr(yearMatch[1], 'value')) : null;

    const existing = byId.get(id);
    if (!existing || (existing.type === 'boardgameexpansion' && rawType === 'boardgame')) {
      byId.set(id, {
        bgg_id: id,
        title,
        year_published: year,
        type: rawType,
        image_url: null,
      });
    }
  }

  const score = (r: BggSearchResult): number => {
    const lower = r.title.toLowerCase();
    let s = 0;
    if (lower === qNorm) s += 1000;
    else if (lower.startsWith(qNorm)) s += 500;
    else if (lower.includes(qNorm)) s += 200;
    if (r.type === 'boardgame') s += 100;
    if (r.year_published) s += Math.min(r.year_published - 1800, 300) / 10;
    // Prefer shorter/cleaner titles among equal match tiers
    s -= Math.min(r.title.length, 80) * 0.25;
    return s;
  };

  return [...byId.values()]
    .sort((a, b) => score(b) - score(a) || a.title.localeCompare(b.title))
    .slice(0, limit);
}

/**
 * Parse thumbnail URLs from a batched BGG XML API2 `/thing?id=1,2,...` response.
 */
export function parseBggThingThumbnailsXml(xml: string): Map<number, string> {
  const thumbs = new Map<number, string>();
  const itemRegex = /<item\b([^>]*)>([\s\S]*?)<\/item>/gi;
  let match: RegExpExecArray | null;
  while ((match = itemRegex.exec(xml)) !== null) {
    const rawId = readAttr(match[1], 'id');
    const id = rawId && /^\d+$/.test(rawId) ? Number(rawId) : null;
    if (!id) continue;
    const thumbMatch = match[2].match(/<thumbnail>([\s\S]*?)<\/thumbnail>/i);
    const url = thumbMatch ? sanitizeImageUrl(decodeXmlEntities(thumbMatch[1].trim())) : null;
    if (url) thumbs.set(id, url);
  }
  return thumbs;
}

async function fetchXmlWithTimeout(url: string, token: string, timeoutMs: number, fetcher: typeof fetch): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetcher(url, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/xml, text/xml',
        'User-Agent': USER_AGENT,
      },
      signal: controller.signal,
    });
    if (res.status === 401 || res.status === 403) throw new Error('bgg_auth_failed');
    if (!res.ok) throw new Error(`bgg_http_${res.status}`);
    return await res.text();
  } finally {
    clearTimeout(timer);
  }
}

export async function searchBggByName(
  query: string,
  token: string | undefined,
  fetcher: typeof fetch = fetch,
): Promise<{ configured: boolean; results: BggSearchResult[] }> {
  const trimmedToken = token?.trim() ?? '';
  if (!trimmedToken) return { configured: false, results: [] };

  const q = query.trim();
  if (q.length < 2) return { configured: true, results: [] };

  const searchUrl = `https://boardgamegeek.com/xmlapi2/search?query=${encodeURIComponent(q)}&type=boardgame,boardgameexpansion`;
  const xml = await fetchXmlWithTimeout(searchUrl, trimmedToken, SEARCH_TIMEOUT_MS, fetcher);
  const results = parseBggSearchXml(xml, q, 12);

  if (results.length > 0) {
    try {
      const ids = results.map((r) => r.bgg_id).join(',');
      const thingXml = await fetchXmlWithTimeout(
        `https://boardgamegeek.com/xmlapi2/thing?id=${ids}`,
        trimmedToken,
        THUMB_ENRICH_TIMEOUT_MS,
        fetcher,
      );
      const thumbs = parseBggThingThumbnailsXml(thingXml);
      for (const r of results) {
        r.image_url = thumbs.get(r.bgg_id) ?? null;
      }
    } catch {
      // Best-effort thumbnail enrichment; keep search results even if `/thing` fails.
    }
  }

  return { configured: true, results };
}
