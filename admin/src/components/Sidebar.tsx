import { Link, NavLink, useLocation } from 'react-router-dom';
import {
  Home,
  Sparkles,
  Calendar,
  Users,
  Wallet,
  BookOpen,
  Search,
  Bell,
  LogOut,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { useSummary } from '@/lib/summary';
import { useWhoAmI } from '@/lib/whoami';

export interface SidebarCounts {
  pending_registration_count?: number;
  pending_guild_count?: number;
}

interface Props {
  onOpenSearch?: () => void;
  onNavigate?: () => void;
}

export default function Sidebar({ onOpenSearch, onNavigate }: Props) {
  const { summary } = useSummary();
  const who = useWhoAmI();
  const { pathname } = useLocation();

  const needsTotal = summary?.needs_you?.total ?? 0;
  const peopleNeeds = (summary?.needs_you?.rooms.people ?? 0) > 0;
  const moneyNeeds = (summary?.needs_you?.rooms.money ?? 0) > 0;
  const eventsNeeds = (summary?.needs_you?.rooms.events ?? 0) > 0;

  const isEventsUpcoming =
    pathname === '/events' ||
    pathname === '/events/new' ||
    (/^\/events\/[^/]+/.test(pathname) && !pathname.startsWith('/events/past') && !pathname.startsWith('/events/corporate') && !pathname.startsWith('/events/quizzes') && pathname !== '/events/calendar');

  const subLinkClass = (active: boolean) =>
    cn(
      'flex items-center gap-2.5 min-h-[30px] pl-[36px] pr-2.5 rounded-[8px] text-[15px] transition-colors',
      active
        ? 'bg-white text-[#1A1A1A] font-bold shadow-[inset_0_0_0_1px_#CDBFA9]'
        : 'text-[#3B362F] hover:bg-[#EDE3D3]/60 hover:text-[#1A1A1A]',
    );

  const roomLinkClass = (active: boolean) =>
    cn(
      'flex items-center gap-2.5 min-h-[34px] px-2.5 mt-1.5 rounded-[8px] text-[15px] font-bold transition-colors',
      active
        ? 'bg-white text-[#1A1A1A] shadow-[inset_0_0_0_1px_#CDBFA9]'
        : 'text-[#1A1A1A] hover:bg-[#EDE3D3]/60',
    );

  return (
    <aside className="w-[256px] shrink-0 bg-[#F5EFE5] border-r border-[#E8DECF] flex flex-col h-full select-none">
      {/* Brand header */}
      <div className="px-4 pt-4 pb-3 flex items-center gap-2.5">
        <span className="w-[34px] h-[34px] rounded-[9px] bg-[#F47B20] text-[#1A1A1A] sg font-bold text-[13px] inline-flex items-center justify-center shrink-0">
          BGC
        </span>
        <span className="sg text-[22px] font-bold text-[#1A1A1A] leading-none">Admin</span>
      </div>

      {/* Search ⌘K + Needs you tray */}
      <div className="px-3 pb-3 space-y-2">
        <button
          type="button"
          onClick={onOpenSearch}
          className="w-full min-h-[40px] px-3 rounded-[10px] border border-[#E3D8C6] bg-white text-[#5E574C] hover:border-[#CDBFA9] flex items-center justify-between gap-2 text-[15px] cursor-pointer transition-colors"
        >
          <span className="inline-flex items-center gap-2">
            <Search className="h-4 w-4" />
            <span>Search</span>
          </span>
          <span className="px-1.5 py-0.5 rounded-[6px] bg-[#F5EFE5] text-[#5E574C] text-[12px] font-semibold">
            ⌘K
          </span>
        </button>

        {needsTotal > 0 && (
          <Link
            to="/#needs-you"
            onClick={onNavigate}
            className="w-full min-h-[40px] px-3 rounded-[10px] bg-[#FFF4EA] border border-[#F4C9A3] text-[#1A1A1A] font-bold text-[15px] flex items-center justify-between gap-2 hover:bg-[#FFEAD6] transition-colors"
          >
            <span className="inline-flex items-center gap-2">
              <Bell className="h-4 w-4 text-[#9A3F05]" />
              <span>Needs you</span>
            </span>
            <span className="sg min-w-[24px] h-[22px] px-1.5 rounded-full bg-[#F47B20] text-[#1A1A1A] text-[13px] font-bold inline-flex items-center justify-center">
              {needsTotal}
            </span>
          </Link>
        )}
      </div>

      {/* Four rooms expanded tree */}
      <nav aria-label="Rooms" className="flex-1 overflow-y-auto px-3 pb-4 space-y-0.5">
        <NavLink
          to="/"
          end
          onClick={onNavigate}
          className={({ isActive }) => roomLinkClass(isActive)}
        >
          <Home className="h-[18px] w-[18px] shrink-0" />
          <span className="flex-1">Home</span>
        </NavLink>

        <NavLink
          to="/ask"
          onClick={onNavigate}
          className={({ isActive }) => roomLinkClass(isActive)}
        >
          <Sparkles className="h-[18px] w-[18px] shrink-0 text-[#F47B20]" />
          <span className="flex-1">Ask AI</span>
        </NavLink>

        {/* Events */}
        <Link to="/events" onClick={onNavigate} className={roomLinkClass(false)}>
          <Calendar className="h-[18px] w-[18px] shrink-0" />
          <span className="flex-1">Events</span>
          {eventsNeeds && <span className="w-2 h-2 rounded-full bg-[#F47B20]" aria-label="Needs attention" />}
        </Link>
        <Link to="/events" onClick={onNavigate} className={subLinkClass(isEventsUpcoming)}>
          Upcoming
        </Link>
        <NavLink
          to="/bookings"
          onClick={onNavigate}
          className={({ isActive }) => subLinkClass(isActive)}
        >
          Bookings
        </NavLink>
        <NavLink
          to="/tournaments"
          onClick={onNavigate}
          className={({ isActive }) => subLinkClass(isActive)}
        >
          Tournaments
        </NavLink>
        <NavLink
          to="/events/quizzes"
          onClick={onNavigate}
          className={({ isActive }) => subLinkClass(isActive)}
        >
          Quizzes
        </NavLink>
        <NavLink
          to="/events/past"
          onClick={onNavigate}
          className={({ isActive }) => subLinkClass(isActive)}
        >
          Past events
        </NavLink>
        <NavLink
          to="/events/corporate"
          end
          onClick={onNavigate}
          className={({ isActive }) => subLinkClass(isActive)}
        >
          Corporate showcase
        </NavLink>
        <NavLink
          to="/events/corporate/enquiries"
          onClick={onNavigate}
          className={({ isActive }) => subLinkClass(isActive)}
        >
          Corporate enquiries
        </NavLink>
        <NavLink
          to="/events/calendar"
          onClick={onNavigate}
          className={({ isActive }) => subLinkClass(isActive)}
        >
          Calendar invites
        </NavLink>

        {/* People */}
        <Link to="/people/everyone" onClick={onNavigate} className={roomLinkClass(false)}>
          <Users className="h-[18px] w-[18px] shrink-0" />
          <span className="flex-1">People</span>
          {peopleNeeds && <span className="w-2 h-2 rounded-full bg-[#F47B20]" aria-label="Needs attention" />}
        </Link>
        <NavLink
          to="/people/everyone"
          onClick={onNavigate}
          className={({ isActive }) =>
            subLinkClass(
              isActive ||
                (pathname.startsWith('/people/') &&
                  !pathname.startsWith('/people/guild') &&
                  !pathname.startsWith('/people/hosts') &&
                  !pathname.startsWith('/people/waitlist') &&
                  !pathname.startsWith('/people/drop-offs') &&
                  !pathname.startsWith('/people/giveaways') &&
                  !pathname.startsWith('/people/instagram')),
            )
          }
        >
          Everyone
        </NavLink>
        <NavLink
          to="/people/guild"
          onClick={onNavigate}
          className={({ isActive }) => subLinkClass(isActive)}
        >
          Guild members
        </NavLink>
        <NavLink
          to="/people/hosts"
          onClick={onNavigate}
          className={({ isActive }) => subLinkClass(isActive)}
        >
          Community hosts
        </NavLink>
        <NavLink
          to="/people/waitlist"
          onClick={onNavigate}
          className={({ isActive }) => subLinkClass(isActive)}
        >
          Waitlist
        </NavLink>
        <NavLink
          to="/people/drop-offs"
          onClick={onNavigate}
          className={({ isActive }) => subLinkClass(isActive)}
        >
          Drop-offs
        </NavLink>
        <NavLink
          to="/people/giveaways"
          onClick={onNavigate}
          className={({ isActive }) => subLinkClass(isActive)}
        >
          Giveaways
        </NavLink>
        <NavLink
          to="/people/instagram"
          onClick={onNavigate}
          className={({ isActive }) => subLinkClass(isActive)}
        >
          Instagram
        </NavLink>

        {/* Money */}
        <Link to="/money" onClick={onNavigate} className={roomLinkClass(false)}>
          <Wallet className="h-[18px] w-[18px] shrink-0" />
          <span className="flex-1">Money</span>
          {moneyNeeds && <span className="w-2 h-2 rounded-full bg-[#F47B20]" aria-label="Needs attention" />}
        </Link>
        <NavLink
          to="/money"
          end
          onClick={onNavigate}
          className={({ isActive }) => subLinkClass(isActive)}
        >
          Overview
        </NavLink>
        <NavLink
          to="/money/payments"
          onClick={onNavigate}
          className={({ isActive }) => subLinkClass(isActive)}
        >
          Payments &amp; refunds
        </NavLink>
        <NavLink
          to="/money/ledger"
          onClick={onNavigate}
          className={({ isActive }) => subLinkClass(isActive)}
        >
          Ledger
        </NavLink>
        <NavLink
          to="/money/plans"
          onClick={onNavigate}
          className={({ isActive }) => subLinkClass(isActive)}
        >
          Plans &amp; prices
        </NavLink>
        <NavLink
          to="/money/settings"
          onClick={onNavigate}
          className={({ isActive }) => subLinkClass(isActive)}
        >
          Settings
        </NavLink>

        {/* Library */}
        <Link to="/library" onClick={onNavigate} className={roomLinkClass(false)}>
          <BookOpen className="h-[18px] w-[18px] shrink-0" />
          <span className="flex-1">Library</span>
        </Link>
        <NavLink
          to="/library"
          end
          onClick={onNavigate}
          className={({ isActive }) =>
            subLinkClass(isActive || (pathname.startsWith('/library/') && !pathname.startsWith('/library/who-has-what')))
          }
        >
          Games
        </NavLink>
        <NavLink
          to="/library/who-has-what"
          onClick={onNavigate}
          className={({ isActive }) => subLinkClass(isActive)}
        >
          Who has what
        </NavLink>
      </nav>

      {/* Signed-in footer */}
      <div className="px-3 py-3 border-t border-[#E8DECF] flex items-center justify-between gap-2 text-[13px] text-[#5E574C]">
        <span className="truncate" title={who?.email}>
          {who?.email || 'Admin'}
        </span>
        <a
          href="/cdn-cgi/access/logout"
          aria-label="Sign out"
          title="Sign out"
          className="p-1.5 rounded-[8px] text-[#5E574C] hover:bg-[#EDE3D3] hover:text-[#1A1A1A] shrink-0"
        >
          <LogOut className="h-4 w-4" />
        </a>
      </div>
    </aside>
  );
}
