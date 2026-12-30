import { useId, useState, type ReactNode } from 'react';
import { ChevronDown, ChevronRight, X } from 'lucide-react';
import { Link } from 'react-router-dom';
import { cn } from '@/lib/utils';

export interface DismissControl {
  /** What goes away, for screen readers: "Karthik's failed refund". */
  what: string;
  onClick: () => void;
}

/** Sits in the corner on a phone, so the words keep the full width; at the end of the row on a computer. */
function DismissButton({ what, onClick, className }: DismissControl & { className: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={`Dismiss: ${what}`}
      className={cn(
        'w-11 h-11 rounded-[10px] inline-flex items-center justify-center text-[#5E574C] hover:text-[#1A1A1A] hover:bg-[#1A1A1A]/5 cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-[#F47B20]',
        className,
      )}
    >
      <X className="h-5 w-5" aria-hidden="true" />
    </button>
  );
}

interface WordsProps {
  label: ReactNode;
  title: ReactNode;
  text?: ReactNode;
}

function Words({ label, title, text, dismissible, chevron }: WordsProps & { dismissible: boolean; chevron?: ReactNode }) {
  return (
    <>
      <span className={cn('fr-lbl block', dismissible && 'pr-9 lg:pr-0')}>{label}</span>
      <span className="block text-[17px] font-semibold text-[#1A1A1A] leading-snug">
        {title}
        {chevron}
      </span>
      {text && <span className="block text-[15px] text-[#5E574C] [overflow-wrap:anywhere]">{text}</span>}
    </>
  );
}

const CHEVRON = 'ml-1.5 inline-block h-5 w-5 align-[-4px] text-[#5E574C]';

/** One callout: what it is, where to read more, and what to do about it. */
export function NeedsYouRow({ needs, to, actions, dismiss, ...words }: WordsProps & {
  /** Orange: somebody is waiting on us. */
  needs?: boolean;
  to?: string;
  /** One button, or two that share the width on a phone. Leave out when the whole row is the link. */
  actions?: ReactNode[];
  dismiss?: DismissControl;
}) {
  const body = (
    <Words {...words} dismissible={Boolean(dismiss)} chevron={to && !actions ? <ChevronRight className={CHEVRON} aria-hidden="true" /> : null} />
  );
  return (
    <div className={cn('relative p-4 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3', needs ? 'bg-[#FFF4EA]' : 'bg-white')}>
      {to
        ? <Link to={to} className="block min-w-0 flex-1 space-y-0.5 hover:opacity-90">{body}</Link>
        : <div className="min-w-0 flex-1 space-y-0.5">{body}</div>}
      {actions && (
        <div className={cn('grid gap-2 lg:flex lg:items-center lg:shrink-0', actions.length > 1 && 'grid-cols-2')}>{actions}</div>
      )}
      {dismiss && <DismissButton {...dismiss} className="absolute top-1 right-1 lg:static lg:shrink-0 lg:-mr-2" />}
    </div>
  );
}

/** Several of the same thing in one row that opens into a list. */
export function NeedsYouFold({ storageKey, dismiss, children, ...words }: WordsProps & {
  /** Remembered for this browser tab, so the list is still open on the way back from one of its links. */
  storageKey: string;
  dismiss?: DismissControl;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(() => {
    try {
      return sessionStorage.getItem(storageKey) === '1';
    } catch {
      return false;
    }
  });
  const listId = useId();

  function toggle() {
    const next = !open;
    setOpen(next);
    try {
      sessionStorage.setItem(storageKey, next ? '1' : '0');
    } catch {
      // Storage can be blocked; the row still opens and closes.
    }
  }

  return (
    <div className="bg-white">
      <div className="relative">
        <button
          type="button"
          onClick={toggle}
          aria-expanded={open}
          aria-controls={listId}
          className="block w-full p-4 space-y-0.5 text-left cursor-pointer hover:bg-[#FBF7F1] transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#F47B20]"
        >
          <Words
            {...words}
            dismissible={Boolean(dismiss)}
            chevron={(
              <ChevronDown
                className={cn(CHEVRON, 'transition-transform motion-reduce:transition-none', open && 'rotate-180')}
                aria-hidden="true"
              />
            )}
          />
        </button>
        {dismiss && <DismissButton {...dismiss} className="absolute top-1 right-1 lg:top-1/2 lg:right-2 lg:-translate-y-1/2" />}
      </div>
      <ul id={listId} hidden={!open} className="border-t border-[#F0E8DC] divide-y divide-[#F0E8DC] bg-[#FBF7F1]">
        {children}
      </ul>
    </div>
  );
}

export function NeedsYouFoldItem({ to, title, text, end }: { to: string; title: string; text: ReactNode; end?: ReactNode }) {
  return (
    <li>
      <Link to={to} className="min-h-[60px] py-2.5 pl-7 pr-4 flex items-center gap-3 hover:bg-[#F5EFE5] transition-colors">
        <span className="min-w-0 flex-1">
          <span className="block text-[16px] font-semibold text-[#1A1A1A] leading-snug">{title}</span>
          <span className="block text-[14px] text-[#5E574C]">{text}</span>
        </span>
        {end}
        <ChevronRight className="h-5 w-5 shrink-0 text-[#5E574C]" aria-hidden="true" />
      </Link>
    </li>
  );
}
