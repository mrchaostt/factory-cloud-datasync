import { Image, StyleSheet, Text, View } from 'react-native';
import { RefreshStamp } from './RefreshStamp';
import { colors, serifTitle } from '../theme';

const BRAND_MARK = require('../../assets/brand-mark.png');

export interface ScreenHeaderProps {
  title: string;
  subtitle: string;
  lastUpdatedAt: Date | null;
  refreshing: boolean;
  error: boolean;
  /** 右上角徽标文案；首页/流水/结存为只读，职工/管理为可操作 */
  badge?: string;
}

export function ScreenHeader({
  title,
  subtitle,
  lastUpdatedAt,
  refreshing,
  error,
  badge = '只读',
}: ScreenHeaderProps) {
  return (
    <View style={styles.header}>
      <View style={styles.row}>
        <View style={styles.brandBadge}>
          <Image
            source={BRAND_MARK}
            style={styles.brandIcon}
            resizeMode="cover"
            accessibilityLabel="工厂物料"
          />
        </View>
        <Text style={styles.title} testID="screen-title">
          {title}
        </Text>
        <View style={styles.badge}>
          <Text style={styles.badgeText}>{badge}</Text>
        </View>
      </View>
      <Text style={styles.subtitle}>{subtitle}</Text>
      <View style={styles.stampBar}>
        <RefreshStamp at={lastUpdatedAt} refreshing={refreshing} error={error} />
        <Text style={styles.hint}>下拉可刷新</Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  header: {
    paddingTop: 4,
    paddingHorizontal: 16,
    paddingBottom: 11,
    backgroundColor: colors.surface,
    borderBottomWidth: 1,
    borderBottomColor: colors.line,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  brandBadge: {
    width: 26,
    height: 26,
    borderRadius: 6,
    overflow: 'hidden',
    backgroundColor: colors.side,
    borderWidth: 1,
    borderColor: 'rgba(204, 120, 92, 0.35)',
  },
  brandIcon: {
    width: '100%',
    height: '100%',
  },
  title: {
    ...serifTitle,
    fontSize: 19,
    fontWeight: '500',
    letterSpacing: -0.2,
    color: colors.ink,
  },
  badge: {
    marginLeft: 'auto',
    borderWidth: 1,
    borderColor: colors.line2,
    borderRadius: 3,
    paddingHorizontal: 4,
    paddingVertical: 1,
  },
  badgeText: {
    fontSize: 10,
    color: colors.ink3,
  },
  subtitle: {
    marginTop: 3,
    fontSize: 11,
    lineHeight: 16,
    color: colors.ink3,
  },
  stampBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginTop: 8,
    paddingVertical: 5,
    paddingHorizontal: 8,
    borderRadius: 5,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.surface2,
  },
  hint: {
    marginLeft: 'auto',
    fontSize: 10.5,
    color: colors.ink4,
  },
});