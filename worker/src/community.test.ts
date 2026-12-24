import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  cancellationNote, clearCommunityCache, formatContactPhone, getCommunityDetails, getCommunityProfile, siteUrl,
} from './community';

const ROW = {
  whatsapp_group_url: 'https://chat.whatsapp.com/NEW', contact_whatsapp: '919876543210',
  instagram_url: 'https://instagram.com/bgc', discord_url: null, player_count_label: '5k+', about: 'About us',
};

function db(results: Array<{ data: unknown; error: unknown }>) {
  const read = vi.fn(async () => results.length > 1 ? results.shift()! : results[0]);
  return { read, client: { from: () => ({ select: () => ({ maybeSingle: read }) }) } as any };
}

beforeEach(() => {
  clearCommunityCache();
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('community details', () => {
  it('serves what an admin saved, not the built-in links', async () => {
    const { client } = db([{ data: ROW, error: null }]);
    expect(await getCommunityDetails(client, {})).toEqual({
      website: 'https://boardgamecompany.in',
      whatsapp_group: 'https://chat.whatsapp.com/NEW',
      instagram: 'https://instagram.com/bgc',
      discord: null,
      admin_contact_whatsapp: 'https://wa.me/919876543210',
      admin_contact_phone: '+91 98765 43210',
    });
  });

  it('re-reads after a minute, so an edit shows without a deploy', async () => {
    vi.useFakeTimers();
    const { client, read } = db([{ data: ROW, error: null }, { data: { ...ROW, player_count_label: '6k+' }, error: null }]);
    expect((await getCommunityProfile(client, {})).player_count).toBe('5k+');
    vi.advanceTimersByTime(59_000);
    expect((await getCommunityProfile(client, {})).player_count).toBe('5k+');
    expect(read).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(2_000);
    expect((await getCommunityProfile(client, {})).player_count).toBe('6k+');
  });

  it('keeps the last good copy when a later read fails', async () => {
    vi.useFakeTimers();
    const { client } = db([{ data: ROW, error: null }, { data: null, error: { message: 'down' } }]);
    await getCommunityProfile(client, {});
    vi.advanceTimersByTime(61_000);
    expect((await getCommunityProfile(client, {})).whatsapp_group).toBe('https://chat.whatsapp.com/NEW');
  });

  it('falls back to the built-in links if nothing has loaded yet', async () => {
    const { client } = db([{ data: null, error: { message: 'down' } }]);
    expect((await getCommunityDetails(client, {})).whatsapp_group).toContain('https://chat.whatsapp.com/');
  });

  it('formats phones, the site address and the cancellation note', () => {
    expect(formatContactPhone('919606598024')).toBe('+91 96065 98024');
    expect(formatContactPhone('14155550100')).toBe('+14155550100');
    expect(siteUrl({ BGC_SITE_URL: 'https://preview.example/' })).toBe('https://preview.example');
    expect(cancellationNote({ admin_contact_whatsapp: 'https://wa.me/1' })).toContain('https://wa.me/1');
  });
});
