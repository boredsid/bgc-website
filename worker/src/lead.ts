// worker/src/lead.ts
import type { Env } from './index';
import { getSupabase } from './supabase';
import { sanitizePhone, jsonResponse } from './validation';
import { isCheckoutLeadStep, maxLeadStep, PUBLIC_LEAD_STEPS, type LeadStep } from './lead-steps';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Best-effort, per-isolate dedup of debounce-storms. Map(`${phone}|${event_id}` -> last ms).
const RATE_LIMIT_MS = 2000;
const lastSeen = new Map<string, number>();

// Per-isolate cache of known event ids. Stops attackers from flooding the table
// with FK-violating writes by spamming random UUIDs as event_id.
const EVENT_CACHE_TTL_MS = 5 * 60 * 1000;
const knownEvents = new Map<string, number>(); // event_id -> expires at ms
const negativeEvents = new Map<string, number>(); // event_id -> expires at ms (don't exist)
const NEGATIVE_TTL_MS = 60 * 1000;

export function _resetLeadRateLimit(): void {
  lastSeen.clear();
  knownEvents.clear();
  negativeEvents.clear();
}

async function eventExists(supabase: ReturnType<typeof getSupabase>, eventId: string): Promise<boolean> {
  const now = Date.now();
  const cachedPos = knownEvents.get(eventId);
  if (cachedPos && cachedPos > now) return true;
  const cachedNeg = negativeEvents.get(eventId);
  if (cachedNeg && cachedNeg > now) return false;

  const { data } = await supabase.from('events').select('id').eq('id', eventId).maybeSingle();
  if (data) {
    knownEvents.set(eventId, now + EVENT_CACHE_TTL_MS);
    return true;
  }
  negativeEvents.set(eventId, now + NEGATIVE_TTL_MS);
  return false;
}

interface LeadBody {
  phone?: string;
  name?: string | null;
  event_id?: string;
  last_step?: string;
  source?: unknown;
  user_agent?: string | null;
}

export async function handleLead(request: Request, env: Env): Promise<Response> {
  let body: LeadBody;
  try {
    body = (await request.json()) as LeadBody;
  } catch {
    return jsonResponse({ error: 'Invalid JSON' }, 400);
  }

  const phone = sanitizePhone(body.phone || '');
  if (!phone) return jsonResponse({ error: 'Invalid phone number' }, 400);

  const eventId = (body.event_id || '').trim();
  if (!UUID_RE.test(eventId)) return jsonResponse({ error: 'Invalid event id' }, 400);

  const lastStep = body.last_step || '';
  if (!PUBLIC_LEAD_STEPS.has(lastStep)) return jsonResponse({ error: 'Invalid last_step' }, 400);

  // Rate-limit drop
  const key = `${phone}|${eventId}`;
  const now = Date.now();
  const prev = lastSeen.get(key);
  if (prev && now - prev < RATE_LIMIT_MS) {
    return jsonResponse({ ok: true });
  }
  lastSeen.set(key, now);

  const supabase = getSupabase(env);

  // Verify event exists. Stops UUID-spam attacks against the leads table.
  if (!(await eventExists(supabase, eventId))) {
    return jsonResponse({ error: 'Invalid event id' }, 400);
  }

  // Skip if already converted or already past the form into checkout (e.g. a
  // delayed beforeunload beacon from the browser must never downgrade a checkout lead).
  const { data: existing } = await supabase
    .from('leads')
    .select('converted_at, last_step')
    .eq('phone', phone)
    .eq('event_id', eventId)
    .maybeSingle();

  if (existing && (existing.converted_at || isCheckoutLeadStep(existing.last_step))) {
    return jsonResponse({ ok: true });
  }

  const effectiveStep = maxLeadStep(existing?.last_step, lastStep as LeadStep);
  const name = typeof body.name === 'string' ? body.name.trim().slice(0, 200) : null;
  const source = body.source && typeof body.source === 'object' ? body.source : null;
  const userAgent = typeof body.user_agent === 'string' ? body.user_agent.slice(0, 500) : null;

  const row: Record<string, unknown> = {
    phone,
    event_id: eventId,
    last_step: effectiveStep,
    updated_at: new Date().toISOString(),
  };
  if (name) row.name = name;
  if (source) row.source = source;
  if (userAgent) row.user_agent = userAgent;

  const { error } = await supabase
    .from('leads')
    .upsert(row, { onConflict: 'phone,event_id', ignoreDuplicates: false });

  if (error) {
    return jsonResponse({ ok: true });
  }
  return jsonResponse({ ok: true });
}
