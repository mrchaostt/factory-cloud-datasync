import { StyleSheet, Text, View } from 'react-native';
import { refreshStampText } from '../lib/refresh';
import { colors, numberText } from '../theme';

export interface RefreshStampProps {
  at: Date | null;
  refreshing: boolean;
  error: boolean;
}

export function RefreshStamp({ at, refreshing, error }: RefreshStampProps) {
  const text = refreshStampText(at, refreshing, error);
  const dotColor = refreshing ? colors.warn : error ? colors.danger : colors.in;
  return (
    <View style={styles.row} accessibilityLiveRegion="polite" accessibilityLabel={text} testID="refresh-stamp">
      <View style={[styles.dot, { backgroundColor: dotColor }]} />
      <Text style={styles.text}>{text}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
  },
  dot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  text: {
    fontSize: 11,
    color: colors.ink3,
    ...numberText,
  },
});