import { StyleSheet, Text, View } from 'react-native';
import type { StockRow } from '@factory-cloud-datasnyc/shared';
import { formatQuantity } from '../lib/format';
import { cardShadow, colors, numberText, radius } from '../theme';

export interface StockCardProps {
  item: StockRow;
}

interface RowProps {
  label: string;
  quantity: string;
  weight: string;
  tone?: string;
  strong?: boolean;
}

function StockRowLine({ label, quantity, weight, tone, strong = false }: RowProps) {
  return (
    <View style={styles.row}>
      <Text style={[styles.label, strong ? styles.labelStrong : null]}>{label}</Text>
      <Text style={[styles.value, strong ? styles.valueStrong : null, tone ? { color: tone } : null]}>
        {formatQuantity(quantity)} 件
      </Text>
      <Text style={[styles.value, strong ? styles.valueStrong : null]}>{weight} 吨</Text>
    </View>
  );
}

/** 结存按物料名称单键汇总（服务端已分组），数量按整数去尾零展示，重量保持 3 位小数 */
export function StockCard({ item }: StockCardProps) {
  return (
    <View style={styles.card} testID="stock-card">
      <Text style={styles.name} numberOfLines={1}>
        {item.materialName}
      </Text>
      <StockRowLine label="累计入库" quantity={item.inQty} weight={item.inWeight} tone={colors.in} />
      <StockRowLine label="累计出库" quantity={item.outQty} weight={item.outWeight} tone={colors.out} />
      <View style={styles.divider} />
      <StockRowLine
        label="当前结存"
        quantity={item.balanceQty}
        weight={item.balanceWeight}
        strong
      />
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
  name: {
    fontSize: 13.5,
    fontWeight: '600',
    color: colors.ink,
    marginBottom: 9,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: 8,
    paddingVertical: 2,
  },
  label: {
    flex: 1,
    fontSize: 11.5,
    color: colors.ink3,
  },
  labelStrong: {
    fontSize: 11.5,
    fontWeight: '600',
    color: colors.ink2,
  },
  value: {
    flex: 1,
    fontSize: 12,
    textAlign: 'right',
    color: colors.ink,
    ...numberText,
  },
  valueStrong: {
    fontSize: 13,
    fontWeight: '600',
    color: colors.ink,
  },
  divider: {
    marginTop: 3,
    paddingTop: 7,
    borderTopWidth: 1,
    borderTopColor: colors.line,
    borderStyle: 'dashed',
  },
});