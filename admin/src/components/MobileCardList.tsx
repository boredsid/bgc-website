import { ReactNode } from 'react';
import { cn } from '@/lib/utils';

export interface CardField<T> {
  key: string;
  label?: string;
  render: (row: T) => ReactNode;
  primary?: boolean;
}

interface Props<T> {
  rows: T[];
  fields: CardField<T>[];
  rowKey: (row: T) => string;
  onRowClick?: (row: T) => void;
  emptyMessage?: string;
  trailing?: (row: T) => ReactNode;
}

export default function MobileCardList<T>({
  rows, fields, rowKey, onRowClick, emptyMessage, trailing,
}: Props<T>) {
  if (rows.length === 0) {
    return <div className="fr-card text-[15px] text-[#5E574C] p-6 text-center">{emptyMessage || 'Nothing to show.'}</div>;
  }
  return (
    <ul className="fr-card overflow-hidden divide-y divide-[#F0E8DC]">
      {rows.map((row) => {
        const primary = fields.find((f) => f.primary);
        const secondaries = fields.filter((f) => !f.primary);
        return (
          <li
            key={rowKey(row)}
            onClick={onRowClick ? () => onRowClick(row) : undefined}
            className={cn(
              'p-3.5 flex items-center gap-3 min-h-[60px] bg-white',
              onRowClick && 'cursor-pointer hover:bg-[#FBF7F1] active:bg-[#F5EFE5]',
            )}
          >
            <div className="flex-1 min-w-0">
              {primary && (
                <div className="text-[17px] font-semibold text-[#1A1A1A] truncate">{primary.render(row)}</div>
              )}
              <div className="text-[14px] text-[#5E574C] space-y-0.5 mt-0.5">
                {secondaries.map((f) => (
                  <div key={f.key} className="truncate">
                    {f.label && <span className="text-[12px] uppercase tracking-wide mr-1 font-semibold">{f.label}</span>}
                    {f.render(row)}
                  </div>
                ))}
              </div>
            </div>
            {trailing && <div className="shrink-0">{trailing(row)}</div>}
          </li>
        );
      })}
    </ul>
  );
}
