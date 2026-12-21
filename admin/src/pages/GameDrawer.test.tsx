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

describe('GameDrawer BGG link autofill', () => {
  beforeEach(() => {
    fetchAdminMock.mockReset();
  });

  it('fetches from BGG by pasted link, autofills all fields, and saves BGG columns', async () => {
    fetchAdminMock.mockImplementation(async (path: string, init?: RequestInit) => {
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

    const input = screen.getByLabelText(/boardgamegeek link \(optional\)/i);
    fireEvent.change(input, { target: { value: 'https://boardgamegeek.com/boardgame/295947/cascadia' } });
    fireEvent.click(screen.getByRole('button', { name: /fetch details/i }));

    await waitFor(() => {
      expect((screen.getByPlaceholderText('e.g. Cascadia') as HTMLInputElement).value).toBe('Cascadia');
    });
    expect((screen.getByPlaceholderText('e.g. 2-6') as HTMLInputElement).value).toBe('1-4');
    expect((screen.getByPlaceholderText('e.g. 30-60') as HTMLInputElement).value).toBe('30-45');
    expect((screen.getByLabelText(/year published/i) as HTMLInputElement).value).toBe('2021');
    expect((screen.getByLabelText(/bgg id/i) as HTMLInputElement).value).toBe('295947');
    expect((screen.getByLabelText(/image url/i) as HTMLInputElement).value).toBe(
      'https://cf.geekdo-images.com/cascadia__small.jpg',
    );
    expect(screen.getByText(/Already in BGC library/i)).toBeTruthy();
    expect(screen.getByRole('button', { name: /refresh from bgg/i })).toBeTruthy();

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

  it('lets admins edit image URL, year published, and BGG ID directly', async () => {
    fetchAdminMock.mockResolvedValue({ game: { id: 'g-custom', title: 'Pookalam' } });
    const onSaved = vi.fn();

    render(
      <MemoryRouter initialEntries={['/library/new']}>
        <GameDrawer mode="create" embedded onCloseEmbedded={vi.fn()} onSaved={onSaved} />
      </MemoryRouter>,
    );

    fireEvent.change(screen.getByPlaceholderText('e.g. Cascadia'), { target: { value: 'Pookalam' } });
    fireEvent.change(screen.getByLabelText(/year published/i), { target: { value: '2024' } });
    fireEvent.change(screen.getByLabelText(/bgg id/i), { target: { value: '412345' } });
    fireEvent.change(screen.getByLabelText(/image url/i), {
      target: { value: '  https://cdn.example.com/pookalam.webp  ' },
    });

    expect(screen.getByRole('link', { name: /open on bgg/i })).toBeTruthy();
    expect(screen.getByRole('link', { name: /open image/i })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /^save$/i }));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());

    const postCall = fetchAdminMock.mock.calls.find(
      ([p, init]) => p === '/api/admin/games' && (init as RequestInit | undefined)?.method === 'POST',
    );
    const savedPayload = JSON.parse(String((postCall![1] as RequestInit).body));
    expect(savedPayload).toMatchObject({
      title: 'Pookalam',
      year_published: 2024,
      bgg_id: 412345,
      image_url: 'https://cdn.example.com/pookalam.webp',
    });
  });

  it('validates image URL, year published, and BGG ID before saving', async () => {
    render(
      <MemoryRouter initialEntries={['/library/new']}>
        <GameDrawer mode="create" embedded onCloseEmbedded={vi.fn()} />
      </MemoryRouter>,
    );

    fireEvent.change(screen.getByPlaceholderText('e.g. Cascadia'), { target: { value: 'Bad Fields' } });
    fireEvent.change(screen.getByLabelText(/year published/i), { target: { value: '1700' } });
    fireEvent.change(screen.getByLabelText(/bgg id/i), { target: { value: '-3' } });
    fireEvent.change(screen.getByLabelText(/image url/i), { target: { value: 'http://insecure.example/img.jpg' } });

    fireEvent.click(screen.getByRole('button', { name: /^save$/i }));

    expect(await screen.findByText(/1800 and 2100/i)).toBeTruthy();
    expect(screen.getByText(/positive whole number/i)).toBeTruthy();
    expect(screen.getByText(/must start with https:\/\//i)).toBeTruthy();
    expect(fetchAdminMock).not.toHaveBeenCalled();
  });

  it('shows a plain-English error if the pasted input is not a BGG link or ID', async () => {
    render(
      <MemoryRouter initialEntries={['/library/new']}>
        <GameDrawer mode="create" embedded onCloseEmbedded={vi.fn()} />
      </MemoryRouter>,
    );

    const input = screen.getByLabelText(/boardgamegeek link \(optional\)/i);
    fireEvent.change(input, { target: { value: 'not a link' } });
    fireEvent.click(screen.getByRole('button', { name: /fetch details/i }));

    expect(screen.getByRole('alert').textContent).toMatch(/Paste a BoardGameGeek link/i);
    expect(fetchAdminMock).not.toHaveBeenCalled();
  });

  it('lets admins skip BGG and add a game manually without calling bgg-lookup', async () => {
    fetchAdminMock.mockResolvedValue({ game: { id: 'g-manual', title: 'Local Indie Game' } });
    const onSaved = vi.fn();

    render(
      <MemoryRouter initialEntries={['/library/new']}>
        <GameDrawer mode="create" embedded onCloseEmbedded={vi.fn()} onSaved={onSaved} />
      </MemoryRouter>,
    );

    fireEvent.change(screen.getByPlaceholderText('e.g. Cascadia'), { target: { value: 'Local Indie Game' } });
    expect(screen.getByRole('link', { name: /Find “Local Indie Game” on BGG/i })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /^save$/i }));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(fetchAdminMock).toHaveBeenCalledTimes(1);
    expect(fetchAdminMock.mock.calls[0][0]).toBe('/api/admin/games');
  });
});
