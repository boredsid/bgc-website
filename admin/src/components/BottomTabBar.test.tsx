import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import BottomTabBar from './BottomTabBar';

function renderAt(path: string, dots?: { events?: boolean; people?: boolean; money?: boolean }) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <BottomTabBar dots={dots} />
    </MemoryRouter>,
  );
}

describe('BottomTabBar', () => {
  it('renders five room tabs with no More menu', () => {
    renderAt('/');
    expect(screen.getByRole('link', { name: /home/i })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /events/i })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /people/i })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /money/i })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /library/i })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /more/i })).toBeNull();
  });

  it('marks the active room tab with aria-current', () => {
    renderAt('/bookings');
    const link = screen.getByRole('link', { name: /events/i });
    expect(link.getAttribute('aria-current')).toBe('page');
  });

  it('shows orange attention dots on rooms that need attention', () => {
    renderAt('/', { people: true, money: true });
    expect(screen.getAllByLabelText('Needs attention')).toHaveLength(2);
  });
});
