import fs from 'node:fs';
import path from 'node:path';
import type { MasterCacheSnapshot, SyncJournalEntry } from './bridge';

/** 离线与同步的本地文件，固定放在 Electron userData 目录下 */
export const SYNC_JOURNAL_FILE = 'sync-journal.json';
export const MASTER_CACHE_FILE = 'master-cache.json';

/** 空主数据快照：updatedAt 为 null，界面据此判断「尚未缓存」 */
export function emptyMasterCache(): MasterCacheSnapshot {
  return { materials: [], quickIn: [], quickOut: [], workers: [], updatedAt: null };
}

/** 原子写：先写同目录 .tmp，再 rename 覆盖，避免断电时留下半个 JSON */
export function writeJsonAtomic(filePath: string, value: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.tmp`;
  fs.writeFileSync(tempPath, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  try {
    fs.renameSync(tempPath, filePath);
  } catch (error) {
    // rename 失败时清掉临时文件，避免下次启动误读残留内容
    fs.rmSync(tempPath, { force: true });
    throw error;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === 'string';
}

function isMaterialRef(value: unknown): value is { id: string; name: string } {
  return (
    isRecord(value) && typeof value.id === 'string' && value.id !== '' && typeof value.name === 'string'
  );
}

export function isSyncJournalStatus(value: unknown): boolean {
  return value === 'pending' || value === 'synced' || value === 'failed';
}

function isSyncJournalItem(value: unknown): boolean {
  if (!isRecord(value)) {
    return false;
  }
  return (
    typeof value.materialId === 'string' &&
    value.materialId !== '' &&
    typeof value.materialName === 'string' &&
    typeof value.quantity === 'string' &&
    typeof value.weightKg === 'string'
  );
}

/**
 * 落盘前/读盘后的条目收窄。坏数据宁可拒绝写入或读出为空，
 * 也不把半条记录送进同步引擎去推服务端。
 */
export function isSyncJournalEntry(value: unknown): value is SyncJournalEntry {
  if (!isRecord(value)) {
    return false;
  }
  return (
    typeof value.clientRequestId === 'string' &&
    value.clientRequestId !== '' &&
    value.clientRequestId.length <= 128 &&
    typeof value.createdAt === 'string' &&
    typeof value.updatedAt === 'string' &&
    isSyncJournalStatus(value.status) &&
    (value.direction === 'in' || value.direction === 'out') &&
    typeof value.occurredOn === 'string' &&
    isNullableString(value.workerId) &&
    isNullableString(value.workerName) &&
    isNullableString(value.destination) &&
    Array.isArray(value.items) &&
    value.items.length > 0 &&
    value.items.every(isSyncJournalItem) &&
    isNullableString(value.errorCode) &&
    isNullableString(value.errorMessage) &&
    Array.isArray(value.syncedIds) &&
    value.syncedIds.every((id) => typeof id === 'string')
  );
}

function isWorkerSnapshot(value: unknown): boolean {
  if (!isRecord(value)) {
    return false;
  }
  return (
    typeof value.id === 'string' &&
    value.id !== '' &&
    typeof value.name === 'string' &&
    isNullableString(value.phone) &&
    typeof value.active === 'boolean' &&
    typeof value.createdAt === 'string' &&
    typeof value.updatedAt === 'string' &&
    isNullableString(value.deactivatedAt)
  );
}

export function isMasterCacheSnapshot(value: unknown): value is MasterCacheSnapshot {
  if (!isRecord(value)) {
    return false;
  }
  return (
    Array.isArray(value.materials) &&
    value.materials.every(isMaterialRef) &&
    Array.isArray(value.quickIn) &&
    value.quickIn.every(isMaterialRef) &&
    Array.isArray(value.quickOut) &&
    value.quickOut.every(isMaterialRef) &&
    Array.isArray(value.workers) &&
    value.workers.every(isWorkerSnapshot) &&
    isNullableString(value.updatedAt)
  );
}

function readJson(filePath: string): unknown {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    // 文件缺失或内容损坏：按「没有本地数据」处理，不让主进程抛错
    return undefined;
  }
}

/**
 * sync-journal.json / master-cache.json 的唯一读写入口。
 * 构造时调用 initialize() 建立空文件，保证界面上「账本已就绪」不是假象。
 */
export class OfflineStore {
  readonly #journalPath: string;
  readonly #cachePath: string;

  constructor(userDataDir: string) {
    this.#journalPath = path.join(userDataDir, SYNC_JOURNAL_FILE);
    this.#cachePath = path.join(userDataDir, MASTER_CACHE_FILE);
  }

  get journalPath(): string {
    return this.#journalPath;
  }

  get cachePath(): string {
    return this.#cachePath;
  }

  /** 启动时保证两个文件存在；已有文件（含内容损坏）保持原样，绝不覆盖用户数据 */
  initialize(): void {
    fs.mkdirSync(path.dirname(this.#journalPath), { recursive: true });
    if (!fs.existsSync(this.#journalPath)) {
      writeJsonAtomic(this.#journalPath, []);
    }
    if (!fs.existsSync(this.#cachePath)) {
      writeJsonAtomic(this.#cachePath, emptyMasterCache());
    }
  }

  /** 读出全部账本条目；文件缺失、损坏或含非法条目时返回空数组 */
  loadSyncJournal(): SyncJournalEntry[] {
    const raw = readJson(this.#journalPath);
    if (!Array.isArray(raw)) {
      return [];
    }
    return raw.filter(isSyncJournalEntry);
  }

  /** entries 来自渲染进程，必须逐条校验；不合法直接抛错，旧文件不受影响 */
  saveSyncJournal(entries: unknown): void {
    if (!Array.isArray(entries) || !entries.every(isSyncJournalEntry)) {
      throw new Error('同步账本数据无效，已拒绝写入本地文件。');
    }
    writeJsonAtomic(this.#journalPath, entries);
  }

  loadMasterCache(): MasterCacheSnapshot | null {
    const raw = readJson(this.#cachePath);
    return isMasterCacheSnapshot(raw) ? raw : null;
  }

  saveMasterCache(cache: unknown): void {
    if (!isMasterCacheSnapshot(cache)) {
      throw new Error('主数据缓存格式无效，已拒绝写入本地文件。');
    }
    writeJsonAtomic(this.#cachePath, cache);
  }
}
