import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { fetchAdmin } from './api';
import { useRevalidate } from './revalidate';
import type { AdminSummaryResponse } from './types';

interface SummaryContextValue {
  summary: AdminSummaryResponse | null;
  loading: boolean;
  error: string | null;
  refresh: () => void;
}

const SummaryContext = createContext<SummaryContextValue>({
  summary: null,
  loading: true,
  error: null,
  refresh: () => {},
});

export function SummaryProvider({ children }: { children: ReactNode }) {
  const [summary, setSummary] = useState<AdminSummaryResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(() => {
    fetchAdmin<AdminSummaryResponse>('/api/admin/summary')
      .then((res) => {
        setSummary(res);
        setError(null);
      })
      .catch((err) => {
        setError(err instanceof Error ? err.message : 'Could not load summary');
      })
      .finally(() => setLoading(false));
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
