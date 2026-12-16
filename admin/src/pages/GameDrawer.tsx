import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { FormDrawer } from '@/components/FormDrawer';
import { NumberInput } from '@/components/NumberInput';
import { fetchAdmin, showApiError } from '@/lib/api';
import { validateGame, type ValidationErrors } from '@/lib/validation';
import { toast } from 'sonner';
import type { Game } from '@/lib/types';

interface Props {
  mode: 'create' | 'edit';
  embedded?: boolean;
  gameId?: string;
  onCloseEmbedded?: () => void;
  onSaved?: () => void;
}

const SUGGESTED_OWNERS = ['BGC', 'Siddhant', 'Suranjana', 'Amrit', 'Swapnil'];
const SUGGESTED_HOLDERS = ['Siddhant', 'Suranjana', 'Amrit', 'Swapnil'];

const empty: Partial<Game> = {
  title: '', player_count: '', max_players: null, avg_rating: null, weight: null,
  complexity: '', play_time: '', max_play_time: null, length: '',
  owned_by: '', currently_with: '', notes: '',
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

  useEffect(() => {
    if (mode !== 'edit' || !id) return;
    fetchAdmin<{ game: Game }>(`/api/admin/games/${id}`)
      .then((r) => { setForm(r.game); setInitial(r.game); })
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
            </dl>
          </div>
        </div>
      )}
    </FormDrawer>
  );
}
