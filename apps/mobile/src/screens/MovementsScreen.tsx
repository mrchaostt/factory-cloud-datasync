import { useCallback, useEffect, useRef, useState } from 'react';
import { FlatList, Pressable, RefreshControl, StyleSheet, Text, View } from 'react-native';
import type { ApiError, Movement } from '@factory-cloud-datasnyc/shared';
import { apiClient } from '../api/client';
import { Banner, type BannerAction } from '../components/Banner';
import { EmptyState } from '../components/EmptyState';
import { ExcelExportCard } from '../components/ExcelExportCard';
import { LoadingBlock } from '../components/LoadingBlock';
import { MovementCard } from '../components/MovementCard';
import { ScreenHeader } from '../components/ScreenHeader';
import { SearchBar } from '../components/SearchBar';
import { useAppActiveRefresh } from '../hooks/useAppActiveRefresh';
import { describeError, toApiError } from '../lib/apiError';
import type { SearchValues } from '../types';
import { colors, radius } from '../theme';

const PAGE_SIZE = 20;

export interface MovementsScreenProps {
  onSessionExpired: () => void;
}

interface MovementsPageState {
  items: Movement[];
  total: number;
  loading: boolean;
  refreshing: boolean;
  error: ApiError | null;
  lastUpdatedAt: Date | null;
}

const INITIAL_STATE: MovementsPageState = {
  items: [],
  total: 0,
  loading: true,
  refreshing: false,
  error: null,
  lastUpdatedAt: null,
};

interface PaginationBarProps {
  page: number;
  totalPages: number;
  total: number;
  disabled: boolean;
  onPrev: () => void;
  onNext: () => void;
}

function PaginationBar({ page, totalPages, total, disabled, onPrev, onNext }: PaginationBarProps) {
  const prevDisabled = disabled || page <= 1;
  const nextDisabled = disabled || page >= totalPages;
  return (
    <View style={styles.pagination}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ disabled: prevDisabled }}
        disabled={prevDisabled}
        onPress={onPrev}
        testID="movements-prev-page"
        style={[styles.pageButton, prevDisabled ? styles.pageButtonDisabled : null]}
      >
        <Text style={styles.pageButtonText}>上一页</Text>
      </Pressable>
      <Text style={styles.pageInfo} testID="movements-page-info">
        {`第 ${page} / ${totalPages} 页 · 共 ${total} 条`}
      </Text>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ disabled: nextDisabled }}
        disabled={nextDisabled}
        onPress={onNext}
        testID="movements-next-page"
        style={[styles.pageButton, nextDisabled ? styles.pageButtonDisabled : null]}
      >
        <Text style={styles.pageButtonText}>下一页</Text>
      </Pressable>
    </View>
  );
}

function Separator() {
  return <View style={styles.separator} />;
}

export function MovementsScreen({ onSessionExpired }: MovementsScreenProps) {
  const [filters, setFilters] = useState<SearchValues>({
    keyword: '',
    direction: '',
    from: '',
    to: '',
  });
  const [searchTick, setSearchTick] = useState(0);
  const [page, setPage] = useState(1);
  const [state, setState] = useState<MovementsPageState>(INITIAL_STATE);

  const listRef = useRef<FlatList<Movement>>(null);
  const ticketRef = useRef(0);

  const load = useCallback(
    async (targetPage: number, mode: 'page' | 'refresh') => {
      const ticket = ++ticketRef.current;
      setState((current) => ({
        ...current,
        items: mode === 'page' ? [] : current.items,
        loading: mode === 'page',
        refreshing: mode === 'refresh',
        error: null,
      }));
      try {
        const result = await apiClient.listMovements({
          keyword: filters.keyword.length > 0 ? filters.keyword : undefined,
          direction: filters.direction === '' ? undefined : filters.direction,
          from: filters.from.length > 0 ? filters.from : undefined,
          to: filters.to.length > 0 ? filters.to : undefined,
          page: targetPage,
          pageSize: PAGE_SIZE,
        });
        if (ticket !== ticketRef.current) {
          return;
        }
        const nextTotalPages = Math.max(1, Math.ceil(result.total / PAGE_SIZE));
        if (targetPage > nextTotalPages) {
          setPage(nextTotalPages);
          return;
        }
        setState({
          items: result.items,
          total: result.total,
          loading: false,
          refreshing: false,
          error: null,
          lastUpdatedAt: new Date(),
        });
      } catch (error) {
        if (ticket !== ticketRef.current) {
          return;
        }
        setState((current) => ({
          ...current,
          loading: false,
          refreshing: false,
          error: toApiError(error),
        }));
      }
    },
    [filters.keyword, filters.direction, filters.from, filters.to],
  );

  useEffect(() => {
    void load(page, 'page');
  }, [load, page, searchTick]);

  useEffect(
    () => () => {
      ticketRef.current += 1;
    },
    [],
  );

  const refresh = useCallback(() => {
    void load(page, 'refresh');
  }, [load, page]);

  useAppActiveRefresh(refresh);

  const notice = state.error ? describeError(state.error) : null;
  const actions: BannerAction[] = [];
  if (notice?.action === 'relogin') {
    actions.push({ label: '重新登录', primary: true, onPress: onSessionExpired });
  } else if (notice?.action === 'retry') {
    actions.push({ label: '重试', primary: true, onPress: refresh });
  }

  const filtered =
    filters.keyword.length > 0 ||
    filters.direction !== '' ||
    filters.from.length > 0 ||
    filters.to.length > 0;

  const totalPages = Math.max(1, Math.ceil(state.total / PAGE_SIZE));
  const paging = state.loading || state.refreshing;

  const handleSearch = (values: SearchValues) => {
    setFilters(values);
    setPage(1);
    setSearchTick((tick) => tick + 1);
  };

  const goToPage = (next: number) => {
    const clamped = Math.min(Math.max(1, next), totalPages);
    if (paging || clamped === page) {
      return;
    }
    setPage(clamped);
    listRef.current?.scrollToOffset({ offset: 0, animated: true });
  };

  const header = (
    <View style={styles.headerBlock}>
      {notice ? (
        <View style={styles.notice}>
          <Banner tone="danger" title={notice.title} message={notice.message} actions={actions} />
        </View>
      ) : null}
      <SearchBar
        appliedKeyword={filters.keyword}
        direction={filters.direction}
        appliedFrom={filters.from}
        appliedTo={filters.to}
        showDateRange
        placeholder="搜索物料、职工或去向"
        onSubmit={handleSearch}
      />
      <ExcelExportCard mode="movements" onSessionExpired={onSessionExpired} />
    </View>
  );

  return (
    <View style={styles.screen}>
      <ScreenHeader
        title="流水"
        subtitle="只读 · 按日期倒序"
        lastUpdatedAt={state.lastUpdatedAt}
        refreshing={state.loading || state.refreshing}
        error={state.error !== null}
      />
      <FlatList
        ref={listRef}
        data={state.items}
        keyExtractor={(item) => item.id}
        renderItem={({ item }) => <MovementCard item={item} />}
        ItemSeparatorComponent={Separator}
        ListHeaderComponent={header}
        ListEmptyComponent={
          state.loading ? (
            <LoadingBlock />
          ) : (
            <EmptyState
              title={state.error ? '加载失败' : filtered ? '没有符合条件的流水' : '暂无流水记录'}
              description={
                state.error
                  ? '请点击上方「重试」或下拉刷新。'
                  : filtered
                    ? '试试更换关键字或选择「全部」。'
                    : '电脑端录入入库或出库后，这里会显示最新记录。'
              }
            />
          )
        }
        ListFooterComponent={
          state.items.length > 0 || state.total > 0 ? (
            <PaginationBar
              page={page}
              totalPages={totalPages}
              total={state.total}
              disabled={paging}
              onPrev={() => goToPage(page - 1)}
              onNext={() => goToPage(page + 1)}
            />
          ) : undefined
        }
        contentContainerStyle={[
          styles.content,
          state.items.length === 0 ? styles.contentEmpty : null,
        ]}
        refreshControl={
          <RefreshControl
            refreshing={state.refreshing}
            onRefresh={refresh}
            tintColor={colors.brand}
            colors={[colors.brand]}
          />
        }
      />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: colors.canvas,
  },
  content: {
    paddingHorizontal: 14,
    paddingTop: 14,
    paddingBottom: 22,
  },
  contentEmpty: {
    flexGrow: 1,
  },
  headerBlock: {
    gap: 12,
    marginBottom: 12,
  },
  notice: {
    marginBottom: 2,
  },
  separator: {
    height: 6,
  },
  pagination: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginTop: 12,
    paddingVertical: 6,
    paddingHorizontal: 8,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radius.lg,
    backgroundColor: colors.surface,
  },
  pageButton: {
    height: 30,
    paddingHorizontal: 12,
    borderWidth: 1,
    borderColor: colors.line2,
    borderRadius: radius.sm,
    backgroundColor: colors.surface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pageButtonDisabled: {
    opacity: 0.45,
  },
  pageButtonText: {
    fontSize: 12.5,
    fontWeight: '500',
    color: colors.ink,
  },
  pageInfo: {
    flex: 1,
    textAlign: 'center',
    fontSize: 11.5,
    color: colors.ink3,
  },
});
