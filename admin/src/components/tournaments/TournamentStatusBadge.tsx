import { cn } from '@/lib/utils';
import { TOURNAMENT_STATUS_META } from '@/lib/tournaments';
import type { TournamentStatus } from '@/lib/types';

interface Props {
  status: TournamentStatus;
  className?: string;
}

export function TournamentStatusBadge({ status, className }: Props) {
  const meta = TOURNAMENT_STATUS_META[status];
  return (
    <span
      className={cn(
        'inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium whitespace-nowrap',
        meta.className,
        className,
      )}
    >
      {meta.label}
    </span>
  );
}
