import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { GameSearchPicker } from './GameSearchPicker';
import type { Game } from '@/lib/types';

const SAMPLE_GAMES: Game[] = [
  {
    id: 'g1', title: 'Catan', player_count: '3-4', max_players: 4,
    avg_rating: null, weight: null, complexity: 'Medium',
    play_time: null, max_play_time: null, length: null,
    owned_by: 'BGC', currently_with: 'BGC',
  },
  {
    id: 'g2', title: 'Catan', player_count: '3-4', max_players: 4,
    avg_rating: null, weight: null, complexity: 'Medium',
    play_time: null, max_play_time: null, length: null,
    owned_by: 'BGC', currently_with: 'BGC',
  },
  {
    id: 'g3', title: 'Azul', player_count: '2-4', max_players: 4,
    avg_rating: null, weight: null, complexity: 'Light',
    play_time: null, max_play_time: null, length: null,
    owned_by: 'BGC', currently_with: 'BGC',
  },
  {
    id: 'g4', title: 'Wingspan', player_count: '1-5', max_players: 5,
    avg_rating: null, weight: null, complexity: 'Medium',
    play_time: null, max_play_time: null, length: null,
    owned_by: 'BGC', currently_with: 'BGC',
  },
];

describe('GameSearchPicker', () => {
  it('filters games live by title and displays player count and complexity badges', () => {
    const onSelect = vi.fn();
    render(<GameSearchPicker games={SAMPLE_GAMES} onSelect={onSelect} />);

    expect(screen.getByText('Azul')).toBeInTheDocument();
    expect(screen.getByText('Catan')).toBeInTheDocument();
    expect(screen.getByText('×2 in library')).toBeInTheDocument();
    expect(screen.getByText('2-4 players')).toBeInTheDocument();
    expect(screen.getByText('Light')).toBeInTheDocument();

    const searchInput = screen.getByLabelText('Search games');
    fireEvent.change(searchInput, { target: { value: 'wing' } });

    expect(screen.getByText('Wingspan')).toBeInTheDocument();
    expect(screen.queryByText('Azul')).toBeNull();
    expect(screen.queryByText('Catan')).toBeNull();
  });

  it('marks already-selected games as Added and prevents re-selecting them', () => {
    const onSelect = vi.fn();
    render(
      <GameSearchPicker
        games={SAMPLE_GAMES}
        selectedGameIds={['g3']}
        onSelect={onSelect}
      />,
    );

    const azulOption = screen.getByRole('option', { name: /azul/i });
    expect(azulOption).toBeDisabled();
    expect(azulOption).toHaveTextContent(/added/i);

    fireEvent.click(azulOption);
    expect(onSelect).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('option', { name: /catan/i }));
    expect(onSelect).toHaveBeenCalledWith(SAMPLE_GAMES[0], 2);
  });

  it('supports keyboard navigation and Enter to select', () => {
    const onSelect = vi.fn();
    render(<GameSearchPicker games={SAMPLE_GAMES} onSelect={onSelect} />);

    const searchInput = screen.getByLabelText('Search games');
    // Sorted alphabetically: Azul (0), Catan (1), Wingspan (2)
    fireEvent.keyDown(searchInput, { key: 'ArrowDown' });
    fireEvent.keyDown(searchInput, { key: 'Enter' });

    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect.mock.calls[0][0].title).toBe('Catan');
    expect(onSelect.mock.calls[0][1]).toBe(2);
  });
});
