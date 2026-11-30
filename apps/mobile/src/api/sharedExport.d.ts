import type { MovementExcelExport } from '../types';

/**
 * 与 shared 卡约定的固定导出契约：GET /movements/export?date=YYYY-MM-DD。
 * shared 的 ApiClient 落地前由本声明补齐类型；集成合入后删除本文件并改用
 * shared 导出的 MovementExcelExport。
 */
declare module '@factory-cloud-datasnyc/shared' {
  interface ApiClient {
    exportMovementsExcel(occurredOn: string): Promise<MovementExcelExport>;
  }
}
