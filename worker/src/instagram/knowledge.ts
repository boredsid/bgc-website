import type { SupabaseClient } from '@supabase/supabase-js';
import { getCommunityProfile, type CommunityProfile } from '../community';
import { formatEventWhen } from '../email-templates';
import { spellOutLinks } from '../event-links';
import { fetchPlansOnSale, formatInr, publicPlans } from '../guild-plans';
import { fetchActiveGuildPromo } from '../guild-promos';
import { loadUpcomingEvents, ONLINE_JOINING_NOTE, type Loaded, type PublicEvent } from '../public-events';

// Everything the Instagram bot knows, read live on each reply and written out
// as plain text. No BGC fact belongs in this file: if a sentence here would go
// stale when an admin changes something, read it from the database instead.

/** Marks bookings that came from a DM. */
export const BOT_SOURCE = 'instagram-bot';

/** At or below this many seats we say the number; above it, "available". */
const FEW_SPOTS = 5;

export type AnswerAction = 'answer' | 'hand_off' | 'only_when_asked';

export interface BotAnswer {
  title: string;
  asks: string[];
  action: AnswerAction;
  answer: string | null;
}

export interface LibraryGame { title: string; player_count: string | null }

export interface Knowledge {
  now: Date;
  community: CommunityProfile;
  events: Loaded<PublicEvent[]>;
  guild: Loaded<ReturnType<typeof publicPlans>>;
  library: Loaded<LibraryGame[]>;
  answers: Loaded<BotAnswer[]>;
}

async function attempt<T>(what: string, load: () => Promise<T>): Promise<Loaded<T>> {
  try {
    return { ok: true, data: await load() };
  } catch (err) {
    console.error(`[instagram] ${what} lookup failed`, err);
    return { ok: false };
  }
}

export async function loadKnowledge(
  supabase: SupabaseClient,
  env: { BGC_SITE_URL?: string },
  now: Date = new Date(),
): Promise<Knowledge> {
  const [community, events, guild, library, answers] = await Promise.all([
    getCommunityProfile(supabase, env),
    attempt('events', () => loadUpcomingEvents(supabase, now)),
    attempt('guild plans', async () => {
      const [plans, promo] = await Promise.all([
        fetchPlansOnSale(supabase),
        fetchActiveGuildPromo(supabase, now),
      ]);
      return publicPlans(plans, promo);
    }),
    attempt('library', async () => {
      // Only public columns: owned_by, currently_with and notes stay internal.
      const { data, error } = await supabase
        .from('games')
        .select('title, player_count')
        .order('title');
      if (error || !data) throw new Error(error?.message ?? 'no data');
      return data.map((g): LibraryGame => ({ title: g.title, player_count: g.player_count }));
    }),
    attempt('answers', async () => {
      const { data, error } = await supabase
        .from('instagram_bot_answers')
        .select('title, asks, action, answer')
        .eq('is_enabled', true)
        .order('sort_order');
      if (error || !data) throw new Error(error?.message ?? 'no data');
      return data as BotAnswer[];
    }),
  ]);
  return { now, community, events: events.ok ? events.data : events, guild, library, answers };
}

// ---------------------------------------------------------------------------
// Dates, in Bangalore time
// ---------------------------------------------------------------------------

const DAY_MS = 86_400_000;
const IST_OFFSET_MS = 330 * 60_000;

function istDay(d: Date): number {
  return Math.floor((d.getTime() + IST_OFFSET_MS) / DAY_MS);
}

function describeNow(now: Date): string {
  const { dateStr, timeStr } = formatEventWhen({ date: now.toISOString(), end_date: null, is_all_day: false });
  return `${dateStr}, ${timeStr}, Bangalore time`;
}

/** "today", "tomorrow", "in 17 days", "on now". */
export function describeTiming(
  event: Pick<PublicEvent, 'date' | 'end_date' | 'is_all_day'>,
  now: Date,
): string {
  const start = new Date(event.date);
  const days = istDay(start) - istDay(now);
  if (days > 1) return `in ${days} days`;
  if (days === 1) return 'tomorrow';
  if (days < 0) return 'on now, already under way';
  return !event.is_all_day && start.getTime() <= now.getTime() ? 'today, already started' : 'today';
}

// ---------------------------------------------------------------------------
// Text
// ---------------------------------------------------------------------------

const unavailable = (what: string) =>
  `UNAVAILABLE. ${what} could not be loaded just now. Do not guess and do not say there are none: hand off any question about this.`;

export function bookingUrl(website: string, eventId: string): string {
  return `${website}/register?event=${eventId}&source=${BOT_SOURCE}`;
}

export function guildPathUrl(website: string): string {
  return `${website}/guild-path?source=${BOT_SOURCE}`;
}

/** Collapse an admin's free text to one line so it can't break the layout. */
const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim();

function describeSpots(left: number): string {
  if (left <= 0) return 'full';
  return left <= FEW_SPOTS ? `${left} left` : 'available';
}

/** One event as the bot sees it. The event editor's preview shows this too. */
export function renderEvent(event: PublicEvent, website: string, now: Date): string {
  const { dateStr, timeStr } = formatEventWhen(event);
  const lines = [
    `### ${oneLine(event.name)}`,
    `When: ${dateStr}, ${timeStr} (${describeTiming(event, now)})`,
    `Where: ${event.venue}`,
    ...(event.is_online && !event.externally_managed ? [`Joining: ${ONLINE_JOINING_NOTE}`] : []),
  ];

  if (event.externally_managed) {
    lines.push(
      'Run with a partner, who handles price, spots and booking. Do not state a price or how many spots are left.',
      `Booking link: ${event.external_registration_url ?? 'not available, so hand off booking questions'}`,
    );
  } else {
    const priced = event.choices.some((c) => c.options.some((o) => o.price_inr !== null));
    lines.push(`Price: ${event.price > 0 ? `${formatInr(event.price)} per person` : 'Free'}${
      priced ? '. A choice below with its own price replaces this; if someone picks several priced choices, add them up' : ''}`);
    if (event.price_includes?.trim()) lines.push(`Price note: ${oneLine(event.price_includes)}`);
    lines.push(event.spots_remaining <= 0
      ? 'Spots: full. They can join the waitlist from the booking link'
      : `Spots: ${describeSpots(event.spots_remaining)}`);
    if (event.guild_path_exclusive) lines.push('Only for active Guild Path members');
    if (event.replay_pass_free) lines.push('Free for people holding a pass to the latest REPLAY convention');
    for (const choice of event.choices) {
      const options = choice.options.map((o) => {
        const extra = [
          o.price_inr === null ? null : o.price_inr > 0 ? formatInr(o.price_inr) : 'free',
          o.spots_left === null ? null : describeSpots(o.spots_left),
        ].filter(Boolean);
        return oneLine(o.value) + (extra.length ? ` (${extra.join(', ')})` : '');
      });
      lines.push(`${oneLine(choice.label)}: ${options.join('; ')}`);
    }
    lines.push(`Booking link: ${bookingUrl(website, event.id)}`);
  }

  if (event.description?.trim()) lines.push(`About: ${oneLine(spellOutLinks(event.description))}`);
  if (event.notes?.trim()) lines.push(`Notes from the team: ${oneLine(event.notes)}`);
  return lines.join('\n');
}

function renderEvents(k: Knowledge): string {
  if (!k.events.ok) return unavailable('Events');
  if (k.events.data.length === 0) return 'None are announced right now. New ones are posted in the WhatsApp group.';
  return k.events.data.map((e) => renderEvent(e, k.community.website, k.now)).join('\n\n');
}

function renderGuild(k: Knowledge): string {
  if (!k.guild.ok) return unavailable('Guild Path plans');
  const { plans, promo, footnote } = k.guild.data;
  if (plans.length === 0) return 'No plans are on sale right now.';
  const lines: string[] = [];
  if (promo) {
    lines.push(`Sale on now: ${oneLine(promo.name)}, ends ${promo.ends_label}. ${oneLine(promo.banner_text)}`);
    if (promo.membership_starts_label) {
      lines.push(`Memberships bought now start on ${promo.membership_starts_label}.`);
    }
  }
  for (const p of plans) {
    const was = p.original_price_label ? `, usually ${p.original_price_label}` : '';
    lines.push(`${p.name}: ${p.price_label} for ${p.period_label}${was}. ${p.benefits.join('; ')}.`);
  }
  if (footnote) lines.push(footnote);
  lines.push(`Guild Path link: ${guildPathUrl(k.community.website)}`);
  return lines.join('\n');
}

function renderLibrary(k: Knowledge): string {
  if (!k.library.ok) return unavailable('The game library');
  const games = k.library.data;
  return `${games.length} games (players in brackets): ${games
    .map((g) => (g.player_count ? `${oneLine(g.title)} (${oneLine(g.player_count)})` : oneLine(g.title)))
    .join('; ')}`;
}

/** What an admin can put in an answer. The Admin page's Insert menu lists the same names. */
export const PLACEHOLDERS = ['whatsapp_group', 'contact_whatsapp', 'website', 'player_count', 'game_count'] as const;

/** Fill in {whatsapp_group} and friends. An unknown name is left as typed. */
export function fillPlaceholders(text: string, k: Pick<Knowledge, 'community' | 'library'>): string {
  const values: Record<string, string> & Record<(typeof PLACEHOLDERS)[number], string> = {
    whatsapp_group: k.community.whatsapp_group,
    contact_whatsapp: k.community.admin_contact_whatsapp,
    website: k.community.website,
    player_count: k.community.player_count,
    game_count: k.library.ok ? String(k.library.data.length) : 'plenty of',
  };
  return text.replace(/\{(\w+)\}/g, (whole, name: string) => values[name] ?? whole);
}

const ACTION_LABEL: Record<AnswerAction, string> = {
  answer: 'Answer',
  only_when_asked: 'Only if they ask',
  hand_off: 'Always hand off',
};

function renderAnswers(k: Knowledge): string {
  // Without these the bot doesn't know what it must leave to a person.
  if (!k.answers.ok) return 'UNAVAILABLE. Hand off every message.';
  return k.answers.data
    .map((a) => {
      const asks = a.asks.length ? ` (e.g. ${a.asks.map((q) => `"${oneLine(q)}"`).join(', ')})` : '';
      const say = a.action !== 'hand_off' && a.answer ? ` ${oneLine(fillPlaceholders(a.answer, k))}` : '';
      return `- ${ACTION_LABEL[a.action]}: ${oneLine(a.title)}${asks}.${say}`;
    })
    .join('\n');
}

function renderCommunity(c: CommunityProfile): string {
  return [
    oneLine(c.about),
    `Players: ${c.player_count}`,
    `Website: ${c.website}`,
    `WhatsApp group: ${c.whatsapp_group}`,
    `Contact on WhatsApp: ${c.admin_contact_whatsapp} (${c.admin_contact_phone})`,
    `Instagram: ${c.instagram}`,
    ...(c.discord ? [`Discord: ${c.discord}`] : []),
  ].join('\n');
}

/**
 * Two halves, so the slow-moving one can be cached by Claude: `stable` changes
 * when an admin edits something, `live` changes with every booking.
 */
export function renderKnowledge(k: Knowledge): { stable: string; live: string } {
  return {
    stable: [
      `## What to say\n${renderAnswers(k)}`,
      `## About BGC\n${renderCommunity(k.community)}`,
      `## Game library\n${renderLibrary(k)}`,
    ].join('\n\n'),
    live: [
      `## Guild Path memberships\n${renderGuild(k)}`,
      `## Upcoming events, soonest first\n${renderEvents(k)}`,
      `## Right now\n${describeNow(k.now)}`,
    ].join('\n\n'),
  };
}
