// worker/src/admin/corporate-enquiries.ts
// Full-admin list and update for enquiries from the /corporate form.
import type { Env } from '../index';
import { getSupabase } from '../supabase';
import { jsonResponse } from '../validation';
import { ADMIN_NOTES_MAX, ENQUIRY_STATUSES, type EnquiryStatus } from '../corporate-enquiry-options';

const LIST_LIMIT = 500;
const SELECT_COLUMNS =
  'id, name, company, email, phone, team_size, preferred_month, venue, budget_band, message, source, status, admin_notes, created_at, updated_at';

/**
 * GET /api/admin/corporate-enquiries
 * Newest first. Junk is hidden unless `include_junk=1`. Also returns how many
 * are still `new`, for the page badge.
 */
export async function handleListCorporateEnquiries(url: URL, env: Env): Promise<Response> {
  const includeJunk = url.searchParams.get('include_junk') === '1';
  const supabase = getSupabase(env);

  let query = supabase.from('corporate_enquiries').select(SELECT_COLUMNS);
  if (!includeJunk) query = query.neq('status', 'junk');
  const { data, error } = await query.order('created_at', { ascending: false }).limit(LIST_LIMIT);
  if (error) return jsonResponse({ error: 'Failed to load enquiries' }, 500);

  const enquiries = data || [];
  const newCount = enquiries.filter((e: { status: string }) => e.status === 'new').length;
  return jsonResponse({ enquiries, new_count: newCount });
}

/** PATCH /api/admin/corporate-enquiries/:id with `status` and/or `admin_notes`. */
export async function handleUpdateCorporateEnquiry(id: string, request: Request, env: Env): Promise<Response> {
  const body = (await request.json().catch(() => null)) as { status?: unknown; admin_notes?: unknown } | null;
  if (!body || typeof body !== 'object') return jsonResponse({ error: 'Invalid request body' }, 400);

  const update: Record<string, unknown> = {};

  if (body.status !== undefined) {
    if (typeof body.status !== 'string' || !(ENQUIRY_STATUSES as readonly string[]).includes(body.status)) {
      return jsonResponse({ error: 'Pick one of the listed stages.' }, 400);
    }
    update.status = body.status as EnquiryStatus;
  }

  if (body.admin_notes !== undefined) {
    if (body.admin_notes !== null && typeof body.admin_notes !== 'string') {
      return jsonResponse({ error: 'Notes must be text.' }, 400);
    }
    const notes = typeof body.admin_notes === 'string' ? body.admin_notes.trim() : '';
    if (notes.length > ADMIN_NOTES_MAX) {
      return jsonResponse({ error: `Notes are too long: keep them under ${ADMIN_NOTES_MAX.toLocaleString('en-IN')} characters.` }, 400);
    }
    update.admin_notes = notes || null;
  }

  if (Object.keys(update).length === 0) {
    return jsonResponse({ error: 'Nothing to update' }, 400);
  }
  update.updated_at = new Date().toISOString();

  const supabase = getSupabase(env);
  const { data, error } = await supabase
    .from('corporate_enquiries')
    .update(update)
    .eq('id', id)
    .select(SELECT_COLUMNS)
    .maybeSingle();
  if (error) return jsonResponse({ error: 'Failed to update enquiry' }, 500);
  if (!data) return jsonResponse({ error: 'That enquiry no longer exists' }, 404);
  return jsonResponse({ enquiry: data });
}
