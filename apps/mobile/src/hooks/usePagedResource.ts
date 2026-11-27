import { useCallback, useEffect, useRef, useState } from 'react';
import type { Paginated } from '@factory-cloud-datasnyc/shared';
import { toApiError } from '../lib/apiError';
import {
  applyPage,
  beginLoad,
  createPagedState,
  failLoad,
  hasMore,
  type LoadMode,
  type PagedState,
} from '../lib/paging';

export interface PagedResource<T> {
  state: PagedState<T>;
  hasMore: boolean;
  refresh: () => void;
  reload: () => void;
  loadMore: () => void;
}

/**
 * 流水/结存共用的分页取数：queryKey 变化即清空并重新取第 1 页；
 * refresh 保留当前列表（下拉刷新），more 追加下一页。
 */
export function usePagedResource<T>(options: {
  pageSize: number;
  queryKey: string;
  fetchPage: (page: number, pageSize: number) => Promise<Paginated<T>>;
}): PagedResource<T> {
  const { pageSize, queryKey } = options;
  const [state, setState] = useState<PagedState<T>>(() => createPagedState<T>(pageSize));
  const stateRef = useRef(state);
  const ticketRef = useRef(0);
  const moreInFlightRef = useRef(false);
  const fetchRef = useRef(options.fetchPage);
  fetchRef.current = options.fetchPage;
  const pageSizeRef = useRef(pageSize);
  pageSizeRef.current = pageSize;

  const update = useCallback((updater: (current: PagedState<T>) => PagedState<T>) => {
    setState((current) => {
      const next = updater(current);
      stateRef.current = next;
      return next;
    });
  }, []);

  const load = useCallback(
    async (mode: LoadMode) => {
      if (mode === 'more' && moreInFlightRef.current) {
        return;
      }
      if (mode === 'more') {
        moreInFlightRef.current = true;
      }
      const ticket = ++ticketRef.current;
      const snapshot = stateRef.current;
      update((current) => beginLoad(current, mode));
      const page = mode === 'more' ? snapshot.page + 1 : 1;
      try {
        const result = await fetchRef.current(page, pageSizeRef.current);
        if (ticket === ticketRef.current) {
          update((current) => applyPage(current, mode, result, new Date()));
        }
      } catch (error) {
        if (ticket === ticketRef.current) {
          update((current) => failLoad(current, toApiError(error)));
        }
      } finally {
        if (mode === 'more') {
          moreInFlightRef.current = false;
        }
      }
    },
    [update],
  );

  useEffect(() => {
    void load('initial');
    return () => {
      ticketRef.current += 1;
    };
  }, [load, queryKey]);

  const refresh = useCallback(() => {
    void load('refresh');
  }, [load]);

  const reload = useCallback(() => {
    void load('initial');
  }, [load]);

  const loadMore = useCallback(() => {
    void load('more');
  }, [load]);

  return { state, hasMore: hasMore(state), refresh, reload, loadMore };
}