import { useState } from 'react';
import { FlatList, RefreshControl, StyleSheet, View } from 'react-native';
import type { StockRow } from '@factory-cloud-datasnyc/shared';
import { apiClient } from '../api/client';
import { Banner, type BannerAction } from '../components/Banner';
import { EmptyState } from '../components/EmptyState';
import { LoadingBlock } from '../components/LoadingBlock';
import { LoadMoreFooter } from '../components/LoadMoreFooter';
import { ScreenHeader } from '../components/ScreenHeader';
import { SearchBar } from '../components/SearchBar';
import { StockCard } from '../components/StockCard';
import { useAppActiveRefresh } from '../hooks/useAppActiveRefresh';
import { usePagedResource } from '../hooks/usePagedResource';
import { describeError } from '../lib/apiError';
import type { SearchValues } from '../types';
import { colors } from '../theme';

const PAGE_SIZE = 20;

export interface StockScreenProps {
  onSessionExpired: () => void;
}

function Separator() {
  return <View style={styles.separator} />;
}

export function StockScreen({ onSessionExpired }: StockScreenProps) {
  const [filters, setFilters] = useState<SearchValues>({
    keyword: '',
    direction: '',
    from: '',
    to: '',
  });
  const [searchTick, setSearchTick] = useState(0);

  const resource = usePagedResource<StockRow>({
    pageSize: PAGE_SIZE,
    queryKey: `${filters.keyword}|${filters.from}|${filters.to}|${searchTick}`,
    fetchPage: (page, pageSize) =>
      apiClient.listStock({
        keyword: filters.keyword.length > 0 ? filters.keyword : undefined,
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
    filters.keyword.length > 0 || filters.from.length > 0 || filters.to.length > 0;

  const handleSearch = (values: SearchValues) => {
    setFilters({ keyword: values.keyword, direction: '', from: values.from, to: values.to });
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
        direction=""
        appliedFrom={filters.from}
        appliedTo={filters.to}
        showDirection={false}
        showDateRange
        onSubmit={handleSearch}
      />
    </View>
  );

  return (
    <View style={styles.screen}>
      <ScreenHeader
        title="结存"
        subtitle="按物料名称汇总"
        lastUpdatedAt={state.lastUpdatedAt}
        refreshing={state.loading || state.refreshing || state.loadingMore}
        error={state.error !== null}
      />
      <FlatList
        data={state.items}
        keyExtractor={(item) => item.materialId}
        renderItem={({ item }) => <StockCard item={item} />}
        ItemSeparatorComponent={Separator}
        ListHeaderComponent={header}
        ListEmptyComponent={
          state.loading ? (
            <LoadingBlock />
          ) : (
            <EmptyState
              title={state.error ? '加载失败' : filtered ? '没有匹配的物料结存' : '暂无结存数据'}
              description={
                state.error
                  ? '请点击上方「重试」或下拉刷新。'
                  : filtered
                    ? '试试更换关键字或清空日期范围。'
                    : '电脑端录入入库流水后，这里按物料名称显示结存。'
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
              unit="组"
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