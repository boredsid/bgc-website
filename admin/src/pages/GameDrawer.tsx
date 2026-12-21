import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { ExternalLink, Link2, Loader2, RefreshCw } from 'lucide-react';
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
import type { BggGameDetail, Game } from '@/lib/types';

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

/** Client-side mirror of worker/src/bgg.ts parseBggRef to validate pasted BGG URLs/IDs. */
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

function bggBrowseUrl(title?: string | null): string {
  const q = (title ?? '').trim();
  if (!q) return 'https://boardgamegeek.com/';
  return `https://boardgamegeek.com/geeksearch.php?action=search&objecttype=boardgame&q=${encodeURIComponent(q)}`;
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

  // Optional BGG link lookup state
  const [bggRef, setBggRef] = useState('');
  const [bggLookingUp, setBggLookingUp] = useState(false);
  const [bggError, setBggError] = useState<string | null>(null);
  const [existingCopies, setExistingCopies] = useState<ExistingCopy[]>([]);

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

  const derived = useMemo(() => {
    const max_players = maxFromRange(form.player_count ?? null);
    const max_play_time = maxFromRange(form.play_time ?? null);
    const complexity = complexityFromWeight(form.weight ?? null);
    const length = lengthFromMinutes(max_play_time);
    return { max_players, max_play_time, complexity, length };
  }, [form.player_count, form.play_time, form.weight]);

  const errors: ValidationErrors = useMemo(
    () =>
      validateGame({
        title: form.title,
        bgg_id: form.bgg_id,
        year_published: form.year_published,
        image_url: form.image_url,
      }),
    [form.title, form.bgg_id, form.year_published, form.image_url],
  );
  const errorCount = Object.keys(errors).length;
  const dirty = useMemo(() => JSON.stringify(form) !== JSON.stringify(initial), [form, initial]);

  const previewImageUrl = useMemo(() => {
    const v = form.image_url?.trim();
    if (!v || !v.startsWith('https://')) return null;
    try {
      new URL(v);
      return v;
    } catch {
      return null;
    }
  }, [form.image_url]);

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
      image_url: detail.image_url ?? (prev.bgg_id === detail.bgg_id ? prev.image_url ?? null : null),
      year_published: detail.year_published ?? (prev.bgg_id === detail.bgg_id ? prev.year_published ?? null : null),
    }));
    const otherCopies = mode === 'edit' && id ? copies.filter((c) => c.id !== id) : copies;
    setExistingCopies(otherCopies);
    setBggRef('');
    setBggError(null);
    toast.success(`Filled from BoardGameGeek: ${detail.title}`);
  }

  async function lookupBgg(refValue: string) {
    const trimmed = refValue.trim();
    if (!trimmed) return;
    if (parseBggRefClient(trimmed) === null) {
      setBggError('Paste a BoardGameGeek link (like https://boardgamegeek.com/boardgame/295947/cascadia) or its numeric ID.');
      return;
    }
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

  async function save() {
    setShowErrors(true);
    if (errorCount > 0) {
      const first = Object.keys(errors)[0];
      const el = document.getElementById(`input-${first}`) ?? document.getElementById(`field-${first}`);
      el?.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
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

  function field(key: string, label: string, control: React.ReactNode, labelRight?: React.ReactNode) {
    const err = showErrors ? errors[key] : undefined;
    return (
      <div id={`field-${key}`} className="space-y-1.5">
        <div className="flex items-center justify-between gap-2">
          <Label htmlFor={`input-${key}`} className={err ? 'text-[#991B1B]' : undefined}>{label}</Label>
          {labelRight}
        </div>
        {control}
        {err && <div className="text-xs text-[#991B1B] mt-1">{err}</div>}
      </div>
    );
  }

  const linkedUrl = bggGameUrl(form.bgg_id);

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
          {/* Optional BoardGameGeek link autofill */}
          <div className="rounded-xl border border-[#E5DACB] bg-[#FBF7F1] p-3.5 space-y-2.5">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <Label htmlFor="bgg-link-input" className="text-xs font-semibold uppercase tracking-wide text-[#5E574C]">
                BoardGameGeek link (optional)
              </Label>
              <div className="flex items-center gap-3">
                {linkedUrl && (
                  <button
                    type="button"
                    disabled={bggLookingUp}
                    onClick={() => void lookupBgg(String(form.bgg_id))}
                    className="inline-flex items-center gap-1 text-xs font-semibold text-[#295947] hover:underline disabled:opacity-50"
                    title="Refresh stats & box art from BoardGameGeek using the current BGG ID"
                  >
                    {bggLookingUp ? <Loader2 className="w-3 h-3 animate-spin" /> : <RefreshCw className="w-3 h-3" />}
                    Refresh from BGG
                  </button>
                )}
                <a
                  href={bggBrowseUrl(form.title)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 text-xs font-semibold text-[#295947] hover:underline"
                >
                  {form.title?.trim() ? `Find “${form.title.trim()}” on BGG` : 'Find on BGG'}
                  <ExternalLink className="w-3 h-3" />
                </a>
              </div>
            </div>

            <div className="flex gap-2">
              <div className="relative flex-1 min-w-0">
                <Link2 className="w-4 h-4 text-[#5E574C] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <Input
                  id="bgg-link-input"
                  value={bggRef}
                  onChange={(e) => {
                    setBggRef(e.target.value);
                    setBggError(null);
                  }}
                  onPaste={(e) => {
                    const pasted = e.clipboardData.getData('text');
                    if (pasted && /boardgamegeek\.com\//i.test(pasted) && parseBggRefClient(pasted)) {
                      e.preventDefault();
                      setBggRef(pasted.trim());
                      void lookupBgg(pasted);
                    }
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && bggRef.trim()) {
                      e.preventDefault();
                      void lookupBgg(bggRef);
                    }
                  }}
                  placeholder="https://boardgamegeek.com/boardgame/295947/cascadia"
                  className="pl-9 bg-white border-[#CDBFA9]"
                />
              </div>
              <Button
                type="button"
                size="sm"
                disabled={bggLookingUp || !bggRef.trim()}
                onClick={() => void lookupBgg(bggRef)}
                className="shrink-0"
              >
                {bggLookingUp ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 mr-1 animate-spin" />
                    Fetching…
                  </>
                ) : (
                  'Fetch details'
                )}
              </Button>
            </div>

            {bggError ? (
              <p className="text-xs text-[#991B1B]" role="alert">{bggError}</p>
            ) : (
              <p className="text-xs text-[#5E574C]">
                Paste a game or expansion link from BoardGameGeek (or its ID) to autofill the fields below — you can edit any field afterwards.
              </p>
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
              id="input-title"
              value={form.title ?? ''}
              onChange={(e) => set('title', e.target.value)}
              placeholder="e.g. Cascadia"
            />
          ))}
          <div className="grid grid-cols-2 gap-3">
            {field('player_count', 'Players', (
              <Input
                id="input-player_count"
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
                id="input-play_time"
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
                id="input-avg_rating"
                value={form.avg_rating ?? null}
                onChange={(n) => set('avg_rating', n)}
                aria-label="Avg rating"
              />
            ))}
            {field('weight', 'BGG weight', (
              <NumberInput
                id="input-weight"
                value={form.weight ?? null}
                onChange={(n) => set('weight', n)}
                aria-label="Weight"
              />
            ))}
            {field('year_published', 'Year published', (
              <NumberInput
                id="input-year_published"
                inputMode="numeric"
                placeholder="e.g. 2021"
                value={form.year_published ?? null}
                onChange={(n) => set('year_published', n)}
                aria-label="Year published"
              />
            ))}
            {field(
              'bgg_id',
              'BGG ID',
              (
                <NumberInput
                  id="input-bgg_id"
                  inputMode="numeric"
                  placeholder="e.g. 295947"
                  value={form.bgg_id ?? null}
                  onChange={(n) => set('bgg_id', n)}
                  aria-label="BGG ID"
                />
              ),
              linkedUrl ? (
                <a
                  href={linkedUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 text-xs font-semibold text-[#295947] hover:underline"
                >
                  Open on BGG
                  <ExternalLink className="w-3 h-3" />
                </a>
              ) : undefined,
            )}
          </div>

          {field(
            'image_url',
            'Image URL',
            (
              <div className="space-y-1.5">
                <div className="flex items-center gap-2.5">
                  <GameThumb title={form.title || 'Game'} imageUrl={previewImageUrl} size="md" />
                  <Input
                    id="input-image_url"
                    inputMode="url"
                    placeholder="https://cf.geekdo-images.com/..."
                    value={form.image_url ?? ''}
                    onChange={(e) => {
                      const v = e.target.value;
                      set('image_url', (v === '' ? null : v) as Game['image_url']);
                    }}
                  />
                </div>
                <p className="text-xs text-[#5E574C]">
                  Box art shown on the website library page. Autofilled from BGG, or paste any https:// image link.
                </p>
              </div>
            ),
            previewImageUrl ? (
              <a
                href={previewImageUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-xs font-semibold text-[#295947] hover:underline"
              >
                Open image
                <ExternalLink className="w-3 h-3" />
              </a>
            ) : undefined,
          )}

          <div className="border-t border-[#E5DACB] pt-4 space-y-3">
            <div className="fr-lbl">Admins only (never on website)</div>
            <div className="grid grid-cols-2 gap-3">
              {field('owned_by', 'Owned by', (
                <>
                  <Input
                    id="input-owned_by"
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
                    id="input-currently_with"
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
                id="input-notes"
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
            </dl>
          </div>
        </div>
      )}
    </FormDrawer>
  );
}
