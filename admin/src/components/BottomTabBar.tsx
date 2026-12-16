import { Link, useLocation } from 'react-router-dom';
import { Home, Calendar, Users, Wallet, BookOpen } from 'lucide-react';
import { cn } from '@/lib/utils';
import { useSummary } from '@/lib/summary';

interface RoomTab {
  key: 'home' | 'events' | 'people' | 'money' | 'library';
  to: string;
  label: string;
  icon: typeof Home;
  matches: (path: string) => boolean;
}

const ROOMS: RoomTab[] = [
  {
    key: 'home',
    to: '/',
    label: 'Home',
    icon: Home,
    matches: (p) => p === '/',
  },
  {
    key: 'events',
    to: '/events',
    label: 'Events',
    icon: Calendar,
    matches: (p) => p.startsWith('/events') || p.startsWith('/bookings') || p.startsWith('/tournaments'),
  },
  {
    key: 'people',
    to: '/people',
    label: 'People',
    icon: Users,
    matches: (p) => p.startsWith('/people'),
  },
  {
    key: 'money',
    to: '/money',
    label: 'Money',
    icon: Wallet,
    matches: (p) => p.startsWith('/money'),
  },
  {
    key: 'library',
    to: '/library',
    label: 'Library',
    icon: BookOpen,
    matches: (p) => p.startsWith('/library'),
  },
];

export interface BottomTabDots {
  events?: boolean;
  people?: boolean;
  money?: boolean;
}

export default function BottomTabBar({ dots }: { dots?: BottomTabDots }) {
  const { pathname } = useLocation();
  const { summary } = useSummary();

  const roomDots: Record<string, boolean> = {
    events: dots?.events ?? (summary?.needs_you?.rooms.events ?? 0) > 0,
    people: dots?.people ?? (summary?.needs_you?.rooms.people ?? 0) > 0,
    money: dots?.money ?? (summary?.needs_you?.rooms.money ?? 0) > 0,
  };

  return (
    <nav
      aria-label="Rooms"
      className="lg:hidden fixed bottom-0 inset-x-0 z-40 bg-white border-t border-[#E8DECF] grid grid-cols-5 px-1 pt-1.5"
      style={{ paddingBottom: 'max(0.75rem, env(safe-area-inset-bottom))' }}
    >
      {ROOMS.map((room) => {
        const active = room.matches(pathname);
        const hasDot = Boolean(roomDots[room.key]);
        const Icon = room.icon;
        return (
          <Link
            key={room.key}
            to={room.to}
            aria-current={active ? 'page' : undefined}
            className={cn(
              'flex flex-col items-center justify-center gap-0.5 text-[13px] transition-colors',
              active ? 'text-[#1A1A1A] font-bold' : 'text-[#5E574C] font-semibold',
            )}
          >
            <span
              className={cn(
                'relative w-[52px] h-[32px] rounded-full inline-flex items-center justify-center transition-colors',
                active && 'bg-[#EDE3D3]',
              )}
            >
              <Icon className="h-5 w-5" strokeWidth={2} />
              {hasDot && (
                <span
                  aria-label="Needs attention"
                  className={cn(
                    'absolute top-0.5 right-2.5 w-2.5 h-2.5 rounded-full bg-[#F47B20] border-2',
                    active ? 'border-[#EDE3D3]' : 'border-white',
                  )}
                />
              )}
            </span>
            <span className="leading-tight">{room.label}</span>
          </Link>
        );
      })}
    </nav>
  );
}
