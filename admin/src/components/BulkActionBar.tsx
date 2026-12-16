import { Button } from '@/components/ui/button';

export interface BulkAction {
  label: string;
  onClick: () => void;
  destructive?: boolean;
  disabled?: boolean;
}

interface Props {
  count: number;
  actions: BulkAction[];
  onClear: () => void;
}

export function BulkActionBar({ count, actions, onClear }: Props) {
  if (count === 0) return null;
  return (
    <div className="hidden md:flex sticky top-0 z-30 bg-[#F5EFE5] border border-[#E8DECF] text-[#1A1A1A] rounded-[12px] mb-3 px-4 py-2.5 items-center gap-2.5 flex-wrap">
      <span className="font-bold text-[15px]">{count} selected</span>
      {actions.map((a) => (
        <Button
          key={a.label}
          size="sm"
          variant={a.destructive ? 'destructive' : 'outline'}
          onClick={a.onClick}
          disabled={a.disabled}
        >
          {a.label}
        </Button>
      ))}
      <Button size="sm" variant="ghost" onClick={onClear} className="ml-auto">
        Clear
      </Button>
    </div>
  );
}
