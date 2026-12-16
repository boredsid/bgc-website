import { ReactNode, useMemo, useState } from 'react';
import { ArrowDown, ArrowUp, ChevronsUpDown } from 'lucide-react';
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from '@/components/ui/table';
import { Checkbox } from '@/components/ui/checkbox';
import { cn } from '@/lib/utils';

export interface Column<T> {
  key: string;
  header: string;
  render: (row: T) => ReactNode;
  className?: string;
  sortable?: boolean;
  sortValue?: (row: T) => string | number | null | undefined;
}

interface Props<T> {
  rows: T[];
  columns: Column<T>[];
  rowKey: (row: T) => string;
  onRowClick?: (row: T) => void;
  emptyMessage?: string;
  dense?: boolean;
  selectable?: boolean;
  selectedIds?: string[];
  onSelectedIdsChange?: (ids: string[]) => void;
}

type SortState = { key: string; dir: 'asc' | 'desc' } | null;

export default function DataTable<T>({
  rows, columns, rowKey, onRowClick, emptyMessage, dense,
  selectable, selectedIds = [], onSelectedIdsChange,
}: Props<T>) {
  const [sort, setSort] = useState<SortState>(null);

  const sorted = useMemo(() => {
    if (!sort) return rows;
    const col = columns.find((c) => c.key === sort.key);
    if (!col?.sortValue) return rows;
    const value = col.sortValue;
    const out = [...rows];
    out.sort((a, b) => {
      const av = value(a);
      const bv = value(b);
      if (av == null && bv == null) return 0;
      if (av == null) return 1;
      if (bv == null) return -1;
      if (av < bv) return sort.dir === 'asc' ? -1 : 1;
      if (av > bv) return sort.dir === 'asc' ? 1 : -1;
      return 0;
    });
    return out;
  }, [rows, columns, sort]);

  function toggleSort(key: string) {
    setSort((s) => {
      if (s?.key !== key) return { key, dir: 'asc' };
      if (s.dir === 'asc') return { key, dir: 'desc' };
      return null;
    });
  }

  const allIds = useMemo(() => rows.map(rowKey), [rows, rowKey]);
  const allSelected = selectable && allIds.length > 0 && allIds.every((id) => selectedIds.includes(id));

  function toggleId(id: string) {
    if (!onSelectedIdsChange) return;
    onSelectedIdsChange(
      selectedIds.includes(id) ? selectedIds.filter((x) => x !== id) : [...selectedIds, id],
    );
  }

  function toggleAll() {
    if (!onSelectedIdsChange) return;
    onSelectedIdsChange(allSelected ? [] : allIds);
  }

  if (rows.length === 0) {
    return <div className="fr-card text-[15px] text-[#5E574C] p-6 text-center">{emptyMessage || 'Nothing to show.'}</div>;
  }

  return (
    <div className="rounded-[12px] border border-[#E8DECF] bg-white overflow-x-auto">
      <Table>
        <TableHeader>
          <TableRow className="bg-[#FBF7F1] border-[#F0E8DC] hover:bg-[#FBF7F1]">
            {selectable && (
              <TableHead className="w-10 text-[13px] font-bold uppercase tracking-[0.06em] text-[#5E574C]">
                <Checkbox
                  checked={allSelected}
                  onCheckedChange={toggleAll}
                  aria-label="Select all rows"
                />
              </TableHead>
            )}
            {columns.map((c) => (
              <TableHead key={c.key} className={cn('text-[13px] font-bold uppercase tracking-[0.06em] text-[#5E574C] py-3', c.className)}>
                {c.sortable ? (
                  <button
                    type="button"
                    className="inline-flex items-center gap-1 hover:text-[#1A1A1A] cursor-pointer"
                    onClick={() => toggleSort(c.key)}
                  >
                    {c.header}
                    {sort?.key === c.key
                      ? (sort.dir === 'asc' ? <ArrowUp className="h-3 w-3" /> : <ArrowDown className="h-3 w-3" />)
                      : <ChevronsUpDown className="h-3 w-3 opacity-40" />}
                  </button>
                ) : c.header}
              </TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {sorted.map((row) => (
            <TableRow
              key={rowKey(row)}
              onClick={onRowClick ? () => onRowClick(row) : undefined}
              className={cn(
                'border-[#F0E8DC] text-[15px]',
                onRowClick && 'cursor-pointer hover:bg-[#FBF7F1]',
                dense && '[&>td]:py-2',
              )}
            >
              {selectable && (
                <TableCell className="w-10" onClick={(e) => e.stopPropagation()}>
                  <Checkbox
                    checked={selectedIds.includes(rowKey(row))}
                    onCheckedChange={() => toggleId(rowKey(row))}
                    aria-label="Select row"
                  />
                </TableCell>
              )}
              {columns.map((c) => (
                <TableCell key={c.key} className={cn('truncate max-w-[24rem]', c.className)} title={typeof c.render(row) === 'string' ? (c.render(row) as string) : undefined}>
                  {c.render(row)}
                </TableCell>
              ))}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
