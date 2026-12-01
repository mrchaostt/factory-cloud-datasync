/**
 * 客户端与服务端共用的数据契约。
 *
 * 金额口径：quantity / weightKg 及其所有合计一律为十进制字符串，固定 3 位小数，
 * 例如 "12.500"。客户端不得 parseFloat 后求和，汇总以服务端 numeric 结果为准。
 */

export type Direction = 'in' | 'out';

export type Role = 'admin' | 'logger';

/** 调用方类型：手机端仅允许 admin（老板）登录，服务端按该请求头区分 */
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
  /** 老板账号只有一位，新建账号仅支持 logger；省略时服务端默认 logger */
  role?: 'logger';
  password: string;
}

export interface UpdateUserInput {
  displayName?: string;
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
  /** 工人主键；入库关联工人，出库或一期历史流水可为 null */
  workerId: string | null;
  /** 工人姓名快照，写入时由服务端按 workerId 回填，客户端不可传 */
  workerName: string | null;
  /** 出库去向（如 xx公司、xx人）；入库或未填写时为 null */
  destination?: string | null;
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
  /** 联系电话；选填，未填写为 null */
  phone: string | null;
  active: boolean;
  createdAt: string;
  updatedAt: string;
  deactivatedAt: string | null;
}

export interface WorkerInput {
  name: string;
  phone?: string | null;
}

export interface WorkerPatch {
  name?: string;
  phone?: string | null;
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

/** 按业务日导出的流水 Excel：base64 为完整 XLSX 字节，rowCount 为明细数据行数 */
export interface MovementExcelExport {
  fileName: string;
  base64: string;
  rowCount: number;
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
  /** 工人主键；入库由服务端校验必填，出库不关联工人 */
  workerId?: string | null;
  /** 出库去向（选填，留空或 null 表示不填）；入库不填写 */
  destination?: string | null;
  quantity: string;
  weightKg: string;
  /** 客户端幂等键（离线同步防重）；相同键重复提交返回已落库记录 */
  clientRequestId?: string | null;
}

/** PATCH 为部分更新，但至少包含一个业务字段 */
export type MovementPatch = Partial<MovementInput>;

/** 批量录入多条规格：入库传 workerId，出库去向可选 */
export interface MovementBatchItem {
  materialId: string;
  quantity: string;
  weightKg: string;
}

export interface MovementBatchInput {
  direction: Direction;
  occurredOn: string;
  workerId?: string | null;
  destination?: string | null;
  items: MovementBatchItem[];
  /** 客户端幂等键（离线同步防重）；相同键重复提交返回已落库记录 */
  clientRequestId?: string | null;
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
  /** YYYY-MM-DD；仅聚合 occurred_on >= from 的未删除流水 */
  from?: string;
  /** YYYY-MM-DD；仅聚合 occurred_on <= to 的未删除流水 */
  to?: string;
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

export interface QuickMaterialsConfigResult {
  in: Material[];
  out: Material[];
  allMaterials: Material[];
}

export interface SaveQuickMaterialsConfigInput {
  direction: Direction;
  materialIds: string[];
}

export interface CreateMaterialOptions {
  addToIn?: boolean;
  addToOut?: boolean;
}