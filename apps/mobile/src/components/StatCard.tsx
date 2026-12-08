import Feather from '@expo/vector-icons/Feather';
import { StyleSheet, Text, View } from 'react-native';
import type { Direction } from '@factory-cloud-datasnyc/shared';
import { formatQuantity } from '../lib/format';
import { cardShadow, colors, numberText, radius, serifTitle } from '../theme';

export interface StatCardProps {
  direction: Direction;
  recordCount: number;
  quantity: string;
  weightKg: string;
}

export function StatCard({ direction, recordCount, quantity, weightKg }: StatCardProps) {
  const isIn = direction === 'in';
  const tone = isIn ? colors.in : colors.out;
  const label = isIn ? '入库' : '出库';
  return (
    <View style={styles.card}>
      <View style={[styles.accent, { backgroundColor: tone }]} />
      <View style={styles.head}>
        <Feather name={isIn ? 'arrow-down' : 'arrow-up'} size={14} color={tone} />
        <Text style={[styles.headText, { color: tone }]}>今日{label}</Text>
        <Text style={styles.count}>{recordCount} 条记录</Text>
      </View>
      <View style={styles.grid}>
        <View style={styles.item}>
          <Text style={styles.label}>总数量</Text>
          <Text style={styles.value}>
            {formatQuantity(quantity)}
            <Text style={styles.unit}> 件</Text>
          </Text>
        </View>
        <View style={styles.item}>
          <Text style={styles.label}>总重量</Text>
          <Text style={styles.value}>
            {weightKg}
            <Text style={styles.unit}> 吨</Text>
          </Text>
        </View>
      </View>
      {recordCount === 0 ? <Text style={styles.empty}>今日暂无{label}记录</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    paddingVertical: 13,
    paddingHorizontal: 14,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radius.lg,
    backgroundColor: colors.surface,
    overflow: 'hidden',
    ...cardShadow,
  },
  accent: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    left: 0,
    width: 3,
  },
  head: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginBottom: 10,
  },
  headText: {
    fontSize: 12.5,
    fontWeight: '600',
  },
  count: {
    marginLeft: 'auto',
    fontSize: 11,
    color: colors.ink3,
    ...numberText,
  },
  grid: {
    flexDirection: 'row',
    gap: 10,
  },
  item: {
    flex: 1,
  },
  label: {
    fontSize: 11,
    color: colors.ink3,
    marginBottom: 2,
  },
  value: {
    ...serifTitle,
    fontSize: 20,
    fontWeight: '500',
    letterSpacing: -0.2,
    color: colors.ink,
    ...numberText,
  },
  unit: {
    fontSize: 11,
    fontWeight: '500',
    color: colors.ink3,
  },
  empty: {
    marginTop: 8,
    fontSize: 11,
    color: colors.ink3,
  },
});