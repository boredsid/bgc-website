import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ChevronLeft, ChevronRight, ExternalLink } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { StatusChip } from '@/components/fr';
import { GameThumb, bggGameUrl } from '@/components/GameThumb';
import { getGameCustody } from '@/lib/gameCustody';
import GameDrawer from './GameDrawer';
import { daysOut } from './GamesList';
import { ApiError, fetchAdmin, showApiError } from '@/lib/api';
import { toast } from 'sonner';
import type { Game } from '@/lib/types';

interface GameTournamentRef {
  id: string;
  name: string;
  status: string;
  event_id: string | null;
}

function shortDate(iso?: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' });
}

export default function GameDetail() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();

  const [game, setGame] = useState<Game | null>(null);
  const [tournaments, setTournaments] = useState<GameTournamentRef[]>([]);
  const [loading, setLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);
  const [editOpen, setEditOpen] = useState(false);

  const [handOpen, setHandOpen] = useState(false);
  const [holderInput, setHolderInput] = useState('');
  const [working, setWorking] = useState(false);

  const load = useCallback(async () => {
    if (!id) return;
    try {
      const r = await fetchAdmin<{ game: Game; tournaments?: GameTournamentRef[] }>(`/api/admin/games/${id}`);
      setGame(r.game);
      setTournaments(r.tournaments ?? []);
      setNotFound(false);
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) setNotFound(true);
      else showApiError(e);
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    setLoading(true);
    load();
  }, [load]);

  async function returnToOwner() {
    if (!game) return;
    const custody = getGameCustody(game);
    const nextHolder = custody.owner ?? null;
    setWorking(true);
    try {
      await fetchAdmin(`/api/admin/games/${game.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ currently_with: nextHolder }),
      });
      toast.success(nextHolder ? `${game.title} is back with ${nextHolder}` : `${game.title} is back on the shelf`);
      load();
    } catch (e) {
      showApiError(e);
    } finally {
      setWorking(false);
    }
  }

  async function saveHolder() {
    if (!game || !holderInput.trim()) return;
    const nextHolder = holderInput.trim();
    const custody = getGameCustody(game);
    setWorking(true);
    try {
      await fetchAdmin(`/api/admin/games/${game.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ currently_with: nextHolder }),
      });
      toast.success(
        custody.isBgcOwned
          ? `${game.title} is now stored with ${nextHolder}`
          : `Handed ${game.title} to ${nextHolder}`,
      );
      setHandOpen(false);
      load();
    } catch (e) {
      showApiError(e);
    } finally {
      setWorking(false);
    }
  }

  if (loading) return <div className="fr-card p-6 text-sm text-[#5E574C]">Loading game…</div>;

  if (notFound || !game) {
    return (
      <div className="fr-card p-8 text-center space-y-3">
        <div className="sg text-xl font-bold text-[#1A1A1A]">Game not found</div>
        <Button variant="outline" onClick={() => navigate('/library')}>Back to Library</Button>
      </div>
    );
  }

  const custody = getGameCustody(game);
  const dOut = custody.isLentOut ? daysOut(game.held_since) : null;
  const bggLink = bggGameUrl(game.bgg_id);

  return (
    <div className="space-y-6 pb-6 max-w-3xl">
      <div className="space-y-3">
        <Link
          to="/library"
          className="inline-flex items-center gap-1 text-sm font-semibold text-[#5E574C] hover:text-[#1A1A1A]"
        >
          <ChevronLeft className="w-4 h-4" />
          Library
        </Link>

        <div className="flex items-start gap-4">
          <GameThumb title={game.title} imageUrl={game.image_url} size="xl" />
          <div className="min-w-0 flex-1 space-y-1.5">
            <h1 className="sg text-[28px] lg:text-[32px] font-bold tracking-tight text-[#1A1A1A] leading-tight">
              {game.title}
            </h1>
            <p className="text-sm text-[#5E574C]">
              {game.player_count ? `${game.player_count} players` : '—'}
              {game.play_time ? ` · ${game.play_time} min` : ''}
              {game.year_published ? ` · ${game.year_published}` : ''}
            </p>
            <div className="flex flex-wrap gap-1.5 pt-0.5">
              {custody.kind === 'lent_out' ? (
                <StatusChip tone="pending">
                  Out on loan{dOut !== null && dOut > 0 ? ` · ${dOut}d` : ''}
                </StatusChip>
              ) : custody.kind === 'bgc_stored' ? (
                <StatusChip tone="confirmed">Stored with {custody.holder}</StatusChip>
              ) : custody.kind === 'with_owner' ? (
                <StatusChip tone="confirmed">With owner</StatusChip>
              ) : (
                <StatusChip tone="confirmed">On the BGC shelf</StatusChip>
              )}
              {custody.isMemberOwned ? (
                <StatusChip tone="neutral">Owned by {custody.owner}</StatusChip>
              ) : (
                <StatusChip tone="neutral">Owned by BGC</StatusChip>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Right now card */}
      <div className="fr-card p-5 space-y-3.5">
        <div>
          <div className="fr-lbl">Right now</div>
          <div className="font-semibold text-[18px] text-[#1A1A1A] mt-0.5">
            {custody.kind === 'lent_out'
              ? `Lent to ${custody.holder}${game.held_since ? ` since ${shortDate(game.held_since)}` : ''}`
              : custody.kind === 'bgc_stored'
                ? `Stored with ${custody.holder}`
                : custody.kind === 'with_owner'
                  ? `With ${custody.owner} (owner)`
                  : 'On the BGC shelf'}
          </div>
        </div>
        <div className="flex flex-wrap gap-2.5">
          {custody.kind === 'lent_out' && (
            <Button
              variant="outline"
              disabled={working}
              onClick={returnToOwner}
            >
              Back with {custody.owner}
            </Button>
          )}
          <Button
            variant="outline"
            disabled={working}
            onClick={() => {
              setHolderInput(game.currently_with || '');
              setHandOpen(true);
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

      {/* About the game */}
      <section className="space-y-2.5">
        <h2 className="sg text-[20px] font-bold text-[#1A1A1A]">About the game</h2>
        <div className="fr-card p-5 space-y-2.5 text-sm">
          <div className="flex justify-between gap-4">
            <span className="text-[#5E574C]">Players</span>
            <span className="font-semibold text-[#1A1A1A]">{game.player_count || '—'}</span>
          </div>
          <div className="flex justify-between gap-4">
            <span className="text-[#5E574C]">Time</span>
            <span className="font-semibold text-[#1A1A1A]">{game.play_time ? `${game.play_time} min` : '—'}</span>
          </div>
          <div className="flex justify-between gap-4">
            <span className="text-[#5E574C]">Weight</span>
            <span className="font-semibold text-[#1A1A1A]">
              {game.weight != null ? `${game.weight}${game.complexity ? ` · ${game.complexity}` : ''}` : '—'}
            </span>
          </div>
          <div className="flex justify-between gap-4">
            <span className="text-[#5E574C]">Rating</span>
            <span className="font-semibold text-[#1A1A1A]">
              {game.avg_rating != null ? `${game.avg_rating} · BGG` : '—'}
            </span>
          </div>
          <div className="flex justify-between gap-4">
            <span className="text-[#5E574C]">Published</span>
            <span className="font-semibold text-[#1A1A1A]">{game.year_published ?? '—'}</span>
          </div>
          <div className="flex justify-between gap-4">
            <span className="text-[#5E574C]">BoardGameGeek</span>
            {bggLink ? (
              <a
                href={bggLink}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 font-semibold text-[#295947] hover:underline"
              >
                Open on BGG (#{game.bgg_id})
                <ExternalLink className="w-3.5 h-3.5" />
              </a>
            ) : (
              <button
                type="button"
                onClick={() => setEditOpen(true)}
                className="text-sm font-semibold text-[#295947] hover:underline"
              >
                Not linked · link now
              </button>
            )}
          </div>
          <div className="flex justify-between gap-4">
            <span className="text-[#5E574C]">Box art</span>
            {game.image_url ? (
              <a
                href={game.image_url}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 font-semibold text-[#295947] hover:underline"
              >
                Open image
                <ExternalLink className="w-3.5 h-3.5" />
              </a>
            ) : (
              <button
                type="button"
                onClick={() => setEditOpen(true)}
                className="text-sm font-semibold text-[#295947] hover:underline"
              >
                None · add image
              </button>
            )}
          </div>
        </div>
      </section>

      {/* Admins only */}
      <section className="space-y-2.5">
        <h2 className="sg text-[20px] font-bold text-[#1A1A1A]">Admins only</h2>
        <div className="fr-card p-5 space-y-2.5 text-sm">
          <div className="flex justify-between gap-4">
            <span className="text-[#5E574C]">Owned by</span>
            <span className="font-semibold text-[#1A1A1A]">{game.owned_by || 'BGC'}</span>
          </div>
          <div className="flex justify-between gap-4">
            <span className="text-[#5E574C]">Notes</span>
            <span className="font-semibold text-[#1A1A1A] text-right">{game.notes || '—'}</span>
          </div>
          <p className="text-xs text-[#5E574C] pt-1 border-t border-[#EDE4D8]">
            Never shown on the website.
          </p>
        </div>
      </section>

      {/* Tournaments */}
      {tournaments.length > 0 && (
        <section className="space-y-2.5">
          <h2 className="sg text-[20px] font-bold text-[#1A1A1A]">
            Used in {tournaments.length} tournament{tournaments.length === 1 ? '' : 's'}
          </h2>
          <div className="fr-card overflow-hidden">
            {tournaments.map((t) => (
              <Link
                key={t.id}
                to={`/events/tournaments/${t.id}`}
                className="fr-row justify-between hover:bg-[#FBF7F1]"
              >
                <div>
                  <div className="font-semibold text-[#1A1A1A]">{t.name}</div>
                  <div className="text-xs text-[#5E574C] capitalize">{t.status.replace('_', ' ')}</div>
                </div>
                <ChevronRight className="w-4 h-4 text-[#5E574C]" />
              </Link>
            ))}
          </div>
        </section>
      )}

      <Button variant="outline" onClick={() => setEditOpen(true)}>
        Edit game details
      </Button>

      <Dialog open={handOpen} onOpenChange={(o) => { if (!o) setHandOpen(false); }}>
        <DialogContent className="bg-[#FFF8F0] border-[#E5DACB]">
          <DialogHeader>
            <DialogTitle className="sg">
              {custody.isBgcOwned ? `Who is storing ${game.title}?` : `Hand ${game.title} to someone`}
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-2">
            <Label htmlFor="detail-holder">Who has it now?</Label>
            <Input
              id="detail-holder"
              value={holderInput}
              onChange={(e) => setHolderInput(e.target.value)}
              placeholder="e.g. Asha K., Siddhant"
            />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setHandOpen(false)} disabled={working}>Cancel</Button>
            <Button onClick={saveHolder} disabled={working || !holderInput.trim()}>
              {working ? 'Saving…' : 'Save holder'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {editOpen && (
        <GameDrawer
          mode="edit"
          embedded
          gameId={game.id}
          onCloseEmbedded={() => setEditOpen(false)}
          onSaved={load}
        />
      )}
    </div>
  );
}
