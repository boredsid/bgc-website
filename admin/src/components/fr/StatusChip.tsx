import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

export type ChipTone =
  | 'neutral'
  | 'full'
  | 'confirmed'
  | 'draft'
  | 'pending'
  | 'cancelled'
  | 'teal'
  | 'needs';

const TONE_CLASSES: Record<ChipTone, string> = {
  neutral: 'bg-[#F5EFE5] text-[#3B362F]',
  full: 'bg-[#1A1A1A] text-[#FFF8F0]',
  confirmed: 'bg-[#DCFCE7] text-[#14532D]',
  draft: 'bg-[#EEF0F3] text-[#334155]',
  pending: 'bg-[#FEF3C7] text-[#78350F]',
  cancelled: 'bg-[#FEE2E2] text-[#7F1D1D]',
  teal: 'bg-[#E3EFEC] text-[#1F5048]',
  // Brand orange ONLY for Needs-you counts, always ink text
  needs: 'bg-[#F47B20] text-[#1A1A1A]',
};

interface StatusChipProps {
  tone?: ChipTone;
  dotColor?: string | null;
  children: ReactNode;
  className?: string;
}

export function StatusChip({ tone = 'neutral', dotColor, children, className }: StatusChipProps) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 text-[13px] font-bold rounded-full px-2.5 py-[3px] whitespace-nowrap leading-[1.3]',
        TONE_CLASSES[tone],
        className,
      )}
    >
      {dotColor && (
        <span
          className="w-2.5 h-2.5 rounded-full shrink-0"
          style={{ background: dotColor }}
          aria-hidden="true"
        />
      )}
      {children}
    </span>
  );
}
