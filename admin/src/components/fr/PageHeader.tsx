import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { ChevronLeft } from 'lucide-react';
import { cn } from '@/lib/utils';

interface PageHeaderProps {
  /** Breadcrumb label on desktop (e.g. "Events", "People", "Money", "Library"). */
  room?: string;
  /** Alias for room. */
  section?: string;
  /** Back link on phone pushed screens (e.g. { to: '/events', label: 'Events' }). */
  back?: { to: string; label: string };
  /** Shorthand aliases for back. */
  backTo?: string;
  backLabel?: string;
  title: string;
  subtitle?: ReactNode;
  actions?: ReactNode;
  badges?: ReactNode;
  leading?: ReactNode;
  className?: string;
}

export function PageHeader({
  room,
  section,
  back,
  backTo,
  backLabel,
  title,
  subtitle,
  actions,
  badges,
  leading,
  className,
}: PageHeaderProps) {
  const resolvedRoom = room ?? section;
  const resolvedBack = back ?? (backTo && backLabel ? { to: backTo, label: backLabel } : undefined);
  return (
    <header className={cn('flex flex-col gap-2', className)}>
      {resolvedBack && (
        <Link
          to={resolvedBack.to}
          className="lg:hidden inline-flex items-center gap-1 text-[15px] font-semibold text-[#1A1A1A] -ml-1 py-1 self-start hover:underline"
        >
          <ChevronLeft className="h-4 w-4" />
          {resolvedBack.label}
        </Link>
      )}

      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
        <div className="flex items-start gap-3 min-w-0">
          {leading}
          <div className="min-w-0 flex flex-col gap-0.5">
            {resolvedRoom && (
              <span className="hidden lg:block text-[14px] font-medium text-[#5E574C]">{resolvedRoom}</span>
            )}
            <div className="flex items-center gap-2.5 flex-wrap">
              <h1 className="sg text-[30px] lg:text-[32px] font-bold leading-[1.1] tracking-[-0.015em] text-[#1A1A1A]">
                {title}
              </h1>
              {badges}
            </div>
            {subtitle && (
              <p className="text-[15px] lg:text-[15px] text-[#5E574C] leading-[1.4] mt-0.5">
                {subtitle}
              </p>
            )}
          </div>
        </div>

        {actions && (
          <div className="flex items-center gap-2 flex-wrap shrink-0">
            {actions}
          </div>
        )}
      </div>
    </header>
  );
}
