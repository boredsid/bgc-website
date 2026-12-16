import { cn } from '@/lib/utils';

const IST = 'Asia/Kolkata';

const fmtMonth = new Intl.DateTimeFormat('en-IN', { month: 'short', timeZone: IST });
const fmtDay = new Intl.DateTimeFormat('en-IN', { day: 'numeric', timeZone: IST });
const fmtWeekday = new Intl.DateTimeFormat('en-IN', { weekday: 'short', timeZone: IST });

interface DateStubProps {
  iso: string;
  /** Highlight the next upcoming event with dark ink fill (#1A1A1A). */
  dark?: boolean;
  /** Compact variant for table cells (width 40px) or standard (50-54px) or hero (58px with weekday). */
  size?: 'sm' | 'md' | 'hero';
  className?: string;
}

export function DateStub({ iso, dark = false, size = 'md', className }: DateStubProps) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;

  const month = fmtMonth.format(d).toUpperCase();
  const day = fmtDay.format(d);
  const weekday = fmtWeekday.format(d).toUpperCase();

  if (size === 'hero') {
    return (
      <div
        className={cn(
          'w-[58px] min-h-[68px] rounded-[12px] flex flex-col items-center justify-center leading-none gap-1 shrink-0 py-1.5',
          dark
            ? 'bg-[#1A1A1A] text-[#FFF8F0]'
            : 'bg-white text-[#1A1A1A] border border-[#E3D8C6]',
          className,
        )}
      >
        <span className={cn('text-[11px] font-bold tracking-[0.06em]', dark ? 'text-[#D8CDBD]' : 'text-[#5E574C]')}>
          {weekday}
        </span>
        <span className="sg text-[22px] font-bold leading-none">{day}</span>
        <span className={cn('text-[11px] font-semibold tracking-[0.04em]', dark ? 'text-[#FFF8F0]/90' : 'text-[#5E574C]')}>
          {month}
        </span>
      </div>
    );
  }

  if (size === 'sm') {
    return (
      <div
        className={cn(
          'w-[42px] min-h-[44px] rounded-[8px] flex flex-col items-center justify-center leading-none gap-0.5 shrink-0',
          dark
            ? 'bg-[#1A1A1A] text-[#FFF8F0]'
            : 'bg-white text-[#1A1A1A] border border-[#E3D8C6]',
          className,
        )}
      >
        <span className={cn('text-[11px] font-bold tracking-[0.05em]', dark ? 'text-[#D8CDBD]' : 'text-[#5E574C]')}>
          {month}
        </span>
        <span className="sg text-[18px] font-bold leading-none">{day}</span>
      </div>
    );
  }

  return (
    <div
      className={cn(
        'w-[52px] min-h-[56px] rounded-[10px] flex flex-col items-center justify-center leading-none gap-1 shrink-0',
        dark
          ? 'bg-[#1A1A1A] text-[#FFF8F0]'
          : 'bg-white text-[#1A1A1A] border border-[#E3D8C6]',
        className,
      )}
    >
      <span className={cn('text-[12px] font-bold tracking-[0.06em]', dark ? 'text-[#D8CDBD]' : 'text-[#5E574C]')}>
        {month}
      </span>
      <span className="sg text-[22px] font-bold leading-none">{day}</span>
    </div>
  );
}
