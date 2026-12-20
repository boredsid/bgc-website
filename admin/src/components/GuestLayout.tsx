import { Outlet, NavLink } from 'react-router-dom';
import { OfflineBanner } from './OfflineBanner';
import { useWhoAmI } from '@/lib/whoami';

const GUEST_EXPIRY_BUFFER_DAYS = 2;

function formatPartnerAccessEnd(events: Array<{ date?: string; ends_at?: string | null }>): string | null {
  if (events.length === 0) return null;
  let latestMs = 0;
  for (const e of events) {
    const raw = e.ends_at || e.date;
    if (!raw) continue;
    const ms = Date.parse(raw);
    if (Number.isFinite(ms) && ms > latestMs) latestMs = ms;
  }
  if (!latestMs) return null;
  const endMs = latestMs + GUEST_EXPIRY_BUFFER_DAYS * 86400_000;
  const d = new Date(endMs);
  return d.toLocaleDateString('en-IN', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    timeZone: 'Asia/Kolkata',
  });
}

export default function GuestLayout() {
  const who = useWhoAmI();
  const events = who?.events ?? [];
  const primary = events[0] as { name?: string; venue_name?: string | null; date?: string; ends_at?: string | null } | undefined;
  const heading = events.length === 1 && primary?.venue_name
    ? `${primary.venue_name} × BGC`
    : events.length === 1 && primary?.name
      ? `${primary.name} × BGC`
      : 'Partner × BGC';
  const endsLabel = formatPartnerAccessEnd(events as Array<{ date?: string; ends_at?: string | null }>);

  return (
    <div
      className="fixed inset-0 flex flex-col bg-[#FFF8F0] text-[#1A1A1A]"
      style={{ paddingTop: 'env(safe-area-inset-top)' }}
    >
      <OfflineBanner />
      <header className="bg-[#1A1A1A] text-[#FFF8F0] px-4 py-3.5 shrink-0">
        <div className="max-w-3xl mx-auto flex items-start justify-between gap-3">
          <div className="min-w-0 space-y-0.5">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-[13px] font-bold text-[#F9A15A]">Partner view</span>
              <span className="font-semibold text-[15px] text-[#FFF8F0] truncate">{heading}</span>
            </div>
            <div className="text-[13px] text-[#D8CDBD]">
              {endsLabel ? `Access ends ${endsLabel}, 11:59 pm` : who?.email}
            </div>
          </div>
          <a
            href="/cdn-cgi/access/logout"
            className="text-xs font-semibold text-[#D8CDBD] hover:text-[#FFF8F0] underline shrink-0 pt-0.5"
          >
            Sign out
          </a>
        </div>
      </header>

      <nav className="bg-[#F5EFE5] border-b border-[#E5DACB] shrink-0" aria-label="Partner navigation">
        <div className="max-w-3xl mx-auto px-4 flex gap-1">
          <NavLink
            to="/"
            end
            className={({ isActive }) =>
              `px-3.5 py-2.5 text-sm font-semibold border-b-2 transition-colors ${
                isActive ? 'border-[#1A1A1A] text-[#1A1A1A]' : 'border-transparent text-[#5E574C] hover:text-[#1A1A1A]'
              }`
            }
          >
            Guests
          </NavLink>
          <NavLink
            to="/waitlist"
            className={({ isActive }) =>
              `px-3.5 py-2.5 text-sm font-semibold border-b-2 transition-colors ${
                isActive ? 'border-[#1A1A1A] text-[#1A1A1A]' : 'border-transparent text-[#5E574C] hover:text-[#1A1A1A]'
              }`
            }
          >
            Waitlist
          </NavLink>
          <NavLink
            to="/leads"
            className={({ isActive }) =>
              `px-3.5 py-2.5 text-sm font-semibold border-b-2 transition-colors ${
                isActive ? 'border-[#1A1A1A] text-[#1A1A1A]' : 'border-transparent text-[#5E574C] hover:text-[#1A1A1A]'
              }`
            }
          >
            Drop-offs
          </NavLink>
        </div>
      </nav>

      <main
        className="flex-1 overflow-auto px-4 py-5"
        style={{ paddingBottom: 'calc(2.5rem + env(safe-area-inset-bottom))' }}
      >
        <div className="max-w-3xl mx-auto">
          <Outlet />
        </div>
      </main>
    </div>
  );
}
