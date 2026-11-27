import type { ApiError, Paginated } from '@factory-cloud-datasnyc/shared';

export interface PagedState<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
  loading: boolean;
  refreshing: boolean;
  loadingMore: boolean;
  error: ApiError | null;
  lastUpdatedAt: Date | null;
}

export type LoadMode = 'initial' | 'refresh' | 'more';

export function createPagedState<T>(pageSize: number): PagedState<T> {
  return {
    items: [],
    total: 0,
    page: 1,
    pageSize,
    loading: false,
    refreshing: false,
    loadingMore: false,
    error: null,
    lastUpdatedAt: null,
  };
}

export function beginLoad<T>(state: PagedState<T>, mode: LoadMode): PagedState<T> {
  const flags = { ...state, loading: false, refreshing: false, loadingMore: false, error: null };
  if (mode === 'more') {
    return { ...flags, loadingMore: true };
  }
  if (mode === 'refresh') {
    return { ...flags, refreshing: true };
  }
  // 首次加载 / 条件变化：清空列表并回到第 1 页，避免旧筛选结果残留
  return { ...flags, items: [], total: 0, page: 1, loading: true };
}

export function applyPage<T>(
  state: PagedState<T>,
  mode: LoadMode,
  result: Paginated<T>,
  now: Date,
): PagedState<T> {
  return {
    ...state,
    items: mode === 'more' ? [...state.items, ...result.items] : result.items,
    total: result.total,
    page: result.page,
    pageSize: result.pageSize,
    loading: false,
    refreshing: false,
    loadingMore: false,
    error: null,
    lastUpdatedAt: now,
  };
}

export function failLoad<T>(state: PagedState<T>, error: ApiError): PagedState<T> {
  return { ...state, loading: false, refreshing: false, loadingMore: false, error };
}

export function hasMore<T>(state: PagedState<T>): boolean {
  return state.items.length < state.total;
}