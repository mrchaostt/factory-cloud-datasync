import { Pressable, StyleSheet, Text, View } from 'react-native';
import { colors, radius } from '../theme';

export interface LoadMoreFooterProps {
  visibleCount: number;
  total: number;
  hasMore: boolean;
  loadingMore: boolean;
  unit: '条' | '组';
  onPress: () => void;
}

export function LoadMoreFooter({
  visibleCount,
  total,
  hasMore,
  loadingMore,
  unit,
  onPress,
}: LoadMoreFooterProps) {
  return (
    <View style={styles.container}>
      {hasMore ? (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ disabled: loadingMore }}
          disabled={loadingMore}
          onPress={onPress}
          style={[styles.button, loadingMore ? styles.buttonDisabled : null]}
        >
          <Text style={styles.buttonText}>{loadingMore ? '加载中…' : '加载更多'}</Text>
        </Pressable>
      ) : null}
      <Text style={styles.meta}>
        {hasMore ? `已显示 ${visibleCount} / ${total} ${unit}` : total > 0 ? `已显示全部 ${total} ${unit}` : ''}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    alignItems: 'center',
    gap: 6,
    paddingTop: 14,
    paddingBottom: 4,
  },
  button: {
    width: '100%',
    height: 34,
    borderWidth: 1,
    borderColor: colors.line2,
    borderRadius: radius.sm,
    backgroundColor: colors.surface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  buttonDisabled: {
    opacity: 0.55,
  },
  buttonText: {
    fontSize: 13,
    fontWeight: '500',
    color: colors.ink,
  },
  meta: {
    fontSize: 11,
    color: colors.ink4,
  },
});