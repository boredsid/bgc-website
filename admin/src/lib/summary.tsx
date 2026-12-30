import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { fetchAdmin } from './api';
import { useRevalidate } from './revalidate';
import type { AdminSummaryResponse } from './types';

interface SummaryContextValue {
  summary: AdminSummaryResponse | null;
  loading: boolean;
  error: string | null;
  refresh: () => Promise<void>;
}

const SummaryContext = createContext<SummaryContextValue>({
  summary: null,
  loading: true,
  error: null,
  refresh: async () => {},
});

export function SummaryProvider({ children }: { children: ReactNode }) {
  const [summary, setSummary] = useState<AdminSummaryResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Refreshes overlap. Only the latest counts, or a slow older answer would undo a newer
  // one. The first answer always counts, so there is something to show.
  const latest = useRef(0);
  const refresh = useCallback(async () => {
    const mine = ++latest.current;
    const isLatest = () => mine === latest.current;
    try {
      const res = await fetchAdmin<AdminSummaryResponse>('/api/admin/summary');
      setSummary((current) => (isLatest() || !current ? res : current));
      if (isLatest()) setError(null);
    } catch (err) {
      if (isLatest()) setError(err instanceof Error ? err.message : 'Could not load summary');
    } finally {
      if (isLatest()) setLoading(false);
    }
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  useRevalidate(refresh);

  return (
    <SummaryContext.Provider value={{ summary, loading, error, refresh }}>
      {children}
    </SummaryContext.Provider>
  );
}

export function useSummary(): SummaryContextValue {
  return useContext(SummaryContext);
}
