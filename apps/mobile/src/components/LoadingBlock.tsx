import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { colors } from '../theme';

export function LoadingBlock({ text = '加载中…' }: { text?: string }) {
  return (
    <View style={styles.container}>
      <ActivityIndicator size="small" color={colors.brand} />
      <Text style={styles.text}>{text}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingVertical: 28,
    paddingHorizontal: 4,
  },
  text: {
    fontSize: 13,
    color: colors.ink3,
  },
});