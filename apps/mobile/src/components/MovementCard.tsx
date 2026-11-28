import Feather from '@expo/vector-icons/Feather';
import { StyleSheet, Text, View } from 'react-native';
import type { Movement } from '@factory-cloud-datasnyc/shared';
import { formatIsoTime, formatQuantity, formatShortDate } from '../lib/format';
import { cardShadow, colors, numberText, radius } from '../theme';

export interface MovementCardProps {
  item: Movement;
}

export function MovementCard({ item }: MovementCardProps) {
  const isIn = item.direction === 'in';
  const tone = isIn ? colors.in : colors.out;
  const label = isIn ? '入库' : '出库';
  return (
    <View style={styles.card} testID="movement-card">
      <View style={styles.top}>
        <View style={[styles.tag, { backgroundColor: isIn ? colors.inTint : colors.outTint }]}>
          <Feather name={isIn ? 'arrow-down' : 'arrow-up'} size={11} color={tone} />
          <Text style={[styles.tagText, { color: tone }]}>{label}</Text>
        </View>
        <Text style={styles.name} numberOfLines={1}>
          {item.materialName}
        </Text>
        <Text style={styles.date}>{formatShortDate(item.occurredOn)}</Text>
      </View>
      <View style={styles.workerRow}>
        <Feather name={isIn ? 'users' : 'map-pin'} size={12} color={colors.ink3} />
        <Text
          style={styles.workerName}
          numberOfLines={1}
          testID={isIn ? 'movement-worker-name' : 'movement-destination'}
        >
          {isIn
            ? `工人：${item.workerName?.trim() || '—'}`
            : `去向：${item.destination?.trim() || '—'}`}
        </Text>
      </View>
      <View style={styles.numbers}>
        <View style={styles.numberItem}>
          <Text style={styles.numberLabel}>{label}数量</Text>
          <Text style={[styles.numberValue, { color: tone }]}>{formatQuantity(item.quantity)} 件</Text>
        </View>
        <View style={styles.numberItem}>
          <Text style={styles.numberLabel}>{label}重量</Text>
          <Text style={[styles.numberValue, { color: tone }]}>{item.weightKg} 吨</Text>
        </View>
      </View>
      <View style={styles.foot}>
        <Feather name="user" size={12} color={colors.ink3} />
        <Text style={styles.footText}>创建人 {item.createdByName.trim() || item.createdBy}</Text>
        <Text style={styles.footTime}>{formatIsoTime(item.createdAt)}</Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    paddingVertical: 12,
    paddingHorizontal: 13,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radius.lg,
    backgroundColor: colors.surface,
    ...cardShadow,
  },
  top: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    marginBottom: 7,
  },
  tag: {
    height: 20,
    paddingHorizontal: 7,
    borderRadius: 4,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  tagText: {
    fontSize: 11,
    fontWeight: '600',
  },
  name: {
    flexShrink: 1,
    fontSize: 13.5,
    fontWeight: '600',
    color: colors.ink,
  },
  date: {
    marginLeft: 'auto',
    fontSize: 11.5,
    color: colors.ink3,
    ...numberText,
  },
  workerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    marginBottom: 7,
  },
  workerName: {
    flexShrink: 1,
    fontSize: 12,
    fontWeight: '500',
    color: colors.ink2,
  },
  numbers: {
    flexDirection: 'row',
    gap: 8,
    paddingTop: 9,
    borderTopWidth: 1,
    borderTopColor: colors.line,
    borderStyle: 'dashed',
  },
  numberItem: {
    flex: 1,
  },
  numberLabel: {
    fontSize: 11,
    color: colors.ink3,
    marginBottom: 2,
  },
  numberValue: {
    fontSize: 15,
    fontWeight: '600',
    ...numberText,
  },
  foot: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginTop: 8,
  },
  footText: {
    fontSize: 11,
    color: colors.ink3,
  },
  footTime: {
    marginLeft: 'auto',
    fontSize: 11,
    color: colors.ink4,
    ...numberText,
  },
});