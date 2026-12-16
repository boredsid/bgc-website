import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ChevronRight } from 'lucide-react';
import { fetchAdmin, showApiError } from '@/lib/api';
import { useRevalidate } from '@/lib/revalidate';
import type { OwnerSummaryRow } from '@/lib/types';

const UNOWNED_SENTINEL = '__unowned__';

function ownerLabel(owner: string | null): string {
  return owner ?? 'Unowned';
}

function formatHolders(row: OwnerSummaryRow): string {
  if (row.top_holders.length === 0) return '—';
  const list = row.top_holders.map((h) => `${h.name} (${h.count})`).join(', ');
  return row.more_holders > 0 ? `${list}, +${row.more_holders} more` : list;
}

interface Props {
  linkBase?: string;
}

export default function OwnersSummary({ linkBase = '/games' }: Props) {
  const [owners, setOwners] = useState<OwnerSummaryRow[]>([]);
  const [loading, setLoading] = useState(true);
  const navigate = useNavigate();

  const refresh = useCallback(() => {
    setLoading(true);
    fetchAdmin<{ owners: OwnerSummaryRow[] }>('/api/admin/games/owners-summary')
      .then((r) => setOwners(r.owners ?? []))
      .catch(showApiError)
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => { refresh(); }, [refresh]);
  useRevalidate(refresh);

  function openOwner(row: OwnerSummaryRow) {
    const param = row.owner ?? UNOWNED_SENTINEL;
    navigate(`${linkBase}?owned_by=${encodeURIComponent(param)}`);
  }

  if (loading) return <div className="fr-card p-6 text-sm text-[#5E574C]">Loading owners…</div>;

  if (owners.length === 0) {
    return <div className="fr-card p-6 text-sm text-[#5E574C]">No owners yet.</div>;
  }

  return (
    <>
      <div className="md:hidden fr-card overflow-hidden">
        {owners.map((row) => (
          <button
            key={row.owner ?? UNOWNED_SENTINEL}
            type="button"
            onClick={() => openOwner(row)}
            className="fr-row w-full justify-between text-left hover:bg-[#FBF7F1]"
          >
            <div className="min-w-0 flex-1">
              <div className="font-semibold text-[16px] text-[#1A1A1A]">{ownerLabel(row.owner)}</div>
              <div className="text-sm text-[#5E574C]">
                {row.total} owned · {row.with_others} with others
              </div>
              {row.top_holders.length > 0 && (
                <div className="text-xs text-[#5E574C] mt-0.5 truncate">
                  Currently with: {formatHolders(row)}
                </div>
              )}
            </div>
            <ChevronRight className="w-4 h-4 text-[#5E574C] shrink-0" />
          </button>
        ))}
      </div>

      <div className="hidden md:block fr-card overflow-hidden">
        <table className="fr-tbl">
          <thead>
            <tr>
              <th className="w-[24%]">Owner</th>
              <th className="w-[14%]">Total</th>
              <th className="w-[16%]">With owner</th>
              <th className="w-[16%]">With others</th>
              <th className="w-[30%]">Currently with</th>
            </tr>
          </thead>
          <tbody>
            {owners.map((row) => (
              <tr
                key={row.owner ?? UNOWNED_SENTINEL}
                onClick={() => openOwner(row)}
                className="cursor-pointer hover:bg-[#FBF7F1]"
              >
                <td className="font-semibold text-[#1A1A1A]">{ownerLabel(row.owner)}</td>
                <td className="sg font-bold text-[#1A1A1A] tabular-nums">{row.total}</td>
                <td className="sg font-semibold text-[#3B362F] tabular-nums">{row.with_owner}</td>
                <td className="sg font-semibold text-[#3B362F] tabular-nums">{row.with_others}</td>
                <td className="text-sm text-[#5E574C]">{formatHolders(row)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
