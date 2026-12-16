import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { MessageCircle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { PageHeader, StatusChip } from '@/components/fr';
import OwnersSummary from './OwnersSummary';
import { daysOut } from './GamesList';
import { fetchAdmin, showApiError } from '@/lib/api';
import { useRevalidate } from '@/lib/revalidate';
import { toast } from 'sonner';
import type { Game } from '@/lib/types';

const OVERDUE_DAYS = 14;

export default function WhoHasWhatPage() {
  const [mode, setMode] = useState<'has_now' | 'owns_it'>('has_now');
  const [games, setGames] = useState<Game[]>([]);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(() => {
    setLoading(true);
    fetchAdmin<{ games: Game[] }>('/api/admin/games')
      .then((r) => setGames(r.games ?? []))
      .catch(showApiError)
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => { refresh(); }, [refresh]);
  useRevalidate(refresh);

  const { holderGroups, outCount, shelfCount } = useMemo(() => {
    const map = new Map<string, Game[]>();
    let out = 0;
    for (const g of games) {
      const holder = g.currently_with?.trim();
      if (!holder || holder.toLowerCase() === 'bgc' || holder.toLowerCase() === 'shelf') continue;
      out += 1;
      const list = map.get(holder) ?? [];
      list.push(g);
      map.set(holder, list);
    }
    const groups = [...map.entries()]
      .map(([holder, items]) => {
        const maxDays = items.reduce((m, g) => Math.max(m, daysOut(g.held_since) ?? -1), -1);
        return {
          holder,
          items: items.sort((a, b) => (daysOut(b.held_since) ?? -1) - (daysOut(a.held_since) ?? -1)),
          maxDays,
        };
      })
      .sort((a, b) => {
        if (b.maxDays !== a.maxDays) return b.maxDays - a.maxDays;
        return b.items.length - a.items.length;
      });
    return { holderGroups: groups, outCount: out, shelfCount: games.length - out };
  }, [games]);

  async function copyBringBackMessage(holder: string, items: Game[]) {
    const first = holder.split(' ')[0];
    const titles = items.map((g) => g.title).join(', ');
    const msg = `Hi ${first}! Quick check-in from BGC — could you bring ${titles} back to the next session when you can? Thanks!`;
    try {
      await navigator.clipboard.writeText(msg);
      toast.success(`Copied reminder for ${first} to clipboard`);
    } catch {
      toast.error('Could not copy to clipboard');
    }
  }

  return (
    <div className="space-y-5 max-w-4xl pb-6">
      <PageHeader
        section="Library"
        backTo="/library"
        backLabel="Library"
        title="Who has what"
      />

      {/* Segmented toggle */}
      <div
        role="tablist"
        aria-label="Who has what view"
        className="grid grid-cols-2 rounded-xl bg-[#EDE3D3] p-1 gap-1 max-w-sm"
      >
        <button
          type="button"
          role="tab"
          aria-selected={mode === 'has_now'}
          onClick={() => setMode('has_now')}
          className={`py-2 rounded-lg text-sm transition-colors ${
            mode === 'has_now' ? 'bg-white text-[#1A1A1A] font-bold shadow-xs' : 'text-[#5E574C] font-medium'
          }`}
        >
          Has it now
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={mode === 'owns_it'}
          onClick={() => setMode('owns_it')}
          className={`py-2 rounded-lg text-sm transition-colors ${
            mode === 'owns_it' ? 'bg-white text-[#1A1A1A] font-bold shadow-xs' : 'text-[#5E574C] font-medium'
          }`}
        >
          Owns it
        </button>
      </div>

      {mode === 'owns_it' ? (
        <OwnersSummary linkBase="/library" />
      ) : loading ? (
        <div className="fr-card p-6 text-sm text-[#5E574C]">Loading library…</div>
      ) : (
        <div className="space-y-6">
          <p className="text-[16px] text-[#3B362F]">
            <strong className="text-[#1A1A1A]">{outCount} game{outCount === 1 ? '' : 's'}</strong>{' '}
            {outCount === 1 ? 'is' : 'are'} out with{' '}
            <strong className="text-[#1A1A1A]">{holderGroups.length} {holderGroups.length === 1 ? 'person' : 'people'}</strong>.{' '}
            {shelfCount} {shelfCount === 1 ? 'is' : 'are'} on the BGC shelf.
          </p>

          {holderGroups.length === 0 ? (
            <div className="fr-card p-8 text-center space-y-1">
              <div className="font-semibold text-[#1A1A1A]">Everything is on the shelf</div>
              <p className="text-sm text-[#5E574C]">No games are currently signed out.</p>
            </div>
          ) : (
            <div className="space-y-5">
              {holderGroups.map(({ holder, items, maxDays }) => {
                const first = holder.split(' ')[0];
                const hasOverdue = maxDays >= OVERDUE_DAYS;
                return (
                  <section key={holder} className="space-y-2">
                    <div className="flex items-baseline justify-between gap-2">
                      <h2 className="sg text-[20px] font-bold text-[#1A1A1A]">{holder}</h2>
                      <span className="text-sm text-[#5E574C]">
                        {items.length} game{items.length === 1 ? '' : 's'}
                      </span>
                    </div>
                    <div className="fr-card overflow-hidden">
                      {items.map((g) => {
                        const dOut = daysOut(g.held_since);
                        return (
                          <Link
                            key={g.id}
                            to={`/library/${g.id}`}
                            className="fr-row justify-between hover:bg-[#FBF7F1]"
                          >
                            <span className="font-semibold text-[16px] text-[#1A1A1A]">{g.title}</span>
                            {dOut !== null ? (
                              dOut >= OVERDUE_DAYS ? (
                                <StatusChip tone="pending">Out {dOut} days</StatusChip>
                              ) : (
                                <span className="text-sm text-[#5E574C]">{dOut === 0 ? 'Today' : `${dOut} days`}</span>
                              )
                            ) : (
                              <span className="text-sm text-[#5E574C]">Out</span>
                            )}
                          </Link>
                        );
                      })}
                      {hasOverdue && (
                        <div className="p-3.5 bg-[#FBF7F1] border-t border-[#EDE4D8]">
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => copyBringBackMessage(holder, items)}
                          >
                            <MessageCircle className="w-4 h-4 mr-1.5" />
                            Ask {first} to bring {items.length === 1 ? 'it' : 'them'} back
                          </Button>
                        </div>
                      )}
                    </div>
                  </section>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
