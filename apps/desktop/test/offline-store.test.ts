// @vitest-environment node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { MasterCacheSnapshot, SyncJournalEntry } from '../electron/bridge';
import {
  emptyMasterCache,
  isMasterCacheSnapshot,
  isSyncJournalEntry,
  MASTER_CACHE_FILE,
  OfflineStore,
  SYNC_JOURNAL_FILE
} from '../electron/offline-store';

const dirs: string[] = [];

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'desktop-offline-'));
  dirs.push(dir);
  return dir;
}

function mkStore(): { dir: string; store: OfflineStore } {
  const dir = tempDir();
  return { dir, store: new OfflineStore(dir) };
}

function mkEntry(overrides: Partial<SyncJournalEntry> = {}): SyncJournalEntry {
  return {
    clientRequestId: 'req-1',
    createdAt: '2026-11-27T02:00:00.000Z',
    updatedAt: '2026-11-27T02:00:00.000Z',
    status: 'pending',
    direction: 'in',
    occurredOn: '2026-11-27',
    workerId: 'w-1',
    workerName: '张三',
    destination: null,
    items: [{ materialId: 'm-1', materialName: '钢丝2.0', quantity: '5.000', weightKg: '0.750' }],
    errorCode: null,
    errorMessage: null,
    syncedIds: [],
    ...overrides
  };
}

function mkCache(overrides: Partial<MasterCacheSnapshot> = {}): MasterCacheSnapshot {
  return {
    materials: [{ id: 'm-1', name: '钢丝2.0' }],
    quickIn: [{ id: 'm-1', name: '钢丝2.0' }],
    quickOut: [],
    workers: [
      {
        id: 'w-1',
        name: '张三',
        phone: '13800000000',
        active: true,
        createdAt: '2026-11-20T02:00:00.000Z',
        updatedAt: '2026-11-20T02:00:00.000Z',
        deactivatedAt: null
      }
    ],
    updatedAt: '2026-11-27T02:00:00.000Z',
    ...overrides
  };
}

afterEach(() => {
  while (dirs.length) {
    const dir = dirs.pop();
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('OfflineStore 初始化', () => {
  it('启动时立即建立空账本与空主数据缓存', () => {
    const { dir, store } = mkStore();
    store.initialize();

    const journalPath = path.join(dir, SYNC_JOURNAL_FILE);
    const cachePath = path.join(dir, MASTER_CACHE_FILE);
    expect(fs.existsSync(journalPath)).toBe(true);
    expect(fs.existsSync(cachePath)).toBe(true);
    expect(JSON.parse(fs.readFileSync(journalPath, 'utf8'))).toEqual([]);
    expect(JSON.parse(fs.readFileSync(cachePath, 'utf8'))).toEqual(emptyMasterCache());
    // 原子写收尾：不留 .tmp
    expect(fs.existsSync(`${journalPath}.tmp`)).toBe(false);
    expect(fs.existsSync(`${cachePath}.tmp`)).toBe(false);
  });

  it('重复初始化不覆盖已有数据', () => {
    const { store } = mkStore();
    store.initialize();
    store.saveSyncJournal([mkEntry()]);
    store.saveMasterCache(mkCache());

    store.initialize();

    expect(store.loadSyncJournal()).toHaveLength(1);
    expect(store.loadMasterCache()).toEqual(mkCache());
  });

  it('userData 目录不存在时自动创建', () => {
    const dir = path.join(tempDir(), 'nested', 'userData');
    const store = new OfflineStore(dir);
    store.initialize();
    expect(fs.existsSync(path.join(dir, SYNC_JOURNAL_FILE))).toBe(true);
  });
});

describe('sync-journal.json 读写', () => {
  it('保存后原样读回（含中文与多条）', () => {
    const { store } = mkStore();
    const entries = [
      mkEntry(),
      mkEntry({
        clientRequestId: 'req-2',
        direction: 'out',
        workerId: null,
        workerName: null,
        destination: '华东一厂',
        status: 'synced',
        syncedIds: ['mv-1']
      })
    ];
    store.saveSyncJournal(entries);
    expect(store.loadSyncJournal()).toEqual(entries);
  });

  it('文件损坏或结构不对时按空账本处理', () => {
    const { dir, store } = mkStore();
    const journalPath = path.join(dir, SYNC_JOURNAL_FILE);
    fs.mkdirSync(dir, { recursive: true });

    fs.writeFileSync(journalPath, '{ broken json');
    expect(store.loadSyncJournal()).toEqual([]);

    fs.writeFileSync(journalPath, JSON.stringify({ not: 'an array' }));
    expect(store.loadSyncJournal()).toEqual([]);
  });

  it('读盘时过滤非法条目，合法条目照常返回', () => {
    const { dir, store } = mkStore();
    const journalPath = path.join(dir, SYNC_JOURNAL_FILE);
    fs.mkdirSync(dir, { recursive: true });
    const valid = mkEntry();
    fs.writeFileSync(
      journalPath,
      JSON.stringify([valid, { clientRequestId: 'bad' }, null, mkEntry({ status: 'unknown' as never })])
    );
    expect(store.loadSyncJournal()).toEqual([valid]);
  });

  it('拒绝非法账本且不破坏已有文件', () => {
    const { dir, store } = mkStore();
    const journalPath = path.join(dir, SYNC_JOURNAL_FILE);
    store.saveSyncJournal([mkEntry()]);

    expect(() => store.saveSyncJournal([{ clientRequestId: 'req-9' }])).toThrow(/无效/);
    expect(() => store.saveSyncJournal('not-an-array')).toThrow(/无效/);

    expect(store.loadSyncJournal()).toEqual([mkEntry()]);
    expect(fs.existsSync(`${journalPath}.tmp`)).toBe(false);
  });

  it('合法条目判定覆盖关键字段', () => {
    expect(isSyncJournalEntry(mkEntry())).toBe(true);
    expect(isSyncJournalEntry(mkEntry({ items: [] }))).toBe(false);
    expect(isSyncJournalEntry(mkEntry({ clientRequestId: '' }))).toBe(false);
    expect(isSyncJournalEntry(mkEntry({ direction: 'sideways' as never }))).toBe(false);
    expect(isSyncJournalEntry(mkEntry({ status: 'done' as never }))).toBe(false);
    expect(isSyncJournalEntry(mkEntry({ syncedIds: ['mv-1', 2 as never] }))).toBe(false);
    expect(isSyncJournalEntry(null)).toBe(false);
  });
});

describe('master-cache.json 读写', () => {
  it('保存后原样读回', () => {
    const { store } = mkStore();
    const cache = mkCache();
    store.saveMasterCache(cache);
    expect(store.loadMasterCache()).toEqual(cache);
  });

  it('没有缓存文件时返回 null', () => {
    const { store } = mkStore();
    expect(store.loadMasterCache()).toBeNull();
  });

  it('文件损坏时返回 null', () => {
    const { dir, store } = mkStore();
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, MASTER_CACHE_FILE), 'null');
    expect(store.loadMasterCache()).toBeNull();
  });

  it('拒绝非法缓存格式', () => {
    const { store } = mkStore();
    store.saveMasterCache(mkCache());
    expect(() => store.saveMasterCache({ materials: 'nope' })).toThrow(/无效/);
    expect(store.loadMasterCache()).toEqual(mkCache());
  });

  it('缓存快照判定覆盖嵌套结构', () => {
    expect(isMasterCacheSnapshot(emptyMasterCache())).toBe(true);
    expect(isMasterCacheSnapshot(mkCache())).toBe(true);
    expect(isMasterCacheSnapshot(mkCache({ updatedAt: 42 as never }))).toBe(false);
    expect(
      isMasterCacheSnapshot(mkCache({ workers: [{ id: 'w-1', name: '张三' } as never] }))
    ).toBe(false);
    expect(isMasterCacheSnapshot(mkCache({ quickIn: [{ id: '', name: 'x' }] }))).toBe(false);
  });
});
