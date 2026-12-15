import type { Env } from './index';
import { getSupabase } from './supabase';
import { fetchPlansOnSale, publicPlans } from './guild-plans';

/**
 * GET /api/guild-plans — the Guild Path plans on sale now, as the /guild-path
 * page, its agent markdown, and agents read them.
 *
 * Card bullets and the footnote are generated here from each plan's numbers,
 * so every reader shows the same copy and it can never disagree with what the
 * plan charges. Cached for a minute: an admin's change on the Plans & prices
 * page shows on the site within that, with no rebuild.
 */
export async function handleGuildPlans(env: Env): Promise<Response> {
  try {
    const plans = await fetchPlansOnSale(getSupabase(env));
    return new Response(JSON.stringify(publicPlans(plans)), {
      status: 200,
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': 'public, max-age=60',
      },
    });
  } catch (err) {
    console.error('[guild-plans] load failed', err);
    return new Response(JSON.stringify({ error: "Couldn't load the Guild Path plans" }), {
      status: 502,
      headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
    });
  }
}
