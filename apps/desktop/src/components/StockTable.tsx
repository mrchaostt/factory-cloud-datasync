import type { StockRow } from '@factory-cloud-datasnyc/shared';
import { formatQuantity } from '../lib/format';

export interface StockTableProps {
  items: StockRow[];
}

function Pair({ quantity, weight }: { quantity: string; weight: string }) {
  return (
    <div className="cell-pair">
      <span className="num">{formatQuantity(quantity)} 件</span>
      <span className="num sub">{weight} 吨</span>
    </div>
  );
}

export function StockTable({ items }: StockTableProps) {
  return (
    <div className="table-wrap">
      <table className="table">
        <thead>
          <tr>
            <th>物料名称</th>
            <th className="num">累计入库</th>
            <th className="num">累计出库</th>
            <th className="num">当前结存</th>
          </tr>
        </thead>
        <tbody>
          {items.map((item) => (
            <tr key={item.materialId}>
              <td className="col-name" title={item.materialName}>
                {item.materialName}
              </td>
              <td className="num">
                <Pair quantity={item.inQty} weight={item.inWeight} />
              </td>
              <td className="num">
                <Pair quantity={item.outQty} weight={item.outWeight} />
              </td>
              <td className="num">
                <div className="cell-pair cell-pair--strong">
                  <span className="num">{formatQuantity(item.balanceQty)} 件</span>
                  <span className="num sub">{item.balanceWeight} 吨</span>
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}