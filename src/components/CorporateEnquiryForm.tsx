import { useMemo, useState, type FormEvent, type ReactNode } from 'react';
import { getSource } from '../lib/source';
import {
  BUDGETS,
  TEAM_SIZE_MAX,
  TEAM_SIZE_MIN,
  VENUES,
  type Budget,
  type Venue,
} from '../lib/corporate-enquiry-options';

const WORKER_URL = import.meta.env.PUBLIC_WORKER_URL as string | undefined;
const DECK_URL = '/bgc-corporate-deck.pdf';
const WHATSAPP_URL =
  'https://wa.me/919606598024?text=' + encodeURIComponent("Hi! I'd like to plan a corporate event for my team.");

const MONTHS_SHOWN = 12;
const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const IST_OFFSET_MS = (5 * 60 + 30) * 60 * 1000;

type Status = 'idle' | 'submitting' | 'success';

/** The next MONTHS_SHOWN months, starting with the current Bangalore month. */
function upcomingMonths(now = new Date()): { value: string; label: string }[] {
  const ist = new Date(now.getTime() + IST_OFFSET_MS);
  let year = ist.getUTCFullYear();
  let month = ist.getUTCMonth();
  const out: { value: string; label: string }[] = [];
  for (let i = 0; i < MONTHS_SHOWN; i++) {
    out.push({ value: `${year}-${String(month + 1).padStart(2, '0')}`, label: `${MONTHS_SHORT[month]} ${year}` });
    month += 1;
    if (month === 12) { month = 0; year += 1; }
  }
  return out;
}

function cleanPhone(raw: string): string | null {
  const m = raw.replace(/[\s\-()]/g, '').match(/^(?:\+?91)?(\d{10})$/);
  return m ? m[1] : null;
}

function Chip({ selected, onClick, children }: { selected: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      onClick={onClick}
      className={
        'px-4 py-2 rounded-full border-2 border-[#1A1A1A] font-heading font-semibold text-sm transition-colors ' +
        (selected ? 'bg-[#1A1A1A] text-white' : 'bg-white text-[#1A1A1A] hover:bg-[#FFD166]')
      }
    >
      {children}
    </button>
  );
}

export default function CorporateEnquiryForm() {
  const months = useMemo(() => upcomingMonths(), []);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [company, setCompany] = useState('');
  const [teamSize, setTeamSize] = useState('');
  const [month, setMonth] = useState('');
  const [venue, setVenue] = useState<Venue | ''>('');
  const [budget, setBudget] = useState<Budget | ''>('');
  const [message, setMessage] = useState('');
  const [website, setWebsite] = useState(''); // honeypot
  const [status, setStatus] = useState<Status>('idle');
  const [error, setError] = useState('');

  function validate(): string | null {
    if (!name.trim()) return 'Please add your name.';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) return 'That email doesn’t look right. Check for a missing @ or dot.';
    if (!cleanPhone(phone)) return 'Please enter a 10-digit mobile number, like 98450 31207.';
    if (!company.trim()) return 'Please add your company or team name.';
    const size = Number(teamSize);
    if (!Number.isInteger(size) || size < TEAM_SIZE_MIN || size > TEAM_SIZE_MAX) {
      return `Roughly how many people? Enter a number from ${TEAM_SIZE_MIN} to ${TEAM_SIZE_MAX.toLocaleString('en-IN')}.`;
    }
    return null;
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (status === 'submitting') return;
    const problem = validate();
    if (problem) {
      setError(problem);
      return;
    }
    if (!WORKER_URL) {
      setError('The form isn’t available right now. Please message us on WhatsApp instead.');
      return;
    }
    setStatus('submitting');
    setError('');
    try {
      const res = await fetch(`${WORKER_URL}/api/corporate-enquiry`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: name.trim(),
          email: email.trim(),
          phone: cleanPhone(phone),
          company: company.trim(),
          team_size: Number(teamSize),
          preferred_month: month,
          venue: venue || 'not_sure',
          budget_band: budget || 'not_sure',
          message: message.trim(),
          source: getSource(),
          user_agent: typeof navigator !== 'undefined' ? navigator.userAgent : null,
          website,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (!res.ok || !data.ok) {
        setError(data.error || 'Something went wrong. Please try again, or message us on WhatsApp.');
        setStatus('idle');
        return;
      }
      setStatus('success');
    } catch {
      setError('We couldn’t reach our server. Check your connection and try again, or message us on WhatsApp.');
      setStatus('idle');
    }
  }

  if (status === 'success') {
    const first = name.trim().split(/\s+/)[0];
    return (
      <div className="card-brutal p-6 md:p-8" role="status">
        <div className="font-heading font-bold text-3xl leading-tight">Got it, {first}.</div>
        <p className="mt-3 text-[#1A1A1A]/80">
          We’ll get back to you within one working day with ideas for {company.trim()}. We’ve emailed you a copy
          of what you sent.
        </p>
        <div className="mt-6 flex flex-wrap gap-3">
          <a href={DECK_URL} target="_blank" rel="noopener" className="btn btn-black no-underline">
            See the pitch deck
          </a>
          <a href={WHATSAPP_URL} target="_blank" rel="noopener noreferrer" className="btn btn-secondary no-underline">
            WhatsApp us
          </a>
        </div>
      </div>
    );
  }

  return (
    <form onSubmit={handleSubmit} noValidate className="card-brutal p-6 md:p-8 grid gap-5">
      <div className="grid gap-5 md:grid-cols-2">
        <div>
          <label className="label-brutal" htmlFor="ce-name">Your name</label>
          <input id="ce-name" className="input-brutal" value={name} onChange={(e) => setName(e.target.value)}
            autoComplete="name" />
        </div>
        <div>
          <label className="label-brutal" htmlFor="ce-company">Company or team</label>
          <input id="ce-company" className="input-brutal" value={company} onChange={(e) => setCompany(e.target.value)}
            autoComplete="organization" maxLength={120} />
        </div>
        <div>
          <label className="label-brutal" htmlFor="ce-email">Work email</label>
          <input id="ce-email" type="email" className="input-brutal" value={email}
            onChange={(e) => setEmail(e.target.value)} autoComplete="email" inputMode="email" placeholder="you@company.com" />
        </div>
        <div>
          <label className="label-brutal" htmlFor="ce-phone">Phone (WhatsApp)</label>
          <input id="ce-phone" type="tel" className="input-brutal" value={phone}
            onChange={(e) => setPhone(e.target.value)} autoComplete="tel" inputMode="tel" placeholder="98450 31207" />
        </div>
        <div>
          <label className="label-brutal" htmlFor="ce-size">How many people?</label>
          <input id="ce-size" type="number" className="input-brutal" value={teamSize}
            onChange={(e) => setTeamSize(e.target.value)} inputMode="numeric" min={TEAM_SIZE_MIN} max={TEAM_SIZE_MAX}
            placeholder="e.g. 40" />
        </div>
        <div>
          <label className="label-brutal" htmlFor="ce-month">When?</label>
          <select id="ce-month" className="input-brutal" value={month} onChange={(e) => setMonth(e.target.value)}>
            <option value="">Not sure yet</option>
            {months.map((m) => (
              <option key={m.value} value={m.value}>{m.label}</option>
            ))}
          </select>
        </div>
      </div>

      <fieldset>
        <legend className="label-brutal">Where?</legend>
        <div role="radiogroup" className="flex flex-wrap gap-2">
          {VENUES.map((v) => (
            <Chip key={v.value} selected={venue === v.value} onClick={() => setVenue(venue === v.value ? '' : v.value)}>
              {v.label}
            </Chip>
          ))}
        </div>
      </fieldset>

      <fieldset>
        <legend className="label-brutal">Rough budget (optional)</legend>
        <div role="radiogroup" className="flex flex-wrap gap-2">
          {BUDGETS.map((b) => (
            <Chip key={b.value} selected={budget === b.value} onClick={() => setBudget(budget === b.value ? '' : b.value)}>
              {b.label}
            </Chip>
          ))}
        </div>
      </fieldset>

      <div>
        <label className="label-brutal" htmlFor="ce-message">Anything else? (optional)</label>
        <textarea id="ce-message" className="input-brutal" rows={3} maxLength={2000} value={message}
          onChange={(e) => setMessage(e.target.value)}
          placeholder="The occasion, the team, games you love, a date you have in mind…" />
      </div>

      {/* Hidden from people; bots that fill every field get caught here. */}
      <div aria-hidden="true" style={{ position: 'absolute', left: '-10000px', width: 1, height: 1, overflow: 'hidden' }}>
        <label htmlFor="ce-website">Website</label>
        <input id="ce-website" tabIndex={-1} autoComplete="off" value={website} onChange={(e) => setWebsite(e.target.value)} />
      </div>

      {error && (
        <p className="font-semibold text-[#B42318]" role="alert">{error}</p>
      )}

      <div className="flex flex-wrap items-center gap-4">
        <button type="submit" className="btn btn-primary" disabled={status === 'submitting'}>
          {status === 'submitting' ? 'Sending…' : 'Send enquiry →'}
        </button>
        <span className="text-sm text-[#1A1A1A]/70">We reply within one working day. No commitment.</span>
      </div>
    </form>
  );
}
