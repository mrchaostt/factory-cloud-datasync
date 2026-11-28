import type { Direction } from '@factory-cloud-datasnyc/shared';
import { formatQuantity } from '../lib/format';
import { Icon } from './Icon';

export interface StatCardProps {
  direction: Direction;
  recordCount: number;
  quantity: string;
  weightKg: string;
  badge?: string;
  foot?: string;
  emptyHint?: string;
}

export function StatCard({
  direction,
  recordCount,
  quantity,
  weightKg,
  badge,
  foot,
  emptyHint
}: StatCardProps) {
  const label = direction === 'in' ? '入库' : '出库';
  const empty = recordCount === 0;
  const hint = emptyHint ?? `今日暂无${label}记录`;

  return (
    <div className={`stat-card stat-card--${direction}`}>
      <div className="stat-card__head">
        <span className={`tag tag--${direction}`}>
          <Icon name={direction === 'in' ? 'arrowIn' : 'arrowOut'} />
          {label}
        </span>
        <span className="stat-card__title">今日{label}</span>
        <span className="stat-card__badge">{badge ?? '当日'}</span>
      </div>
      <div className="stat-card__grid">
        <div className="stat-card__item">
          <div className="stat-card__label">记录数</div>
          <div className="stat-card__value num">{recordCount}</div>
        </div>
        <div className="stat-card__item">
          <div className="stat-card__label">总数量</div>
          <div className="stat-card__value num">
            {formatQuantity(quantity)}
            <span className="stat-card__unit">件</span>
          </div>
        </div>
        <div className="stat-card__item">
          <div className="stat-card__label">总重量</div>
          <div className="stat-card__value num">
            {weightKg}
            <span className="stat-card__unit">吨</span>
          </div>
        </div>
      </div>
      <div className="stat-card__foot">{empty ? hint : (foot ?? '数量单位：件 · 重量单位：吨')}</div>
    </div>
  );
}