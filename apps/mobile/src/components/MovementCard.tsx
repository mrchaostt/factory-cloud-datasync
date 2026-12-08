import Feather from '@expo/vector-icons/Feather';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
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
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        style={styles.scroller}
        contentContainerStyle={styles.row}
        testID="movement-card-scroll"
      >
        <View style={[styles.tag, { backgroundColor: isIn ? colors.inTint : colors.outTint }]}>
          <Feather name={isIn ? 'arrow-down' : 'arrow-up'} size={11} color={tone} />
          <Text style={[styles.tagText, { color: tone }]}>{label}</Text>
        </View>
        <Text style={styles.name} numberOfLines={1}>
          {item.materialName}
        </Text>
        <Text style={[styles.numberValue, { color: tone }]} numberOfLines={1}>
          {formatQuantity(item.quantity)} 件
        </Text>
        <Text style={styles.numberValue} numberOfLines={1}>
          {item.weightKg} 吨
        </Text>
        <View style={styles.inline}>
          <Feather name={isIn ? 'users' : 'map-pin'} size={12} color={colors.ink3} />
          <Text
            style={styles.workerName}
            numberOfLines={1}
            testID={isIn ? 'movement-worker-name' : 'movement-destination'}
          >
            {isIn
              ? `职工：${item.workerName?.trim() || '—'}`
              : `去向：${item.destination?.trim() || '—'}`}
          </Text>
        </View>
        <Text style={styles.date} numberOfLines={1}>
          {formatShortDate(item.occurredOn)}
        </Text>
        <View style={styles.inline}>
          <Feather name="user" size={12} color={colors.ink3} />
          <Text style={styles.footText} numberOfLines={1}>
            创建人 {item.createdByName.trim() || item.createdBy}
          </Text>
        </View>
        <Text style={styles.footTime} numberOfLines={1}>
          {formatIsoTime(item.createdAt)}
        </Text>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    height: 44,
    justifyContent: 'center',
    paddingHorizontal: 10,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radius.lg,
    backgroundColor: colors.surface,
    ...cardShadow,
  },
  scroller: {
    flexGrow: 0,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  tag: {
    height: 20,
    paddingHorizontal: 7,
    borderRadius: 4,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    flexShrink: 0,
  },
  tagText: {
    fontSize: 11,
    fontWeight: '600',
  },
  name: {
    flexShrink: 0,
    fontSize: 13.5,
    fontWeight: '600',
    color: colors.ink,
  },
  numberValue: {
    flexShrink: 0,
    fontSize: 12.5,
    fontWeight: '600',
    color: colors.ink2,
    ...numberText,
  },
  inline: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    flexShrink: 0,
  },
  workerName: {
    flexShrink: 0,
    fontSize: 12,
    fontWeight: '500',
    color: colors.ink2,
  },
  date: {
    flexShrink: 0,
    fontSize: 11.5,
    color: colors.ink3,
    ...numberText,
  },
  footText: {
    flexShrink: 0,
    fontSize: 11,
    color: colors.ink3,
  },
  footTime: {
    flexShrink: 0,
    fontSize: 11,
    color: colors.ink4,
    ...numberText,
  },
});
