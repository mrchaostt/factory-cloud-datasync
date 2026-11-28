/**
 * 客户端与服务端共用的数据契约。
 *
 * 金额口径：quantity / weightKg 及其所有合计一律为十进制字符串，固定 3 位小数，
 * 例如 "12.500"。客户端不得 parseFloat 后求和，汇总以服务端 numeric 结果为准。
 */

export type Direction = 'in' | 'out';

export type Role = 'editor' | 'viewer';

/** 调用方类型：手机端仅允许 viewer（老板）登录，服务端按该请求头区分 */
export type ClientType = 'desktop' | 'mobile';

export interface User {
  id: string;
  displayName: string;
  role: Role;
}

/** 账号管理列表项（不含密码哈希等敏感字段） */
export interface UserAccount {
  id: string;
  username: string;
  displayName: string;
  role: Role;
  enabled: boolean;
  createdAt: string;
}

export interface CreateUserInput {
  username: string;
  displayName: string;
  role: Role;
  password: string;
}

export interface UpdateUserInput {
  displayName?: string;
  role?: Role;
  enabled?: boolean;
}

export interface ChangePasswordInput {
  currentPassword: string;
  newPassword: string;
}

export interface ResetPasswordInput {
  newPassword: string;
}

export interface UserListResult {
  items: UserAccount[];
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
  /** 工人主键；一期历史流水可为 null */
  workerId: string | null;
  /** 工人姓名快照，写入时由服务端按 workerId 回填，客户端不可传 */
  workerName: string | null;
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

/** 工人主数据；允许重名，active=false 视为已离厂 */
export interface Worker {
  id: string;
  name: string;
  active: boolean;
  createdAt: string;
  updatedAt: string;
  deactivatedAt: string | null;
}

export interface WorkerInput {
  name: string;
}

export interface WorkerPatch {
  name?: string;
  active?: boolean;
}

export interface WorkerListResult {
  items: Worker[];
}

/** 按工人聚合的规格产量：同一物料跨多条流水汇总，金额口径与结存一致 */
export interface WorkerProductionItem {
  materialId: string;
  materialName: string;
  recordCount: number;
  inQty: string;
  inWeight: string;
  outQty: string;
  outWeight: string;
}

export interface WorkerProductionResult {
  worker: Worker;
  from: string | null;
  to: string | null;
  direction: Direction | null;
  items: WorkerProductionItem[];
  movements: Movement[];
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
  /** 工人主键；第二期由前端/后端按规则校验必填，兼容一期历史编辑可为空 */
  workerId?: string | null;
  quantity: string;
  weightKg: string;
}

/** PATCH 为部分更新，但至少包含一个业务字段 */
export type MovementPatch = Partial<MovementInput>;

/** 按工人录入多条规格产量：一次提交一个方向、一个工人、多个物料规格 */
export interface MovementBatchItem {
  materialId: string;
  quantity: string;
  weightKg: string;
}

export interface MovementBatchInput {
  direction: Direction;
  occurredOn: string;
  workerId: string;
  items: MovementBatchItem[];
}

export interface MovementQuery {
  keyword?: string;
  direction?: Direction;
  /** YYYY-MM-DD */
  from?: string;
  /** YYYY-MM-DD */
  to?: string;
  workerId?: string;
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