import { ApiError, CLIENT_ERROR_CODES, ERROR_CODES, isApiError } from '@factory-cloud-datasnyc/shared';
import type {
  Direction,
  Movement,
  MovementBatchInput,
  MovementInput
} from '@factory-cloud-datasnyc/shared';
import type { SyncJournalEntry, SyncJournalItem } from '../../electron/bridge';

/**
 * 离线同步引擎：只做「本地账本 + 幂等推送」的编排，不依赖 React，也不直接读写文件。
 * 落盘由调用方注入的 saveEntries / loadEntries 完成（Electron 侧写 userData，
 * 浏览器预览与单测写内存）。
 *
 * 关键口径：
 * - 提交先预写 pending 账本，再调接口；断网、超时都不会丢记录；
 * - 所有推送都带 clientRequestId，服务端按幂等键去重；
 * - 同步严格「先全部入库、再全部出库」，各自按 createdAt 升序。
 */

/** clientRequestId 与服务端校验口径一致：非空且不超过 128 字符 */
const CLIENT_REQUEST_ID_MAX_LENGTH = 128;

/** 桌面端只依赖这两个写接口，DesktopApi 结构上可直接传入 */
export interface MovementApi {
  createMovement(input: MovementInput): Promise<Movement>;
  createMovementsBatch(input: MovementBatchInput): Promise<Movement[]>;
}

/** 账本落盘函数：调用方负责持久化（Electron 写 JSON，测试写内存） */
export type SaveJournalEntries = (entries: SyncJournalEntry[]) => Promise<void> | void;

/** 表单一次提交的物料明细（名称仅用于账本展示与离线列表） */
export type MovementItemInput = SyncJournalItem;

export interface MovementSubmission {
  direction: Direction;
  occurredOn: string;
  workerId?: string | null;
  workerName?: string | null;
  destination?: string | null;
  items: MovementItemInput[];
}

export interface SyncCounts {
  pending: number;
  failed: number;
  synced: number;
}

export interface SubmitMovementOptions {
  /** 当前账本（只读使用，不就地修改） */
  entries: readonly SyncJournalEntry[];
  api: MovementApi;
  saveEntries: SaveJournalEntries;
  submission: MovementSubmission;
  /** 不传则自动生成 */
  clientRequestId?: string;
  /** 用户手动切换的离线模式：只记本地账本，不尝试网络请求 */
  offline?: boolean;
}

export type SubmitMovementResult =
  | { offlineQueued: true; entry: SyncJournalEntry; entries: SyncJournalEntry[] }
  | {
      offlineQueued: false;
      entry: SyncJournalEntry;
      entries: SyncJournalEntry[];
      movements: Movement[];
    };

export interface SyncPendingOptions {
  entries: readonly SyncJournalEntry[];
  api: MovementApi;
  saveEntries: SaveJournalEntries;
  /** 同一实例传同一个锁即可串行；不传时用模块级共享锁 */
  lock?: SyncLock;
}

export interface SyncPendingResult {
  /** 本轮结束后的完整账本 */
  entries: SyncJournalEntry[];
  /** 本轮新同步成功的条数 */
  syncedCount: number;
  /** 本轮标记失败的条数 */
  failedCount: number;
  /** 触发中断的错误（NETWORK_ERROR / UNAUTHORIZED），中断时剩余条目保持 pending */
  abortedBy: ApiError | null;
}

/** 明确业务错误：表单可以当场提示修正，账本里不留脏记录 */
const DISCARDABLE_ERROR_CODES: ReadonlySet<string> = new Set<string>([
  ERROR_CODES.VALIDATION_ERROR,
  ERROR_CODES.INSUFFICIENT_STOCK,
  ERROR_CODES.FORBIDDEN,
  ERROR_CODES.UNAUTHORIZED,
  ERROR_CODES.NOT_FOUND
]);

/** 累计推送条数过多时中断剩余推送的错误码 */
const ABORT_ERROR_CODES: ReadonlySet<string> = new Set<string>([
  CLIENT_ERROR_CODES.NETWORK_ERROR,
  ERROR_CODES.UNAUTHORIZED
]);

function nowIso(): string {
  return new Date().toISOString();
}

function cloneEntry(entry: SyncJournalEntry): SyncJournalEntry {
  return JSON.parse(JSON.stringify(entry)) as SyncJournalEntry;
}

function validationError(message: string, field: string): ApiError {
  return new ApiError(ERROR_CODES.VALIDATION_ERROR, message, { details: { field } });
}

/** 非 ApiError（如代码缺陷）统一收敛成 INTERNAL_ERROR，便于账本记录错误码 */
function asSyncError(error: unknown): ApiError {
  if (isApiError(error)) {
    return error;
  }
  return new ApiError(ERROR_CODES.INTERNAL_ERROR, error instanceof Error ? error.message : '同步失败。', {
    cause: error
  });
}

/**
 * 生成幂等键。优先 crypto.randomUUID；老环境退回时间戳 + 随机串，长度始终 ≤ 128。
 */
export function generateClientRequestId(): string {
  const cryptoApi = globalThis.crypto;
  if (cryptoApi && typeof cryptoApi.randomUUID === 'function') {
    return cryptoApi.randomUUID().slice(0, CLIENT_REQUEST_ID_MAX_LENGTH);
  }
  const random = Math.random().toString(36).slice(2, 10);
  return `req-${Date.now().toString(36)}-${random}`.slice(0, CLIENT_REQUEST_ID_MAX_LENGTH);
}

export function computeSyncCounts(entries: readonly SyncJournalEntry[]): SyncCounts {
  const counts: SyncCounts = { pending: 0, failed: 0, synced: 0 };
  for (const entry of entries) {
    counts[entry.status] += 1;
  }
  return counts;
}

function resolveClientRequestId(value: string | undefined): string {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  if (trimmed === '') {
    return generateClientRequestId();
  }
  if (trimmed.length > CLIENT_REQUEST_ID_MAX_LENGTH) {
    throw validationError(
      `clientRequestId 不能超过 ${CLIENT_REQUEST_ID_MAX_LENGTH} 个字符。`,
      'clientRequestId'
    );
  }
  return trimmed;
}

function createJournalEntry(
  submission: MovementSubmission,
  clientRequestId: string
): SyncJournalEntry {
  const createdAt = nowIso();
  const isIn = submission.direction === 'in';
  const destination = submission.destination?.trim() ?? '';
  return {
    clientRequestId,
    createdAt,
    updatedAt: createdAt,
    status: 'pending',
    direction: submission.direction,
    occurredOn: submission.occurredOn,
    workerId: isIn ? (submission.workerId ?? null) : null,
    workerName: isIn ? (submission.workerName ?? null) : null,
    destination: isIn || destination === '' ? null : destination,
    items: submission.items.map((item) => ({
      materialId: item.materialId,
      materialName: item.materialName,
      quantity: item.quantity,
      weightKg: item.weightKg
    })),
    errorCode: null,
    errorMessage: null,
    syncedIds: []
  };
}

function replaceEntry(
  entries: readonly SyncJournalEntry[],
  next: SyncJournalEntry
): SyncJournalEntry[] {
  return entries.map((entry) =>
    entry.clientRequestId === next.clientRequestId ? next : entry
  );
}

function markSynced(entry: SyncJournalEntry, movements: readonly Movement[]): SyncJournalEntry {
  return {
    ...entry,
    status: 'synced',
    syncedIds: movements.map((movement) => movement.id),
    errorCode: null,
    errorMessage: null,
    updatedAt: nowIso()
  };
}

function markFailed(entry: SyncJournalEntry, error: ApiError): SyncJournalEntry {
  return {
    ...entry,
    status: 'failed',
    errorCode: error.code,
    errorMessage: error.message,
    updatedAt: nowIso()
  };
}

/**
 * 一条账本 → 一次接口调用：单条走 createMovement，多条走 createMovementsBatch。
 * 无论单条还是批量都带同一个 clientRequestId，服务端按它幂等去重。
 */
async function pushEntry(entry: SyncJournalEntry, api: MovementApi): Promise<Movement[]> {
  const clientRequestId = entry.clientRequestId;
  if (entry.items.length === 1) {
    const item = entry.items[0];
    if (!item) {
      throw validationError('至少需要录入一条物料明细。', 'items');
    }
    return [
      await api.createMovement({
        direction: entry.direction,
        occurredOn: entry.occurredOn,
        materialId: item.materialId,
        workerId: entry.workerId,
        destination: entry.destination,
        quantity: item.quantity,
        weightKg: item.weightKg,
        clientRequestId
      })
    ];
  }
  return api.createMovementsBatch({
    direction: entry.direction,
    occurredOn: entry.occurredOn,
    workerId: entry.workerId,
    destination: entry.destination,
    items: entry.items.map((item) => ({
      materialId: item.materialId,
      quantity: item.quantity,
      weightKg: item.weightKg
    })),
    clientRequestId
  });
}

/**
 * 提交一次入/出库：先预写账本，再决定离线排队还是立即推送。
 * - 离线 / 断网：返回 offlineQueued=true，条目保持 pending；
 * - 成功：标 synced 并记录服务端流水 ID；
 * - 明确业务错：删除本地条目后抛出原错，交给表单内联提示；
 * - 超时 / 未知错误：条目保持 pending（结果未知，后续凭 clientRequestId 幂等核对）并抛错。
 */
export async function submitMovementWithJournal(
  options: SubmitMovementOptions
): Promise<SubmitMovementResult> {
  const { entries, api, saveEntries, submission } = options;
  if (submission.items.length === 0) {
    throw validationError('至少需要录入一条物料明细。', 'items');
  }
  const clientRequestId = resolveClientRequestId(options.clientRequestId);
  if (entries.some((entry) => entry.clientRequestId === clientRequestId)) {
    throw validationError('clientRequestId 已存在，请勿重复提交。', 'clientRequestId');
  }

  const entry = createJournalEntry(submission, clientRequestId);
  const pendingEntries = [...entries, entry];
  // 预写：先落盘再发请求，断网或进程崩溃都不会丢掉这条提交
  await saveEntries(pendingEntries);

  if (options.offline === true) {
    return { offlineQueued: true, entry: cloneEntry(entry), entries: pendingEntries };
  }

  try {
    const movements = await pushEntry(entry, api);
    const syncedEntries = replaceEntry(pendingEntries, markSynced(entry, movements));
    await saveEntries(syncedEntries);
    const synced = syncedEntries.find((item) => item.clientRequestId === clientRequestId) ?? entry;
    return {
      offlineQueued: false,
      entry: cloneEntry(synced),
      entries: syncedEntries,
      movements
    };
  } catch (error) {
    const apiError = asSyncError(error);
    if (apiError.code === CLIENT_ERROR_CODES.NETWORK_ERROR) {
      // 请求没到服务端：保留 pending，等联网后自动同步
      return { offlineQueued: true, entry: cloneEntry(entry), entries: pendingEntries };
    }
    if (DISCARDABLE_ERROR_CODES.has(apiError.code)) {
      // 明确业务错：账本不留脏数据，原样抛出供表单按错误码提示
      const remaining = pendingEntries.filter(
        (item) => item.clientRequestId !== clientRequestId
      );
      await saveEntries(remaining);
    }
    // TIMEOUT / INTERNAL_ERROR / 非 ApiError：结果未知，保留 pending 供后续幂等核对
    throw error;
  }
}

function pendingOrder(entries: readonly SyncJournalEntry[]): SyncJournalEntry[] {
  const byCreatedAt = (left: SyncJournalEntry, right: SyncJournalEntry): number => {
    if (left.createdAt !== right.createdAt) {
      return left.createdAt < right.createdAt ? -1 : 1;
    }
    return left.clientRequestId < right.clientRequestId ? -1 : 1;
  };
  const pending = entries.filter((entry) => entry.status === 'pending');
  return [
    ...pending.filter((entry) => entry.direction === 'in').sort(byCreatedAt),
    ...pending.filter((entry) => entry.direction === 'out').sort(byCreatedAt)
  ];
}

/**
 * 串行锁：同一账本实例同时只允许一轮同步/写账本操作。
 * 后到的调用排队执行，绝不并发推送同一批 pending 记录。
 */
export class SyncLock {
  #tail: Promise<unknown> = Promise.resolve();
  #waiting = 0;

  get busy(): boolean {
    return this.#waiting > 0;
  }

  run<T>(task: () => Promise<T> | T): Promise<T> {
    this.#waiting += 1;
    const run = this.#tail.then(task, task);
    // 失败不阻塞队尾：后续任务照常执行
    this.#tail = run.catch(() => undefined);
    return run.finally(() => {
      this.#waiting -= 1;
    });
  }
}

const sharedLock = new SyncLock();

/**
 * 推送全部 pending 条目（不加锁，供已持锁的 SyncEngine 复用）。
 * 顺序固定：先全部入库、再全部出库，各自按 createdAt 升序。
 */
export async function pushPendingEntries(
  options: SyncPendingOptions
): Promise<SyncPendingResult> {
  let current = [...options.entries];
  let syncedCount = 0;
  let failedCount = 0;
  let abortedBy: ApiError | null = null;

  for (const ordered of pendingOrder(current)) {
    // 前面的写入可能已改变状态（例如同一 key 被并发处理），推送前再确认一次
    const entry = current.find((item) => item.clientRequestId === ordered.clientRequestId);
    if (!entry || entry.status !== 'pending') {
      continue;
    }
    try {
      const movements = await pushEntry(entry, options.api);
      current = replaceEntry(current, markSynced(entry, movements));
      await options.saveEntries(current);
      syncedCount += 1;
    } catch (error) {
      const apiError = asSyncError(error);
      if (ABORT_ERROR_CODES.has(apiError.code)) {
        // 断网 / 登录过期：后续记录必然同样失败，保留 pending 等下次
        abortedBy = apiError;
        break;
      }
      // 单条业务错（结存不足、校验失败等）只标记该条，继续推送无关记录
      current = replaceEntry(current, markFailed(entry, apiError));
      await options.saveEntries(current);
      failedCount += 1;
    }
  }

  return { entries: current, syncedCount, failedCount, abortedBy };
}

/** 带串行锁的同步入口：并发调用会排队，不会重复推送同一批 pending */
export function syncPendingEntries(
  options: SyncPendingOptions
): Promise<SyncPendingResult> {
  const lock = options.lock ?? sharedLock;
  return lock.run(() => pushPendingEntries(options));
}

export interface SyncEngineOptions {
  api: MovementApi;
  saveEntries: SaveJournalEntries;
  /** 从磁盘重新读取账本；注入后出错时自动回读，保证界面与落盘一致 */
  loadEntries?: () => Promise<SyncJournalEntry[]>;
  initialEntries?: readonly SyncJournalEntry[];
}

/**
 * 轻量状态协调器：持有当前账本，串行化所有写操作。
 * React 页面只需把 getDesktopBridge 的读写方法接进来，并在每次操作后读取 entries。
 */
export class SyncEngine {
  readonly #api: MovementApi;
  readonly #saveEntries: SaveJournalEntries;
  readonly #loadEntries: (() => Promise<SyncJournalEntry[]>) | null;
  readonly #lock = new SyncLock();
  #entries: SyncJournalEntry[];

  constructor(options: SyncEngineOptions) {
    this.#api = options.api;
    this.#saveEntries = options.saveEntries;
    this.#loadEntries = options.loadEntries ?? null;
    this.#entries = [...(options.initialEntries ?? [])];
  }

  get entries(): readonly SyncJournalEntry[] {
    return this.#entries;
  }

  get counts(): SyncCounts {
    return computeSyncCounts(this.#entries);
  }

  /** 从磁盘恢复账本（启动时调用；不写回） */
  load(entries: readonly SyncJournalEntry[]): void {
    this.#entries = [...entries];
  }

  async submit(
    submission: MovementSubmission,
    options: { clientRequestId?: string; offline?: boolean } = {}
  ): Promise<SubmitMovementResult> {
    return this.#lock.run(async () => {
      try {
        const result = await submitMovementWithJournal({
          entries: this.#entries,
          api: this.#api,
          saveEntries: this.#save,
          submission,
          clientRequestId: options.clientRequestId,
          offline: options.offline
        });
        this.#entries = result.entries;
        return result;
      } catch (error) {
        // 业务错会删条目、超时/未知错误会保留 pending，磁盘才是准的
        await this.#refreshQuietly();
        throw error;
      }
    });
  }

  syncPending(): Promise<SyncPendingResult> {
    return this.#lock.run(async () => {
      const result = await pushPendingEntries({
        entries: this.#entries,
        api: this.#api,
        saveEntries: this.#save
      });
      this.#entries = result.entries;
      return result;
    });
  }

  /** 仅 failed 条目可重试：改回 pending 后立即走一轮同步 */
  retryFailedEntry(clientRequestId: string): Promise<SyncPendingResult> {
    return this.#lock.run(async () => {
      const entry = this.#entries.find((item) => item.clientRequestId === clientRequestId);
      if (!entry) {
        throw new ApiError(ERROR_CODES.NOT_FOUND, '同步记录不存在。');
      }
      if (entry.status !== 'failed') {
        throw validationError('只有同步失败的记录可以重试。', 'clientRequestId');
      }
      this.#entries = replaceEntry(this.#entries, {
        ...entry,
        status: 'pending',
        errorCode: null,
        errorMessage: null,
        updatedAt: nowIso()
      });
      await this.#save(this.#entries);
      const result = await pushPendingEntries({
        entries: this.#entries,
        api: this.#api,
        saveEntries: this.#save
      });
      this.#entries = result.entries;
      return result;
    });
  }

  /** 只允许删除 pending / failed；synced 留底用于对账 */
  deleteJournalEntry(clientRequestId: string): Promise<void> {
    return this.#lock.run(async () => {
      const entry = this.#entries.find((item) => item.clientRequestId === clientRequestId);
      if (!entry) {
        throw new ApiError(ERROR_CODES.NOT_FOUND, '同步记录不存在。');
      }
      if (entry.status === 'synced') {
        throw validationError('已同步的记录只做留底，不能删除。', 'clientRequestId');
      }
      this.#entries = this.#entries.filter(
        (item) => item.clientRequestId !== clientRequestId
      );
      await this.#save(this.#entries);
    });
  }

  #save = async (entries: SyncJournalEntry[]): Promise<void> => {
    this.#entries = entries;
    await this.#saveEntries(entries);
  };

  /** 回读失败不覆盖原始错误：表单需要看到真正的接口错误码 */
  async #refreshQuietly(): Promise<void> {
    if (!this.#loadEntries) {
      return;
    }
    try {
      this.#entries = await this.#loadEntries();
    } catch {
      // 读盘失败时保留内存态，原始错误继续抛给调用方
    }
  }
}
