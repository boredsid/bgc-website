import { cn } from '@/lib/utils';

export interface FilterPillOption<T extends string> {
  value: T;
  label: string;
  count?: number;
}

interface FilterPillsProps<T extends string> {
  options?: FilterPillOption<T>[];
  /** Alias for options. */
  items?: FilterPillOption<T>[];
  value: T;
  onChange: (next: T) => void;
  ariaLabel?: string;
  className?: string;
}

export function FilterPills<T extends string>({
  options,
  items,
  value,
  onChange,
  ariaLabel = 'Filter',
  className,
}: FilterPillsProps<T>) {
  const list = options ?? items ?? [];
  return (
    <div
      role="group"
      aria-label={ariaLabel}
      className={cn('flex items-center gap-2 overflow-x-auto flex-nowrap lg:flex-wrap pb-0.5', className)}
    >
      {list.map((opt) => {
        const active = opt.value === value;
        return (
          <button
            key={opt.value}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(opt.value)}
            className={cn(
              'shrink-0 min-h-[42px] lg:min-h-[38px] px-3.5 rounded-full border text-[15px] font-semibold whitespace-nowrap transition-colors cursor-pointer inline-flex items-center gap-1.5',
              active
                ? 'bg-[#1A1A1A] text-[#FFF8F0] border-[#1A1A1A]'
                : 'bg-white text-[#1A1A1A] border-[#CDBFA9] hover:bg-[#FBF7F1]',
            )}
          >
            <span>{opt.label}</span>
            {opt.count !== undefined && (
              <span className={cn('sg font-semibold', active ? 'text-[#FFF8F0]/80' : 'text-[#5E574C]')}>
                {opt.count}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}
