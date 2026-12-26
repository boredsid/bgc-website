// Live markdown for the two pages whose content is really database rows:
// /calendar and /library. functions/_middleware.ts serves these to agents that
// send `Accept: text/markdown`, so they see today's events rather than the
// snapshot baked into the HTML at the last deploy. Every other page's markdown
// is converted from its built HTML (src/integrations/markdown-pages.ts).

import { formatEventWhen } from './event-date';
import { eventPlace } from './event-place';
import { dedupeGamesByTitle } from './games';
import type { Event, Game } from './types';

const SITE = 'https://boardgamecompany.in';
const MCP_NOTE =
  `Agents can look up events and register people through the BGC MCP server at ` +
  `https://api.boardgamecompany.in/mcp (setup: ${SITE}/mcp).`;

interface Supabase {
  url: string;
  anonKey: string;
}

async function select<T>(db: Supabase, query: string): Promise<T[]> {
  const res = await fetch(`${db.url}/rest/v1/${query}`, {
    headers: { apikey: db.anonKey, Authorization: `Bearer ${db.anonKey}` },
  });
  if (!res.ok) throw new Error(`Supabase ${res.status}`);
  return res.json();
}

function frontmatter(title: string, description: string, path: string): string {
  return [
    '---',
    `title: ${JSON.stringify(title)}`,
    `description: ${JSON.stringify(description)}`,
    `url: ${SITE}${path}`,
    '---',
  ].join('\n');
}

// Table cells can't hold pipes or line breaks.
function cell(value: unknown): string {
  return String(value ?? '').replace(/\|/g, '\\|').replace(/\s+/g, ' ').trim();
}

type CalendarEvent = Pick<
  Event,
  | 'id' | 'name' | 'description' | 'date' | 'end_date' | 'is_all_day' | 'is_online' | 'venue_name' | 'venue_area'
  | 'price' | 'price_includes' | 'guild_path_exclusive' | 'replay_pass_free'
  | 'externally_managed' | 'external_registration_url'
>;

function eventMarkdown(e: CalendarEvent): string {
  const lines = [`### ${e.name}`, '', `- **When:** ${formatEventWhen(e)} (IST)`, `- **Where:** ${eventPlace(e)}`];
  if (e.externally_managed) {
    lines.push(`- **Register:** ${e.external_registration_url ?? 'on the partner’s site (link not published yet)'}`);
  } else {
    lines.push(`- **Price:** ₹${e.price} per seat${e.price_includes ? ` — ${e.price_includes}` : ''}`);
    lines.push(`- **Register:** ${SITE}/register?event=${e.id}`);
  }
  if (e.is_online && !e.externally_managed) {
    lines.push('- **Joining:** the link comes in a Google Calendar invite, sent to the email on the booking once it is confirmed');
  }
  if (e.guild_path_exclusive) lines.push(`- Open to active Guild Path members only (${SITE}/guild-path)`);
  if (e.replay_pass_free) lines.push('- Free for REPLAY pass holders');
  if (e.description) lines.push('', e.description.trim());
  return lines.join('\n');
}

export async function calendarMarkdown(db: Supabase, now = new Date()): Promise<string> {
  const events = await select<CalendarEvent>(
    db,
    'events?select=id,name,description,date,end_date,is_all_day,is_online,venue_name,venue_area,price,price_includes,' +
      'guild_path_exclusive,replay_pass_free,externally_managed,external_registration_url' +
      // ends_at, not date: a multi-day event stays listed until its last day.
      `&is_published=eq.true&ends_at=gte.${encodeURIComponent(now.toISOString())}&order=date.asc`,
  );

  const months = new Map<string, CalendarEvent[]>();
  for (const e of events) {
    const month = new Date(e.date).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', year: 'numeric', month: 'long' });
    months.set(month, [...(months.get(month) ?? []), e]);
  }

  const sections = events.length
    ? [...months].map(([month, list]) => `## ${month}\n\n${list.map(eventMarkdown).join('\n\n')}`)
    : ['No upcoming sessions are listed yet. Follow https://instagram.com/boardgamecompany for announcements.'];

  return [
    frontmatter('Calendar — Board Game Company', 'Upcoming BGC sessions — board game nights, TTRPGs, and tournaments in Bangalore', '/calendar'),
    '# Upcoming sessions',
    `Board game nights, TTRPGs and tournaments in Bangalore. All times are in IST. Live as of ${now.toISOString()}.`,
    ...sections,
    `---\n\n${MCP_NOTE}`,
  ].join('\n\n') + '\n';
}

type LibraryGame = Pick<Game, 'title' | 'player_count' | 'play_time' | 'complexity' | 'avg_rating' | 'bgg_id'>;

export async function libraryMarkdown(db: Supabase): Promise<string> {
  const games = dedupeGamesByTitle(
    await select<LibraryGame>(db, 'games?select=title,player_count,play_time,complexity,avg_rating,bgg_id&order=title.asc'),
  );

  const rows = games.map((g) => {
    const label = cell(g.title);
    const titleCell = g.bgg_id ? `[${label}](https://boardgamegeek.com/boardgame/${g.bgg_id})` : label;
    return `| ${titleCell} | ${cell(g.player_count)} | ${g.play_time ? `${cell(g.play_time)} min` : ''} | ${cell(g.complexity)} | ${g.avg_rating != null ? Number(g.avg_rating).toFixed(1) : ''} |`;
  });

  return [
    frontmatter('Library — Board Game Company', `${games.length} board games at BGC Bangalore`, '/library'),
    '# Our Library',
    `Every game we own (${games.length}), ready to play at the next session.`,
    ['| Game | Players | Play time | Complexity | Rating |', '| --- | --- | --- | --- | --- |', ...rows].join('\n'),
    `---\n\nUpcoming sessions: ${SITE}/calendar`,
  ].join('\n\n') + '\n';
}

interface GuildPlanCard {
  name: string;
  price_label: string;
  original_price_label?: string | null;
  discount_label?: string | null;
  period_label: string;
  benefits: string[];
}

interface GuildPromoInfo {
  name: string;
  banner_text: string;
}

/**
 * The Guild Path plans on sale now. Plans are edited from BGC's admin tool
 * (Plans & prices), so this reads the Worker's GET /api/guild-plans — the
 * same source as the page — rather than anything baked in at build time.
 */
export async function guildPathMarkdown(workerUrl: string): Promise<string> {
  const res = await fetch(`${workerUrl}/api/guild-plans`);
  if (!res.ok) throw new Error(`Worker ${res.status}`);
  const { plans, footnote, promo } = (await res.json()) as {
    plans: GuildPlanCard[];
    footnote: string | null;
    promo?: GuildPromoInfo | null;
  };

  const sections = plans.map((p) => {
    const pricePart = p.original_price_label
      ? `${p.price_label} (regularly ${p.original_price_label}${p.discount_label ? `, ${p.discount_label}` : ''})`
      : p.price_label;
    return [`## ${p.name} — ${pricePart} / ${p.period_label}`, ...p.benefits.map((b) => `- ${b}`)].join('\n');
  });

  return [
    frontmatter('Guild Path — Board Game Company', 'BGC Guild Path membership plans and prices', '/guild-path'),
    '# Guild Path',
    'Play every BGC event free, bring a friend along, and save on REPLAY passes.',
    ...(promo ? [`> **${promo.name}:** ${promo.banner_text}`] : []),
    ...sections,
    ...(footnote ? [footnote] : []),
    `Join at ${SITE}/guild-path, or ask WhatsApp https://wa.me/919606598024.`,
    MCP_NOTE.replace('look up events and register people', 'list these plans and buy one'),
  ].join('\n\n') + '\n';
}
