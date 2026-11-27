/**
 * 客户端与服务端共用的数据契约。
 *
 * 金额口径：quantity / weightKg 及其所有合计一律为十进制字符串，固定 3 位小数，
 * 例如 "12.500"。客户端不得 parseFloat 后求和，汇总以服务端 numeric 结果为准。
 */

export type Direction = 'in' | 'out';

export type Role = 'editor' | 'viewer';

export interface User {
  id: string;
  displayName: string;
  role: Role;
}

export interface Material {
  id: string;
  name: string;
}

export interface Movement {
  id: string;
  direction: Direction;
  occurredOn: string;
  materialId: string;
  /** 物料名称快照，写入时由服务端按 materialId 回填，客户端不可传 */
  materialName: string;
  quantity: string;
  weightKg: string;
  createdBy: string;
  /** 创建人展示名，服务端按 createdBy 关联 users.display_name 回填 */
  createdByName: string;
  updatedBy: string;
  /** 最后修改人展示名，服务端按 updatedBy 关联 users.display_name 回填 */
  updatedByName: string;
  createdAt: string;
  updatedAt: string;
}

/** 结存按物料单键汇总（决策 D1：无编码/规格） */
export interface StockRow {
  materialId: string;
  materialName: string;
  inQty: string;
  inWeight: string;
  outQty: string;
  outWeight: string;
  balanceQty: string;
  balanceWeight: string;
}

export interface StatsBucket {
  recordCount: number;
  quantity: string;
  weightKg: string;
}

export interface StatsToday {
  /** 统计基准日，Asia/Shanghai，YYYY-MM-DD */
  date: string;
  in: StatsBucket;
  out: StatsBucket;
}

export interface Paginated<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}

export interface LoginResult {
  token: string;
  user: User;
}

export interface HealthStatus {
  status: 'ok' | 'degraded';
  database: 'up' | 'down';
}

/** 写请求字段：materialName 由服务端按 materialId 回填 */
export interface MovementInput {
  direction: Direction;
  occurredOn: string;
  materialId: string;
  quantity: string;
  weightKg: string;
}

/** PATCH 为部分更新，但至少包含一个业务字段 */
export type MovementPatch = Partial<MovementInput>;

export interface MovementQuery {
  keyword?: string;
  direction?: Direction;
  /** YYYY-MM-DD */
  from?: string;
  /** YYYY-MM-DD */
  to?: string;
  page?: number;
  pageSize?: number;
}

export interface StockQuery {
  keyword?: string;
  page?: number;
  pageSize?: number;
}

export interface MaterialListResult {
  items: Material[];
}

export interface QuickMaterialsResult {
  direction: Direction;
  items: Material[];
}