import type { Env } from '../../index';

export const MODEL_ID = '@cf/openai/gpt-oss-120b';
export const REASONING_EFFORT = 'medium' as const;

// Official Cloudflare Workers AI neuron mapping for @cf/openai/gpt-oss-120b:
//   $0.35 / 1M input tokens  = 31,818 neurons / 1M input tokens
//   $0.75 / 1M output tokens = 68,182 neurons / 1M output tokens (includes reasoning tokens)
export const INPUT_NEURONS_PER_MILLION = 31_818;
export const OUTPUT_NEURONS_PER_MILLION = 68_182;

// Safety buffer below Cloudflare's 10,000 free daily neurons so minor
// estimator variance or concurrent requests never cross into overage.
export const DEFAULT_DAILY_NEURON_LIMIT = 9_500;
export const MAX_ALLOWED_DAILY_NEURON_LIMIT = 10_000;
export const MIN_NEURONS_TO_START = 400;

export const MAX_SQL_TURNS = 3;
export const MAX_LLM_CALLS = 4;
export const MAX_RESULT_ROWS = 500;
export const MAX_LLM_SAMPLE_ROWS = 20;
export const MAX_HISTORY_TURNS = 4;
export const MAX_OUTPUT_TOKENS = 4096;
export const MAX_QUESTION_CHARS = 1000;

export interface AdminActionRoute {
  route: string;
  defaultLabel: string;
  whenToUse: string;
}

/**
 * Strict allowlist of Admin SPA routes Ask AI may link to as touch-friendly
 * navigation buttons when declining a write/mutation request.
 */
export const ADMIN_ACTION_ROUTES: readonly AdminActionRoute[] = [
  { route: '/bookings/new', defaultLabel: 'Add a booking', whenToUse: 'Add a manual registration or book seats for a person' },
  { route: '/bookings/host', defaultLabel: 'Add a host seat', whenToUse: 'Add a free community host seat to an event' },
  { route: '/bookings', defaultLabel: 'Open Bookings', whenToUse: 'Confirm, cancel, refund, or edit existing event bookings' },
  { route: '/events/new', defaultLabel: 'Create an event', whenToUse: 'Create or publish a new BGC event' },
  { route: '/events', defaultLabel: 'Open Upcoming Events', whenToUse: 'Edit an upcoming event, capacity, questions, or guest admins' },
  { route: '/events/past', defaultLabel: 'Open Past Events', whenToUse: 'Edit a past event or add a Google Photos link' },
  { route: '/events/corporate', defaultLabel: 'Open Corporate Leads', whenToUse: 'Add a company lead, log an email, call or reply, follow up, or change a lead\'s stage' },
  { route: '/events/corporate/showcase', defaultLabel: 'Open Corporate Showcase', whenToUse: 'Add or edit corporate showcase events and company logos' },
  { route: '/events/tournaments/new', defaultLabel: 'Create a tournament', whenToUse: 'Create a new tournament for an event' },
  { route: '/events/tournaments', defaultLabel: 'Open Tournaments', whenToUse: 'Manage tournament rosters, rounds, pairings, or enter table scores' },
  { route: '/events/quizzes', defaultLabel: 'Open Quizzes', whenToUse: 'Write a quiz, run it, change its scores, or show them on the public page' },
  { route: '/people/everyone', defaultLabel: 'Open People', whenToUse: 'Add or edit a person, adjust store credits, or update profile notes' },
  { route: '/people/guild/new', defaultLabel: 'Sell Guild membership', whenToUse: 'Create or sell a Guild Path membership for someone' },
  { route: '/people/guild', defaultLabel: 'Open Guild Members', whenToUse: 'Manage, confirm, cancel, or edit Guild Path memberships' },
  { route: '/people/hosts', defaultLabel: 'Open Community Hosts', whenToUse: 'Add or remove community hosts' },
  { route: '/people/waitlist', defaultLabel: 'Open Waitlist', whenToUse: 'View and book people from full-event waitlists' },
  { route: '/people/drop-offs', defaultLabel: 'Open Drop-offs', whenToUse: 'Follow up on incomplete booking drop-offs or dismiss ones not worth following up' },
  { route: '/people/giveaways', defaultLabel: 'Open Giveaways', whenToUse: 'Grant or edit free-registration promo giveaways' },
  { route: '/people/instagram', defaultLabel: 'Open Instagram Chats', whenToUse: 'Reply to Instagram DMs, send or discard the bot\'s drafts, or delete a chat' },
  { route: '/people/instagram/settings', defaultLabel: 'Open Bot Settings', whenToUse: 'Switch the Instagram bot on or off, connect Instagram, or change its limits and tone' },
  { route: '/people/instagram/answers', defaultLabel: 'Open Bot Answers', whenToUse: 'Change what the Instagram bot says or which questions it leaves to a person' },
  { route: '/people/instagram/details', defaultLabel: 'Open BGC Details', whenToUse: 'Change the WhatsApp group link, contact number or community description the bot uses' },
  { route: '/money/payments', defaultLabel: 'Open Payments & Refunds', whenToUse: 'Refund, reconcile, or force-confirm Razorpay payments and payment links' },
  { route: '/money/ledger/new', defaultLabel: 'Add a transaction', whenToUse: 'Record a new income, expense, or transfer in Finance' },
  { route: '/money/ledger', defaultLabel: 'Open Finance Ledger', whenToUse: 'Edit, void, import, or reconcile finance transactions' },
  { route: '/money/plans', defaultLabel: 'Open Plans & Prices', whenToUse: 'Edit Guild Path plan prices, benefits, or put a plan on sale' },
  { route: '/money/settings', defaultLabel: 'Open Money Settings', whenToUse: 'Manage finance accounts, categories, or the settlement bank' },
  { route: '/money', defaultLabel: 'Open Money Overview', whenToUse: 'View Razorpay settlement sync or overall money controls' },
  { route: '/library/new', defaultLabel: 'Add a game', whenToUse: 'Add a new board game to the BGC library' },
  { route: '/library', defaultLabel: 'Open Library', whenToUse: 'Edit board game details or internal notes' },
  { route: '/library/who-has-what', defaultLabel: 'Open Who Has What', whenToUse: 'Update who currently has a borrowed board game' },
  { route: '/', defaultLabel: 'Go to Home', whenToUse: 'General admin home dashboard or creating a standalone payment link' },
] as const;

const ALLOWED_ROUTE_MAP = new Map<string, AdminActionRoute>(
  ADMIN_ACTION_ROUTES.map((item) => [item.route, item]),
);

export interface SuggestedAction {
  label: string;
  route: string;
}

export function sanitizeSuggestedActions(raw: unknown): SuggestedAction[] {
  if (!Array.isArray(raw)) return [];
  const out: SuggestedAction[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const rawRoute = typeof rec.route === 'string' ? rec.route.trim() : '';
    const allowed = ALLOWED_ROUTE_MAP.get(rawRoute);
    if (!allowed || seen.has(allowed.route)) continue;
    seen.add(allowed.route);
    const rawLabel = typeof rec.label === 'string' ? rec.label.trim().slice(0, 48) : '';
    out.push({
      route: allowed.route,
      label: rawLabel || allowed.defaultLabel,
    });
    if (out.length >= 2) break;
  }
  return out;
}

export function computeNeurons(inputTokens: number, outputTokens: number): number {
  const safeIn = Number.isFinite(inputTokens) && inputTokens > 0 ? inputTokens : 0;
  const safeOut = Number.isFinite(outputTokens) && outputTokens > 0 ? outputTokens : 0;
  if (safeIn === 0 && safeOut === 0) return 0;
  const exact =
    (safeIn * INPUT_NEURONS_PER_MILLION + safeOut * OUTPUT_NEURONS_PER_MILLION) / 1_000_000;
  return Math.max(1, Math.ceil(exact));
}

export function getDailyNeuronLimit(env: Pick<Env, 'AI_ANALYTICS_DAILY_NEURON_LIMIT'>): number {
  const raw = env.AI_ANALYTICS_DAILY_NEURON_LIMIT;
  if (!raw) return DEFAULT_DAILY_NEURON_LIMIT;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed < 100) return DEFAULT_DAILY_NEURON_LIMIT;
  return Math.min(parsed, MAX_ALLOWED_DAILY_NEURON_LIMIT);
}

export function getUtcDay(now: Date = new Date()): string {
  return now.toISOString().slice(0, 10);
}

export function getNextUtcResetIso(now: Date = new Date()): string {
  const next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1, 0, 0, 0));
  return next.toISOString();
}
