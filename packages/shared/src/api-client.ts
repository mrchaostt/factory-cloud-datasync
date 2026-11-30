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
import { base64ToBytes, bytesToBase64, sha256Hex } from './binary.js';
import { ApiError } from './errors.js';
import { normalizePageParams } from './validation.js';

/** 大文件导出清单：文件本体不随首个响应返回，客户端按 totalChunks 逐片下载。 */
interface MovementExcelExportManifest {
  fileName: string;
  rowCount: number;
  exportId: string;
  totalChunks: number;
  totalBytes: number;
  chunkSize: number;
  sha256: string;
}

interface MovementExcelExportChunk {
  exportId: string;
  index: number;
  base64: string;
  size: number;
  sha256: string;
  totalChunks: number;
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
   * 按日导出的首个请求至少 45s，传入更长的值仍然以传入值为准。
   */
  timeoutMs?: number;
  fetchImpl?: FetchLike;
}

export const DEFAULT_TIMEOUT_MS = 15_000;

export const MIN_TIMEOUT_MS = 10_000;

/**
 * 按日导出的首个请求要一次性完成取数、生成 XLSX 和分块暂存，明显慢于普通接口
 * （本地 12 万行约 24.7s）。独立放宽到 45s 覆盖云函数 30s 预算；普通接口与
 * 后续分片下载仍用客户端默认超时，自定义的更长时限保持不变。
 */
export const EXPORT_REQUEST_TIMEOUT_MS = 45_000;

const defaultFetch: FetchLike = (url, init) => globalThis.fetch(url, init);

interface RequestOptions {
  query?: Record<string, string | number | undefined>;
  body?: unknown;
  auth?: boolean;
  /** 仅本次请求生效的超时，实际取它与客户端默认值中的较大者 */
  timeoutMs?: number;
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

  /**
   * 按业务日导出全部未删除流水为 XLSX；日期为 YYYY-MM-DD，不受列表分页/筛选影响。
   *
   * 小文件服务端直接返回 { fileName, base64, rowCount }；超过单响应上限时返回分块清单，
   * 本方法会按顺序下载全部分片、校验序号/长度/SHA-256 后再拼回同一返回结构，
   * 调用方（桌面端/手机端）无需感知传输方式；任一分片失败都不会返回半文件。
   */
  async exportMovementsExcel(occurredOn: string): Promise<MovementExcelExport> {
    const result = await this.#request<MovementExcelExport | MovementExcelExportManifest>(
      'GET',
      '/movements/export',
      { query: { date: occurredOn }, timeoutMs: EXPORT_REQUEST_TIMEOUT_MS },
    );
    if (isInlineExport(result)) {
      return result;
    }
    if (!isExportManifest(result)) {
      throw new ApiError('INTERNAL_ERROR', '服务端响应格式不正确。');
    }
    return this.#downloadStagedExport(result);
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

  async #downloadStagedExport(manifest: MovementExcelExportManifest): Promise<MovementExcelExport> {
    const chunks: Uint8Array[] = [];
    let totalBytes = 0;
    for (let index = 0; index < manifest.totalChunks; index += 1) {
      const chunk = await this.#request<MovementExcelExportChunk>(
        'GET',
        `/movements/export/${encodeURIComponent(manifest.exportId)}/chunks/${index}`,
      );
      if (
        !isExportChunk(chunk) ||
        chunk.exportId !== manifest.exportId ||
        chunk.index !== index ||
        chunk.totalChunks !== manifest.totalChunks ||
        chunk.size !== expectedChunkSize(manifest, index)
      ) {
        throw new ApiError('INTERNAL_ERROR', '导出文件分片校验失败，已取消下载。');
      }
      const bytes = decodeChunk(chunk.base64);
      if (bytes.length !== chunk.size || sha256Hex(bytes) !== chunk.sha256) {
        throw new ApiError('INTERNAL_ERROR', '导出文件分片校验失败，已取消下载。');
      }
      chunks.push(bytes);
      totalBytes += bytes.length;
    }
    if (totalBytes !== manifest.totalBytes) {
      throw new ApiError('INTERNAL_ERROR', '导出文件分片校验失败，已取消下载。');
    }

    const file = new Uint8Array(totalBytes);
    let offset = 0;
    for (const chunk of chunks) {
      file.set(chunk, offset);
      offset += chunk.length;
    }
    if (sha256Hex(file) !== manifest.sha256) {
      throw new ApiError('INTERNAL_ERROR', '导出文件校验失败，已取消下载。');
    }
    return {
      fileName: manifest.fileName,
      base64: bytesToBase64(file),
      rowCount: manifest.rowCount,
    };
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
    const timeoutMs = Math.max(this.#timeoutMs, options.timeoutMs ?? 0);
    const timer = setTimeout(() => controller.abort(), timeoutMs);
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

function isInlineExport(value: unknown): value is MovementExcelExport {
  return (
    isRecord(value) &&
    typeof value.fileName === 'string' &&
    typeof value.base64 === 'string' &&
    typeof value.rowCount === 'number'
  );
}

function isExportManifest(value: unknown): value is MovementExcelExportManifest {
  if (!isRecord(value)) {
    return false;
  }
  const { fileName, rowCount, exportId, totalChunks, totalBytes, chunkSize, sha256 } = value;
  return (
    typeof fileName === 'string' &&
    isNonNegativeInteger(rowCount) &&
    typeof exportId === 'string' &&
    exportId.length > 0 &&
    isPositiveInteger(totalChunks) &&
    isPositiveInteger(totalBytes) &&
    isPositiveInteger(chunkSize) &&
    typeof sha256 === 'string' &&
    /^[0-9a-f]{64}$/.test(sha256) &&
    totalChunks === Math.ceil(totalBytes / chunkSize)
  );
}

function isExportChunk(value: unknown): value is MovementExcelExportChunk {
  if (!isRecord(value)) {
    return false;
  }
  const { exportId, index, base64, size, sha256, totalChunks } = value;
  return (
    typeof exportId === 'string' &&
    isNonNegativeInteger(index) &&
    typeof base64 === 'string' &&
    isPositiveInteger(size) &&
    typeof sha256 === 'string' &&
    /^[0-9a-f]{64}$/.test(sha256) &&
    isPositiveInteger(totalChunks)
  );
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function expectedChunkSize(manifest: MovementExcelExportManifest, index: number): number {
  return index === manifest.totalChunks - 1
    ? manifest.totalBytes - manifest.chunkSize * (manifest.totalChunks - 1)
    : manifest.chunkSize;
}

function decodeChunk(base64: string): Uint8Array {
  try {
    return base64ToBytes(base64);
  } catch {
    throw new ApiError('INTERNAL_ERROR', '导出文件分片校验失败，已取消下载。');
  }
}