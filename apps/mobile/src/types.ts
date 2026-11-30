import type { Direction } from '@factory-cloud-datasnyc/shared';

export type PageKey = 'home' | 'movements' | 'stock' | 'workers' | 'manage';

export type SearchDirection = Direction | '';

export interface SearchValues {
  keyword: string;
  direction: SearchDirection;
  from: string;
  to: string;
}

/** shared 卡固定契约：单业务日 Excel 导出结果 */
export interface MovementExcelExport {
  fileName: string;
  base64: string;
  rowCount: number;
}