import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { ChevronRight, ExternalLink, Search, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { FilterPills, PageHeader, StatusChip } from '@/components/fr';
import { GameThumb, bggGameUrl, gameMonogram, gameTileStyle } from '@/components/GameThumb';
import { getGameCustody } from '@/lib/gameCustody';
import OwnersSummary from './OwnersSummary';
import { fetchAdmin, showApiError } from '@/lib/api';
import { useRevalidate } from '@/lib/revalidate';
import { toast } from 'sonner';
import type { Game } from '@/lib/types';

export { gameMonogram, gameTileStyle };

const API_BASE = (import.meta.env.VITE_API_BASE as string | undefined) ?? '';
const UNOWNED_SENTINEL = '__unowned__';
const PAGE_SIZE = 30;
const OVERDUE_DAYS = 14;

type GameFilter = 'all' | 'out' | 'two_players' | 'quick' | 'member_owned' | 'unlinked';
type GameSort = 'az' | 'za' | 'weight_asc' | 'rating_desc';

export function daysOut(heldSince?: string | null): number | null {
  if (!heldSince) return null;
  const ms = Date.now() - Date.parse(heldSince);
  if (!Number.isFinite(ms) || ms < 0) return null;
  return Math.floor(ms / 86400_000);
}

function shortDate(iso?: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' });
}

function isLentOut(g: Game): boolean {
  return getGameCustody(g).isLentOut;
}

function isMemberOwned(g: Game): boolean {
  return getGameCustody(g).isMemberOwned;
}

function supportsTwoPlayers(g: Game): boolean {
  if (g.player_count) {
    const nums = g.player_count.match(/\d+/g)?.map(Number) ?? [];
    if (nums.length >= 2) return nums[0] <= 2 && nums[1] >= 2;
    if (nums.length === 1) return nums[0] === 2;
  }
  return g.max_players === 2;
}

export default function GamesList() {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const activeTab = params.get('tab') === 'owners' ? 'owners' : 'games';
  const ownedByFilter = params.get('owned_by') || '';

  const [games, setGames] = useState<Game[]>([]);
  const [loading, setLoading] = useState(true);
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState<GameFilter>('all');
  const [sort, setSort] = useState<GameSort>('az');
  const [page, setPage] = useState(0);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  // Hand to someone modal
  const [handTarget, setHandTarget] = useState<Game | null>(null);
  const [holderInput, setHolderInput] = useState('');
  const [updatingHolder, setUpdatingHolder] = useState(false);

  const refresh = useCallback(() => {
    setLoading(true);
    fetchAdmin<{ games: Game[] }>('/api/admin/games')
      .then((r) => setGames(r.games ?? []))
      .catch(showApiError)
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    if (activeTab === 'games') refresh();
  }, [activeTab, refresh]);
  useRevalidate(() => { if (activeTab === 'games') refresh(); });

  useEffect(() => { setPage(0); }, [q, filter, sort, ownedByFilter]);

  function setTab(next: 'games' | 'owners') {
    const p = new URLSearchParams(params);
    if (next === 'owners') p.set('tab', 'owners');
    else p.delete('tab');
    setParams(p);
  }

  function clearOwnedBy() {
    const p = new URLSearchParams(params);
    p.delete('owned_by');
    setParams(p);
  }

  const lentGames = useMemo(() => games.filter(isLentOut), [games]);
  const holderStats = useMemo(() => {
    const holders = new Set<string>();
    let overdue = 0;
    for (const g of lentGames) {
      const c = getGameCustody(g);
      if (c.holder) holders.add(c.holder);
      const d = daysOut(g.held_since);
      if (d !== null && d >= OVERDUE_DAYS) overdue += 1;
    }
    return { count: lentGames.length, people: holders.size, overdue };
  }, [lentGames]);

  const memberOwnedCount = useMemo(() => games.filter(isMemberOwned).length, [games]);
  const unlinkedCount = useMemo(() => games.filter((g) => !g.bgg_id).length, [games]);

  const filteredGames = useMemo(() => {
    const term = q.trim().toLowerCase();
    let list = games;

    if (ownedByFilter) {
      if (ownedByFilter === UNOWNED_SENTINEL) {
        list = list.filter((g) => !g.owned_by || !g.owned_by.trim());
      } else {
        list = list.filter((g) => (g.owned_by || '').trim() === ownedByFilter);
      }
    }

    if (filter === 'out') list = list.filter(isLentOut);
    else if (filter === 'two_players') list = list.filter(supportsTwoPlayers);
    else if (filter === 'quick') list = list.filter((g) => (g.max_play_time ?? 999) <= 30);
    else if (filter === 'member_owned') list = list.filter(isMemberOwned);
    else if (filter === 'unlinked') list = list.filter((g) => !g.bgg_id);

    if (term) {
      list = list.filter(
        (g) =>
          g.title.toLowerCase().includes(term)
          || (g.owned_by || '').toLowerCase().includes(term)
          || (g.currently_with || '').toLowerCase().includes(term)
          || (g.notes || '').toLowerCase().includes(term),
      );
    }

    return [...list].sort((a, b) => {
      if (sort === 'za') return b.title.localeCompare(a.title);
      if (sort === 'weight_asc') return (a.weight ?? 99) - (b.weight ?? 99);
      if (sort === 'rating_desc') return (b.avg_rating ?? -1) - (a.avg_rating ?? -1);
      return a.title.localeCompare(b.title);
    });
  }, [games, ownedByFilter, filter, q, sort]);

  const totalPages = Math.max(1, Math.ceil(filteredGames.length / PAGE_SIZE));
  const pagedGames = useMemo(
    () => filteredGames.slice(page * PAGE_SIZE, page * PAGE_SIZE + PAGE_SIZE),
    [filteredGames, page],
  );

  useEffect(() => {
    if (pagedGames.length === 0) {
      setSelectedId(null);
      return;
    }
    if (!selectedId || !pagedGames.some((g) => g.id === selectedId)) {
      setSelectedId(pagedGames[0].id);
    }
  }, [pagedGames, selectedId]);

  const selectedGame = useMemo(
    () => pagedGames.find((g) => g.id === selectedId) ?? pagedGames[0] ?? null,
    [pagedGames, selectedId],
  );

  const knownHolders = useMemo(() => {
    const s = new Set<string>(['Siddhant', 'Suranjana', 'Amrit', 'Swapnil']);
    for (const g of games) {
      if (g.currently_with?.trim()) s.add(g.currently_with.trim());
      if (g.owned_by?.trim() && g.owned_by.trim().toLowerCase() !== 'bgc') s.add(g.owned_by.trim());
    }
    return [...s].sort();
  }, [games]);

  async function returnToOwner(game: Game) {
    const custody = getGameCustody(game);
    const nextHolder = custody.owner ?? null;
    setUpdatingHolder(true);
    try {
      await fetchAdmin(`/api/admin/games/${game.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ currently_with: nextHolder }),
      });
      toast.success(nextHolder ? `${game.title} is back with ${nextHolder}` : `${game.title} is back on the shelf`);
      refresh();
    } catch (e) {
      showApiError(e);
    } finally {
      setUpdatingHolder(false);
    }
  }

  async function confirmHandToSomeone() {
    if (!handTarget || !holderInput.trim()) return;
    const nextHolder = holderInput.trim();
    const custody = getGameCustody(handTarget);
    setUpdatingHolder(true);
    try {
      await fetchAdmin(`/api/admin/games/${handTarget.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ currently_with: nextHolder }),
      });
      toast.success(
        custody.isBgcOwned
          ? `${handTarget.title} is now stored with ${nextHolder}`
          : `Handed ${handTarget.title} to ${nextHolder}`,
      );
      setHandTarget(null);
      setHolderInput('');
      refresh();
    } catch (e) {
      showApiError(e);
    } finally {
      setUpdatingHolder(false);
    }
  }

  const filterItems = [
    { value: 'all', label: 'All', count: games.length },
    { value: 'out', label: 'Lent out', count: holderStats.count },
    { value: 'two_players', label: '2 players' },
    { value: 'quick', label: 'Under 30 min' },
    { value: 'member_owned', label: 'Owned by members', count: memberOwnedCount },
    ...(unlinkedCount > 0 || filter === 'unlinked'
      ? [{ value: 'unlinked', label: 'No BGG link', count: unlinkedCount }]
      : []),
  ];

  const startIdx = filteredGames.length === 0 ? 0 : page * PAGE_SIZE + 1;
  const endIdx = Math.min(filteredGames.length, (page + 1) * PAGE_SIZE);

  return (
    <div className="space-y-5">
      <PageHeader
        section="Library"
        title="Games"
        subtitle="Who owns each game and who has it now are for admins only; the website shows the rest."
        actions={
          <>
            <Button
              variant="outline"
              size="sm"
              className="hidden md:inline-flex"
              onClick={() => { window.location.href = `${API_BASE}/api/admin/games/export`; }}
            >
              Export CSV
            </Button>
            <Button size="sm" asChild>
              <Link to="/library/new">Add game</Link>
            </Button>
          </>
        }
      />

      {/* Tabs (keeps Games / Owners switching accessible + test-compatible) */}
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div role="tablist" aria-label="Library view" className="inline-flex rounded-xl bg-[#EDE3D3] p-1 gap-1">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'games'}
            onClick={() => setTab('games')}
            className={`px-3.5 py-1.5 rounded-lg text-sm transition-colors ${
              activeTab === 'games' ? 'bg-white text-[#1A1A1A] font-bold shadow-xs' : 'text-[#5E574C] font-medium'
            }`}
          >
            Games
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'owners'}
            onClick={() => setTab('owners')}
            className={`px-3.5 py-1.5 rounded-lg text-sm transition-colors ${
              activeTab === 'owners' ? 'bg-white text-[#1A1A1A] font-bold shadow-xs' : 'text-[#5E574C] font-medium'
            }`}
          >
            Owners
          </button>
        </div>

        <Link
          to="/library/who-has-what"
          className="text-sm font-semibold text-[#1A1A1A] hover:underline hidden md:inline-flex items-center gap-1"
        >
          Who has what{holderStats.count > 0 ? ` (${holderStats.count} lent out)` : ''}
          <ChevronRight className="w-4 h-4" />
        </Link>
      </div>

      {activeTab === 'owners' ? (
        <OwnersSummary />
      ) : (
        <>
          {/* Mobile "Who has what" banner card */}
          <Link
            to="/library/who-has-what"
            className="md:hidden fr-card fr-row justify-between hover:bg-[#FBF7F1]"
          >
            <div className="min-w-0">
              <div className="font-semibold text-[16px] text-[#1A1A1A]">Who has what</div>
              <div className="text-sm text-[#5E574C]">
                {holderStats.count > 0 ? (
                  <>
                    {holderStats.count} game{holderStats.count === 1 ? '' : 's'} lent out with {holderStats.people}{' '}
                    {holderStats.people === 1 ? 'person' : 'people'}
                    {holderStats.overdue > 0 ? ` · ${holderStats.overdue} overdue` : ''}
                  </>
                ) : (
                  'No games lent out · see who is storing each game'
                )}
              </div>
            </div>
            <ChevronRight className="w-4 h-4 text-[#5E574C] shrink-0" />
          </Link>

          {/* Owned-by filter chip */}
          {ownedByFilter && (
            <div className="flex items-center gap-2">
              <span
                data-testid="owned-by-chip"
                className="inline-flex items-center gap-1.5 rounded-full bg-[#1A1A1A] text-[#FFF8F0] px-3 py-1 text-xs font-semibold"
              >
                Owned by: {ownedByFilter === UNOWNED_SENTINEL ? 'Unowned' : ownedByFilter}
                <button
                  type="button"
                  data-testid="owned-by-chip-clear"
                  aria-label="Clear owner filter"
                  onClick={clearOwnedBy}
                  className="hover:opacity-75"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </span>
            </div>
          )}

          {/* Search + filters + sort */}
          <div className="flex flex-col lg:flex-row lg:items-center gap-3">
            <div className="relative lg:w-[280px] shrink-0">
              <Search className="w-4 h-4 text-[#5E574C] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <Input
                type="search"
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder={`Search ${games.length} games`}
                aria-label={`Search ${games.length} games`}
                className="pl-9 h-10 bg-white border-[#CDBFA9]"
              />
            </div>
            <div className="flex-1 min-w-0">
              <FilterPills
                items={filterItems}
                value={filter}
                onChange={(v) => setFilter(v as GameFilter)}
              />
            </div>
            <Select value={sort} onValueChange={(v) => setSort(v as GameSort)}>
              <SelectTrigger className="w-[155px] h-10 bg-white border-[#CDBFA9] shrink-0">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="az">Sort: A to Z</SelectItem>
                <SelectItem value="za">Sort: Z to A</SelectItem>
                <SelectItem value="weight_asc">Lightest first</SelectItem>
                <SelectItem value="rating_desc">Highest rated</SelectItem>
              </SelectContent>
            </Select>
          </div>

          {loading ? (
            <div className="fr-card p-6 text-sm text-[#5E574C]">Loading library…</div>
          ) : filteredGames.length === 0 ? (
            <div className="fr-card p-8 text-center space-y-1">
              <div className="font-semibold text-[#1A1A1A]">No games match</div>
              <p className="text-sm text-[#5E574C]">Try another title, holder, or filter.</p>
            </div>
          ) : (
            <>
              {/* Mobile list */}
              <div className="lg:hidden fr-card overflow-hidden">
                {pagedGames.map((g) => {
                  const custody = getGameCustody(g);
                  const dOut = custody.isLentOut ? daysOut(g.held_since) : null;
                  return (
                    <Link
                      key={g.id}
                      to={`/library/${g.id}`}
                      className="fr-row hover:bg-[#FBF7F1]"
                    >
                      <GameThumb title={g.title} imageUrl={g.image_url} size="md" />
                      <div className="min-w-0 flex-1">
                        <div className="sg font-bold text-[17px] text-[#1A1A1A] truncate">{g.title}</div>
                        <div className="text-xs text-[#5E574C]">
                          {g.player_count ? `${g.player_count} players` : '—'}
                          {g.play_time ? ` · ${g.play_time} min` : ''}
                        </div>
                        <div className="flex items-center gap-2 mt-1 flex-wrap">
                          {custody.kind === 'lent_out' ? (
                            <span className="text-xs font-semibold text-[#1A1A1A]">
                              Lent to {custody.holder}
                            </span>
                          ) : custody.kind === 'bgc_stored' ? (
                            <span className="text-xs text-[#5E574C]">Stored with {custody.holder}</span>
                          ) : custody.kind === 'with_owner' ? (
                            <span className="text-xs text-[#5E574C]">With {custody.owner}</span>
                          ) : (
                            <span className="text-xs text-[#5E574C]">On the BGC shelf</span>
                          )}
                          {dOut !== null && dOut >= OVERDUE_DAYS && (
                            <StatusChip tone="pending" className="text-[11px]">
                              Out {dOut} days
                            </StatusChip>
                          )}
                        </div>
                      </div>
                      <ChevronRight className="w-4 h-4 text-[#5E574C] shrink-0" />
                    </Link>
                  );
                })}
              </div>

              {/* Desktop split view: table + right detail panel */}
              <div className="hidden lg:grid lg:grid-cols-1 xl:grid-cols-[minmax(0,1fr)_360px] gap-6 items-start">
                <div className="space-y-3">
                  <div className="fr-card overflow-hidden">
                    <table className="fr-tbl">
                      <thead>
                        <tr>
                          <th className="w-[34%]">Game</th>
                          <th className="w-[14%]">Players</th>
                          <th className="w-[15%]">Time</th>
                          <th className="w-[15%]">Owner</th>
                          <th className="w-[22%]">Has it now</th>
                        </tr>
                      </thead>
                      <tbody>
                        {pagedGames.map((g) => {
                          const active = selectedGame?.id === g.id;
                          const custody = getGameCustody(g);
                          const dOut = custody.isLentOut ? daysOut(g.held_since) : null;
                          return (
                            <tr
                              key={g.id}
                              onClick={() => setSelectedId(g.id)}
                              onDoubleClick={() => navigate(`/library/${g.id}`)}
                              className={`cursor-pointer transition-colors ${active ? 'bg-[#FBF7F1]' : 'hover:bg-[#FBF7F1]/70'}`}
                            >
                              <td>
                                <div className="flex items-center gap-3">
                                  <GameThumb title={g.title} imageUrl={g.image_url} size="sm" />
                                  <span className="font-semibold text-[#1A1A1A]">{g.title}</span>
                                </div>
                              </td>
                              <td className="text-sm text-[#3B362F]">{g.player_count || '—'}</td>
                              <td className="text-sm text-[#3B362F]">{g.play_time ? `${g.play_time} min` : '—'}</td>
                              <td className="text-sm text-[#3B362F]">{g.owned_by || 'BGC'}</td>
                              <td>
                                {custody.kind === 'lent_out' ? (
                                  <div className="flex items-center gap-1.5 flex-wrap">
                                    <span className="font-semibold text-sm text-[#1A1A1A]">{custody.holder}</span>
                                    <StatusChip tone="pending" className="text-[11px]">
                                      {dOut !== null && dOut >= OVERDUE_DAYS ? `${dOut} days` : 'Lent'}
                                    </StatusChip>
                                  </div>
                                ) : custody.kind === 'bgc_stored' ? (
                                  <span className="text-sm text-[#3B362F]">Stored with {custody.holder}</span>
                                ) : custody.kind === 'with_owner' ? (
                                  <span className="text-sm text-[#5E574C]">{custody.owner}</span>
                                ) : (
                                  <span className="text-sm text-[#5E574C]">BGC shelf</span>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>

                  <div className="flex items-center justify-between text-sm text-[#5E574C]">
                    <span>{startIdx}–{endIdx} of {filteredGames.length}</span>
                    {totalPages > 1 && (
                      <div className="flex gap-2">
                        <Button variant="outline" size="sm" disabled={page === 0} onClick={() => setPage((p) => p - 1)}>
                          Previous
                        </Button>
                        <Button variant="outline" size="sm" disabled={page >= totalPages - 1} onClick={() => setPage((p) => p + 1)}>
                          Next
                        </Button>
                      </div>
                    )}
                  </div>
                </div>

                {/* Right detail card */}
                {selectedGame && (() => {
                  const custody = getGameCustody(selectedGame);
                  const bggLink = bggGameUrl(selectedGame.bgg_id);
                  return (
                    <section className="fr-card p-5 space-y-4 sticky top-6">
                      <div className="flex items-center gap-3.5">
                        <GameThumb title={selectedGame.title} imageUrl={selectedGame.image_url} size="lg" />
                        <div className="min-w-0">
                          <h2 className="sg text-[22px] font-bold text-[#1A1A1A] truncate">
                            {selectedGame.title}
                          </h2>
                          <p className="text-sm text-[#5E574C]">
                            {selectedGame.player_count ? `${selectedGame.player_count} players` : '—'}
                            {selectedGame.play_time ? ` · ${selectedGame.play_time} min` : ''}
                            {selectedGame.year_published ? ` · ${selectedGame.year_published}` : ''}
                          </p>
                        </div>
                      </div>

                      <div className="rounded-xl bg-[#FBF7F1] border border-[#EDE4D8] p-3.5 space-y-3">
                        <div>
                          <div className="fr-lbl">Right now</div>
                          <div className="font-semibold text-[#1A1A1A] mt-0.5">
                            {custody.kind === 'lent_out'
                              ? `Lent to ${custody.holder}${selectedGame.held_since ? ` since ${shortDate(selectedGame.held_since)}` : ''}`
                              : custody.kind === 'bgc_stored'
                                ? `Stored with ${custody.holder}`
                                : custody.kind === 'with_owner'
                                  ? `With ${custody.owner} (owner)`
                                  : 'On the BGC shelf'}
                          </div>
                        </div>
                        <div className="flex flex-wrap gap-2">
                          {custody.kind === 'lent_out' && (
                            <Button
                              variant="outline"
                              size="sm"
                              disabled={updatingHolder}
                              onClick={() => returnToOwner(selectedGame)}
                            >
                              Back with {custody.owner}
                            </Button>
                          )}
                          <Button
                            variant="outline"
                            size="sm"
                            disabled={updatingHolder}
                            onClick={() => {
                              setHandTarget(selectedGame);
                              setHolderInput(selectedGame.currently_with || '');
                            }}
                          >
                            {custody.kind === 'bgc_stored'
                              ? 'Move to someone else'
                              : custody.kind === 'bgc_shelf'
                                ? 'Store with someone'
                                : 'Hand to someone'}
                          </Button>
                        </div>
                      </div>

                      <div className="space-y-2 text-sm">
                        <div className="flex justify-between gap-2">
                          <span className="text-[#5E574C]">Weight</span>
                          <span className="font-semibold text-[#1A1A1A]">
                            {selectedGame.weight != null ? `${selectedGame.weight} · ${selectedGame.complexity || 'BGG'}` : '—'}
                          </span>
                        </div>
                        <div className="flex justify-between gap-2">
                          <span className="text-[#5E574C]">Rating</span>
                          <span className="font-semibold text-[#1A1A1A]">
                            {selectedGame.avg_rating != null ? `${selectedGame.avg_rating} · BGG` : '—'}
                          </span>
                        </div>
                        <div className="flex justify-between gap-2">
                          <span className="text-[#5E574C]">BoardGameGeek</span>
                          {bggLink ? (
                            <a
                              href={bggLink}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 font-semibold text-[#295947] hover:underline"
                            >
                              View page
                              <ExternalLink className="w-3.5 h-3.5" />
                            </a>
                          ) : (
                            <span className="text-[#5E574C]">Not linked</span>
                          )}
                        </div>
                        <div className="flex justify-between gap-2">
                          <span className="text-[#5E574C]">Owned by</span>
                          <span className="font-semibold text-[#1A1A1A]">
                            {selectedGame.owned_by || 'BGC'} · admins only
                          </span>
                        </div>
                        {selectedGame.notes && (
                          <div className="pt-2 border-t border-[#EDE4D8]">
                            <div className="text-xs text-[#5E574C]">Notes (admins only)</div>
                            <div className="text-sm text-[#1A1A1A] mt-0.5">{selectedGame.notes}</div>
                          </div>
                        )}
                      </div>

                      <div className="flex gap-2 pt-1">
                        <Button variant="outline" className="flex-1" asChild>
                          <Link to={`/library/${selectedGame.id}`}>Open full page</Link>
                        </Button>
                      </div>
                    </section>
                  );
                })()}
              </div>

              {/* Mobile pagination */}
              {totalPages > 1 && (
                <div className="flex lg:hidden items-center justify-between text-sm text-[#5E574C]">
                  <span>{startIdx}–{endIdx} of {filteredGames.length}</span>
                  <div className="flex gap-2">
                    <Button variant="outline" size="sm" disabled={page === 0} onClick={() => setPage((p) => p - 1)}>
                      Previous
                    </Button>
                    <Button variant="outline" size="sm" disabled={page >= totalPages - 1} onClick={() => setPage((p) => p + 1)}>
                      Next
                    </Button>
                  </div>
                </div>
              )}
            </>
          )}
        </>
      )}

      {/* Hand / Move dialog */}
      <Dialog open={!!handTarget} onOpenChange={(o) => { if (!o) setHandTarget(null); }}>
        <DialogContent className="bg-[#FFF8F0] border-[#E5DACB]">
          <DialogHeader>
            <DialogTitle className="sg">
              {handTarget && getGameCustody(handTarget).isBgcOwned
                ? `Who is storing ${handTarget.title}?`
                : `Hand ${handTarget?.title} to someone`}
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1.5">
              <Label htmlFor="holder-name">Who has it now?</Label>
              <Input
                id="holder-name"
                value={holderInput}
                onChange={(e) => setHolderInput(e.target.value)}
                placeholder="Type a name or pick below"
              />
            </div>
            <div className="flex flex-wrap gap-1.5">
              {knownHolders.slice(0, 10).map((name) => (
                <button
                  key={name}
                  type="button"
                  onClick={() => setHolderInput(name)}
                  className={`px-3 py-1 rounded-full text-xs font-semibold border transition-colors ${
                    holderInput === name
                      ? 'bg-[#1A1A1A] text-[#FFF8F0] border-[#1A1A1A]'
                      : 'bg-white text-[#1A1A1A] border-[#CDBFA9] hover:bg-[#F5EFE5]'
                  }`}
                >
                  {name}
                </button>
              ))}
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setHandTarget(null)} disabled={updatingHolder}>Cancel</Button>
            <Button onClick={confirmHandToSomeone} disabled={updatingHolder || !holderInput.trim()}>
              {updatingHolder ? 'Saving…' : 'Save holder'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
