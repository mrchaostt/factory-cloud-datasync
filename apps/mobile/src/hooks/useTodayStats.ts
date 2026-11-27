import { useCallback, useEffect, useRef, useState } from 'react';
import type { ApiError, StatsToday } from '@factory-cloud-datasnyc/shared';
import { toApiError } from '../lib/apiError';

export interface TodayStatsResource {
  data: StatsToday | null;
  loading: boolean;
  refreshing: boolean;
  error: ApiError | null;
  lastUpdatedAt: Date | null;
  refresh: () => void;
  reload: () => void;
}

export function useTodayStats(fetchStats: () => Promise<StatsToday>): TodayStatsResource {
  const [data, setData] = useState<StatsToday | null>(null);
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<Date | null>(null);
  const dataRef = useRef<StatsToday | null>(null);
  const ticketRef = useRef(0);
  const fetchRef = useRef(fetchStats);
  fetchRef.current = fetchStats;

  const load = useCallback(async () => {
    const ticket = ++ticketRef.current;
    const hasData = dataRef.current !== null;
    setError(null);
    setLoading(!hasData);
    setRefreshing(hasData);
    try {
      const result = await fetchRef.current();
      if (ticket !== ticketRef.current) {
        return;
      }
      dataRef.current = result;
      setData(result);
      setLastUpdatedAt(new Date());
      setError(null);
    } catch (caught) {
      if (ticket !== ticketRef.current) {
        return;
      }
      setError(toApiError(caught));
    } finally {
      if (ticket === ticketRef.current) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, []);

  useEffect(() => {
    void load();
    return () => {
      ticketRef.current += 1;
    };
  }, [load]);

  return { data, loading, refreshing, error, lastUpdatedAt, refresh: load, reload: load };
}