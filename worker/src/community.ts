import type { SupabaseClient } from '@supabase/supabase-js';

// BGC's links and contact details, edited in Admin (`community_details`,
// migration 045) and shared by the Instagram bot and the MCP server, so one
// change reaches both.

const SITE_URL = 'https://boardgamecompany.in';
const CACHE_MS = 60_000;

/** Key names are what MCP's get_community_links returns; keep them stable. */
export interface CommunityDetails {
  website: string;
  whatsapp_group: string;
  instagram: string;
  discord: string | null;
  admin_contact_whatsapp: string;
  admin_contact_phone: string;
}

export interface CommunityProfile extends CommunityDetails {
  player_count: string;
  about: string;
}

interface CommunityRow {
  whatsapp_group_url: string;
  contact_whatsapp: string;
  instagram_url: string;
  discord_url: string | null;
  player_count_label: string;
  about: string;
}

/** Used only if the row can't be read. Same values migration 045 seeds. */
const FALLBACK: CommunityRow = {
  whatsapp_group_url: 'https://chat.whatsapp.com/GL1h4jipksfCW4vm7OtZjp',
  contact_whatsapp: '919606598024',
  instagram_url: 'https://instagram.com/boardgamecompany',
  discord_url: 'https://discord.gg/7ck6U59UuJ',
  player_count_label: '4k+',
  about:
    "Board Game Company (BGC) is Bangalore's tabletop gaming community, with weekly sessions across the city.",
};

/** 919606598024 → "+91 96065 98024"; other countries just get a plus. */
export function formatContactPhone(digits: string): string {
  const m = /^91(\d{5})(\d{5})$/.exec(digits);
  return m ? `+91 ${m[1]} ${m[2]}` : `+${digits}`;
}

/** The site's own address comes from the Worker's config, not from Admin. */
export function siteUrl(env: { BGC_SITE_URL?: string }): string {
  return (env.BGC_SITE_URL || SITE_URL).replace(/\/+$/, '');
}

function toProfile(row: CommunityRow, website: string): CommunityProfile {
  return {
    website,
    whatsapp_group: row.whatsapp_group_url,
    instagram: row.instagram_url,
    discord: row.discord_url,
    admin_contact_whatsapp: `https://wa.me/${row.contact_whatsapp}`,
    admin_contact_phone: formatContactPhone(row.contact_whatsapp),
    player_count: row.player_count_label,
    about: row.about,
  };
}

let cached: { row: CommunityRow; at: number } | null = null;

export function clearCommunityCache(): void {
  cached = null;
}

/**
 * Never throws: links are too useful to lose to a failed read, so it falls
 * back to the last good copy, then to the built-in one.
 */
export async function getCommunityProfile(
  supabase: SupabaseClient,
  env: { BGC_SITE_URL?: string },
): Promise<CommunityProfile> {
  const website = siteUrl(env);
  if (cached && Date.now() - cached.at < CACHE_MS) return toProfile(cached.row, website);
  try {
    const { data, error } = await supabase
      .from('community_details')
      .select('whatsapp_group_url, contact_whatsapp, instagram_url, discord_url, player_count_label, about')
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!data) throw new Error('no community_details row');
    cached = { row: data as CommunityRow, at: Date.now() };
  } catch (err) {
    console.error('[community] load failed, using the last known details', err);
  }
  return toProfile(cached?.row ?? FALLBACK, website);
}

export async function getCommunityDetails(
  supabase: SupabaseClient,
  env: { BGC_SITE_URL?: string },
): Promise<CommunityDetails> {
  const { player_count: _players, about: _about, ...links } = await getCommunityProfile(supabase, env);
  return links;
}

export function cancellationNote(community: Pick<CommunityDetails, 'admin_contact_whatsapp'>): string {
  return `Cancellations cannot be done through this connector. To cancel, contact us on WhatsApp: ${community.admin_contact_whatsapp}`;
}
