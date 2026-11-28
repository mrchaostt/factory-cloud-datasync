import { Icon } from './Icon';
import { compareDecimal } from '../lib/decimal';
import { formatQuantity } from '../lib/format';

export interface BalanceHintProps {
  name: string;
  quantity: string;
  weightKg: string;
  exists: boolean;
  excludingSelf?: boolean;
  compare?: { quantity: string; weightKg: string };
}

export function BalanceHint({ name, quantity, weightKg, excludingSelf, compare }: BalanceHintProps) {
  const isZero = compareDecimal(quantity, '0.000') === 0 && compareDecimal(weightKg, '0.000') === 0;
  let exceeds = false;
  if (compare) {
    const quantityCompare = compare.quantity.trim() === '' ? null : compareDecimal(compare.quantity, quantity);
    const weightCompare = compare.weightKg.trim() === '' ? null : compareDecimal(compare.weightKg, weightKg);
    exceeds = (quantityCompare ?? 0) > 0 || (weightCompare ?? 0) > 0;
  }

  const tone = isZero ? ' balance--zero' : exceeds ? ' balance--low' : '';
  let note = excludingSelf
    ? '编辑中：这里的结存已扣除本条流水，是本次最多可出库的数量与重量。'
    : '出库数量与重量都不能超过当前结存。';
  if (isZero) {
    note = excludingSelf ? '扣除本条后该物料结存为 0，本次无法出库。' : '该物料当前结存为 0，无法出库。';
  } else if (exceeds) {
    note = `本次出库已超过${excludingSelf ? '可出库量' : '当前结存'}，保存会被服务端拒绝。`;
  }

  return (
    <div className={`balance${tone}`}>
      <div className="balance__head">
        <Icon name="box" size={13} />
        当前结存
        {excludingSelf ? <span className="tag tag--muted">不含本条</span> : null}
        <span className="balance__key">{name}</span>
      </div>
      <div className="balance__grid">
        <div>
          <div className="balance__label">数量结存</div>
          <div className="balance__value">{formatQuantity(quantity)} 件</div>
        </div>
        <div>
          <div className="balance__label">重量结存</div>
          <div className="balance__value">{weightKg} 吨</div>
        </div>
      </div>
      <div className="balance__note">{note}</div>
    </div>
  );
}