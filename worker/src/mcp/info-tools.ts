import type { McpTool } from './types';
import { cancellationNote, getCommunityDetails, siteUrl } from '../community';
import { eventPlace } from '../event-place';
import { getSupabase } from '../supabase';
import { sanitizePhone } from '../validation';
import { getUserBalance } from '../credits';
import { getActiveMembership } from '../guild';
import { fetchPlansOnSale, publicPlans, tagAlongsRemaining } from '../guild-plans';
import { fetchActiveGuildPromo } from '../guild-promos';
import { ToolError } from './types';

const getCommunityLinks: McpTool = {
  name: 'get_community_links',
  description:
    "BGC's community links: WhatsApp group, Instagram, Discord, website, and the admin contact (also the route for cancellations).",
  inputSchema: { type: 'object', properties: {} },
  handler: async (_args, env) => {
    const community = await getCommunityDetails(getSupabase(env), env);
    return { ...community, cancellations: cancellationNote(community) };
  },
};

// The plans on sale right now, read from the same rows (and the same card
// copy) as the /guild-path page. Prices change from BGC's admin tool, so never
// cache or restate them.
const getGuildInfo: McpTool = {
  name: 'get_guild_info',
  description:
    'Guild Path membership plans on sale now (from Initiate, Adventurer, Pathfinder, Guildmaster) with prices, duration, and benefits. Use join_guild_path to purchase.',
  inputSchema: { type: 'object', properties: {} },
  handler: async (_args, env) => {
    let shown;
    try {
      const supabase = getSupabase(env);
      const [plans, promo] = await Promise.all([
        fetchPlansOnSale(supabase),
        fetchActiveGuildPromo(supabase),
      ]);
      shown = publicPlans(plans, promo);
    } catch {
      throw new ToolError(`Couldn't load the Guild Path plans right now — they're listed at ${siteUrl(env)}/guild-path.`);
    }
    return {
      ...(shown.promo
        ? {
            active_promo: {
              name: shown.promo.name,
              summary: shown.promo.banner_text,
              ends_at: shown.promo.ends_at,
              membership_starts_at: shown.promo.membership_starts_at,
            },
          }
        : {}),
      tiers: shown.plans.map((p) => ({
        key: p.tier,
        name: p.name,
        price_inr: p.price_inr,
        ...(p.original_price_inr !== null ? { original_price_inr: p.original_price_inr } : {}),
        ...(p.discount_label ? { discount_label: p.discount_label } : {}),
        period: p.period_label,
        ...(p.starts_at ? { starts_at: p.starts_at, expires_at_preview: p.expires_at_preview } : {}),
        benefits: p.benefits,
        badge: p.badge,
      })),
      note: shown.footnote,
      replay_note: 'REPLAY convention tickets are bought on replaycon.in; a plan\'s REPLAY discount applies there, to the member\'s first ticket.',
      purchase_url: `${siteUrl(env)}/guild-path`,
    };
  },
};

const myStatus: McpTool = {
  name: 'my_status',
  description:
    "Look up a person's BGC status by phone number: upcoming registrations, waitlist entries, Guild Path membership, and credit balance. Only call this when the user asks about their own status and has given you their phone number.",
  inputSchema: {
    type: 'object',
    properties: { phone: { type: 'string', description: '10-digit Indian mobile number' } },
    required: ['phone'],
  },
  handler: async (args, env) => {
    const phone = sanitizePhone(String(args.phone ?? ''));
    if (!phone) throw new ToolError("That doesn't look like a valid Indian phone number (10 digits, optionally with +91).");

    const supabase = getSupabase(env);
    const { data: user } = await supabase
      .from('users')
      .select('id, name, email')
      .eq('phone', phone)
      .maybeSingle();

    if (!user) {
      return { found: false, message: 'No BGC records for this phone number yet — registering for an event will create one.' };
    }

    const nowMs = Date.now();

    const { data: regs } = await supabase
      .from('registrations')
      .select('seats, total_amount, payment_status, events(name, date, end_date, is_all_day, ends_at, is_online, venue_name)')
      .eq('user_id', user.id)
      .neq('payment_status', 'cancelled');

    const upcoming = (regs || [])
      .filter((r: any) => Boolean(r.events?.ends_at) && Date.parse(r.events.ends_at) >= nowMs)
      .map((r: any) => ({
        event: r.events.name,
        date: r.events.date,
        end_date: r.events.end_date,
        all_day: r.events.is_all_day,
        is_online: !!r.events.is_online,
        venue: r.events.is_online ? eventPlace(r.events) : r.events.venue_name,
        seats: r.seats,
        amount_inr: r.total_amount,
        payment_status: r.payment_status,
      }));

    const member = await getActiveMembership(supabase, user.id);

    const { data: waitlistRows } = await supabase
      .from('leads')
      .select('seats, waitlist_at, events(name, date, end_date, is_all_day, ends_at)')
      .eq('phone', phone)
      .not('waitlist_at', 'is', null)
      .is('converted_at', null);

    const waitlist = (waitlistRows || [])
      .filter((w: any) => Boolean(w.events?.ends_at) && Date.parse(w.events.ends_at) >= nowMs)
      .map((w: any) => ({
        event: w.events.name,
        date: w.events.date,
        end_date: w.events.end_date,
        all_day: w.events.is_all_day,
        seats: w.seats,
      }));

    const creditBalance = await getUserBalance(supabase, user.id);

    return {
      found: true,
      name: user.name,
      upcoming_registrations: upcoming,
      guild_membership: member
        ? {
            tier: member.tier,
            plan: member.plan.name,
            tag_alongs_remaining: tagAlongsRemaining(member.plan, member.plus_ones_used),
            // A community host's membership carries a sentinel expiry; report
            // it as open-ended rather than quoting a date in the year 2999.
            expires_at: member.never_expires ? null : member.expires_at,
            never_expires: !!member.never_expires,
          }
        : null,
      waitlist,
      credit_balance_inr: creditBalance,
    };
  },
};

export const infoTools: McpTool[] = [getCommunityLinks, getGuildInfo, myStatus];
