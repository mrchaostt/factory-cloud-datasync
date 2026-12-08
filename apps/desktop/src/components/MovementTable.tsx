import type { Movement } from '@factory-cloud-datasnyc/shared';
import { formatQuantity } from '../lib/format';
import { Icon } from './Icon';

export interface MovementTableProps {
  items: Movement[];
  actorLabel(id: string): string;
  showActions?: boolean;
  onEdit?(id: string): void;
  onDelete?(id: string): void;
}

export function MovementTable({ items, actorLabel, showActions, onEdit, onDelete }: MovementTableProps) {
  const hasActions = showActions === false ? false : Boolean(onEdit || onDelete);
  return (
    <div className="table-wrap">
      <table className="table">
        <thead>
          <tr>
            <th>日期</th>
            <th>方向</th>
            <th>物料名称</th>
            <th>职工 / 去向</th>
            <th className="num">数量（件）</th>
            <th className="num">重量（吨）</th>
            <th>创建人</th>
            {hasActions ? <th className="num">操作</th> : null}
          </tr>
        </thead>
        <tbody>
          {items.map((item) => {
            const isIn = item.direction === 'in';
            const actor = item.createdByName.trim() || actorLabel(item.createdBy);
            return (
              <tr key={item.id} data-id={item.id}>
                <td className="col-muted">{item.occurredOn}</td>
                <td>
                  <span className={`tag tag--${isIn ? 'in' : 'out'}`}>
                    <span className="ic">
                      <Icon name={isIn ? 'arrowIn' : 'arrowOut'} size={12} />
                    </span>
                    {isIn ? '入库' : '出库'}
                  </span>
                </td>
                <td className="col-name" title={item.materialName}>
                  {item.materialName}
                </td>
                <td className="col-worker">
                  {isIn ? item.workerName?.trim() || '—' : item.destination?.trim() || '—'}
                </td>
                <td className="num">{formatQuantity(item.quantity)}</td>
                <td className="num">{item.weightKg}</td>
                <td>
                  <div className="table__person">
                    <span className="avatar-xs">{actor.slice(0, 1)}</span>
                    <span>{actor}</span>
                  </div>
                </td>
                {hasActions ? (
                  <td>
                    <div className="table__actions">
                      <button
                        type="button"
                        className="icon-btn"
                        title="编辑"
                        aria-label={`编辑 ${item.materialName}`}
                        onClick={() => onEdit?.(item.id)}
                      >
                        <Icon name="edit" size={15} />
                      </button>
                      <button
                        type="button"
                        className="icon-btn icon-btn--danger"
                        title="删除"
                        aria-label={`删除 ${item.materialName}`}
                        onClick={() => onDelete?.(item.id)}
                      >
                        <Icon name="trash" size={15} />
                      </button>
                    </div>
                  </td>
                ) : null}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}