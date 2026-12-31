import type { ReactNode } from 'react';
import { NavLink } from 'react-router-dom';
import { PageHeader } from '@/components/fr';
import { cn } from '@/lib/utils';

const TABS = [
  { to: '/events/corporate', label: 'Leads' },
  { to: '/events/corporate/showcase', label: 'Showcase' },
];

/** Title and tabs shared by everything under Events → Corporate. */
export function CorporateHeader({ subtitle, actions, badges }: { subtitle: ReactNode; actions?: ReactNode; badges?: ReactNode }) {
  return (
    <div className="space-y-3">
      <PageHeader room="Events" back={{ to: '/events', label: 'Events' }} title="Corporate" subtitle={subtitle} actions={actions} badges={badges} />
      <nav aria-label="Corporate pages" className="flex gap-6 border-b border-[#E8DECF]">
        {TABS.map((t) => (
          <NavLink
            key={t.to}
            to={t.to}
            end
            className={({ isActive }) => cn(
              'shrink-0 min-h-[44px] inline-flex items-center text-[16px] font-semibold border-b-[3px] -mb-px whitespace-nowrap transition-colors',
              isActive ? 'border-[#1A1A1A] text-[#1A1A1A]' : 'border-transparent text-[#5E574C] hover:text-[#1A1A1A]',
            )}
          >
            {t.label}
          </NavLink>
        ))}
      </nav>
    </div>
  );
}
