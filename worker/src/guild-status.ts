import type { Env } from './index';
import { getSupabase } from './supabase';
import { sanitizePhone, jsonResponse } from './validation';
import { getActiveMembership } from './guild';

export async function handleGuildStatus(request: Request, env: Env): Promise<Response> {
  const expected = env.REPLAY_TO_BGC_SECRET;
  const auth = request.headers.get('Authorization') || '';
  if (!expected || auth !== `Bearer ${expected}`) {
    return jsonResponse({ error: 'Unauthorized' }, 401);
  }

  let phone = '';
  try {
    const body = await request.json<{ phone?: string }>();
    phone = sanitizePhone(body.phone || '') || '';
  } catch {
    return jsonResponse({ tier: null, active: false });
  }

  if (!phone) {
    return jsonResponse({ tier: null, active: false });
  }

  const supabase = getSupabase(env);

  const userResult = await supabase
    .from('users')
    .select('id')
    .eq('phone', phone)
    .maybeSingle();

  const user = userResult.data;
  if (!user) {
    return jsonResponse({ tier: null, active: false });
  }

  const member = await getActiveMembership(supabase, user.id);
  if (!member) {
    return jsonResponse({ tier: null, active: false });
  }

  // `{ tier, active }` is the contract REPLAY has always read. Since Guild Path
  // v2 BGC also says what this exact plan is worth at REPLAY, which REPLAY
  // applies as given (replay-website `worker/src/bgc-client.ts`).
  return jsonResponse({
    tier: member.tier,
    active: true,
    label: member.plan.name,
    replay_discount: {
      percent: member.plan.replay_discount_percent,
      max_inr: member.plan.replay_discount_max_inr,
    },
  });
}
