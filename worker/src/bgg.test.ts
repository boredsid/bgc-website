import { describe, it, expect, vi } from 'vitest';
import {
  bggBoardGameUrl,
  complexityFromWeight,
  decodeXmlEntities,
  fetchBggDetail,
  formatRange,
  lengthFromMinutes,
  parseBggRef,
  parseBggSearchXml,
  parseBggThingThumbnailsXml,
  searchBggByName,
  toBggGameDetail,
} from './bgg';

describe('parseBggRef', () => {
  it('accepts bare positive integer IDs', () => {
    expect(parseBggRef('295947')).toBe(295947);
    expect(parseBggRef('  13  ')).toBe(13);
  });

  it('extracts IDs from boardgame, expansion, and RPG URLs', () => {
    expect(parseBggRef('https://boardgamegeek.com/boardgame/295947/cascadia')).toBe(295947);
    expect(parseBggRef('https://www.boardgamegeek.com/boardgameexpansion/240909/kingdomino-age-of-giants')).toBe(240909);
    expect(parseBggRef('https://boardgamegeek.com/rpgitem/311654/alice-is-missing')).toBe(311654);
    expect(parseBggRef('https://api.geekdo.com/api/geekitems?objectid=194655&objecttype=thing')).toBe(194655);
  });

  it('rejects non-BGG URLs, zero, and plain titles', () => {
    expect(parseBggRef('')).toBeNull();
    expect(parseBggRef('0')).toBeNull();
    expect(parseBggRef('-5')).toBeNull();
    expect(parseBggRef('Cascadia')).toBeNull();
    expect(parseBggRef('https://example.com/boardgame/295947/cascadia')).toBeNull();
  });
});

describe('range and band helpers', () => {
  it('formats player and time ranges cleanly', () => {
    expect(formatRange(2, 4)).toBe('2-4');
    expect(formatRange(2, 2)).toBe('2');
    expect(formatRange(null, 5)).toBe('5');
    expect(formatRange(null, null)).toBeNull();
  });

  it('maps weight and play time to BGC filter bands', () => {
    expect(complexityFromWeight(1.84)).toBe('Light');
    expect(complexityFromWeight(2.5)).toBe('Medium');
    expect(complexityFromWeight(3.0)).toBe('Heavy');
    expect(complexityFromWeight(null)).toBeNull();

    expect(lengthFromMinutes(30)).toBe('Quick');
    expect(lengthFromMinutes(45)).toBe('Mid-Length');
    expect(lengthFromMinutes(120)).toBe('Long');
    expect(lengthFromMinutes(150)).toBe('Very Long');
    expect(lengthFromMinutes(null)).toBeNull();
  });
});

describe('toBggGameDetail', () => {
  it('shapes geekitems + dynamicinfo payloads into BGC game fields', () => {
    const detail = toBggGameDetail(
      295947,
      {
        item: {
          name: 'Cascadia',
          yearpublished: '2021',
          images: { thumb: 'https://cf.geekdo-images.com/cascadia__small.jpg' },
          minplayers: '1',
          maxplayers: '4',
          minplaytime: '30',
          maxplaytime: '45',
        },
      },
      {
        item: {
          stats: { average: '7.9432', avgweight: '1.8449' },
        },
      },
    );

    expect(detail).toEqual({
      bgg_id: 295947,
      bgg_url: bggBoardGameUrl(295947),
      title: 'Cascadia',
      year_published: 2021,
      image_url: 'https://cf.geekdo-images.com/cascadia__small.jpg',
      min_players: 1,
      max_players: 4,
      player_count: '1-4',
      min_play_time: 30,
      max_play_time: 45,
      play_time: '30-45',
      avg_rating: 7.9,
      weight: 1.84,
      complexity: 'Light',
      length: 'Mid-Length',
    });
  });

  it('drops non-HTTPS image URLs and out-of-range years', () => {
    const detail = toBggGameDetail(
      42,
      { item: { name: 'Old Game', yearpublished: '0', images: { thumb: 'http://insecure.example/x.jpg' } } },
      {},
    );
    expect(detail.year_published).toBeNull();
    expect(detail.image_url).toBeNull();
  });
});

describe('fetchBggDetail', () => {
  it('fetches both endpoints and throws bgg_not_found on empty item', async () => {
    const mockFetch = vi.fn(async () => new Response(JSON.stringify({ item: {} }), { status: 200 }));
    await expect(fetchBggDetail(999999999, mockFetch as unknown as typeof fetch)).rejects.toThrow('bgg_not_found');
  });
});

describe('XML search parsing and searchBggByName', () => {
  it('decodes XML entities including numeric references', () => {
    expect(decodeXmlEntities('Ticket to Ride: Europe &amp; &#039;1912&#039; &#x2013; Deluxe')).toBe(
      "Ticket to Ride: Europe & '1912' – Deluxe",
    );
  });

  it('ranks exact matches and base games above expansions and deduplicates IDs', () => {
    const xml = `<?xml version="1.0" encoding="utf-8"?>
      <items total="4">
        <item type="boardgameexpansion" id="200">
          <name type="primary" value="Cascadia: Landmarks"/>
          <yearpublished value="2023"/>
        </item>
        <item type="boardgame" id="100">
          <name type="primary" value="Cascadia"/>
          <yearpublished value="2021"/>
        </item>
        <item type="boardgame" id="100">
          <name type="alternate" value="Cascadia"/>
          <yearpublished value="2021"/>
        </item>
        <item type="boardgame" id="300">
          <name type="primary" value="Rolling Cascadia"/>
          <yearpublished value="2024"/>
        </item>
      </items>`;

    const results = parseBggSearchXml(xml, 'cascadia');
    expect(results.map((r) => r.bgg_id)).toEqual([100, 200, 300]);
    expect(results[0]).toMatchObject({ title: 'Cascadia', year_published: 2021, type: 'boardgame' });
  });

  it('extracts thumbnails from batched /thing XML', () => {
    const xml = `
      <items>
        <item type="boardgame" id="100"><thumbnail>https://cf.geekdo-images.com/a.jpg</thumbnail></item>
        <item type="boardgame" id="200"><thumbnail>http://bad.example/b.jpg</thumbnail></item>
      </items>`;
    const thumbs = parseBggThingThumbnailsXml(xml);
    expect(thumbs.get(100)).toBe('https://cf.geekdo-images.com/a.jpg');
    expect(thumbs.has(200)).toBe(false);
  });

  it('returns configured=false when no BGG_API_TOKEN is present', async () => {
    const mockFetch = vi.fn();
    const res = await searchBggByName('Cascadia', undefined, mockFetch as unknown as typeof fetch);
    expect(res).toEqual({ configured: false, results: [] });
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('calls XML API2 with Bearer token and enriches thumbnails', async () => {
    const mockFetch = vi.fn(async (url: string, init?: RequestInit) => {
      expect((init?.headers as Record<string, string>)?.Authorization).toBe('Bearer test-tok');
      if (url.includes('/xmlapi2/search')) {
        return new Response(
          `<items><item type="boardgame" id="295947"><name type="primary" value="Cascadia"/><yearpublished value="2021"/></item></items>`,
          { status: 200 },
        );
      }
      return new Response(
        `<items><item type="boardgame" id="295947"><thumbnail>https://cf.geekdo-images.com/c.jpg</thumbnail></item></items>`,
        { status: 200 },
      );
    });

    const res = await searchBggByName('Cascadia', 'test-tok', mockFetch as unknown as typeof fetch);
    expect(res.configured).toBe(true);
    expect(res.results).toEqual([
      {
        bgg_id: 295947,
        title: 'Cascadia',
        year_published: 2021,
        type: 'boardgame',
        image_url: 'https://cf.geekdo-images.com/c.jpg',
      },
    ]);
  });
});
