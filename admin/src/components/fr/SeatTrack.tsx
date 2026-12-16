import { cn } from '@/lib/utils';
import { StatusChip } from './StatusChip';

interface SeatTrackProps {
  booked: number;
  paying?: number;
  capacity: number;
  /** Compact inline mode for desktop table cells (fixed width, no legend). */
  compact?: boolean;
  /** Show the booked / paying / free legend and Full/On sale chip below the track. */
  showLegend?: boolean;
  isPublished?: boolean;
  className?: string;
}

/**
 * BGC Seat track:
 * - Capacity ≤ 60: 20 circular dots per row (`#3B362F` booked, `#9C9286` paying, ring = free).
 * - Capacity > 60: horizontal segmented bar in the exact same colours.
 */
export function SeatTrack({
  booked,
  paying = 0,
  capacity,
  compact = false,
  showLegend = false,
  isPublished = true,
  className,
}: SeatTrackProps) {
  const safeCap = Math.max(0, capacity);
  const safeBooked = Math.max(0, booked);
  const safePaying = Math.max(0, paying);
  const used = safeBooked + safePaying;
  const free = Math.max(0, safeCap - used);
  const isFull = safeCap > 0 && used >= safeCap;

  const ariaLabel = isFull
    ? `Full: ${safeBooked} booked${safePaying > 0 ? `, ${safePaying} paying` : ''}`
    : `${safeBooked} booked${safePaying > 0 ? `, ${safePaying} paying` : ''}, ${free} free of ${safeCap}`;

  const useBar = safeCap > 60 || safeCap === 0;
  const bookedPct = safeCap > 0 ? Math.min(100, (safeBooked / safeCap) * 100) : 0;
  const payingPct = safeCap > 0 ? Math.min(100 - bookedPct, (safePaying / safeCap) * 100) : 0;

  return (
    <div className={cn('flex flex-col gap-2', className)}>
      {useBar ? (
        <div
          aria-label={ariaLabel}
          className="h-2.5 w-full rounded-full bg-[#EDE3D3] overflow-hidden flex"
        >
          {bookedPct > 0 && (
            <div className="h-full bg-[#3B362F]" style={{ width: `${bookedPct}%` }} />
          )}
          {payingPct > 0 && (
            <div className="h-full bg-[#9C9286]" style={{ width: `${payingPct}%` }} />
          )}
        </div>
      ) : (
        <div
          className={cn('fr-seat-track', compact && 'w-[200px]')}
          aria-label={ariaLabel}
        >
          {Array.from({ length: Math.min(safeBooked, safeCap) }).map((_, i) => (
            <i key={`k-${i}`} className="fr-seat-dot fr-seat-dot-booked" />
          ))}
          {Array.from({ length: Math.min(safePaying, Math.max(0, safeCap - safeBooked)) }).map((_, i) => (
            <i key={`p-${i}`} className="fr-seat-dot fr-seat-dot-paying" />
          ))}
          {Array.from({ length: free }).map((_, i) => (
            <i key={`f-${i}`} className="fr-seat-dot" />
          ))}
        </div>
      )}

      {showLegend && (
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-3.5 text-[15px] text-[#3B362F] flex-wrap">
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-full bg-[#3B362F] shrink-0" />
              <span className="sg font-semibold">{safeBooked}</span> booked
            </span>
            {safePaying > 0 && (
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-full bg-[#9C9286] shrink-0" />
                <span className="sg font-semibold">{safePaying}</span> paying
              </span>
            )}
            {free > 0 && (
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-full shadow-[inset_0_0_0_1.5px_#9C9286] shrink-0" />
                <span className="sg font-semibold">{free}</span> free
              </span>
            )}
          </div>
          {!isPublished ? (
            <StatusChip tone="draft">Draft</StatusChip>
          ) : isFull ? (
            <StatusChip tone="full">Full</StatusChip>
          ) : (
            <StatusChip tone="confirmed">On sale</StatusChip>
          )}
        </div>
      )}
    </div>
  );
}
