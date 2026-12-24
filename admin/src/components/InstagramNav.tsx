import type { ReactNode } from 'react';
import { NavLink } from 'react-router-dom';
import { PageHeader } from '@/components/fr';
import { cn } from '@/lib/utils';

const PAGES = [
  { to: '/people/instagram', label: 'Inbox' },
  { to: '/people/instagram/answers', label: 'Answers' },
  { to: '/people/instagram/settings', label: 'Settings' },
  { to: '/people/instagram/details', label: 'Details' },
  { to: '/people/instagram/try', label: 'Try it' },
];

/** Title and page links shared by everything under People → Instagram. */
export function InstagramHeader({ title, subtitle, actions }: { title: string; subtitle: ReactNode; actions?: ReactNode }) {
  return (
    <div className="space-y-4">
      <PageHeader room="People" back={{ to: '/people', label: 'People' }} title={title} subtitle={subtitle} actions={actions} />
      <nav aria-label="Instagram pages" className="flex gap-4 sm:gap-6 border-b border-[#E8DECF]">
        {PAGES.map((p) => (
          <NavLink
            key={p.to}
            to={p.to}
            end
            className={({ isActive }) => cn(
              'shrink-0 py-2.5 text-[15px] font-semibold border-b-[3px] -mb-px whitespace-nowrap transition-colors',
              isActive ? 'border-[#1A1A1A] text-[#1A1A1A]' : 'border-transparent text-[#5E574C] hover:text-[#1A1A1A]',
            )}
          >
            {p.label}
          </NavLink>
        ))}
      </nav>
    </div>
  );
}

/** Shown wherever text the bot reads could go stale. Never stops a save. */
export function TypedPriceWarning() {
  return (
    <p role="status" className="rounded-[10px] bg-[#FEF3C7] text-[#78350F] px-3 py-2 text-[14px] leading-snug">
      The bot already reads live prices. If you type one here it won’t update when the price changes.
    </p>
  );
}
