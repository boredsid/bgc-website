import { GUILD_TIERS, TIER_NAMES } from './guildPlan';

// Types and wording for People → Instagram. Shapes match
// worker/src/admin/instagram-inbox.ts and instagram-settings.ts.

export type BotMode = 'off' | 'draft' | 'live';

export interface InstagramConnection {
  status: 'not_connected' | 'connected' | 'needs_reconnect';
  username: string | null;
  connected_by: string | null;
  connected_at: string | null;
  token_expires_at: string | null;
  last_error: string | null;
}

export interface InstagramOverview {
  mode: BotMode;
  connection: InstagramConnection;
  claude_ready: boolean;
  today: { messages_in: number; replies_sent: number; hand_offs: number; cost_usd: number; budget_usd: number };
  counts: { needs: number; drafts: number };
}

export interface InstagramMessage {
  id: string;
  from: 'customer' | 'bot' | 'teammate';
  kind: 'text' | 'media' | 'story' | 'unsupported';
  text: string | null;
  status: string;
  sent_by: string | null;
  sent_at: string;
}

export interface InstagramThread {
  id: string;
  username: string | null;
  status: 'bot' | 'needs_human' | 'human';
  reason_code: string | null;
  reason: string | null;
  paused_until: string | null;
  last_customer_at: string | null;
  last_human_at: string | null;
  last_bot_at: string | null;
  needs_human_since: string | null;
  handled_at: string | null;
  handled_by: string | null;
  updated_at: string;
  /** A teammate has this chat and the person has written again since. */
  wrote_again: boolean;
  can_reply: boolean;
  draft: { id: string; text: string } | null;
  messages: InstagramMessage[];
  has_more: boolean;
}

export interface InstagramSettings {
  mode: BotMode;
  voice_notes: string;
  intro_enabled: boolean;
  intro_line: string;
  reply_wait_seconds: number;
  human_pause_hours: number;
  max_replies_per_person_per_day: number;
  daily_budget_usd: number;
  retention_days: number;
  alert_emails: string[];
  quality: 'standard' | 'higher';
  version: number;
}

export interface InstagramSettingsPayload {
  settings: InstagramSettings;
  connection: InstagramConnection;
  claude_ready: boolean;
}

export type AnswerAction = 'answer' | 'only_when_asked' | 'hand_off';

export interface InstagramAnswer {
  id: string;
  title: string;
  asks: string[];
  action: AnswerAction;
  answer: string | null;
  is_enabled: boolean;
  version: number;
}

export interface CommunityDetails {
  whatsapp_group_url: string;
  contact_whatsapp: string;
  instagram_url: string;
  discord_url: string | null;
  player_count_label: string;
  about: string;
  version: number;
}

export const MODE_LABELS: Record<BotMode, string> = { off: 'Off', draft: 'Draft', live: 'Live' };

const REASON_LABELS: Record<string, string> = {
  booking_or_payment: 'Booking or payment',
  refund_or_complaint: 'Refund or complaint',
  partnership_or_press: 'Partnership or press',
  private_event: 'Private event',
  lost_and_found: 'Lost and found',
  discount_request: 'Asking for a discount',
  unsure: 'Bot wasn’t sure',
  attachment: 'Photo, video or voice note',
  info_unavailable: 'Couldn’t look it up',
  reply_check_failed: 'Reply didn’t pass checks',
  limit_reached: 'Bot hit its limit',
  not_connected: 'Instagram not connected',
  send_failed: 'Reply didn’t go out',
  system_error: 'Bot had a problem',
  other: 'Needs a person',
};

export const reasonLabel = (code: string | null) => REASON_LABELS[code ?? 'other'] ?? REASON_LABELS.other;

export const ANSWER_ACTIONS: Array<{ value: AnswerAction; label: string; hint: string }> = [
  { value: 'answer', label: 'Answer', hint: 'The bot replies using what you write below.' },
  { value: 'only_when_asked', label: 'Only if they ask', hint: 'The bot knows this, but won’t bring it up by itself.' },
  { value: 'hand_off', label: 'Always hand off', hint: 'The bot stays quiet and the chat goes to Needs you.' },
];

/** What {these} turn into. The names match PLACEHOLDERS in worker/src/instagram/knowledge.ts. */
export const PLACEHOLDERS: Array<{ token: string; label: string }> = [
  { token: '{whatsapp_group}', label: 'WhatsApp group link' },
  { token: '{contact_whatsapp}', label: 'WhatsApp contact link' },
  { token: '{website}', label: 'Website address' },
  { token: '{game_count}', label: 'Number of games in the library' },
  { token: '{player_count}', label: 'Number of players' },
];

/** "Join here: {whatsapp_group}" → "Join here: [WhatsApp group link]". */
export const readable = (answer: string) =>
  PLACEHOLDERS.reduce((text, p) => text.replaceAll(p.token, `[${p.label}]`), answer);

const TYPED_PRICE = new RegExp(
  `₹|\\b(?:rs\\.?|inr)\\s*\\d|\\d\\s*(?:%|per\\s?cent|rupees|/-)|\\b(?:${GUILD_TIERS.map((t) => TIER_NAMES[t]).join('|')})\\b`, 'i',
);

/** A price, percentage or plan name that won't follow later changes. */
export const hasTypedPrice = (text: string) => TYPED_PRICE.test(text);

/** Instagram sends people back to Settings with one of these in the address. */
export const CONNECT_RESULTS: Record<string, { ok: boolean; text: string }> = {
  connected: { ok: true, text: 'Instagram is connected.' },
  cancelled: { ok: false, text: 'The Instagram sign-in was cancelled, so nothing changed.' },
  expired: { ok: false, text: 'That sign-in took too long. Tap Connect Instagram to try again.' },
  wrong_account: { ok: false, text: 'That was a different Instagram account. Sign in as BGC’s own account and try again.' },
  failed: { ok: false, text: 'Instagram didn’t finish the sign-in. Try again in a minute.' },
};

const MINUTE = 60_000;

/** "just now", "12 min ago", "3 hours ago", "2 days ago". */
export function timeAgo(iso: string | null, now = Date.now()): string {
  if (!iso) return '';
  const minutes = Math.max(0, Math.floor((now - Date.parse(iso)) / MINUTE));
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} hour${hours === 1 ? '' : 's'} ago`;
  const days = Math.floor(hours / 24);
  return `${days} day${days === 1 ? '' : 's'} ago`;
}

/** "Waiting 3 hours", or "Just came in". */
export function waitingFor(iso: string | null, now = Date.now()): string {
  const ago = timeAgo(iso, now);
  return !ago || ago === 'just now' ? 'Just came in' : `Waiting ${ago.replace(/ ago$/, '')}`;
}

/** "sid" from "sid@example.com". */
export const adminName = (email: string | null) => email?.split('@')[0] ?? '';

export const displayName = (t: Pick<InstagramThread, 'username'>) => (t.username ? `@${t.username}` : 'Instagram user');

/** Opens the chat in the Instagram app, or on the web. */
export const instagramChatUrl = (t: Pick<InstagramThread, 'username'>) =>
  (t.username ? `https://ig.me/m/${encodeURIComponent(t.username)}` : 'https://www.instagram.com/direct/inbox/');

const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 2 });
/** Claude bills in dollars. A cent or less still counts as something. */
export const formatUsd = (n: number) => (n > 0 && n < 0.01 ? 'under $0.01' : usd.format(n));
