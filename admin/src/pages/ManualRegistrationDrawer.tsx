import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { MessageCircle } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Checkbox } from '@/components/ui/checkbox';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { FormDrawer } from '@/components/FormDrawer';
import { PaymentDetailsFields, type PaymentDetailsValue } from '@/components/PaymentDetailsFields';
import { InitialsAvatar } from '@/components/fr';
import { fetchAdmin, showApiError, ApiError } from '@/lib/api';
import { validateManualRegistration, type ValidationErrors } from '@/lib/validation';
import { formatEventDateLabel } from '@/lib/eventDate';
import { whatsappDirectUrl } from '@/lib/whatsapp';
import { toast } from 'sonner';
import type { Event, CustomQuestion, FinanceAccount, FinanceCategory, CommunityHost } from '@/lib/types';
import { useWhoAmI } from '@/lib/whoami';

/** "Active Pathfinder · 1 free tag-along left · covers up to ₹1,000 a seat" */
function membershipSummary(m: NonNullable<PhoneLookup['membership']>): string {
  const name = m.label || (m.tier ? m.tier.charAt(0).toUpperCase() + m.tier.slice(1) : 'Guild Path');
  const parts = [`Active ${name}`];
  const b = m.benefits;
  if (b) {
    if (b.event_discount_percent < 100) parts.push(`${b.event_discount_percent}% off their seat`);
    if (b.tag_along.kind === 'allowance') {
      const n = b.tag_along.remaining;
      parts.push(n === 0 ? 'no free tag-alongs' : `${n} free tag-along${n === 1 ? '' : 's'} left`);
    } else {
      parts.push(`${b.tag_along.percent}% off a second seat`);
    }
    if (b.seat_discount_cap !== null) parts.push(`covers up to ₹${b.seat_discount_cap.toLocaleString('en-IN')} a seat`);
  } else {
    parts.push(`${m.plus_ones_remaining} free tag-along${m.plus_ones_remaining === 1 ? '' : 's'} left`);
  }
  return parts.join(' · ');
}

interface PhoneLookup {
  user: { found: boolean; name: string | null; email: string | null; is_community_host?: boolean };
  membership?: {
    isMember: boolean;
    tier: string | null;
    discount: string | null;
    plus_ones_remaining: number;
    label?: string | null;
    benefits?: {
      event_discount_percent: number;
      seat_discount_cap: number | null;
      tag_along: { kind: 'allowance'; remaining: number } | { kind: 'second_seat'; percent: number };
    } | null;
  };
  existing_seats_for_event: number;
  replay_pass?: { has_pass: boolean; edition_name: string | null; already_claimed?: boolean } | null;
  credit_balance?: number;
}

interface ReplayPassCheck {
  has_pass: boolean;
  edition_name: string | null;
  already_claimed: boolean;
}

const LAST_EVENT_KEY = 'admin.manualReg.lastEventId';

interface Companion {
  phone: string;
  status: 'idle' | 'checking' | 'pass' | 'no_pass' | 'claimed';
  editionName: string | null;
}

function phoneDigits(value: string): string | null {
  const match = value.replace(/[\s\-()]/g, '').match(/^(?:\+?91)?(\d{10})$/);
  return match ? match[1] : null;
}

function companionNote(companion: Companion): string | null {
  if (!phoneDigits(companion.phone)) {
    return companion.phone.trim() ? 'Needs a 10-digit mobile number' : null;
  }
  if (companion.status === 'checking') return 'Checking…';
  if (companion.status === 'pass') {
    return `Holds a ${companion.editionName || 'REPLAY'} pass — this seat is free.`;
  }
  if (companion.status === 'claimed') {
    return 'This pass has already covered a seat on this event — this seat pays full price.';
  }
  if (companion.status === 'no_pass') return 'No confirmed pass on this number — full price applies.';
  return null;
}

interface Props {
  mode?: 'manual' | 'host';
}

type Overrides = { allow_overbook?: boolean; allow_clash?: boolean };

interface Warning {
  message: string;
  overrides: Overrides;
}

type AdminPaymentChoice = 'razorpay_link' | 'manual_upi' | 'pending_no_link';

export default function ManualRegistrationDrawer({ mode = 'manual' }: Props) {
  const isHostMode = mode === 'host';
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const who = useWhoAmI();
  const isGuest = who?.role === 'guest';
  const guestEvents = who?.events ?? [];

  const [events, setEvents] = useState<Event[]>([]);
  const [eventId, setEventId] = useState('');
  const [name, setName] = useState(() => searchParams.get('name') || '');
  const [phone, setPhone] = useState(() => searchParams.get('phone') || '');
  const [email, setEmail] = useState(() => searchParams.get('email') || '');
  const [seats, setSeats] = useState<number>(() => {
    const raw = parseInt(searchParams.get('seats') || '', 10);
    return Number.isFinite(raw) && raw >= 1 && raw <= 20 ? raw : 1;
  });
  // Four Rooms: Razorpay link is the default for full admins; UPI by hand is rare.
  const [paymentChoice, setPaymentChoice] = useState<AdminPaymentChoice>(() =>
    isGuest ? 'manual_upi' : 'razorpay_link',
  );
  const [guestStatus, setGuestStatus] = useState<'pending' | 'confirmed'>('confirmed');
  const [customAnswers, setCustomAnswers] = useState<Record<string, string | boolean>>({});
  const [lookup, setLookup] = useState<PhoneLookup | null>(null);
  const [companions, setCompanions] = useState<Companion[]>([]);
  const [saving, setSaving] = useState(false);
  const [showErrors, setShowErrors] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  const [capacityWarning, setCapacityWarning] = useState<Warning | null>(null);
  const [clashWarning, setClashWarning] = useState<Warning | null>(null);
  const [hosts, setHosts] = useState<CommunityHost[]>([]);
  const [hostId, setHostId] = useState('');
  const [createdLink, setCreatedLink] = useState<{ url: string; amount: number } | null>(null);
  const [financeAccounts, setFinanceAccounts] = useState<FinanceAccount[]>([]);
  const [paymentDetails, setPaymentDetails] = useState<PaymentDetailsValue>({
    payment_account_id: '',
    paid_at: new Date().toISOString().slice(0, 10),
    payment_method: 'upi',
  });
  const [initial, setInitial] = useState<{
    eventId: string;
    name: string;
    phone: string;
    email: string;
    seats: number;
    customAnswers: Record<string, string | boolean>;
  } | null>(null);

  const autoLookedUpRef = useRef(false);

  const paymentStatus: 'pending' | 'confirmed' = isHostMode
    ? 'confirmed'
    : isGuest
      ? guestStatus
      : paymentChoice === 'manual_upi'
        ? 'confirmed'
        : 'pending';

  const createPaymentLink = !isHostMode && !isGuest && paymentChoice === 'razorpay_link';

  useEffect(() => {
    const urlEvent = searchParams.get('event_id') || searchParams.get('event');
    const urlPhone = searchParams.get('phone') || '';
    const urlName = searchParams.get('name') || '';
    const urlEmail = searchParams.get('email') || '';
    const parsedSeats = parseInt(searchParams.get('seats') || '', 10);
    const urlSeats = Number.isFinite(parsedSeats) && parsedSeats >= 1 && parsedSeats <= 20 ? parsedSeats : 1;

    if (isGuest) {
      const evts = (guestEvents as unknown as Event[]).filter((e) => !e.externally_managed);
      setEvents(evts);
      const startEventId = (urlEvent && evts.some((e) => e.id === urlEvent) ? urlEvent : evts[0]?.id) ?? '';
      setEventId(startEventId);
      setInitial({ eventId: startEventId, name: urlName, phone: urlPhone, email: urlEmail, seats: urlSeats, customAnswers: {} });
      return;
    }

    fetchAdmin<{ events: Event[] }>('/api/admin/events')
      .then((r) => {
        const bgcManagedEvents = r.events.filter((e) => !e.externally_managed);
        setEvents(bgcManagedEvents);
        const remembered = typeof window !== 'undefined' ? localStorage.getItem(LAST_EVENT_KEY) : null;
        let startEventId = '';
        if (urlEvent && bgcManagedEvents.some((e) => e.id === urlEvent)) {
          startEventId = urlEvent;
        } else if (remembered && bgcManagedEvents.some((e) => e.id === remembered)) {
          startEventId = remembered;
        } else {
          const upcoming = bgcManagedEvents
            .filter((e) => Date.parse(e.ends_at ?? e.date) >= Date.now())
            .sort((a, b) => Date.parse(a.date) - Date.parse(b.date));
          startEventId = upcoming[0]?.id ?? '';
        }
        setEventId(startEventId);
        setInitial({ eventId: startEventId, name: urlName, phone: urlPhone, email: urlEmail, seats: urlSeats, customAnswers: {} });
      })
      .catch(showApiError);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isGuest, guestEvents.length]);

  // Auto-run phone lookup if ?phone= was passed in URL
  useEffect(() => {
    if (isHostMode || autoLookedUpRef.current) return;
    if (!eventId || !phoneDigits(phone)) return;
    autoLookedUpRef.current = true;
    runPhoneLookup(phone, eventId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [eventId, phone, isHostMode]);

  useEffect(() => {
    if (!isHostMode || isGuest) return;
    fetchAdmin<{ hosts: CommunityHost[] }>('/api/admin/community-hosts')
      .then((r) => {
        setHosts(r.hosts);
        const fromUrl = searchParams.get('host');
        const start = fromUrl && r.hosts.some((h) => h.id === fromUrl) ? fromUrl : '';
        if (start) pickHost(start, r.hosts);
      })
      .catch(showApiError);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isHostMode, isGuest]);

  useEffect(() => {
    if (isGuest || isHostMode) return;
    fetchAdmin<{ accounts: FinanceAccount[]; categories: FinanceCategory[] }>('/api/admin/finance/bootstrap')
      .then((data) => {
        setFinanceAccounts(data.accounts);
        const remembered = localStorage.getItem('admin.finance.lastAccountId');
        const account = data.accounts.find((item) => item.is_active && item.id === remembered)
          || data.accounts.find((item) => item.is_active && item.is_default);
        if (account) {
          setPaymentDetails((current) => ({ ...current, payment_account_id: account.id }));
        }
      })
      .catch(showApiError);
  }, [isGuest, isHostMode]);

  const event = events.find((e) => e.id === eventId);
  const customQuestions: CustomQuestion[] = (event?.custom_questions || []) as CustomQuestion[];
  const wantsCompanions = !isHostMode && !!event?.replay_pass_free;

  useEffect(() => {
    const wanted = wantsCompanions ? Math.max(0, seats - 1) : 0;
    setCompanions((prev) => {
      if (prev.length === wanted) return prev;
      if (prev.length > wanted) return prev.slice(0, wanted);
      return [
        ...prev,
        ...Array.from({ length: wanted - prev.length }, () => ({
          phone: '', status: 'idle' as const, editionName: null,
        })),
      ];
    });
  }, [seats, wantsCompanions]);

  async function checkCompanion(index: number) {
    const digits = phoneDigits(companions[index]?.phone || '');
    if (!digits || !eventId) return;
    setCompanions((prev) => prev.map((c, i) => (i === index ? { ...c, status: 'checking' } : c)));
    try {
      const r = await fetchAdmin<ReplayPassCheck>('/api/replay-pass-check', {
        method: 'POST',
        body: JSON.stringify({ phone: digits, event_id: eventId }),
      });
      setCompanions((prev) =>
        prev.map((c, i) =>
          i === index && phoneDigits(c.phone) === digits
            ? {
                ...c,
                status: r.has_pass ? (r.already_claimed ? 'claimed' : 'pass') : 'no_pass',
                editionName: r.edition_name,
              }
            : c,
        ),
      );
    } catch {
      setCompanions((prev) =>
        prev.map((c, i) => (i === index ? { ...c, status: 'no_pass', editionName: null } : c)),
      );
    }
  }

  const companionPhones: string[] = [];
  const seenCompanionDigits = new Set<string>([phoneDigits(phone) || '']);
  for (const c of companions) {
    const digits = phoneDigits(c.phone);
    if (!digits || seenCompanionDigits.has(digits)) continue;
    seenCompanionDigits.add(digits);
    companionPhones.push(digits);
  }
  const companionsCovered = companions.filter(
    (c, i) => c.status === 'pass' && companionPhones.includes(phoneDigits(c.phone) || `x${i}`),
  ).length;

  const errors: ValidationErrors = useMemo(() => {
    const base = validateManualRegistration({ event_id: eventId, name, phone, email, seats, email_required: !!event?.is_online });
    if (!isHostMode) return base;

    const out: ValidationErrors = { event_id: base.event_id, seats: base.seats };
    if (!hostId) out.host_id = 'Please pick a community host.';
    else if (event?.is_online && base.email) out.host_id = 'This host has no email. Add one on their People page first, because the joining link is sent by email.';
    for (const q of customQuestions) {
      if (!q.required) continue;
      const a = customAnswers[q.id];
      const answered = typeof a === 'boolean' ? a : a !== undefined && String(a ?? '').trim() !== '';
      if (!answered) out[`cq_${q.id}`] = `Please answer "${q.label}".`;
    }
    for (const k of Object.keys(out)) if (!out[k]) delete out[k];
    return out;
  }, [eventId, event?.is_online, name, phone, email, seats, isHostMode, hostId, customQuestions, customAnswers]);
  const errorCount = Object.keys(errors).length;

  const dirty =
    !!initial && (
      initial.eventId !== eventId ||
      initial.name !== name ||
      initial.phone !== phone ||
      initial.email !== email ||
      initial.seats !== seats ||
      JSON.stringify(initial.customAnswers) !== JSON.stringify(customAnswers)
    );

  function pickHost(id: string, roster: CommunityHost[] = hosts) {
    const host = roster.find((h) => h.id === id);
    setHostId(id);
    setName(host?.name || '');
    setPhone(host?.phone || '');
    setEmail(host?.email || '');
  }

  function pickEvent(v: string) {
    setEventId(v);
    if (v && typeof window !== 'undefined') localStorage.setItem(LAST_EVENT_KEY, v);
    setInitial((prev) => (prev ? { ...prev, eventId: v } : prev));
    if (!isHostMode && phoneDigits(phone)) {
      runPhoneLookup(phone, v);
    }
  }

  async function runPhoneLookup(phoneVal: string, targetEventId: string) {
    if (!phoneVal || phoneVal.replace(/\D/g, '').length < 10) return;
    try {
      const r = await fetchAdmin<PhoneLookup>('/api/admin/lookup-phone', {
        method: 'POST',
        body: JSON.stringify({ phone: phoneVal, event_id: targetEventId }),
      });
      setLookup(r);
      if (r.user.found) {
        if (r.user.name && !name) setName(r.user.name);
        if (r.user.email && !email) setEmail(r.user.email);
      }
    } catch (e) {
      showApiError(e);
    }
  }

  function close() {
    if (isGuest) {
      navigate('/');
      return;
    }
    navigate('/bookings');
  }

  function save() {
    setShowErrors(true);
    if (errorCount > 0) {
      const first = Object.keys(errors)[0];
      const el = document.getElementById(`field-${first}`);
      el?.scrollIntoView({ block: 'center', behavior: 'smooth' });
      el?.focus();
      return;
    }
    submit({});
  }

  async function submit(overrides: Overrides) {
    setSaving(true);
    setServerError(null);
    try {
      const result = await fetchAdmin<{ total_amount?: number; payment_link_url?: string | null }>('/api/admin/registrations/manual', {
        method: 'POST',
        body: JSON.stringify({
          event_id: eventId,
          name,
          phone,
          email,
          seats,
          payment_status: paymentStatus,
          custom_answers: customAnswers,
          ...overrides,
          ...(companionPhones.length > 0 ? { companion_phones: companionPhones } : {}),
          ...(isHostMode ? { is_community_host: true } : {}),
          ...(!isHostMode && paymentStatus === 'confirmed' && !isGuest ? paymentDetails : {}),
          ...(!isHostMode && createPaymentLink ? { create_payment_link: true } : {}),
        }),
      });
      setCapacityWarning(null);
      setClashWarning(null);
      if (result.payment_link_url) {
        toast.success('Booked in with Razorpay payment link');
        setCreatedLink({ url: result.payment_link_url, amount: result.total_amount ?? 0 });
        return;
      }
      toast.success(isHostMode ? 'Community host added to the event' : 'Booking saved');
      close();
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        const data = err.data as { capacity_exceeded?: boolean; clash_detected?: boolean } | null;
        if (data?.clash_detected) {
          setClashWarning({ message: err.message, overrides });
          return;
        }
        if (data?.capacity_exceeded) {
          setCapacityWarning({ message: err.message, overrides });
          return;
        }
      }
      setServerError(err instanceof Error ? err.message : 'Something went wrong.');
    } finally {
      setSaving(false);
    }
  }

  function field(key: string, label: string, control: React.ReactNode) {
    const err = showErrors ? errors[key] : undefined;
    return (
      <div id={`field-${key}`} key={`field-${key}`} className="space-y-1.5">
        <Label className={err ? 'text-[#991B1B]' : 'text-[#1A1A1A] font-medium'}>{label}</Label>
        {control}
        {err && <div className="text-xs text-[#991B1B] mt-1">{err}</div>}
      </div>
    );
  }

  // Rough pre-discount preview (exact Guild/credit/option math still runs server-side)
  const baseSeatPrice = event?.price ?? 0;
  const grossPreview = baseSeatPrice * seats;
  const firstName = (name.trim().split(/\s+/)[0]) || 'this person';

  const saveLabel = isHostMode
    ? 'Add host to event'
    : !isGuest && paymentChoice === 'razorpay_link' && grossPreview > 0
      ? 'Book and send link'
      : 'Save booking';

  const waShareMsg = createdLink?.url
    ? `Hi ${name || 'there'}! Here is your BGC payment link for ${event?.name || 'the event'}${createdLink.amount > 0 ? ` (₹${createdLink.amount.toLocaleString('en-IN')})` : ''}: ${createdLink.url}`
    : '';
  const waDirectLink = phone ? whatsappDirectUrl(phone, waShareMsg) : null;

  return (
    <FormDrawer
      open
      title={isHostMode ? 'Add community host to event' : 'Book someone in'}
      subtitle={isHostMode ? 'Free host seat · counts toward capacity' : 'Phone first: we fill in what we know'}
      dirty={dirty}
      saving={saving}
      saveLabel={saveLabel}
      onCancel={close}
      onSave={save}
      errorCount={showErrors ? errorCount : 0}
      errorMessage={serverError}
    >
      <div className="space-y-4">
        {!isHostMode && field('phone', 'Phone number', (
          <Input
            type="tel"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            onBlur={() => runPhoneLookup(phone, eventId)}
            placeholder="10-digit mobile number"
            className="h-11 text-base"
          />
        ))}

        {/* Teal person card when found */}
        {!isHostMode && lookup?.user.found && (
          <div className="fr-card-teal p-3.5 flex items-center gap-3">
            <InitialsAvatar name={lookup.user.name || phone} tone="teal" size="md" />
            <div className="min-w-0 flex-1">
              <div className="font-semibold text-[#1A1A1A] truncate">
                {lookup.user.name || 'Known player'}
              </div>
              <div className="text-xs text-[#2D6E64] space-x-1.5">
                <span>
                  {lookup.membership?.isMember
                    ? membershipSummary(lookup.membership)
                    : 'No Guild'}
                </span>
                <span>·</span>
                <span>₹{(lookup.credit_balance ?? 0).toLocaleString('en-IN')} credit</span>
                {lookup.existing_seats_for_event > 0 && (
                  <>
                    <span>·</span>
                    <span className="font-semibold">
                      Already holds {lookup.existing_seats_for_event} seat{lookup.existing_seats_for_event === 1 ? '' : 's'}
                    </span>
                  </>
                )}
              </div>
            </div>
          </div>
        )}

        {field('event_id', 'Event', (
          <Select value={eventId} onValueChange={pickEvent} disabled={isGuest && guestEvents.length <= 1}>
            <SelectTrigger className="h-11 bg-white border-[#CDBFA9]">
              <SelectValue placeholder="Pick an event" />
            </SelectTrigger>
            <SelectContent>
              {events.map((e) => (
                <SelectItem key={e.id} value={e.id}>
                  {e.name} — {formatEventDateLabel(e)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ))}

        {isHostMode && (
          <>
            {field('host_id', 'Community host', (
              <Select value={hostId} onValueChange={(v) => pickHost(v)}>
                <SelectTrigger className="h-11 bg-white border-[#CDBFA9]">
                  <SelectValue placeholder="Pick a host" />
                </SelectTrigger>
                <SelectContent>
                  {hosts.map((h) => (
                    <SelectItem key={h.id} value={h.id}>
                      {h.name || h.phone}
                      {h.sessions_hosted > 0 ? ` — ${h.sessions_hosted} hosted` : ''}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ))}
            {hosts.length === 0 && (
              <div className="text-xs rounded-xl bg-[#FEF3C7] text-[#78350F] border border-[#E7C68E] p-3">
                No community hosts yet. Add one on the Community hosts page first.
              </div>
            )}
            {hostId && (
              <div className="fr-card-teal p-3 text-xs text-[#1F5048]">
                Free host seat — takes {seats} spot{seats === 1 ? '' : 's'} of capacity,
                nothing to pay, and their Guild perks and store credit stay untouched.
              </div>
            )}
          </>
        )}

        {!isHostMode && lookup?.replay_pass?.has_pass && (
          <div className="fr-card-teal p-3 text-xs text-[#1F5048]">
            Holds a {lookup.replay_pass.edition_name || 'REPLAY'} pass — their own seat is free on this event.
          </div>
        )}
        {!isHostMode && lookup && event?.replay_pass_free && lookup.replay_pass?.has_pass === false && (
          <div className="rounded-xl border border-[#E5DACB] bg-[#F5EFE5] p-3 text-xs text-[#5E574C]">
            No confirmed {lookup.replay_pass.edition_name || 'REPLAY'} pass for this number — full price applies.
          </div>
        )}
        {!isHostMode && lookup && !lookup.membership?.isMember && event?.guild_path_exclusive && (
          <div className="rounded-xl bg-[#FEF3C7] text-[#78350F] border border-[#E7C68E] p-3 text-xs">
            This event is Guild Path exclusive and this person is not a current member. You can still book them in, or sell a Guild plan first.
          </div>
        )}

        {!isHostMode && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {field('name', 'Name', (
              <Input value={name} onChange={(e) => setName(e.target.value)} className="h-11" />
            ))}
            {field('email', event?.is_online ? 'Email' : 'Email (optional)', (
              <Input value={email} onChange={(e) => setEmail(e.target.value)} className="h-11" />
            ))}
          </div>
        )}

        {field('seats', 'Seats', (
          <div className="inline-flex items-center rounded-xl border border-[#CDBFA9] bg-white overflow-hidden">
            <button
              type="button"
              aria-label="One fewer seat"
              onClick={() => setSeats((s) => Math.max(1, s - 1))}
              className="w-12 h-11 flex items-center justify-center text-xl font-semibold text-[#1A1A1A] hover:bg-[#F5EFE5] transition-colors"
            >
              −
            </button>
            <span className="sg w-14 text-center text-xl font-bold text-[#1A1A1A] tabular-nums">
              {seats}
            </span>
            <button
              type="button"
              aria-label="One more seat"
              onClick={() => setSeats((s) => s + 1)}
              className="w-12 h-11 flex items-center justify-center text-xl font-semibold text-[#1A1A1A] hover:bg-[#F5EFE5] transition-colors"
            >
              +
            </button>
          </div>
        ))}

        {companions.length > 0 && (
          <div className="rounded-2xl border border-[#E5DACB] bg-[#F5EFE5]/60 p-3.5 space-y-2.5">
            <div className="text-sm font-semibold text-[#1A1A1A]">Other REPLAY pass holders in this booking</div>
            <div className="text-xs text-[#5E574C]">
              Add the number linked to each pass and that seat is free too. Leave blank for anyone without a pass.
            </div>
            {companions.map((companion, i) => (
              <div key={i}>
                <Input
                  value={companion.phone}
                  onChange={(e) =>
                    setCompanions((prev) =>
                      prev.map((c, idx) =>
                        idx === i ? { phone: e.target.value, status: 'idle', editionName: null } : c,
                      ),
                    )
                  }
                  onBlur={() => checkCompanion(i)}
                  placeholder={`Seat ${i + 2} — 10-digit number (optional)`}
                />
                {companionNote(companion) && (
                  <div className="text-xs text-[#5E574C] mt-1">{companionNote(companion)}</div>
                )}
              </div>
            ))}
            {companionsCovered > 0 && (
              <div className="fr-card-teal p-2.5 text-xs text-[#1F5048]">
                {companionsCovered} companion seat{companionsCovered === 1 ? '' : 's'} covered by a REPLAY pass.
              </div>
            )}
          </div>
        )}

        {customQuestions.length > 0 && (
          <div className="space-y-3 pt-3 border-t border-[#E5DACB]">
            <div className="fr-lbl">Event questions</div>
            {customQuestions.map((q) => field(`cq_${q.id}`, `${q.label}${q.required ? ' *' : ''}`, (
              <>
                {q.type === 'text' && (
                  <Input
                    value={(customAnswers[q.id] as string) || ''}
                    onChange={(e) => setCustomAnswers({ ...customAnswers, [q.id]: e.target.value })}
                  />
                )}
                {q.type === 'checkbox' && (
                  <label className="flex items-center gap-2.5 mt-1 cursor-pointer">
                    <Checkbox
                      checked={!!customAnswers[q.id]}
                      onCheckedChange={(c) => setCustomAnswers({ ...customAnswers, [q.id]: !!c })}
                    />
                    <span className="text-sm text-[#1A1A1A]">Yes</span>
                  </label>
                )}
                {q.type === 'radio' && (q.options?.length ?? 0) <= 5 ? (
                  <div className="flex flex-wrap gap-2 pt-0.5">
                    {(q.options || []).map((o) => {
                      const active = customAnswers[q.id] === o.value;
                      return (
                        <button
                          key={o.value}
                          type="button"
                          onClick={() => setCustomAnswers({ ...customAnswers, [q.id]: o.value })}
                          className={`px-3.5 py-2 rounded-full text-sm font-semibold border transition-colors ${
                            active
                              ? 'bg-[#1A1A1A] text-[#FFF8F0] border-[#1A1A1A]'
                              : 'bg-white text-[#1A1A1A] border-[#CDBFA9] hover:bg-[#F5EFE5]'
                          }`}
                        >
                          {o.value}
                          {typeof o.price === 'number' ? ` · ₹${o.price}` : ''}
                        </button>
                      );
                    })}
                  </div>
                ) : (q.type === 'select' || q.type === 'radio') ? (
                  <Select
                    value={(customAnswers[q.id] as string) || ''}
                    onValueChange={(v) => setCustomAnswers({ ...customAnswers, [q.id]: v })}
                  >
                    <SelectTrigger className="bg-white border-[#CDBFA9]">
                      <SelectValue placeholder="Pick one" />
                    </SelectTrigger>
                    <SelectContent>
                      {(q.options || []).map((o) => (
                        <SelectItem key={o.value} value={o.value}>
                          {o.value}{typeof o.price === 'number' ? ` (₹${o.price})` : ''}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                ) : null}
              </>
            )))}
          </div>
        )}

        {/* Pricing summary */}
        {!isHostMode && event && (
          <div className="fr-card p-3.5 space-y-1.5 text-sm">
            <div className="flex items-center justify-between">
              <span className="text-[#5E574C]">
                {seats} seat{seats === 1 ? '' : 's'} × ₹{baseSeatPrice.toLocaleString('en-IN')}
              </span>
              <span className="sg font-bold text-[#1A1A1A] tabular-nums">
                ₹{grossPreview.toLocaleString('en-IN')}
              </span>
            </div>
            <div className="flex items-center justify-between text-xs">
              <span className="text-[#5E574C]">Guild, REPLAY, store credit</span>
              <span className="text-[#5E574C] font-medium">
                {lookup?.membership?.isMember || (lookup?.credit_balance ?? 0) > 0 || lookup?.replay_pass?.has_pass
                  ? 'Auto-applied on save'
                  : 'None apply'}
              </span>
            </div>
          </div>
        )}

        {/* How are they paying? */}
        {!isHostMode && !isGuest && (
          <div className="space-y-2 pt-1">
            <Label className="text-[#1A1A1A] font-medium">How is {firstName} paying?</Label>
            <div className="space-y-2">
              <button
                type="button"
                role="radio"
                aria-checked={paymentChoice === 'razorpay_link'}
                onClick={() => setPaymentChoice('razorpay_link')}
                className={`w-full text-left rounded-2xl border p-3.5 flex items-start gap-3 transition-colors ${
                  paymentChoice === 'razorpay_link'
                    ? 'bg-white border-[#1A1A1A] ring-1 ring-[#1A1A1A]'
                    : 'bg-white border-[#E5DACB] hover:border-[#CDBFA9]'
                }`}
              >
                <span className="mt-0.5 w-5 h-5 rounded-full border-2 border-[#1A1A1A] flex items-center justify-center shrink-0">
                  {paymentChoice === 'razorpay_link' && <span className="w-2.5 h-2.5 rounded-full bg-[#1A1A1A]" />}
                </span>
                <div>
                  <div className="font-semibold text-[#1A1A1A]">Send a Razorpay link</div>
                  <div className="text-xs text-[#5E574C] mt-0.5">
                    Holds {seats} seat{seats === 1 ? '' : 's'} for 24 hours. Pays from the link on WhatsApp.
                  </div>
                </div>
              </button>

              <button
                type="button"
                role="radio"
                aria-checked={paymentChoice === 'manual_upi'}
                onClick={() => setPaymentChoice('manual_upi')}
                className={`w-full text-left rounded-2xl border p-3.5 flex items-start gap-3 transition-colors ${
                  paymentChoice === 'manual_upi'
                    ? 'bg-white border-[#1A1A1A] ring-1 ring-[#1A1A1A]'
                    : 'bg-white border-[#E5DACB] hover:border-[#CDBFA9]'
                }`}
              >
                <span className="mt-0.5 w-5 h-5 rounded-full border-2 border-[#1A1A1A] flex items-center justify-center shrink-0">
                  {paymentChoice === 'manual_upi' && <span className="w-2.5 h-2.5 rounded-full bg-[#1A1A1A]" />}
                </span>
                <div>
                  <div className="font-semibold text-[#1A1A1A]">Already paid by UPI</div>
                  <div className="text-xs text-[#5E574C] mt-0.5">
                    Rare now. Pick the account and date to record it in the ledger.
                  </div>
                </div>
              </button>

              <button
                type="button"
                role="radio"
                aria-checked={false}
                onClick={() => navigate(`/bookings/host${eventId ? `?event_id=${encodeURIComponent(eventId)}` : ''}`)}
                className="w-full text-left rounded-2xl border border-[#E5DACB] bg-white hover:border-[#CDBFA9] p-3.5 flex items-start gap-3 transition-colors"
              >
                <span className="mt-0.5 w-5 h-5 rounded-full border-2 border-[#CDBFA9] shrink-0" />
                <div>
                  <div className="font-semibold text-[#1A1A1A]">Free host seat</div>
                  <div className="text-xs text-[#5E574C] mt-0.5">
                    For community hosts running a table.
                  </div>
                </div>
              </button>
            </div>

            {paymentChoice === 'manual_upi' && (
              <div className="rounded-2xl border border-[#E5DACB] bg-[#F5EFE5]/60 p-3.5 mt-2">
                <div className="text-sm font-semibold text-[#1A1A1A] mb-2">Payment details</div>
                <PaymentDetailsFields
                  accounts={financeAccounts}
                  value={paymentDetails}
                  onChange={(next) => {
                    setPaymentDetails(next);
                    if (next.payment_account_id) {
                      localStorage.setItem('admin.finance.lastAccountId', next.payment_account_id);
                    }
                  }}
                />
              </div>
            )}
          </div>
        )}

        {!isHostMode && isGuest && field('payment_status', 'Status', (
          <Select value={guestStatus} onValueChange={(v) => setGuestStatus(v as 'pending' | 'confirmed')}>
            <SelectTrigger className="bg-white border-[#CDBFA9]">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="confirmed">Confirmed</SelectItem>
              <SelectItem value="pending">Pending payment</SelectItem>
            </SelectContent>
          </Select>
        ))}
      </div>

      <Dialog open={!!clashWarning} onOpenChange={(o) => { if (!o) setClashWarning(null); }}>
        <DialogContent className="bg-[#FFF8F0] border-[#E5DACB]">
          <DialogHeader>
            <DialogTitle className="sg">Clashes with another event</DialogTitle>
          </DialogHeader>
          <div className="text-sm text-[#5E574C]">
            {clashWarning?.message} People registering themselves are stopped here — only
            add this if they really are meant to hold both.
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setClashWarning(null)} disabled={saving}>Cancel</Button>
            <Button
              onClick={() => submit({ ...clashWarning!.overrides, allow_clash: true })}
              disabled={saving}
            >
              {saving ? 'Booking…' : 'Book anyway'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!createdLink} onOpenChange={(o) => { if (!o) { setCreatedLink(null); close(); } }}>
        <DialogContent className="bg-[#FFF8F0] border-[#E5DACB]">
          <DialogHeader>
            <DialogTitle className="sg">Payment link ready</DialogTitle>
          </DialogHeader>
          <div className="space-y-3 text-sm">
            <p className="text-[#5E574C]">
              Share this 24-hour Razorpay link with <strong className="text-[#1A1A1A]">{name}</strong>
              {createdLink && createdLink.amount > 0 ? ` (₹${createdLink.amount.toLocaleString('en-IN')})` : ''}:
            </p>
            <div className="rounded-xl border border-[#E5DACB] bg-white p-3 font-mono text-xs break-all text-[#1A1A1A]">
              {createdLink?.url}
            </div>
            <div className="flex flex-wrap gap-2">
              {waDirectLink && (
                <a
                  href={waDirectLink}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1.5 rounded-xl bg-[#1A1A1A] text-[#FFF8F0] px-3.5 py-2 text-sm font-semibold hover:bg-[#333333]"
                >
                  <MessageCircle className="w-4 h-4" />
                  Send on WhatsApp
                </a>
              )}
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  if (!createdLink?.url) return;
                  navigator.clipboard?.writeText(createdLink.url).then(() => toast.success('Link copied'));
                }}
              >
                Copy link
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  if (!waShareMsg) return;
                  navigator.clipboard?.writeText(waShareMsg).then(() => toast.success('WhatsApp message copied'));
                }}
              >
                Copy message
              </Button>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => { setCreatedLink(null); close(); }}>Done</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!capacityWarning} onOpenChange={(o) => { if (!o) setCapacityWarning(null); }}>
        <DialogContent className="bg-[#FFF8F0] border-[#E5DACB]">
          <DialogHeader>
            <DialogTitle className="sg">Event is full</DialogTitle>
          </DialogHeader>
          <div className="text-sm text-[#5E574C]">
            {capacityWarning?.message} You can still book them over capacity.
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setCapacityWarning(null)} disabled={saving}>Cancel</Button>
            <Button
              onClick={() => submit({ ...capacityWarning!.overrides, allow_overbook: true })}
              disabled={saving}
            >
              {saving ? 'Booking…' : 'Book anyway'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </FormDrawer>
  );
}
