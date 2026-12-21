import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import GameDrawer, { parseBggRefClient } from './GameDrawer';

const fetchAdminMock = vi.fn();

vi.mock('@/lib/api', () => ({
  fetchAdmin: (...args: unknown[]) => fetchAdminMock(...args),
  showApiError: vi.fn(),
}));
vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

const CASCADIA_DETAIL = {
  bgg_id: 295947,
  bgg_url: 'https://boardgamegeek.com/boardgame/295947',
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
};

describe('parseBggRefClient', () => {
  it('detects bare IDs and BGG URLs', () => {
    expect(parseBggRefClient('295947')).toBe(295947);
    expect(parseBggRefClient('https://boardgamegeek.com/boardgame/295947/cascadia')).toBe(295947);
    expect(parseBggRefClient('https://boardgamegeek.com/boardgameexpansion/240909/kingdomino-age-of-giants')).toBe(240909);
    expect(parseBggRefClient('Cascadia')).toBeNull();
  });
});

describe('GameDrawer BGG autofill', () => {
  beforeEach(() => {
    fetchAdminMock.mockReset();
  });

  it('fetches from BGG by link/ID, autofills all fields, and saves BGG columns', async () => {
    fetchAdminMock.mockImplementation(async (path: string, init?: RequestInit) => {
      if (path === '/api/admin/games' && (!init || !init.method)) return { games: [] };
      if (path === '/api/admin/games/bgg-lookup') {
        return {
          detail: CASCADIA_DETAIL,
          existing_copies: [{ id: 'g0', title: 'Cascadia', owned_by: 'Siddhant', currently_with: 'Siddhant' }],
        };
      }
      if (path === '/api/admin/games' && init?.method === 'POST') {
        return { game: { id: 'g-new', ...JSON.parse(String(init.body)) } };
      }
      return {};
    });

    const onSaved = vi.fn();
    render(
      <MemoryRouter initialEntries={['/library/new']}>
        <GameDrawer mode="create" embedded onCloseEmbedded={vi.fn()} onSaved={onSaved} />
      </MemoryRouter>,
    );

    const input = screen.getByLabelText(/autofill from boardgamegeek/i);
    fireEvent.change(input, { target: { value: 'https://boardgamegeek.com/boardgame/295947/cascadia' } });
    fireEvent.click(screen.getByRole('button', { name: /fetch & fill/i }));

    await waitFor(() => {
      expect((screen.getByPlaceholderText('e.g. Cascadia') as HTMLInputElement).value).toBe('Cascadia');
    });
    expect((screen.getByPlaceholderText('e.g. 2-6') as HTMLInputElement).value).toBe('1-4');
    expect((screen.getByPlaceholderText('e.g. 30-60') as HTMLInputElement).value).toBe('30-45');
    expect(screen.getByText(/Already in BGC library/i)).toBeTruthy();
    expect(screen.getByText(/Linked to BoardGameGeek/i)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /^save$/i }));

    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    const postCall = fetchAdminMock.mock.calls.find(
      ([p, init]) => p === '/api/admin/games' && (init as RequestInit | undefined)?.method === 'POST',
    );
    expect(postCall).toBeTruthy();
    const savedPayload = JSON.parse(String((postCall![1] as RequestInit).body));
    expect(savedPayload).toMatchObject({
      title: 'Cascadia',
      player_count: '1-4',
      max_players: 4,
      play_time: '30-45',
      max_play_time: 45,
      avg_rating: 7.9,
      weight: 1.84,
      complexity: 'Light',
      length: 'Mid-Length',
      bgg_id: 295947,
      image_url: 'https://cf.geekdo-images.com/cascadia__small.jpg',
      year_published: 2021,
    });
  });

  it('supports live BGG name search when BGG_API_TOKEN is configured', async () => {
    fetchAdminMock.mockImplementation(async (path: string) => {
      if (path === '/api/admin/games') return { games: [] };
      if (path.startsWith('/api/admin/games/bgg-search')) {
        return {
          configured: true,
          results: [{ bgg_id: 295947, title: 'Cascadia', year_published: 2021, type: 'boardgame', image_url: null }],
        };
      }
      if (path === '/api/admin/games/bgg-lookup') {
        return { detail: CASCADIA_DETAIL, existing_copies: [] };
      }
      return {};
    });

    render(
      <MemoryRouter initialEntries={['/library/new']}>
        <GameDrawer mode="create" embedded onCloseEmbedded={vi.fn()} />
      </MemoryRouter>,
    );

    const input = screen.getByLabelText(/autofill from boardgamegeek/i);
    fireEvent.change(input, { target: { value: 'Cascadia' } });

    const option = await screen.findByRole('option', { name: /Cascadia/i }, { timeout: 2000 });
    fireEvent.click(option);

    await waitFor(() => {
      expect((screen.getByPlaceholderText('e.g. Cascadia') as HTMLInputElement).value).toBe('Cascadia');
    });
  });

  it('offers BGG browse link + local library copy shortcut when BGG search token is not configured', async () => {
    fetchAdminMock.mockImplementation(async (path: string) => {
      if (path === '/api/admin/games') {
        return {
          games: [
            {
              id: 'g1',
              title: 'Wingspan',
              player_count: '1-5',
              max_players: 5,
              play_time: '40-70',
              max_play_time: 70,
              avg_rating: 8.0,
              weight: 2.48,
              complexity: 'Medium',
              length: 'Long',
              owned_by: 'Siddhant',
              currently_with: 'Siddhant',
              bgg_id: 266192,
              image_url: 'https://cf.geekdo-images.com/wingspan.jpg',
              year_published: 2019,
            },
          ],
        };
      }
      if (path.startsWith('/api/admin/games/bgg-search')) {
        return { configured: false, results: [] };
      }
      return {};
    });

    render(
      <MemoryRouter initialEntries={['/library/new']}>
        <GameDrawer mode="create" embedded onCloseEmbedded={vi.fn()} />
      </MemoryRouter>,
    );

    const input = screen.getByLabelText(/autofill from boardgamegeek/i);
    fireEvent.change(input, { target: { value: 'Wing' } });

    await waitFor(() => {
      expect(screen.getByRole('link', { name: /Search “Wing” on BGG/i })).toBeTruthy();
    });

    // Tap the existing BGC library match to copy details
    fireEvent.click(screen.getByRole('button', { name: /Wingspan/i }));
    expect((screen.getByPlaceholderText('e.g. Cascadia') as HTMLInputElement).value).toBe('Wingspan');
    expect(screen.getByText(/Linked to BoardGameGeek/i)).toBeTruthy();
  });
});
