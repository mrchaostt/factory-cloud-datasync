import { useState } from 'react';
import { FlatList, RefreshControl, StyleSheet, View } from 'react-native';
import type { Movement } from '@factory-cloud-datasnyc/shared';
import { apiClient } from '../api/client';
import { Banner, type BannerAction } from '../components/Banner';
import { EmptyState } from '../components/EmptyState';
import { ExcelExportCard } from '../components/ExcelExportCard';
import { LoadingBlock } from '../components/LoadingBlock';
import { LoadMoreFooter } from '../components/LoadMoreFooter';
import { MovementCard } from '../components/MovementCard';
import { ScreenHeader } from '../components/ScreenHeader';
import { SearchBar } from '../components/SearchBar';
import { useAppActiveRefresh } from '../hooks/useAppActiveRefresh';
import { usePagedResource } from '../hooks/usePagedResource';
import { describeError } from '../lib/apiError';
import type { SearchValues } from '../types';
import { colors } from '../theme';

const PAGE_SIZE = 20;

export interface MovementsScreenProps {
  onSessionExpired: () => void;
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

  const resource = usePagedResource<Movement>({
    pageSize: PAGE_SIZE,
    queryKey: `${filters.keyword}|${filters.direction}|${filters.from}|${filters.to}|${searchTick}`,
    fetchPage: (page, pageSize) =>
      apiClient.listMovements({
        keyword: filters.keyword.length > 0 ? filters.keyword : undefined,
        direction: filters.direction === '' ? undefined : filters.direction,
        from: filters.from.length > 0 ? filters.from : undefined,
        to: filters.to.length > 0 ? filters.to : undefined,
        page,
        pageSize,
      }),
  });
  useAppActiveRefresh(resource.refresh);

  const { state } = resource;
  const notice = state.error ? describeError(state.error) : null;
  const actions: BannerAction[] = [];
  if (notice?.action === 'relogin') {
    actions.push({ label: '重新登录', primary: true, onPress: onSessionExpired });
  } else if (notice?.action === 'retry') {
    actions.push({ label: '重试', primary: true, onPress: resource.refresh });
  }

  const filtered =
    filters.keyword.length > 0 ||
    filters.direction !== '' ||
    filters.from.length > 0 ||
    filters.to.length > 0;

  const handleSearch = (values: SearchValues) => {
    setFilters(values);
    setSearchTick((tick) => tick + 1);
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
        placeholder="搜索物料、工人或去向"
        onSubmit={handleSearch}
      />
      <ExcelExportCard onSessionExpired={onSessionExpired} />
    </View>
  );

  return (
    <View style={styles.screen}>
      <ScreenHeader
        title="流水"
        subtitle="只读 · 按日期倒序"
        lastUpdatedAt={state.lastUpdatedAt}
        refreshing={state.loading || state.refreshing || state.loadingMore}
        error={state.error !== null}
      />
      <FlatList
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
          state.items.length > 0 ? (
            <LoadMoreFooter
              visibleCount={state.items.length}
              total={state.total}
              hasMore={resource.hasMore}
              loadingMore={state.loadingMore}
              unit="条"
              onPress={resource.loadMore}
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
            onRefresh={resource.refresh}
            tintColor={colors.brand}
            colors={[colors.brand]}
          />
        }
        onEndReachedThreshold={0.3}
        onEndReached={() => {
          if (resource.hasMore && !state.loading && !state.refreshing && !state.loadingMore) {
            resource.loadMore();
          }
        }}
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
    height: 10,
  },
});