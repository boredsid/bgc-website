import { cn } from '@/lib/utils';

/** Pick one, in a single tap. */
export function Choices<T extends string>({ label, options, value, onChange }: {
  label: string;
  options: Array<{ value: T; label: string }>;
  value: T | null;
  onChange: (next: T) => void;
}) {
  return (
    <div className="space-y-1.5">
      <div className="text-[14px] font-semibold text-[#3B362F]" aria-hidden="true">{label}</div>
      <div role="radiogroup" aria-label={label} className="flex flex-wrap gap-2">
        {options.map((o) => (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={value === o.value}
            onClick={() => onChange(o.value)}
            className={cn(
              'min-h-[42px] lg:min-h-[38px] px-3.5 rounded-full border text-[15px] font-semibold cursor-pointer outline-none transition-colors focus-visible:ring-2 focus-visible:ring-[#F47B20]',
              value === o.value ? 'bg-[#1A1A1A] text-[#FFF8F0] border-[#1A1A1A]' : 'bg-white text-[#1A1A1A] border-[#CDBFA9] hover:bg-[#FBF7F1]',
            )}
          >
            {o.label}
          </button>
        ))}
      </div>
    </div>
  );
}
