import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { ExternalLink, Loader2, RefreshCw, Search, Unlink } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { FormDrawer } from '@/components/FormDrawer';
import { NumberInput } from '@/components/NumberInput';
import { GameThumb, bggGameUrl } from '@/components/GameThumb';
import { fetchAdmin, showApiError } from '@/lib/api';
import { validateGame, type ValidationErrors } from '@/lib/validation';
import { toast } from 'sonner';
import type { BggGameDetail, BggSearchResult, Game } from '@/lib/types';

interface Props {
  mode: 'create' | 'edit';
  embedded?: boolean;
  gameId?: string;
  onCloseEmbedded?: () => void;
  onSaved?: () => void;
}

interface ExistingCopy {
  id: string;
  title: string;
  owned_by: string | null;
  currently_with: string | null;
}

const SUGGESTED_OWNERS = ['BGC', 'Siddhant', 'Suranjana', 'Amrit', 'Swapnil'];
const SUGGESTED_HOLDERS = ['Siddhant', 'Suranjana', 'Amrit', 'Swapnil'];

const empty: Partial<Game> = {
  title: '', player_count: '', max_players: null, avg_rating: null, weight: null,
  complexity: '', play_time: '', max_play_time: null, length: '',
  owned_by: '', currently_with: '', notes: '',
  bgg_id: null, image_url: null, year_published: null,
};

function maxFromRange(s: string | null | undefined): number | null {
  if (!s) return null;
  const nums = s.match(/\d+(\.\d+)?/g);
  if (!nums || nums.length === 0) return null;
  return Math.max(...nums.map(Number));
}

function complexityFromWeight(w: number | null): string {
  if (w == null) return '';
  if (w < 2) return 'Light';
  if (w < 3) return 'Medium';
  return 'Heavy';
}

function lengthFromMinutes(m: number | null): string {
  if (m == null) return '';
  if (m <= 30) return 'Quick';
  if (m <= 60) return 'Mid-Length';
  if (m <= 120) return 'Long';
  return 'Very Long';
}

/** Client-side mirror of worker/src/bgg.ts parseBggRef to detect pasted BGG URLs/IDs. */
export function parseBggRefClient(input: string): number | null {
  const trimmed = (input ?? '').trim();
  if (!trimmed) return null;
  if (/^\d+$/.test(trimmed)) {
    const id = Number(trimmed);
    return Number.isSafeInteger(id) && id > 0 ? id : null;
  }
  const fromPath = trimmed.match(/(?:^|\/\/)(?:[a-z0-9-]+\.)?boardgamegeek\.com\/[a-z]+\/(\d+)/i);
  if (fromPath) {
    const id = Number(fromPath[1]);
    return Number.isSafeInteger(id) && id > 0 ? id : null;
  }
  const fromQuery = trimmed.match(/(?:boardgamegeek|geekdo)\.com\/[^\s]*[?&]objectid=(\d+)/i);
  if (fromQuery) {
    const id = Number(fromQuery[1]);
    return Number.isSafeInteger(id) && id > 0 ? id : null;
  }
  return null;
}

function bggExternalSearchUrl(query: string): string {
  return `https://boardgamegeek.com/geeksearch.php?action=search&objecttype=boardgame&q=${encodeURIComponent(query.trim())}`;
}

export default function GameDrawer({ mode, embedded = false, gameId, onCloseEmbedded, onSaved }: Props) {
  const navigate = useNavigate();
  const params = useParams();
  const id = embedded ? gameId : params.id;
  const [form, setForm] = useState<Partial<Game>>(empty);
  const [initial, setInitial] = useState<Partial<Game>>(empty);
  const [loading, setLoading] = useState(mode === 'edit');
  const [saving, setSaving] = useState(false);
  const [showErrors, setShowErrors] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);

  // BGG search & autofill state
  const [bggQuery, setBggQuery] = useState('');
  const [bggSearchConfigured, setBggSearchConfigured] = useState<boolean | null>(null);
  const [bggSearching, setBggSearching] = useState(false);
  const [bggResults, setBggResults] = useState<BggSearchResult[]>([]);
  const [bggLookingUp, setBggLookingUp] = useState(false);
  const [bggError, setBggError] = useState<string | null>(null);
  const [existingCopies, setExistingCopies] = useState<ExistingCopy[]>([]);
  const [changingBgg, setChangingBgg] = useState(false);
  const [libraryGames, setLibraryGames] = useState<Game[]>([]);
  const searchSeq = useRef(0);

  useEffect(() => {
    if (mode !== 'edit' || !id) return;
    fetchAdmin<{ game: Game }>(`/api/admin/games/${id}`)
      .then((r) => {
        setForm(r.game);
        setInitial(r.game);
      })
      .catch(showApiError)
      .finally(() => setLoading(false));
  }, [mode, id]);

  // Load existing library once on create mode so admins adding a 2nd copy can 1-tap copy details.
  useEffect(() => {
    if (mode !== 'create') return;
    fetchAdmin<{ games: Game[] }>('/api/admin/games')
      .then((r) => setLibraryGames(r.games ?? []))
      .catch(() => { /* optional helper */ });
  }, [mode]);

  const parsedRef = useMemo(() => parseBggRefClient(bggQuery), [bggQuery]);

  // Debounced live BGG name search when the input is a title (not a URL/ID).
  useEffect(() => {
    const trimmed = bggQuery.trim();
    if (trimmed.length < 2 || parsedRef !== null) {
      setBggResults([]);
      setBggSearching(false);
      return;
    }

    const seq = ++searchSeq.current;
    setBggSearching(true);
    setBggError(null);

    const timer = window.setTimeout(async () => {
      try {
        const res = await fetchAdmin<{ configured: boolean; results: BggSearchResult[] }>(
          `/api/admin/games/bgg-search?q=${encodeURIComponent(trimmed)}`,
        );
        if (seq !== searchSeq.current) return;
        setBggSearchConfigured(res.configured);
        setBggResults(res.results ?? []);
      } catch (err) {
        if (seq !== searchSeq.current) return;
        setBggResults([]);
        setBggError(err instanceof Error ? err.message : 'Could not search BoardGameGeek right now.');
      } finally {
        if (seq === searchSeq.current) setBggSearching(false);
      }
    }, 300);

    return () => window.clearTimeout(timer);
  }, [bggQuery, parsedRef]);

  // Local BGC matches (helpful when adding another physical copy of an already-owned title).
  const localMatches = useMemo(() => {
    if (mode !== 'create' || parsedRef !== null) return [];
    const term = bggQuery.trim().toLowerCase();
    if (term.length < 2) return [];
    const seen = new Set<string>();
    const out: Game[] = [];
    for (const g of libraryGames) {
      if (!g.title.toLowerCase().includes(term)) continue;
      const key = g.title.trim().toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(g);
      if (out.length >= 4) break;
    }
    return out;
  }, [mode, parsedRef, bggQuery, libraryGames]);

  const derived = useMemo(() => {
    const max_players = maxFromRange(form.player_count ?? null);
    const max_play_time = maxFromRange(form.play_time ?? null);
    const complexity = complexityFromWeight(form.weight ?? null);
    const length = lengthFromMinutes(max_play_time);
    return { max_players, max_play_time, complexity, length };
  }, [form.player_count, form.play_time, form.weight]);

  const errors: ValidationErrors = useMemo(() => validateGame({ title: form.title }), [form.title]);
  const errorCount = Object.keys(errors).length;
  const dirty = useMemo(() => JSON.stringify(form) !== JSON.stringify(initial), [form, initial]);

  function close() {
    if (embedded && onCloseEmbedded) {
      onCloseEmbedded();
      return;
    }
    navigate('/library');
  }

  function applyBggDetail(detail: BggGameDetail, copies: ExistingCopy[]) {
    setForm((prev) => ({
      ...prev,
      title: detail.title || prev.title || '',
      player_count: detail.player_count ?? prev.player_count ?? null,
      max_players: detail.max_players ?? prev.max_players ?? null,
      play_time: detail.play_time ?? prev.play_time ?? null,
      max_play_time: detail.max_play_time ?? prev.max_play_time ?? null,
      avg_rating: detail.avg_rating ?? prev.avg_rating ?? null,
      weight: detail.weight ?? prev.weight ?? null,
      complexity: detail.complexity ?? prev.complexity ?? null,
      length: detail.length ?? prev.length ?? null,
      bgg_id: detail.bgg_id,
      image_url: detail.image_url,
      year_published: detail.year_published,
    }));
    const otherCopies = mode === 'edit' && id ? copies.filter((c) => c.id !== id) : copies;
    setExistingCopies(otherCopies);
    setBggQuery('');
    setBggResults([]);
    setBggError(null);
    setChangingBgg(false);
    toast.success(`Filled from BoardGameGeek: ${detail.title}`);
  }

  async function lookupBgg(refValue: string) {
    const trimmed = refValue.trim();
    if (!trimmed) return;
    setBggLookingUp(true);
    setBggError(null);
    try {
      const data = await fetchAdmin<{ detail: BggGameDetail; existing_copies?: ExistingCopy[] }>(
        '/api/admin/games/bgg-lookup',
        { method: 'POST', body: JSON.stringify({ ref: trimmed }) },
      );
      applyBggDetail(data.detail, data.existing_copies ?? []);
    } catch (err) {
      setBggError(err instanceof Error ? err.message : 'Could not fetch game from BoardGameGeek.');
    } finally {
      setBggLookingUp(false);
    }
  }

  function copyFromExisting(game: Game) {
    setForm((prev) => ({
      ...prev,
      title: game.title,
      player_count: game.player_count ?? null,
      max_players: game.max_players ?? null,
      play_time: game.play_time ?? null,
      max_play_time: game.max_play_time ?? null,
      avg_rating: game.avg_rating ?? null,
      weight: game.weight ?? null,
      complexity: game.complexity ?? null,
      length: game.length ?? null,
      bgg_id: game.bgg_id ?? null,
      image_url: game.image_url ?? null,
      year_published: game.year_published ?? null,
    }));
    const copies = libraryGames
      .filter((g) => g.title.trim().toLowerCase() === game.title.trim().toLowerCase())
      .map((g) => ({ id: g.id, title: g.title, owned_by: g.owned_by, currently_with: g.currently_with }));
    setExistingCopies(copies);
    setBggQuery('');
    setBggResults([]);
    setChangingBgg(false);
    toast.success(`Copied details from ${game.title}`);
  }

  function unlinkBgg() {
    setForm((prev) => ({ ...prev, bgg_id: null, image_url: null, year_published: null }));
    setExistingCopies([]);
    setChangingBgg(false);
  }

  async function save() {
    setShowErrors(true);
    if (errorCount > 0) {
      const first = Object.keys(errors)[0];
      const el = document.getElementById(`field-${first}`);
      el?.scrollIntoView({ block: 'center', behavior: 'smooth' });
      el?.focus();
      return;
    }
    setSaving(true);
    setServerError(null);
    const payload: Partial<Game> = {
      ...form,
      max_players: derived.max_players,
      max_play_time: derived.max_play_time,
      complexity: derived.complexity || null,
      length: derived.length || null,
      owned_by: form.owned_by?.trim() || null,
      currently_with: form.currently_with?.trim() || null,
      notes: form.notes?.trim() || null,
      bgg_id: form.bgg_id ?? null,
      image_url: form.image_url?.trim() || null,
      year_published: form.year_published ?? null,
    };
    try {
      if (mode === 'create') {
        await fetchAdmin('/api/admin/games', { method: 'POST', body: JSON.stringify(payload) });
        toast.success('Game added');
      } else {
        await fetchAdmin(`/api/admin/games/${id}`, { method: 'PATCH', body: JSON.stringify(payload) });
        toast.success('Game updated');
      }
      onSaved?.();
      close();
    } catch (err) {
      setServerError(err instanceof Error ? err.message : 'Something went wrong.');
    } finally {
      setSaving(false);
    }
  }

  function set<K extends keyof Game>(k: K, v: Game[K]) { setForm((f) => ({ ...f, [k]: v })); }

  function field(key: string, label: string, control: React.ReactNode) {
    const err = showErrors ? errors[key] : undefined;
    return (
      <div id={`field-${key}`} className="space-y-1.5">
        <Label className={err ? 'text-[#991B1B]' : undefined}>{label}</Label>
        {control}
        {err && <div className="text-xs text-[#991B1B] mt-1">{err}</div>}
      </div>
    );
  }

  const linkedUrl = bggGameUrl(form.bgg_id);
  const showLookupPanel = !form.bgg_id || changingBgg;
  const searchPromptTerm = bggQuery.trim() || (form.title ?? '').trim();

  return (
    <FormDrawer
      open
      title={mode === 'create' ? 'Add game' : 'Edit game'}
      subtitle="Owner, holder and notes stay admins-only"
      dirty={dirty}
      saving={saving}
      onCancel={close}
      onSave={save}
      errorCount={showErrors ? errorCount : 0}
      errorMessage={serverError}
    >
      {loading ? <p className="text-sm text-[#5E574C]">Loading…</p> : (
        <div className="space-y-4">
          {/* BoardGameGeek autofill & box art section */}
          <div className="rounded-xl border border-[#E5DACB] bg-[#FBF7F1] p-3.5 space-y-3">
            {form.bgg_id && (
              <div className="flex items-center gap-3">
                <GameThumb title={form.title || 'Game'} imageUrl={form.image_url} size="md" />
                <div className="min-w-0 flex-1">
                  <div className="text-xs font-semibold uppercase tracking-wide text-[#5E574C]">
                    Linked to BoardGameGeek
                  </div>
                  {linkedUrl && (
                    <a
                      href={linkedUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-sm font-semibold text-[#295947] hover:underline truncate"
                    >
                      Open on BGG
                      <ExternalLink className="w-3.5 h-3.5 shrink-0" />
                    </a>
                  )}
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={bggLookingUp}
                    onClick={() => void lookupBgg(String(form.bgg_id))}
                    title="Refresh stats & box art from BoardGameGeek"
                  >
                    {bggLookingUp ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
                    <span className="ml-1 hidden sm:inline">Refresh</span>
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => setChangingBgg((v) => !v)}
                  >
                    {changingBgg ? 'Done' : 'Change'}
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={unlinkBgg}
                    aria-label="Unlink BoardGameGeek"
                    title="Unlink BoardGameGeek"
                  >
                    <Unlink className="w-3.5 h-3.5 text-[#5E574C]" />
                  </Button>
                </div>
              </div>
            )}

            {showLookupPanel && (
              <div className="space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <Label htmlFor="bgg-autofill" className="text-xs font-semibold uppercase tracking-wide text-[#5E574C]">
                    {form.bgg_id ? 'Link a different BGG game' : 'Autofill from BoardGameGeek'}
                  </Label>
                  {searchPromptTerm && !parsedRef && (
                    <a
                      href={bggExternalSearchUrl(searchPromptTerm)}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-xs font-semibold text-[#295947] hover:underline"
                    >
                      Browse on BGG
                      <ExternalLink className="w-3 h-3" />
                    </a>
                  )}
                </div>

                <div className="flex gap-2">
                  <div className="relative flex-1 min-w-0">
                    <Search className="w-4 h-4 text-[#5E574C] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <Input
                      id="bgg-autofill"
                      value={bggQuery}
                      onChange={(e) => {
                        setBggQuery(e.target.value);
                        setBggError(null);
                      }}
                      onPaste={(e) => {
                        const pasted = e.clipboardData.getData('text');
                        if (pasted && /boardgamegeek\.com\//i.test(pasted) && parseBggRefClient(pasted)) {
                          e.preventDefault();
                          setBggQuery(pasted.trim());
                          void lookupBgg(pasted);
                        }
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && parsedRef !== null) {
                          e.preventDefault();
                          void lookupBgg(bggQuery);
                        }
                      }}
                      placeholder="Search game name, or paste a BGG link / ID"
                      className="pl-9 bg-white border-[#CDBFA9]"
                    />
                  </div>
                  {parsedRef !== null && (
                    <Button
                      type="button"
                      size="sm"
                      disabled={bggLookingUp}
                      onClick={() => void lookupBgg(bggQuery)}
                      className="shrink-0"
                    >
                      {bggLookingUp ? (
                        <>
                          <Loader2 className="w-3.5 h-3.5 mr-1 animate-spin" />
                          Fetching…
                        </>
                      ) : (
                        'Fetch & fill'
                      )}
                    </Button>
                  )}
                </div>

                {bggError && (
                  <p className="text-xs text-[#991B1B]" role="alert">{bggError}</p>
                )}

                {bggLookingUp && parsedRef === null && (
                  <div className="flex items-center gap-2 text-xs text-[#5E574C]">
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    Fetching game details and box art…
                  </div>
                )}

                {/* Live BGG search results (when BGG_API_TOKEN is configured on Worker) */}
                {parsedRef === null && bggQuery.trim().length >= 2 && (
                  <div className="space-y-2">
                    {bggSearching ? (
                      <div className="flex items-center gap-2 text-xs text-[#5E574C] py-1">
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        Searching BoardGameGeek…
                      </div>
                    ) : bggSearchConfigured === true ? (
                      bggResults.length > 0 ? (
                        <div
                          role="listbox"
                          aria-label="BoardGameGeek search results"
                          className="rounded-lg border border-[#E5DACB] bg-white divide-y divide-[#EDE4D8] max-h-56 overflow-y-auto"
                        >
                          {bggResults.map((r) => (
                            <button
                              key={r.bgg_id}
                              type="button"
                              role="option"
                              aria-selected={false}
                              disabled={bggLookingUp}
                              onClick={() => void lookupBgg(String(r.bgg_id))}
                              className="w-full text-left px-3 py-2 flex items-center gap-2.5 hover:bg-[#FBF7F1] transition-colors disabled:opacity-50"
                            >
                              <GameThumb title={r.title} imageUrl={r.image_url} size="sm" />
                              <div className="min-w-0 flex-1">
                                <div className="text-sm font-semibold text-[#1A1A1A] truncate">{r.title}</div>
                                <div className="text-xs text-[#5E574C]">
                                  {r.year_published ?? 'Year unknown'}
                                  {r.type === 'boardgameexpansion' ? ' · Expansion' : ''}
                                </div>
                              </div>
                            </button>
                          ))}
                        </div>
                      ) : (
                        <p className="text-xs text-[#5E574C]">
                          No BoardGameGeek results for “{bggQuery.trim()}”. You can still paste a BGG link or fill the fields manually.
                        </p>
                      )
                    ) : bggSearchConfigured === false ? (
                      <div className="space-y-2">
                        {localMatches.length > 0 && (
                          <div className="space-y-1">
                            <div className="text-[11px] font-semibold uppercase tracking-wide text-[#5E574C]">
                              Already in BGC library · tap to copy details
                            </div>
                            <div className="rounded-lg border border-[#E5DACB] bg-white divide-y divide-[#EDE4D8]">
                              {localMatches.map((g) => (
                                <button
                                  key={g.id}
                                  type="button"
                                  onClick={() => copyFromExisting(g)}
                                  className="w-full text-left px-3 py-2 flex items-center gap-2.5 hover:bg-[#FBF7F1] transition-colors"
                                >
                                  <GameThumb title={g.title} imageUrl={g.image_url} size="sm" />
                                  <div className="min-w-0 flex-1">
                                    <div className="text-sm font-semibold text-[#1A1A1A] truncate">{g.title}</div>
                                    <div className="text-xs text-[#5E574C]">
                                      {g.player_count ? `${g.player_count} players` : '—'}
                                      {g.play_time ? ` · ${g.play_time} min` : ''}
                                      {g.bgg_id ? ' · BGG linked' : ''}
                                    </div>
                                  </div>
                                </button>
                              ))}
                            </div>
                          </div>
                        )}

                        <div className="rounded-lg border border-[#E5DACB] bg-white p-2.5 flex flex-col sm:flex-row sm:items-center gap-2 justify-between">
                          <p className="text-xs text-[#5E574C]">
                            Find it on BoardGameGeek, copy its page link, and paste it above to autofill everything.
                          </p>
                          <Button variant="outline" size="sm" asChild className="shrink-0">
                            <a
                              href={bggExternalSearchUrl(bggQuery)}
                              target="_blank"
                              rel="noopener noreferrer"
                            >
                              Search “{bggQuery.trim()}” on BGG
                              <ExternalLink className="w-3.5 h-3.5 ml-1.5" />
                            </a>
                          </Button>
                        </div>
                      </div>
                    ) : null}
                  </div>
                )}

                {!bggQuery.trim() && (
                  <p className="text-xs text-[#5E574C]">
                    Paste a BoardGameGeek link (e.g. boardgamegeek.com/boardgame/295947/cascadia) or type a title to pull box art, players, play time, rating and weight automatically.
                  </p>
                )}
              </div>
            )}

            {existingCopies.length > 0 && (
              <div className="rounded-lg bg-[#FEF3C7] border border-[#F59E0B]/40 px-3 py-2 text-xs text-[#78350F]">
                Already in BGC library ({existingCopies.length} {existingCopies.length === 1 ? 'copy' : 'copies'}
                {existingCopies.some((c) => c.owned_by)
                  ? `: ${[...new Set(existingCopies.map((c) => c.owned_by || 'BGC'))].join(', ')}`
                  : ''}
                ). Saving adds another copy.
              </div>
            )}
          </div>

          {field('title', 'Title', (
            <Input
              value={form.title ?? ''}
              onChange={(e) => set('title', e.target.value)}
              placeholder="e.g. Cascadia"
            />
          ))}
          <div className="grid grid-cols-2 gap-3">
            {field('player_count', 'Players', (
              <Input
                placeholder="e.g. 2-6"
                value={form.player_count ?? ''}
                onChange={(e) => {
                  const v = e.target.value;
                  set('player_count', (v === '' ? null : v) as Game['player_count']);
                }}
              />
            ))}
            {field('play_time', 'Play time (min)', (
              <Input
                placeholder="e.g. 30-60"
                value={form.play_time ?? ''}
                onChange={(e) => {
                  const v = e.target.value;
                  set('play_time', (v === '' ? null : v) as Game['play_time']);
                }}
              />
            ))}
            {field('avg_rating', 'BGG rating', (
              <NumberInput
                value={form.avg_rating ?? null}
                onChange={(n) => set('avg_rating', n)}
                aria-label="Avg rating"
              />
            ))}
            {field('weight', 'BGG weight', (
              <NumberInput
                value={form.weight ?? null}
                onChange={(n) => set('weight', n)}
                aria-label="Weight"
              />
            ))}
          </div>

          <div className="border-t border-[#E5DACB] pt-4 space-y-3">
            <div className="fr-lbl">Admins only (never on website)</div>
            <div className="grid grid-cols-2 gap-3">
              {field('owned_by', 'Owned by', (
                <>
                  <Input
                    list="bgc-owners"
                    placeholder="BGC or member name"
                    value={form.owned_by ?? ''}
                    onChange={(e) => set('owned_by', e.target.value || null)}
                  />
                  <datalist id="bgc-owners">
                    {SUGGESTED_OWNERS.map((o) => <option key={o} value={o} />)}
                  </datalist>
                </>
              ))}
              {field('currently_with', 'Has it now (blank = shelf)', (
                <>
                  <Input
                    list="bgc-holders"
                    placeholder="Leave blank for shelf"
                    value={form.currently_with ?? ''}
                    onChange={(e) => set('currently_with', e.target.value || null)}
                  />
                  <datalist id="bgc-holders">
                    {SUGGESTED_HOLDERS.map((o) => <option key={o} value={o} />)}
                  </datalist>
                </>
              ))}
            </div>
            {field('notes', 'Notes', (
              <Textarea
                value={form.notes ?? ''}
                onChange={(e) => set('notes', e.target.value || null)}
                placeholder="e.g. Sleeved · missing 1 red cube"
                rows={2}
                maxLength={1000}
              />
            ))}
          </div>

          <div className="rounded-xl border border-[#E5DACB] bg-[#FBF7F1] p-3.5">
            <div className="fr-lbl mb-2">Auto-derived for website filters</div>
            <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-sm">
              <dt className="text-[#5E574C]">Max players</dt>
              <dd className="font-semibold text-[#1A1A1A]">{derived.max_players ?? '—'}</dd>
              <dt className="text-[#5E574C]">Complexity</dt>
              <dd className="font-semibold text-[#1A1A1A]">{derived.complexity || '—'}</dd>
              <dt className="text-[#5E574C]">Max play time</dt>
              <dd className="font-semibold text-[#1A1A1A]">{derived.max_play_time ? `${derived.max_play_time} min` : '—'}</dd>
              <dt className="text-[#5E574C]">Length</dt>
              <dd className="font-semibold text-[#1A1A1A]">{derived.length || '—'}</dd>
              {form.year_published && (
                <>
                  <dt className="text-[#5E574C]">Published</dt>
                  <dd className="font-semibold text-[#1A1A1A]">{form.year_published}</dd>
                </>
              )}
            </dl>
          </div>
        </div>
      )}
    </FormDrawer>
  );
}
