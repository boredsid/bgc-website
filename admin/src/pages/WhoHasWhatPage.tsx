import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { MessageCircle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { PageHeader, StatusChip } from '@/components/fr';
import OwnersSummary from './OwnersSummary';
import { daysOut } from './GamesList';
import { getGameCustody } from '@/lib/gameCustody';
import { fetchAdmin, showApiError } from '@/lib/api';
import { useRevalidate } from '@/lib/revalidate';
import { toast } from 'sonner';
import type { Game } from '@/lib/types';

const OVERDUE_DAYS = 14;

type ViewMode = 'lent_out' | 'has_now' | 'owns_it';

export default function WhoHasWhatPage() {
  const [mode, setMode] = useState<ViewMode>('lent_out');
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

  const stats = useMemo(() => {
    const lentMap = new Map<string, Game[]>();
    const holderMap = new Map<string, Game[]>();
    let lentCount = 0;
    let bgcStoredCount = 0;
    let withOwnerCount = 0;

    for (const g of games) {
      const custody = getGameCustody(g);
      if (custody.kind === 'lent_out') {
        lentCount += 1;
        const holder = custody.holder!;
        const list = lentMap.get(holder) ?? [];
        list.push(g);
        lentMap.set(holder, list);
      } else if (custody.kind === 'bgc_stored') {
        bgcStoredCount += 1;
      } else if (custody.kind === 'with_owner') {
        withOwnerCount += 1;
      }

      const physicalHolder = custody.holder ?? 'BGC shelf';
      const allList = holderMap.get(physicalHolder) ?? [];
      allList.push(g);
      holderMap.set(physicalHolder, allList);
    }

    const lentGroups = [...lentMap.entries()]
      .map(([holder, items]) => {
        const maxDays = items.reduce((m, g) => Math.max(m, daysOut(g.held_since) ?? -1), -1);
        return {
          holder,
          items: items.sort(
            (a, b) =>
              (daysOut(b.held_since) ?? -1) - (daysOut(a.held_since) ?? -1) || a.title.localeCompare(b.title),
          ),
          maxDays,
        };
      })
      .sort((a, b) => {
        if (b.maxDays !== a.maxDays) return b.maxDays - a.maxDays;
        return b.items.length - a.items.length || a.holder.localeCompare(b.holder);
      });

    const allHolderGroups = [...holderMap.entries()]
      .map(([holder, items]) => ({
        holder,
        items: items.sort((a, b) => a.title.localeCompare(b.title)),
      }))
      .sort((a, b) => b.items.length - a.items.length || a.holder.localeCompare(b.holder));

    return { lentGroups, allHolderGroups, lentCount, bgcStoredCount, withOwnerCount };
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
        className="grid grid-cols-3 rounded-xl bg-[#EDE3D3] p-1 gap-1 max-w-md"
      >
        <button
          type="button"
          role="tab"
          aria-selected={mode === 'lent_out'}
          onClick={() => setMode('lent_out')}
          className={`py-2 rounded-lg text-sm transition-colors ${
            mode === 'lent_out' ? 'bg-white text-[#1A1A1A] font-bold shadow-xs' : 'text-[#5E574C] font-medium'
          }`}
        >
          Lent out{stats.lentCount > 0 ? ` (${stats.lentCount})` : ''}
        </button>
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
      ) : mode === 'lent_out' ? (
        <div className="space-y-6">
          <p className="text-[16px] text-[#3B362F]">
            <strong className="text-[#1A1A1A]">{stats.lentCount} game{stats.lentCount === 1 ? '' : 's'}</strong>{' '}
            {stats.lentCount === 1 ? 'is' : 'are'} lent out
            {stats.lentCount > 0 ? (
              <>
                {' '}across{' '}
                <strong className="text-[#1A1A1A]">
                  {stats.lentGroups.length} {stats.lentGroups.length === 1 ? 'person' : 'people'}
                </strong>
              </>
            ) : null}
            . {stats.bgcStoredCount} BGC {stats.bgcStoredCount === 1 ? 'game is' : 'games are'} stored with
            organizers; {stats.withOwnerCount} {stats.withOwnerCount === 1 ? 'is' : 'are'} with their owners.
          </p>

          {stats.lentGroups.length === 0 ? (
            <div className="fr-card p-8 text-center space-y-1">
              <div className="font-semibold text-[#1A1A1A]">No games out on loan</div>
              <p className="text-sm text-[#5E574C]">Every member-owned game is back with its owner.</p>
            </div>
          ) : (
            <div className="space-y-5">
              {stats.lentGroups.map(({ holder, items, maxDays }) => {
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
                        const custody = getGameCustody(g);
                        const dOut = daysOut(g.held_since);
                        return (
                          <Link
                            key={g.id}
                            to={`/library/${g.id}`}
                            className="fr-row justify-between hover:bg-[#FBF7F1]"
                          >
                            <div className="min-w-0">
                              <div className="font-semibold text-[16px] text-[#1A1A1A] truncate">{g.title}</div>
                              {custody.owner && (
                                <div className="text-xs text-[#5E574C]">Owned by {custody.owner}</div>
                              )}
                            </div>
                            {dOut !== null ? (
                              dOut >= OVERDUE_DAYS ? (
                                <StatusChip tone="pending">Out {dOut} days</StatusChip>
                              ) : (
                                <span className="text-sm text-[#5E574C] shrink-0">
                                  {dOut === 0 ? 'Today' : `${dOut} days`}
                                </span>
                              )
                            ) : (
                              <StatusChip tone="pending">Lent</StatusChip>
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
      ) : (
        <div className="space-y-6">
          <p className="text-[16px] text-[#3B362F]">
            <strong className="text-[#1A1A1A]">{games.length} games</strong> stored across{' '}
            <strong className="text-[#1A1A1A]">
              {stats.allHolderGroups.length} {stats.allHolderGroups.length === 1 ? 'place' : 'places'}
            </strong>{' '}
            ({stats.bgcStoredCount} BGC, {stats.withOwnerCount} with owner, {stats.lentCount} lent out).
          </p>

          <div className="space-y-5">
            {stats.allHolderGroups.map(({ holder, items }) => (
              <section key={holder} className="space-y-2">
                <div className="flex items-baseline justify-between gap-2">
                  <h2 className="sg text-[20px] font-bold text-[#1A1A1A]">{holder}</h2>
                  <span className="text-sm text-[#5E574C]">
                    {items.length} game{items.length === 1 ? '' : 's'}
                  </span>
                </div>
                <div className="fr-card overflow-hidden">
                  {items.map((g) => {
                    const custody = getGameCustody(g);
                    return (
                      <Link
                        key={g.id}
                        to={`/library/${g.id}`}
                        className="fr-row justify-between hover:bg-[#FBF7F1]"
                      >
                        <span className="font-semibold text-[16px] text-[#1A1A1A] truncate">{g.title}</span>
                        {custody.kind === 'lent_out' ? (
                          <StatusChip tone="pending">Lent · {custody.owner}&apos;s</StatusChip>
                        ) : custody.kind === 'bgc_stored' ? (
                          <span className="text-xs font-medium text-[#5E574C] shrink-0">BGC · stored</span>
                        ) : custody.kind === 'with_owner' ? (
                          <span className="text-xs text-[#5E574C] shrink-0">Own game</span>
                        ) : (
                          <span className="text-xs text-[#5E574C] shrink-0">BGC shelf</span>
                        )}
                      </Link>
                    );
                  })}
                </div>
              </section>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
