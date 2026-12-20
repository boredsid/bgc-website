// worker/src/admin/leads.ts
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Env } from '../index';
import { getSupabase } from '../supabase';
import { jsonResponse } from '../validation';
import { releaseExpiredPaymentHolds } from '../payment-holds';

const DEFAULT_WINDOW_DAYS = 30;
const LIST_LIMIT = 500;

async function filterAdminLeads(
  supabase: SupabaseClient,
  rows: Array<any>,
  opts: { includePastWaitlist: boolean },
): Promise<Array<any>> {
  const nowMs = Date.now();
  // 1. Hide waitlisted entries for events that have already ended (unless explicitly requested).
  let out = rows.filter((l) => {
    if (!l.waitlist_at || opts.includePastWaitlist) return true;
    const endIso = l.events?.ends_at || l.events?.date;
    if (!endIso) return true;
    const endMs = Date.parse(endIso);
    return Number.isNaN(endMs) || endMs >= nowMs;
  });

  // 2. Hide open drop-offs while the visitor currently holds an active
  //    pending/confirmed registration for the same (phone, event_id) — e.g.
  //    during their live 15-minute Razorpay checkout window.
  const openDropOffs = out.filter((l) => !l.waitlist_at && !l.converted_at && l.phone && l.event_id);
  if (openDropOffs.length > 0) {
    const phones = Array.from(new Set(openDropOffs.map((l) => l.phone)));
    const eventIds = Array.from(new Set(openDropOffs.map((l) => l.event_id)));
    try {
      const { data: activeRegs } = await supabase
        .from('registrations')
        .select('phone, event_id')
        .in('phone', phones)
        .in('event_id', eventIds)
        .neq('payment_status', 'cancelled');
      if (Array.isArray(activeRegs) && activeRegs.length > 0) {
        const activeKeys = new Set(activeRegs.map((r: any) => `${r.phone}|${r.event_id}`));
        out = out.filter(
          (l) => Boolean(l.waitlist_at) || Boolean(l.converted_at) || !activeKeys.has(`${l.phone}|${l.event_id}`),
        );
      }
    } catch {
      // Fail soft for minimal mocks / transient lookup errors.
    }
  }

  return out;
}

function applyListFilters(query: any, url: URL) {
  const includeConverted = url.searchParams.get('include_converted') === '1';
  const includeJunk = url.searchParams.get('include_junk') === '1';
  const eventId = url.searchParams.get('event_id');
  const hasName = url.searchParams.get('has_name');
  const sinceParam = url.searchParams.get('since');

  if (!includeConverted) query = query.is('converted_at', null);
  if (!includeJunk) query = query.is('junk_at', null);
  if (eventId) query = query.eq('event_id', eventId);
  if (hasName === 'yes') query = query.not('name', 'is', null);
  if (hasName === 'no') query = query.is('name', null);

  const waitlist = url.searchParams.get('waitlist');
  if (waitlist === 'only') query = query.not('waitlist_at', 'is', null);
  else if (waitlist === 'exclude') query = query.is('waitlist_at', null);

  // Waitlist rows for upcoming events stay active until the event ends (even if
  // someone joined >30 days ahead), so only apply the default rolling window to
  // non-waitlist queries unless the caller explicitly passes `since`.
  if (sinceParam) {
    const since = new Date(sinceParam);
    if (!isNaN(since.getTime())) query = query.gte('created_at', since.toISOString());
  } else if (waitlist !== 'only') {
    const since = new Date(Date.now() - DEFAULT_WINDOW_DAYS * 24 * 60 * 60 * 1000);
    query = query.gte('created_at', since.toISOString());
  }

  return query;
}

async function enrichLeadsWithUsers(
  supabase: SupabaseClient,
  rows: Array<any>,
): Promise<Array<any>> {
  const phones = Array.from(new Set(rows.map((l) => l.phone).filter(Boolean)));
  if (phones.length === 0) return rows;
  try {
    const { data: users } = await supabase
      .from('users')
      .select('id, phone, name, email, is_community_host')
      .in('phone', phones);
    if (!Array.isArray(users) || users.length === 0) return rows;
    const byPhone = new Map<string, { id: string; name: string | null; email: string | null; is_community_host: boolean }>();
    for (const u of users as Array<any>) {
      if (u?.phone && u?.id) {
        byPhone.set(u.phone, {
          id: u.id,
          name: u.name ?? null,
          email: u.email ?? null,
          is_community_host: Boolean(u.is_community_host),
        });
      }
    }
    return rows.map((l) => ({ ...l, matched_user: byPhone.get(l.phone) ?? null }));
  } catch {
    // Fail soft for minimal mocks / transient lookup errors.
    return rows;
  }
}

// `eventScope`, when passed, hard-limits the result to those event ids on top
// of any user-supplied filters — used by guest access so a co-organiser only
// ever sees leads for events they're authorised for.
export async function handleListLeads(request: Request, env: Env, eventScope?: string[]): Promise<Response> {
  const supabase = getSupabase(env);
  await releaseExpiredPaymentHolds(supabase);
  const url = new URL(request.url);
  const includePastWaitlist = url.searchParams.get('include_past') === '1';

  let query = supabase
    .from('leads')
    .select('id, phone, name, email, seats, event_id, last_step, checkout_amount_inr, payment_error, source, user_agent, converted_at, registration_id, junk_at, waitlist_at, created_at, updated_at, events(name, date, ends_at)');

  query = applyListFilters(query, url);
  if (eventScope) query = query.in('event_id', eventScope);

  const waitlistParam = url.searchParams.get('waitlist');
  const sorted = waitlistParam === 'only'
    ? query.order('waitlist_at', { ascending: true })
    : query.order('created_at', { ascending: false });
  const { data, error } = await sorted.limit(LIST_LIMIT);
  if (error) return jsonResponse({ error: 'Failed to load leads' }, 500);
  const filtered = await filterAdminLeads(supabase, data || [], { includePastWaitlist });
  // Only full admins see global user-profile links; partner views stay event-scoped.
  const leads = eventScope ? filtered : await enrichLeadsWithUsers(supabase, filtered);
  return jsonResponse({ leads });
}

export async function handleUpdateLead(id: string, request: Request, env: Env): Promise<Response> {
  const body = (await request.json().catch(() => null)) as { junk?: boolean } | null;
  if (!body) return jsonResponse({ error: 'Invalid request body' }, 400);

  const update: Record<string, unknown> = {};
  if (body.junk === true) update.junk_at = new Date().toISOString();

  if (Object.keys(update).length === 0) {
    return jsonResponse({ error: 'No recognised fields to update' }, 400);
  }
  update.updated_at = new Date().toISOString();

  const supabase = getSupabase(env);
  const { error } = await supabase.from('leads').update(update).eq('id', id);
  if (error) return jsonResponse({ error: 'Failed to update lead' }, 500);
  return jsonResponse({ ok: true });
}

function csvEscape(v: unknown): string {
  if (v === null || v === undefined) return '';
  let s = typeof v === 'string' ? v : JSON.stringify(v);
  // Neutralise CSV formula-injection: cells starting with =, +, -, @, tab or CR
  // get a leading apostrophe so Excel/Sheets treats them as text.
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  if (/[",\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

export async function handleExportLeads(request: Request, env: Env): Promise<Response> {
  const supabase = getSupabase(env);
  await releaseExpiredPaymentHolds(supabase);
  const url = new URL(request.url);
  const includePastWaitlist = url.searchParams.get('include_past') === '1';

  let query = supabase
    .from('leads')
    .select('id, phone, name, email, seats, event_id, last_step, checkout_amount_inr, payment_error, source, converted_at, junk_at, waitlist_at, created_at, events(name, date, ends_at)');

  query = applyListFilters(query, url);
  // Match the list view: waitlist-only exports are FIFO by join time so a
  // co-organiser working the CSV honours the same order admins see on screen.
  const waitlistParam = url.searchParams.get('waitlist');
  const sorted = waitlistParam === 'only'
    ? query.order('waitlist_at', { ascending: true })
    : query.order('created_at', { ascending: false });
  const { data, error } = await sorted.limit(LIST_LIMIT);
  if (error) return new Response('Failed', { status: 500 });

  const filtered = await filterAdminLeads(supabase, data || [], { includePastWaitlist });
  const header = ['created_at', 'phone', 'name', 'email', 'seats', 'event', 'last_step', 'checkout_amount_inr', 'payment_error', 'waitlist_at', 'source', 'converted_at', 'junk_at'];
  const rows = filtered.map((r: any) => [
    r.created_at, r.phone, r.name, r.email, r.seats, r.events?.name ?? '',
    r.last_step, r.checkout_amount_inr, r.payment_error, r.waitlist_at, r.source, r.converted_at, r.junk_at,
  ].map(csvEscape).join(','));

  const filename = waitlistParam === 'only'
    ? 'waitlist.csv'
    : waitlistParam === 'exclude'
      ? 'drop-offs.csv'
      : 'leads.csv';
  const csv = [header.join(','), ...rows].join('\n');
  return new Response(csv, {
    status: 200,
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${filename}"`,
      'Cache-Control': 'no-store',
    },
  });
}
