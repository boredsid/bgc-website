import type { Env } from './index';
import { getSupabase } from './supabase';
import { fetchPlansOnSale, publicPlans } from './guild-plans';
import { fetchActiveGuildPromo } from './guild-promos';

/**
 * GET /api/guild-plans — the Guild Path plans on sale now (with any active
 * site-wide promo overlay), as the /guild-path page, its agent markdown, and
 * agents read them.
 *
 * Card bullets and the footnote are generated here from each plan's numbers,
 * so every reader shows the same copy and it can never disagree with what the
 * plan charges. Cached for up to a minute (clamped near a promo's end time):
 * an admin's change on Plans & prices shows on the site within that, with no
 * rebuild.
 */
export async function handleGuildPlans(env: Env): Promise<Response> {
  try {
    const supabase = getSupabase(env);
    const now = new Date();
    const [plans, promo] = await Promise.all([
      fetchPlansOnSale(supabase),
      fetchActiveGuildPromo(supabase, now),
    ]);

    let maxAge = 60;
    if (promo) {
      const secondsLeft = Math.floor((Date.parse(promo.ends_at) - now.getTime()) / 1000);
      if (Number.isFinite(secondsLeft)) {
        maxAge = Math.max(0, Math.min(60, secondsLeft));
      }
    }

    return new Response(JSON.stringify(publicPlans(plans, promo)), {
      status: 200,
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': `public, max-age=${maxAge}`,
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
