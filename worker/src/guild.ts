import type { SupabaseClient } from '@supabase/supabase-js';
import { compareMemberships, planOfMembership, PLAN_COLUMNS, type GuildPlan } from './guild-plans';
import { currentBangaloreDate } from './finance-date';

/**
 * Far-future expiry stamped on memberships that never lapse (community hosts).
 *
 * Every "is this membership active?" query in the codebase filters on
 * `expires_at >= today`. Rather than teach all of them about a NULL expiry, a
 * never-expiring membership carries this sentinel and sets `never_expires`,
 * which is the column the UI and exports read for display.
 */
export const NEVER_EXPIRES_DATE = '2999-12-31';

/** `guild_path_members.source` for the free membership that comes with hosting. */
export const COMMUNITY_HOST_SOURCE = 'community_host';

/** Free Initiate is the floor a community host always sits on. */
export const COMMUNITY_HOST_TIER = 'initiate';

export interface MembershipRow {
  id: string;
  tier: string;
  expires_at: string;
  plus_ones_used: number;
  never_expires?: boolean | null;
  source?: string | null;
  plan_id?: string | null;
  /** The plan version this membership was sold under (embedded by readers). */
  plan?: GuildPlan | null;
}

/** A membership whose plan is guaranteed present. */
export type MembershipWithPlan<T extends MembershipRow = MembershipRow> = T & { plan: GuildPlan };

/**
 * Pick the membership that should apply, out of everything currently active.
 *
 * Community hosts made multiple concurrent memberships a real case: the free
 * never-expiring host perk sits underneath any plan they buy, and since Guild
 * Path v2 someone can also hold an original and a new version of the same
 * family. Sorting by expiry alone would hand a host the perk forever, because
 * its sentinel expiry outranks every real one — so the plan decides first (see
 * `compareMemberships`), and expiry only breaks ties.
 *
 * The result always carries its plan: the embedded one, or the original terms
 * for its tier when a row arrives without one.
 */
export function pickBestMembership<T extends MembershipRow>(rows: T[] | null | undefined): MembershipWithPlan<T> | null {
  const candidates = (rows || []).map((row) => {
    // A row with a plan_id but no plan means the embed failed — never expected
    // (plan_id is not null and every reader embeds it), so make it visible
    // rather than quietly pricing on the original terms.
    if (!row.plan && row.plan_id) {
      console.warn('[guild] membership arrived without its plan', row.id);
    }
    return { ...row, plan: planOfMembership(row) } as MembershipWithPlan<T>;
  });
  if (candidates.length === 0) return null;
  return candidates.reduce((best, row) => (compareMemberships(row, best) > 0 ? row : best));
}

/** Current Bangalore calendar date (`YYYY-MM-DD`). */
export function today(): string {
  return currentBangaloreDate();
}

/** Bangalore calendar date (`YYYY-MM-DD`) of an event timestamp, falling back to today IST. */
export function eventDateIst(dateIso: string | null | undefined): string {
  if (!dateIso) return today();
  const d = new Date(dateIso);
  if (Number.isNaN(d.getTime())) return today();
  return currentBangaloreDate(d);
}

const DEFAULT_MEMBERSHIP_COLUMNS =
  `id, tier, expires_at, plus_ones_used, never_expires, source, plan_id, plan:guild_plans(${PLAN_COLUMNS})`;

/**
 * The Guild Path membership currently in force for a user, or null.
 *
 * Single source of truth for the paid + unexpired + best-tier rule.
 * For event bookings and event-scoped lookups, pass `{ onDate: eventDateIst(event.date) }`
 * so a membership applies whenever `expires_at >= eventDate` (allowing early
 * bookings for future events while blocking memberships that expire before the
 * event date).
 */
export async function getActiveMembership(
  supabase: SupabaseClient,
  userId: string,
  options?: string | { columns?: string; onDate?: string },
): Promise<MembershipWithPlan | null> {
  const columns = typeof options === 'string'
    ? options
    : (options?.columns ?? DEFAULT_MEMBERSHIP_COLUMNS);
  const onDate = typeof options === 'object' && options?.onDate ? options.onDate : today();

  const { data } = await supabase
    .from('guild_path_members')
    .select(columns)
    .eq('user_id', userId)
    .eq('status', 'paid')
    .gte('expires_at', onDate)
    .order('expires_at', { ascending: false });

  return pickBestMembership(data as unknown as MembershipRow[] | null);
}

/**
 * Give a user the free, never-expiring Initiate membership that comes with
 * being a community host.
 *
 * Idempotent, and deliberately additive: an existing paid membership (including
 * an Adventurer or Guildmaster upgrade) is left completely alone. The host row
 * is the floor they fall back to when a paid upgrade lapses.
 */
export async function grantCommunityHostMembership(
  supabase: SupabaseClient,
  userId: string,
): Promise<{ membership_id: string; created: boolean }> {
  const { data: existing } = await supabase
    .from('guild_path_members')
    .select('id, status')
    .eq('user_id', userId)
    .eq('source', COMMUNITY_HOST_SOURCE)
    .order('starts_at', { ascending: false })
    .limit(1)
    .maybeSingle();

  if (existing) {
    // Re-flagging someone who was a host before revives their old row rather
    // than stacking a second one.
    if (existing.status !== 'paid') {
      await supabase
        .from('guild_path_members')
        .update({
          status: 'paid',
          tier: COMMUNITY_HOST_TIER,
          amount: 0,
          starts_at: today(),
          expires_at: NEVER_EXPIRES_DATE,
          never_expires: true,
        })
        .eq('id', existing.id);
    }
    return { membership_id: existing.id, created: false };
  }

  // amount 0 keeps the finance trigger out of this entirely: it only posts
  // income for paid memberships with amount > 0, so no payment details are
  // required and no cash transaction is created. plan_id is left to the
  // database: its insert trigger points a community_host row at the host perk
  // plan (migration 030), whose benefits stay the original Initiate ones.
  const { data: created, error } = await supabase
    .from('guild_path_members')
    .insert({
      user_id: userId,
      tier: COMMUNITY_HOST_TIER,
      amount: 0,
      status: 'paid',
      starts_at: today(),
      expires_at: NEVER_EXPIRES_DATE,
      never_expires: true,
      source: COMMUNITY_HOST_SOURCE,
    })
    .select('id')
    .single();

  if (error || !created) throw new Error('Could not create the free host membership');
  return { membership_id: created.id, created: true };
}

/**
 * Withdraw the free host membership when someone stops being a community host.
 *
 * Cancels rather than deletes, so the history stays readable, and only ever
 * touches rows sourced from hosting — anything they actually paid for survives.
 */
export async function revokeCommunityHostMembership(
  supabase: SupabaseClient,
  userId: string,
): Promise<number> {
  const { data } = await supabase
    .from('guild_path_members')
    .update({ status: 'cancelled' })
    .eq('user_id', userId)
    .eq('source', COMMUNITY_HOST_SOURCE)
    .neq('status', 'cancelled')
    .select('id');

  return (data || []).length;
}
