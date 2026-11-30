import type {
  ChangePasswordInput,
  ClientType,
  CreateUserInput,
  Direction,
  HealthStatus,
  LoginResult,
  Material,
  MaterialListResult,
  Movement,
  MovementBatchInput,
  MovementExcelExport,
  MovementInput,
  MovementPatch,
  MovementQuery,
  Paginated,
  QuickMaterialsResult,
  ResetPasswordInput,
  StockQuery,
  StockRow,
  StatsToday,
  UpdateUserInput,
  UserAccount,
  UserListResult,
  Worker,
  WorkerInput,
  WorkerListResult,
  WorkerPatch,
  WorkerProductionResult,
} from './dto.js';
import { ApiError } from './errors.js';
import { normalizePageParams } from './validation.js';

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
  /** 默认 15s；小于 10s 会被抬到 10s，避免慢网络下过早失败 */
  timeoutMs?: number;
  fetchImpl?: FetchLike;
}

export const DEFAULT_TIMEOUT_MS = 15_000;

export const MIN_TIMEOUT_MS = 10_000;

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

  /** 按业务日导出全部未删除流水为 XLSX；日期为 YYYY-MM-DD，不受列表分页/筛选影响 */
  async exportMovementsExcel(occurredOn: string): Promise<MovementExcelExport> {
    return this.#request<MovementExcelExport>('GET', '/movements/export', {
      query: { date: occurredOn },
    });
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

  async createMaterial(name: string): Promise<Material> {
    return this.#request<Material>('POST', '/materials', { body: { name } });
  }

  async quickMaterials(direction: Direction): Promise<Material[]> {
    const result = await this.#request<QuickMaterialsResult>('GET', '/materials/quick', {
      query: { direction },
    });
    return result.items;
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