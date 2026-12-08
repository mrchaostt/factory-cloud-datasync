import type {
  ChangePasswordInput,
  ClientType,
  CreateMaterialOptions,
  CreateUserInput,
  Direction,
  HealthStatus,
  LoginResult,
  Material,
  MaterialListResult,
  Movement,
  MovementBatchInput,
  MovementExcelExport,
  MovementExportRange,
  MovementInput,
  MovementPatch,
  MovementQuery,
  Paginated,
  QuickMaterialsConfigResult,
  QuickMaterialsResult,
  ResetPasswordInput,
  SaveQuickMaterialsConfigInput,
  StockQuery,
  StockRow,
  StatsToday,
  UpdateUserInput,
  User,
  UserAccount,
  UserListResult,
  Worker,
  WorkerInput,
  WorkerListResult,
  WorkerPatch,
  WorkerProductionResult,
} from './dto.js';
import { bytesToBase64 } from './binary.js';
import { buildMovementDetailsWorkbook } from './movement-detail-workbook.js';
import type { MovementDetailWorkbook } from './movement-detail-workbook.js';
import { buildMovementsWorkbook } from './movement-workbook.js';
import type { MovementWorkbook } from './movement-workbook.js';
import { ApiError } from './errors.js';
import { isDirection, isManagerRole, isOccurredOn, normalizePageParams } from './validation.js';

/** 导出流程依赖的流水字段 */
interface MovementRowForExport {
  id: string;
  occurredOn: string;
  workerId?: string | null;
  workerName?: string | null;
  materialName: string;
  direction: Direction;
  quantity: string;
  weightKg: string;
  createdAt?: string;
}

export interface ApiResponseLike {
  ok: boolean;
  status: number;
  text(): Promise<string>;
}

export interface ApiRequestInitLike {
  method: string;
  headers: Record<string, string>;
  body?: string;
  signal: AbortSignal;
}

export type FetchLike = (url: string, init: ApiRequestInitLike) => Promise<ApiResponseLike>;

export interface ApiClientOptions {
  /** 例如 https://xxx.service.tcloudbase.com/material-api，可带网关前缀 */
  baseUrl: string;
  token?: string | null;
  /** 客户端类型：手机端仅允许 admin 登录，服务端按 X-Client-Type 请求头区分 */
  clientType?: ClientType;
  /**
   * 默认 15s；小于 10s 会被抬到 10s，避免慢网络下过早失败。
   */
  timeoutMs?: number;
  fetchImpl?: FetchLike;
}

export const DEFAULT_TIMEOUT_MS = 15_000;

export const MIN_TIMEOUT_MS = 10_000;

/** 按日导出逐页读取流水时每页的行数（接口上限）。 */
const EXPORT_PAGE_SIZE = 100;

const defaultFetch: FetchLike = (url, init) => globalThis.fetch(url, init);

interface RequestOptions {
  query?: Record<string, string | number | undefined>;
  body?: unknown;
  auth?: boolean;
}

/**
 * 统一 API 客户端：拼路径、带 Bearer token、拆 {data}/{error} 信封、超时与错误归一。
 * 不重试任何请求（写请求尤其不能自动重放的场景由页面显式提示用户核对）。
 */
export class ApiClient {
  readonly #baseUrl: string;
  readonly #fetchImpl: FetchLike;
  readonly #timeoutMs: number;
  readonly #clientType: ClientType | undefined;
  #token: string | null;

  constructor(options: ApiClientOptions) {
    const baseUrl = options.baseUrl.trim();
    if (!/^https?:\/\//i.test(baseUrl)) {
      throw new ApiError('VALIDATION_ERROR', 'API_BASE_URL 必须以 http:// 或 https:// 开头。');
    }
    this.#baseUrl = baseUrl.replace(/\/+$/, '');
    this.#fetchImpl = options.fetchImpl ?? defaultFetch;
    this.#token = options.token ?? null;
    this.#clientType = options.clientType;
    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.#timeoutMs = Math.max(MIN_TIMEOUT_MS, timeoutMs);
  }

  get token(): string | null {
    return this.#token;
  }

  /** 实际生效的超时（毫秒） */
  get timeoutMs(): number {
    return this.#timeoutMs;
  }

  setToken(token: string | null): void {
    this.#token = token;
  }

  async login(username: string, password: string): Promise<LoginResult> {
    return this.#request<LoginResult>('POST', '/auth/login', {
      body:
        this.#clientType === undefined
          ? { username, password }
          : { username, password, client: this.#clientType },
      auth: false,
    });
  }

  async health(): Promise<HealthStatus> {
    return this.#request<HealthStatus>('GET', '/health', { auth: false });
  }

  /**
   * 读取当前登录账号（服务端按 Bearer token 解析）。
   * 返回口径与登录响应中的 `user` 一致：`{ id, username?, displayName, role, permissions }`。
   */
  async me(): Promise<User> {
    return this.#request<User>('GET', '/auth/me', { auth: true });
  }

  async listMovements(query: MovementQuery = {}): Promise<Paginated<Movement>> {
    const { page, pageSize } = normalizePageParams(query);
    return this.#request<Paginated<Movement>>('GET', '/movements', {
      query: {
        keyword: query.keyword,
        direction: query.direction,
        from: query.from,
        to: query.to,
        workerId: query.workerId,
        page,
        pageSize,
      },
    });
  }

  async createMovement(input: MovementInput): Promise<Movement> {
    return this.#request<Movement>('POST', '/movements', { body: input });
  }

  async createMovementsBatch(input: MovementBatchInput): Promise<Movement[]> {
    return this.#request<Movement[]>('POST', '/movements/batch', { body: input });
  }

  async updateMovement(id: string, patch: MovementPatch): Promise<Movement> {
    return this.#request<Movement>('PATCH', `/movements/${encodeURIComponent(id)}`, { body: patch });
  }

  async deleteMovement(id: string): Promise<void> {
    await this.#request<null>('DELETE', `/movements/${encodeURIComponent(id)}`);
  }

  /**
   * 按时间段导出全部未删除入库流水为「职工产量统计」XLSX；起止日期均为 YYYY-MM-DD，不受列表分页/筛选影响。
   *
   * 兼容传入单日字符串（等价于 `{ from: date, to: date }`）。
   * 仅老板 / 管理员（boss / admin）可导出：导出前调用 `GET /auth/me` 校验角色，录入员即使拥有
   * `workers:manage` 权限也会被拒绝（产量表含全部职工的个人产出，口径上只对管理层开放）。
   * 数据全部经 `GET /movements?direction=in&from=...&to=...` 分页接口读取，XLSX 在本机生成：
   * - 首个 Sheet 为「产量汇总」（罗列每位职工在该时间段内各规格产出及个人小计、全厂总计）；
   * - 后续 Sheet 按每位职工独立拆分，展示该职工在该时间段内的全部入库明细与个人合计。
   */
  async exportWorkerProductionExcel(
    rangeOrDate: MovementExportRange | string,
  ): Promise<MovementExcelExport> {
    const range = resolveExportRange(rangeOrDate);
    const currentUser = await this.me();
    if (!isManagerRole(currentUser.role)) {
      throw new ApiError('FORBIDDEN', '仅老板或管理员（boss / admin）可以导出职工产量表。', {
        status: 403,
      });
    }
    const movements = await this.#readRangeMovements(range.from, range.to, 'in');
    let workbook: MovementWorkbook;
    try {
      workbook = buildMovementsWorkbook({
        from: range.from,
        to: range.to,
        rows: movements.map((movement) => ({
          occurredOn: movement.occurredOn,
          workerId: movement.workerId ?? null,
          workerName: movement.workerName ?? null,
          materialName: movement.materialName,
          quantity: movement.quantity,
          weightKg: movement.weightKg,
          createdAt: movement.createdAt,
        })),
      });
    } catch (error) {
      throw new ApiError('INTERNAL_ERROR', '导出数据格式不正确，无法生成 Excel。', { cause: error });
    }
    const fileName =
      range.from === range.to
        ? `职工产量统计-${range.from}.xlsx`
        : `职工产量统计-${range.from}_至_${range.to}.xlsx`;
    return {
      fileName,
      base64: bytesToBase64(workbook.bytes),
      rowCount: workbook.rowCount,
      workerCount: workbook.workerCount,
    };
  }

  /**
   * 按时间段导出「流水表（物料进出明细）」XLSX；起止日期均为 YYYY-MM-DD，不受列表分页/筛选影响。
   *
   * 兼容传入单日字符串（等价于 `{ from: date, to: date }`）。
   * 与职工产量导出不同，这里不传 `direction`，读取该时间段内的全部入库与出库流水；
   * 工作簿复刻原「简易出入库表」结构（主页 / 说明 / 出入库汇总 / 查询 / 明细表 / 商品名称 / Sheet1~4），
   * 明细表不含职工、创建人与去向。
   */
  async exportMovementDetailsExcel(
    rangeOrDate: MovementExportRange | string,
  ): Promise<MovementExcelExport> {
    const range = resolveExportRange(rangeOrDate);
    const movements = await this.#readRangeMovements(range.from, range.to);
    let workbook: MovementDetailWorkbook;
    try {
      workbook = buildMovementDetailsWorkbook({
        from: range.from,
        to: range.to,
        rows: movements.map((movement) => ({
          occurredOn: movement.occurredOn,
          materialName: movement.materialName,
          direction: movement.direction,
          quantity: movement.quantity,
          weightKg: movement.weightKg,
          createdAt: movement.createdAt,
        })),
      });
    } catch (error) {
      throw new ApiError('INTERNAL_ERROR', '导出数据格式不正确，无法生成 Excel。', { cause: error });
    }
    const fileName =
      range.from === range.to
        ? `简易出入库表-${range.from}.xlsx`
        : `简易出入库表-${range.from}_至_${range.to}.xlsx`;
    return {
      fileName,
      base64: bytesToBase64(workbook.bytes),
      rowCount: workbook.rowCount,
    };
  }

  /** 兼容别名：等价于 {@link exportWorkerProductionExcel}（历史调用方仍按职工产量统计导出）。 */
  async exportMovementsExcel(rangeOrDate: MovementExportRange | string): Promise<MovementExcelExport> {
    return this.exportWorkerProductionExcel(rangeOrDate);
  }

  async listStock(query: StockQuery = {}): Promise<Paginated<StockRow>> {
    const { page, pageSize } = normalizePageParams(query);
    return this.#request<Paginated<StockRow>>('GET', '/stock', {
      query: { keyword: query.keyword, from: query.from, to: query.to, page, pageSize },
    });
  }

  async statsToday(): Promise<StatsToday> {
    return this.#request<StatsToday>('GET', '/stats/today');
  }

  async listMaterials(keyword?: string): Promise<Material[]> {
    const result = await this.#request<MaterialListResult>('GET', '/materials', {
      query: { keyword },
    });
    return result.items;
  }

  async createMaterial(name: string, options?: CreateMaterialOptions): Promise<Material> {
    return this.#request<Material>('POST', '/materials', {
      body: options ? { name, ...options } : { name },
    });
  }

  async quickMaterials(direction: Direction): Promise<Material[]> {
    const result = await this.#request<QuickMaterialsResult>('GET', '/materials/quick', {
      query: { direction },
    });
    return result.items;
  }

  async getQuickMaterialsConfig(): Promise<QuickMaterialsConfigResult> {
    return this.#request<QuickMaterialsConfigResult>('GET', '/materials/quick-config');
  }

  async saveQuickMaterialsConfig(
    input: SaveQuickMaterialsConfigInput,
  ): Promise<QuickMaterialsConfigResult> {
    return this.#request<QuickMaterialsConfigResult>('PUT', '/materials/quick-config', {
      body: input,
    });
  }

  async listWorkers(query: { keyword?: string; includeInactive?: boolean } = {}): Promise<Worker[]> {
    const result = await this.#request<WorkerListResult>('GET', '/workers', {
      query: {
        keyword: query.keyword,
        includeInactive:
          query.includeInactive === undefined ? undefined : query.includeInactive ? 'true' : 'false',
      },
    });
    return result.items;
  }

  async createWorker(input: WorkerInput): Promise<Worker> {
    return this.#request<Worker>('POST', '/workers', { body: input });
  }

  async updateWorker(id: string, patch: WorkerPatch): Promise<Worker> {
    return this.#request<Worker>('PATCH', `/workers/${encodeURIComponent(id)}`, { body: patch });
  }

  async deleteWorker(id: string): Promise<void> {
    await this.#request<null>('DELETE', `/workers/${encodeURIComponent(id)}`);
  }

  async getWorkerProduction(
    id: string,
    query: { from?: string; to?: string; direction?: Direction } = {},
  ): Promise<WorkerProductionResult> {
    return this.#request<WorkerProductionResult>(
      'GET',
      `/workers/${encodeURIComponent(id)}/production`,
      { query: { from: query.from, to: query.to, direction: query.direction } },
    );
  }

  async changePassword(input: ChangePasswordInput): Promise<void> {
    await this.#request<null>('POST', '/auth/change-password', { body: input });
  }

  async listUsers(): Promise<UserAccount[]> {
    const result = await this.#request<UserListResult>('GET', '/users');
    return result.items;
  }

  async createUser(input: CreateUserInput): Promise<UserAccount> {
    return this.#request<UserAccount>('POST', '/users', { body: input });
  }

  async updateUser(id: string, input: UpdateUserInput): Promise<UserAccount> {
    return this.#request<UserAccount>('PATCH', `/users/${encodeURIComponent(id)}`, { body: input });
  }

  async deleteUser(id: string): Promise<void> {
    await this.#request<null>('DELETE', `/users/${encodeURIComponent(id)}`);
  }

  async resetUserPassword(id: string, input: ResetPasswordInput): Promise<void> {
    await this.#request<null>('POST', `/users/${encodeURIComponent(id)}/reset-password`, {
      body: input,
    });
  }

  /**
   * 逐页读取时间段内的全部流水并做跨页一致性校验。
   *
   * 接口按 `occurred_on desc, id desc` 稳定排序，逐页核对：
   * - 各页返回的 `total` 一致；
   * - 同一 `id` 不得重复；
   * - 传入 `direction` 时每行必须与之一致；每行都必须满足 `from <= occurredOn <= to`；
   * - 只允许在已取满 `total` 后出现短页。
   *
   * 不传 `direction` 时读取全部入库与出库（流水明细表导出）。
   */
  async #readRangeMovements(from: string, to: string, direction?: Direction): Promise<MovementRowForExport[]> {
    const movements: MovementRowForExport[] = [];
    const seenIds = new Set<string>();
    let total: number | null = null;
    for (let page = 1; ; page += 1) {
      const result = await this.listMovements({
        direction,
        from,
        to,
        page,
        pageSize: EXPORT_PAGE_SIZE,
      });
      if (
        !isRecord(result) ||
        !Array.isArray(result.items) ||
        !isNonNegativeInteger(result.total) ||
        result.page !== page ||
        result.pageSize !== EXPORT_PAGE_SIZE
      ) {
        throw new ApiError('INTERNAL_ERROR', '服务端响应格式不正确。');
      }
      if (result.items.length > EXPORT_PAGE_SIZE) {
        throw new ApiError('INTERNAL_ERROR', '服务端响应格式不正确。');
      }
      if (total === null) {
        total = result.total;
      } else if (result.total !== total) {
        throw new ApiError('INTERNAL_ERROR', '导出数据在读取过程中发生变化，请重新导出。');
      }
      for (const item of result.items) {
        if (!isMovementRow(item)) {
          throw new ApiError('INTERNAL_ERROR', '服务端响应格式不正确。');
        }
        if (
          (direction !== undefined && item.direction !== direction) ||
          item.occurredOn < from ||
          item.occurredOn > to
        ) {
          throw new ApiError('INTERNAL_ERROR', '导出数据在读取过程中发生变化，请重新导出。');
        }
        if (seenIds.has(item.id)) {
          throw new ApiError('INTERNAL_ERROR', '导出数据在读取过程中发生变化，请重新导出。');
        }
        seenIds.add(item.id);
        movements.push(item);
      }
      if (result.items.length < EXPORT_PAGE_SIZE) {
        if (movements.length !== total) {
          throw new ApiError('INTERNAL_ERROR', '导出数据在读取过程中发生变化，请重新导出。');
        }
        break;
      }
      if (movements.length >= total) {
        if (movements.length !== total) {
          throw new ApiError('INTERNAL_ERROR', '导出数据在读取过程中发生变化，请重新导出。');
        }
        break;
      }
    }
    return movements;
  }

  async #request<T>(method: string, path: string, options: RequestOptions = {}): Promise<T> {
    const auth = options.auth ?? true;
    if (auth && !this.#token) {
      throw new ApiError('UNAUTHORIZED', '登录已过期，请重新登录。');
    }

    const url = this.#buildUrl(path, options.query);
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (this.#clientType !== undefined) {
      headers['X-Client-Type'] = this.#clientType;
    }
    if (auth && this.#token) {
      headers.Authorization = `Bearer ${this.#token}`;
    }
    if (options.body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.#timeoutMs);
    let response: ApiResponseLike;
    let text: string;
    try {
      response = await this.#fetchImpl(url, {
        method,
        headers,
        ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
        signal: controller.signal,
      });
      // 读 body 也受同一超时约束：网关卡在回包阶段时同样归一为 TIMEOUT
      text = await response.text();
    } catch (error) {
      if (controller.signal.aborted) {
        throw new ApiError('TIMEOUT', '请求超时，结果未知，请先刷新核对。', { cause: error });
      }
      throw new ApiError('NETWORK_ERROR', '网络不可用，请检查连接后重试。', { cause: error });
    } finally {
      clearTimeout(timer);
    }

    const payload = text.length > 0 ? safeJsonParse(text) : undefined;

    if (!response.ok) {
      throw toApiError(response.status, payload);
    }
    if (payload === undefined) {
      // DELETE 走 204 No Content；其他接口必须返回 { data } 信封
      if (response.status === 204 && method === 'DELETE') {
        return undefined as T;
      }
      throw new ApiError('INTERNAL_ERROR', '服务端响应格式不正确。', { status: response.status });
    }
    if (payload === null || typeof payload !== 'object' || !('data' in payload)) {
      throw new ApiError('INTERNAL_ERROR', '服务端响应格式不正确。', { status: response.status });
    }
    return (payload as { data: T }).data;
  }

  #buildUrl(path: string, query?: RequestOptions['query']): string {
    const search = new URLSearchParams();
    for (const [key, value] of Object.entries(query ?? {})) {
      if (value !== undefined && value !== '') {
        search.set(key, String(value));
      }
    }
    const suffix = search.size > 0 ? `?${search.toString()}` : '';
    return `${this.#baseUrl}${path}${suffix}`;
  }
}

function safeJsonParse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** 导出入口统一校验日期范围：兼容单日字符串，并校验格式与起止顺序。 */
function resolveExportRange(rangeOrDate: MovementExportRange | string): MovementExportRange {
  const range: MovementExportRange =
    typeof rangeOrDate === 'string'
      ? { from: rangeOrDate, to: rangeOrDate }
      : rangeOrDate;
  if (!isRecord(range) || !isOccurredOn(range.from)) {
    throw new ApiError('VALIDATION_ERROR', '开始日期必须是 YYYY-MM-DD 的有效日期。', {
      details: { field: 'from' },
    });
  }
  if (!isOccurredOn(range.to)) {
    throw new ApiError('VALIDATION_ERROR', '结束日期必须是 YYYY-MM-DD 的有效日期。', {
      details: { field: 'to' },
    });
  }
  if (range.from > range.to) {
    throw new ApiError('VALIDATION_ERROR', '开始日期不能晚于结束日期。', {
      details: { field: 'from' },
    });
  }
  return { from: range.from, to: range.to };
}

function toApiError(status: number, payload: unknown): ApiError {
  const envelope = payload as { error?: { code?: unknown; message?: unknown; details?: unknown } } | undefined;
  const error = envelope?.error;
  const code = error?.code;
  if (typeof code === 'string' && code.length > 0) {
    return new ApiError(code as ApiError['code'], typeof error?.message === 'string' ? error.message : '请求失败。', {
      status,
      details: isRecord(error?.details) ? error.details : {},
    });
  }
  return new ApiError('INTERNAL_ERROR', '请求失败，请稍后重试。', { status });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isMovementRow(value: unknown): value is MovementRowForExport {
  if (!isRecord(value)) {
    return false;
  }
  const { id, occurredOn, materialName, direction, quantity, weightKg } = value;
  return (
    typeof id === 'string' &&
    id.length > 0 &&
    typeof occurredOn === 'string' &&
    typeof materialName === 'string' &&
    isDirection(direction) &&
    typeof quantity === 'string' &&
    typeof weightKg === 'string'
  );
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}
