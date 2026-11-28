import Feather from '@expo/vector-icons/Feather';
import { RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { apiClient } from '../api/client';
import { Banner, type BannerAction } from '../components/Banner';
import { EmptyState } from '../components/EmptyState';
import { LoadingBlock } from '../components/LoadingBlock';
import { ScreenHeader } from '../components/ScreenHeader';
import { StatCard } from '../components/StatCard';
import { useAppActiveRefresh } from '../hooks/useAppActiveRefresh';
import { useTodayStats } from '../hooks/useTodayStats';
import { describeError } from '../lib/apiError';
import { formatDateFullCNFromISO } from '../lib/format';
import { colors } from '../theme';

export interface HomeScreenProps {
  onSessionExpired: () => void;
  sessionInMemory: boolean;
}

export function HomeScreen({ onSessionExpired, sessionInMemory }: HomeScreenProps) {
  const stats = useTodayStats(() => apiClient.statsToday());
  useAppActiveRefresh(stats.refresh);

  const notice = stats.error ? describeError(stats.error) : null;
  const actions: BannerAction[] = [];
  if (notice?.action === 'relogin') {
    actions.push({ label: '重新登录', primary: true, onPress: onSessionExpired });
  } else if (notice?.action === 'retry') {
    actions.push({ label: '重试', primary: true, onPress: stats.refresh });
  }

  return (
    <View style={styles.screen}>
      <ScreenHeader
        title="首页"
        subtitle="今日入库与出库汇总"
        lastUpdatedAt={stats.lastUpdatedAt}
        refreshing={stats.loading || stats.refreshing}
        error={stats.error !== null}
      />
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.content}
        refreshControl={
          <RefreshControl
            refreshing={stats.refreshing}
            onRefresh={stats.refresh}
            tintColor={colors.brand}
            colors={[colors.brand]}
          />
        }
      >
        {notice ? (
          <Banner tone="danger" title={notice.title} message={notice.message} actions={actions} />
        ) : null}
        {stats.data ? (
          <View style={styles.dateRow}>
            <Feather name="calendar" size={13} color={colors.ink3} />
            <Text style={styles.dateText}>{formatDateFullCNFromISO(stats.data.date)}</Text>
          </View>
        ) : null}
        {stats.data ? (
          <>
            <StatCard
              direction="in"
              recordCount={stats.data.in.recordCount}
              quantity={stats.data.in.quantity}
              weightKg={stats.data.in.weightKg}
            />
            <StatCard
              direction="out"
              recordCount={stats.data.out.recordCount}
              quantity={stats.data.out.quantity}
              weightKg={stats.data.out.weightKg}
            />
          </>
        ) : stats.loading ? (
          <LoadingBlock />
        ) : (
          <EmptyState title="暂时没有统计数据" description="请下拉刷新或稍后重试。" />
        )}
        <View style={styles.foot}>
          <Feather name="info" size={13} color={colors.ink4} style={styles.footIcon} />
          <Text style={styles.footText}>
            数据来自云端，打开、回到前台或下拉刷新时重新请求；流水与结存只读，工人与账号在「工人」「管理」中维护。
            {sessionInMemory ? ' 登录状态仅保存在内存中，关闭 App 后需重新登录。' : ''}
          </Text>
        </View>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: colors.canvas,
  },
  scroll: {
    flex: 1,
  },
  content: {
    gap: 11,
    paddingHorizontal: 14,
    paddingTop: 14,
    paddingBottom: 22,
  },
  dateRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  dateText: {
    fontSize: 12,
    fontWeight: '600',
    color: colors.ink2,
  },
  foot: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 7,
    paddingVertical: 9,
    paddingHorizontal: 11,
    borderWidth: 1,
    borderStyle: 'dashed',
    borderColor: colors.line2,
    borderRadius: 8,
    backgroundColor: colors.surface,
  },
  footIcon: {
    marginTop: 2,
  },
  footText: {
    flex: 1,
    fontSize: 11,
    lineHeight: 18,
    color: colors.ink3,
  },
});