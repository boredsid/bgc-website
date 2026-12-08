import { useMemo, useState } from 'react';
import { Check, Search, X } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';
import type { Game } from '@/lib/types';

export interface GameSearchPickerProps {
  games: Game[];
  selectedGameIds?: readonly string[];
  onSelect: (game: Game, libraryCopies: number) => void;
  loading?: boolean;
  hideSelected?: boolean;
  placeholder?: string;
  autoFocus?: boolean;
  className?: string;
}

interface DeduplicatedGame {
  game: Game;
  copies: number;
  selected: boolean;
}

export function GameSearchPicker({
  games,
  selectedGameIds = [],
  onSelect,
  loading = false,
  hideSelected = false,
  placeholder = 'Search board games by title…',
  autoFocus = false,
  className,
}: GameSearchPickerProps) {
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);

  const selectedSet = useMemo(() => new Set(selectedGameIds), [selectedGameIds]);

  const deduplicated = useMemo<DeduplicatedGame[]>(() => {
    const byKey = new Map<string, DeduplicatedGame>();
    for (const game of games) {
      const key = game.title.trim().toLowerCase();
      const isSelected = selectedSet.has(game.id);
      const existing = byKey.get(key);
      if (!existing) {
        byKey.set(key, { game, copies: 1, selected: isSelected });
      } else {
        existing.copies += 1;
        if (isSelected) {
          existing.selected = true;
          existing.game = game;
        }
      }
    }
    return Array.from(byKey.values()).sort((a, b) =>
      a.game.title.localeCompare(b.game.title, undefined, { sensitivity: 'base' }),
    );
  }, [games, selectedSet]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return deduplicated.filter((item) => {
      if (hideSelected && item.selected) return false;
      if (!q) return true;
      return item.game.title.toLowerCase().includes(q);
    });
  }, [deduplicated, query, hideSelected]);

  const selectableItems = useMemo(
    () => filtered.filter((item) => !item.selected),
    [filtered],
  );

  const boundedActiveIndex =
    selectableItems.length === 0
      ? -1
      : Math.min(Math.max(activeIndex, 0), selectableItems.length - 1);

  const highlightedId =
    boundedActiveIndex >= 0 ? selectableItems[boundedActiveIndex].game.id : null;

  function handleKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (selectableItems.length === 0) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIndex((idx) => (idx + 1) % selectableItems.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIndex((idx) => (idx - 1 + selectableItems.length) % selectableItems.length);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (boundedActiveIndex >= 0) {
        const picked = selectableItems[boundedActiveIndex];
        onSelect(picked.game, picked.copies);
      }
    }
  }

  return (
    <div className={cn('space-y-2', className)}>
      <div className="relative">
        <Search className="h-4 w-4 text-muted-foreground absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
        <Input
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setActiveIndex(0);
          }}
          onKeyDown={handleKeyDown}
          placeholder={placeholder}
          autoFocus={autoFocus}
          aria-label="Search games"
          className="pl-9 pr-8"
        />
        {query && (
          <button
            type="button"
            onClick={() => {
              setQuery('');
              setActiveIndex(0);
            }}
            aria-label="Clear search"
            className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-muted-foreground hover:text-foreground rounded"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        )}
      </div>

      <div
        role="listbox"
        aria-label="Board game library"
        className="max-h-72 overflow-y-auto rounded-md border bg-card divide-y"
      >
        {loading ? (
          <div className="p-4 text-sm text-muted-foreground text-center">
            Loading library…
          </div>
        ) : filtered.length === 0 ? (
          <div className="p-4 text-sm text-muted-foreground text-center">
            {query.trim()
              ? `No games match “${query.trim()}”.`
              : 'No games available in the library.'}
          </div>
        ) : (
          filtered.map((item) => {
            const { game, copies, selected } = item;
            const isHighlighted = !selected && game.id === highlightedId;
            return (
              <button
                key={game.id}
                type="button"
                role="option"
                aria-selected={selected}
                disabled={selected}
                onClick={() => {
                  if (!selected) onSelect(game, copies);
                }}
                className={cn(
                  'w-full text-left px-3 py-2.5 flex items-center justify-between gap-2 min-h-11 transition-colors',
                  selected
                    ? 'opacity-60 cursor-not-allowed bg-muted/40'
                    : isHighlighted
                      ? 'bg-primary/10'
                      : 'hover:bg-muted/60 active:bg-muted',
                )}
              >
                <div className="min-w-0 flex-1">
                  <div className="font-medium text-sm truncate flex items-center gap-1.5">
                    <span className="truncate">{game.title}</span>
                    {copies > 1 && (
                      <span className="text-[11px] font-normal text-muted-foreground shrink-0">
                        ×{copies} in library
                      </span>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 mt-1">
                    {game.player_count && (
                      <Badge variant="outline" className="text-[11px] font-normal">
                        {game.player_count} players
                      </Badge>
                    )}
                    {game.complexity && (
                      <Badge variant="outline" className="text-[11px] font-normal">
                        {game.complexity}
                      </Badge>
                    )}
                  </div>
                </div>
                {selected && (
                  <span className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground shrink-0">
                    <Check className="h-3.5 w-3.5" /> Added
                  </span>
                )}
              </button>
            );
          })
        )}
      </div>
    </div>
  );
}
