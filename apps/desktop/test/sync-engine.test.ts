import { ApiError } from '@factory-cloud-datasnyc/shared';
import type { MovementBatchInput, MovementInput } from '@factory-cloud-datasnyc/shared';
import { describe, expect, it, vi } from 'vitest';
import type { SyncJournalEntry } from '../electron/bridge';
import {
  computeSyncCounts,
  generateClientRequestId,
  submitMovementWithJournal,
  SyncEngine,
  SyncLock,
  syncPendingEntries,
  type MovementApi,
  type MovementSubmission,
  type SubmitMovementResult
} from '../src/lib/sync-engine';
import { mkMovement } from './helpers';

function createdApi() {
  const createMovement = vi.fn(async (input: MovementInput) =>
    mkMovement({
      id: `mv-${input.materialId}`,
      direction: input.direction,
      materialId: input.materialId,
      quantity: input.quantity,
      weightKg: input.weightKg
    })
  );
  const createMovementsBatch = vi.fn(async (input: MovementBatchInput) =>
    input.items.map((item, index) =>
      mkMovement({
        id: `mv-batch-${index + 1}`,
        direction: input.direction,
        materialId: item.materialId
      })
    )
  );
  const api: MovementApi = { createMovement, createMovementsBatch };
  return { api, createMovement, createMovementsBatch };
}

type SaveFn = (entries: SyncJournalEntry[]) => Promise<void>;

function createdSave() {
  const calls: SyncJournalEntry[][] = [];
  const save: SaveFn = async (entries) => {
    calls.push(entries);
  };
  const spy = vi.fn(save);
  return { save: spy, calls };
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

function submission(overrides: Partial<MovementSubmission> = {}): MovementSubmission {
  return {
    direction: 'in',
    occurredOn: '2026-11-27',
    workerId: 'w-1',
    workerName: '张三',
    items: [
      { materialId: 'm-1', materialName: '钢丝2.0', quantity: '5.000', weightKg: '0.750' }
    ],
    ...overrides
  };
}

/** 仅用于测试断言：把联合类型收窄到「在线成功」分支 */
function online(result: SubmitMovementResult) {
  if (result.offlineQueued) {
    throw new Error('预期在线同步结果，实际被离线排队。');
  }
  return result;
}

describe('generateClientRequestId', () => {
  it('每次都是唯一值且不超过 128 字符', () => {
    const ids = new Set(Array.from({ length: 100 }, () => generateClientRequestId()));
    expect(ids.size).toBe(100);
    for (const id of ids) {
      expect(id.length).toBeGreaterThan(0);
      expect(id.length).toBeLessThanOrEqual(128);
    }
  });

  it('crypto.randomUUID 不可用时退回时间戳 + 随机串', () => {
    vi.stubGlobal('crypto', {});
    try {
      const first = generateClientRequestId();
      const second = generateClientRequestId();
      expect(first).toMatch(/^req-/);
      expect(second).not.toBe(first);
      expect(first.length).toBeLessThanOrEqual(128);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('computeSyncCounts', () => {
  it('按状态统计账本', () => {
    expect(
      computeSyncCounts([
        mkEntry({ clientRequestId: 'a', status: 'pending' }),
        mkEntry({ clientRequestId: 'b', status: 'failed' }),
        mkEntry({ clientRequestId: 'c', status: 'failed' }),
        mkEntry({ clientRequestId: 'd', status: 'synced' })
      ])
    ).toEqual({ pending: 1, failed: 2, synced: 1 });
    expect(computeSyncCounts([])).toEqual({ pending: 0, failed: 0, synced: 0 });
  });
});

describe('submitMovementWithJournal', () => {
  it('离线时只预写 pending 账本，不调用接口', async () => {
    const { api, createMovement, createMovementsBatch } = createdApi();
    const { save, calls } = createdSave();

    const result = await submitMovementWithJournal({
      entries: [],
      api,
      saveEntries: save,
      submission: submission({
        direction: 'out',
        destination: ' 华东一厂 ',
        workerId: 'w-9',
        workerName: '李四'
      }),
      offline: true
    });

    expect(result.offlineQueued).toBe(true);
    expect(createMovement).not.toHaveBeenCalled();
    expect(createMovementsBatch).not.toHaveBeenCalled();
    expect(save).toHaveBeenCalledTimes(1);

    const saved = calls[0] ?? [];
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({
      status: 'pending',
      direction: 'out',
      workerId: null,
      workerName: null,
      destination: '华东一厂',
      syncedIds: []
    });
    expect(saved[0]?.clientRequestId).toBe(result.entry.clientRequestId);
  });

  it('在线单条走 createMovement 并标记 synced', async () => {
    const { api, createMovement, createMovementsBatch } = createdApi();
    const { save, calls } = createdSave();

    const result = online(
      await submitMovementWithJournal({
        entries: [],
        api,
        saveEntries: save,
        submission: submission(),
        clientRequestId: 'client-1'
      })
    );

    expect(result.offlineQueued).toBe(false);
    expect(createMovement).toHaveBeenCalledTimes(1);
    expect(createMovementsBatch).not.toHaveBeenCalled();
    expect(createMovement).toHaveBeenCalledWith(
      expect.objectContaining({
        clientRequestId: 'client-1',
        materialId: 'm-1',
        direction: 'in',
        workerId: 'w-1',
        destination: null
      })
    );
    expect(result.movements).toHaveLength(1);
    expect(result.entry.status).toBe('synced');
    expect(result.entry.syncedIds).toEqual(['mv-m-1']);

    const saved = calls.at(-1) ?? [];
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({ status: 'synced', syncedIds: ['mv-m-1'] });
  });

  it('在线多条走 createMovementsBatch 并记录全部流水 ID', async () => {
    const { api, createMovement, createMovementsBatch } = createdApi();
    const { save } = createdSave();

    const result = online(
      await submitMovementWithJournal({
        entries: [],
        api,
        saveEntries: save,
        submission: submission({
          items: [
            { materialId: 'm-1', materialName: '钢丝2.0', quantity: '5.000', weightKg: '0.750' },
            { materialId: 'm-2', materialName: '钢丝3.0', quantity: '2.000', weightKg: '1.250' }
          ]
        })
      })
    );

    expect(createMovement).not.toHaveBeenCalled();
    expect(createMovementsBatch).toHaveBeenCalledTimes(1);
    expect(createMovementsBatch).toHaveBeenCalledWith(
      expect.objectContaining({
        clientRequestId: result.entry.clientRequestId,
        items: [
          { materialId: 'm-1', quantity: '5.000', weightKg: '0.750' },
          { materialId: 'm-2', quantity: '2.000', weightKg: '1.250' }
        ]
      })
    );
    expect(result.offlineQueued).toBe(false);
    expect(result.movements).toHaveLength(2);
    expect(result.entry.syncedIds).toEqual(['mv-batch-1', 'mv-batch-2']);
  });

  it('断网（NETWORK_ERROR）保留 pending 并转为离线排队', async () => {
    const { api, createMovement } = createdApi();
    createMovement.mockRejectedValueOnce(new ApiError('NETWORK_ERROR', '网络不可用'));
    const { save, calls } = createdSave();

    const result = await submitMovementWithJournal({
      entries: [],
      api,
      saveEntries: save,
      submission: submission()
    });

    expect(result.offlineQueued).toBe(true);
    expect(save).toHaveBeenCalledTimes(1);
    expect(calls[0]?.[0]).toMatchObject({ status: 'pending', errorCode: null });
    expect(result.entry.status).toBe('pending');
  });

  it('超时（TIMEOUT）保留 pending 并抛出原错', async () => {
    const { api, createMovement } = createdApi();
    const timeout = new ApiError('TIMEOUT', '请求超时，结果未知');
    createMovement.mockRejectedValueOnce(timeout);
    const { save, calls } = createdSave();

    await expect(
      submitMovementWithJournal({
        entries: [],
        api,
        saveEntries: save,
        submission: submission()
      })
    ).rejects.toBe(timeout);

    expect(save).toHaveBeenCalledTimes(1);
    expect(calls[0]?.[0]).toMatchObject({ status: 'pending' });
  });

  it.each(['VALIDATION_ERROR', 'INSUFFICIENT_STOCK', 'FORBIDDEN', 'UNAUTHORIZED', 'NOT_FOUND'] as const)(
    '明确业务错 %s 从账本移除并抛出原错',
    async (code) => {
      const { api, createMovement } = createdApi();
      const businessError = new ApiError(code, '业务失败');
      createMovement.mockRejectedValueOnce(businessError);
      const { save, calls } = createdSave();

      await expect(
        submitMovementWithJournal({
          entries: [],
          api,
          saveEntries: save,
          submission: submission()
        })
      ).rejects.toBe(businessError);

      expect(save).toHaveBeenCalledTimes(2);
      expect(calls.at(-1)).toEqual([]);
    }
  );

  it('重复的 clientRequestId 直接拒绝且不写账本', async () => {
    const { api, createMovement } = createdApi();
    const { save } = createdSave();

    await expect(
      submitMovementWithJournal({
        entries: [mkEntry({ clientRequestId: 'req-dup' })],
        api,
        saveEntries: save,
        submission: submission(),
        clientRequestId: 'req-dup'
      })
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR', details: { field: 'clientRequestId' } });

    expect(save).not.toHaveBeenCalled();
    expect(createMovement).not.toHaveBeenCalled();
  });

  it('超过 128 字符的 clientRequestId 直接拒绝', async () => {
    const { api } = createdApi();
    const { save } = createdSave();

    await expect(
      submitMovementWithJournal({
        entries: [],
        api,
        saveEntries: save,
        submission: submission(),
        clientRequestId: 'x'.repeat(129)
      })
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    expect(save).not.toHaveBeenCalled();
  });

  it('空明细直接拒绝且不写账本', async () => {
    const { api } = createdApi();
    const { save } = createdSave();

    await expect(
      submitMovementWithJournal({
        entries: [],
        api,
        saveEntries: save,
        submission: submission({ items: [] })
      })
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR', details: { field: 'items' } });
    expect(save).not.toHaveBeenCalled();
  });
});

describe('syncPendingEntries', () => {
  it('先全部入库、再全部出库，各自按 createdAt 升序', async () => {
    const { api, createMovement } = createdApi();
    const order: string[] = [];
    createMovement.mockImplementation(async (input: MovementInput) => {
      order.push(input.clientRequestId ?? '');
      return mkMovement({ id: `mv-${input.materialId}` });
    });
    const { save } = createdSave();

    const entries = [
      mkEntry({ clientRequestId: 'out-a', direction: 'out', createdAt: '2026-11-27T00:00:00.000Z', workerId: null, workerName: null, destination: '甲' }),
      mkEntry({ clientRequestId: 'in-b', createdAt: '2026-11-27T02:00:00.000Z' }),
      mkEntry({ clientRequestId: 'done-1', status: 'synced', createdAt: '2026-11-27T00:30:00.000Z', syncedIds: ['mv-old'] }),
      mkEntry({ clientRequestId: 'in-a', createdAt: '2026-11-27T01:00:00.000Z' }),
      mkEntry({ clientRequestId: 'out-b', direction: 'out', createdAt: '2026-11-27T01:30:00.000Z', workerId: null, workerName: null, destination: '乙' })
    ];

    const result = await syncPendingEntries({ entries, api, saveEntries: save, lock: new SyncLock() });

    expect(order).toEqual(['in-a', 'in-b', 'out-a', 'out-b']);
    expect(result.syncedCount).toBe(4);
    expect(result.failedCount).toBe(0);
    expect(result.abortedBy).toBeNull();
    expect(result.entries.every((entry) => entry.status === 'synced')).toBe(true);
    expect(result.entries.filter((entry) => entry.syncedIds.length > 0)).toHaveLength(5);
  });

  it('单条业务错只标记该条 failed，其余继续推送', async () => {
    const { api, createMovement } = createdApi();
    const stockError = new ApiError('INSUFFICIENT_STOCK', '结存不足', {
      status: 409,
      details: { materialName: '钢丝2.0' }
    });
    createMovement
      .mockImplementationOnce(async (input: MovementInput) =>
        mkMovement({ id: `mv-${input.materialId}` })
      )
      .mockRejectedValueOnce(stockError)
      .mockImplementationOnce(async (input: MovementInput) =>
        mkMovement({ id: `mv-${input.materialId}` })
      );
    const { save } = createdSave();

    const result = await syncPendingEntries({
      entries: [
        mkEntry({ clientRequestId: 'a', createdAt: '2026-11-27T00:00:00.000Z' }),
        mkEntry({ clientRequestId: 'b', createdAt: '2026-11-27T00:01:00.000Z' }),
        mkEntry({ clientRequestId: 'c', createdAt: '2026-11-27T00:02:00.000Z' })
      ],
      api,
      saveEntries: save,
      lock: new SyncLock()
    });

    expect(createMovement).toHaveBeenCalledTimes(3);
    expect(result.syncedCount).toBe(2);
    expect(result.failedCount).toBe(1);
    expect(result.abortedBy).toBeNull();
    const failed = result.entries.find((entry) => entry.clientRequestId === 'b');
    expect(failed).toMatchObject({
      status: 'failed',
      errorCode: 'INSUFFICIENT_STOCK',
      errorMessage: '结存不足'
    });
    expect(result.entries.find((entry) => entry.clientRequestId === 'a')?.status).toBe('synced');
    expect(result.entries.find((entry) => entry.clientRequestId === 'c')?.status).toBe('synced');
  });

  it('超时按单条失败记录，不中断后续推送', async () => {
    const { api, createMovement } = createdApi();
    createMovement
      .mockRejectedValueOnce(new ApiError('TIMEOUT', '请求超时，结果未知'))
      .mockImplementationOnce(async (input: MovementInput) =>
        mkMovement({ id: `mv-${input.materialId}` })
      );
    const { save } = createdSave();

    const result = await syncPendingEntries({
      entries: [
        mkEntry({ clientRequestId: 'a', createdAt: '2026-11-27T00:00:00.000Z' }),
        mkEntry({ clientRequestId: 'b', createdAt: '2026-11-27T00:01:00.000Z' })
      ],
      api,
      saveEntries: save,
      lock: new SyncLock()
    });

    expect(createMovement).toHaveBeenCalledTimes(2);
    expect(result.syncedCount).toBe(1);
    expect(result.failedCount).toBe(1);
    expect(result.entries.find((entry) => entry.clientRequestId === 'a')).toMatchObject({
      status: 'failed',
      errorCode: 'TIMEOUT'
    });
  });

  it.each(['NETWORK_ERROR', 'UNAUTHORIZED'] as const)(
    '%s 中断剩余推送，未推的保持 pending',
    async (code) => {
      const { api, createMovement } = createdApi();
      createMovement.mockRejectedValueOnce(new ApiError(code, '中断'));
      const { save } = createdSave();

      const result = await syncPendingEntries({
        entries: [
          mkEntry({ clientRequestId: 'a', createdAt: '2026-11-27T00:00:00.000Z' }),
          mkEntry({ clientRequestId: 'b', createdAt: '2026-11-27T00:01:00.000Z' })
        ],
        api,
        saveEntries: save,
        lock: new SyncLock()
      });

      expect(createMovement).toHaveBeenCalledTimes(1);
      expect(result.abortedBy?.code).toBe(code);
      expect(result.syncedCount).toBe(0);
      expect(result.failedCount).toBe(0);
      expect(result.entries.every((entry) => entry.status === 'pending')).toBe(true);
      expect(save).not.toHaveBeenCalled();
    }
  );

  it('同一把锁下并发调用不会重叠推送', async () => {
    const { api, createMovement } = createdApi();
    let active = 0;
    let maxActive = 0;
    createMovement.mockImplementation(async (input: MovementInput) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await Promise.resolve();
      active -= 1;
      return mkMovement({ id: `mv-${input.materialId}` });
    });
    const { save } = createdSave();
    const lock = new SyncLock();

    await Promise.all([
      syncPendingEntries({ entries: [mkEntry({ clientRequestId: 'a' })], api, saveEntries: save, lock }),
      syncPendingEntries({ entries: [mkEntry({ clientRequestId: 'b' })], api, saveEntries: save, lock })
    ]);

    expect(maxActive).toBe(1);
    expect(createMovement).toHaveBeenCalledTimes(2);
  });
});

describe('SyncEngine', () => {
  it('并发同步只推送一轮（后到调用复用已有结果，不重复入账）', async () => {
    const { api, createMovement } = createdApi();
    const { save } = createdSave();
    const engine = new SyncEngine({ api, saveEntries: save, initialEntries: [mkEntry()] });

    const [first, second] = await Promise.all([engine.syncPending(), engine.syncPending()]);

    expect(createMovement).toHaveBeenCalledTimes(1);
    expect(first.syncedCount).toBe(1);
    expect(second.syncedCount).toBe(0);
    expect(engine.entries[0]?.status).toBe('synced');
  });

  it('提交成功后引擎内部账本同步更新', async () => {
    const { api } = createdApi();
    const { save, calls } = createdSave();
    const engine = new SyncEngine({ api, saveEntries: save });

    const result = await engine.submit(submission(), { clientRequestId: 'engine-1' });

    expect(result.entry.status).toBe('synced');
    expect(engine.entries).toHaveLength(1);
    expect(engine.entries[0]?.clientRequestId).toBe('engine-1');
    expect(engine.counts).toEqual({ pending: 0, failed: 0, synced: 1 });
    expect(calls.at(-1)?.[0]?.status).toBe('synced');
  });

  it('提交失败时按磁盘回读账本（超时保留 pending）', async () => {
    const { api, createMovement } = createdApi();
    createMovement.mockRejectedValueOnce(new ApiError('TIMEOUT', '请求超时，结果未知'));
    const { save, calls } = createdSave();
    const engine = new SyncEngine({
      api,
      saveEntries: save,
      loadEntries: async () => calls.at(-1) ?? []
    });

    await expect(engine.submit(submission(), { clientRequestId: 'timeout-1' })).rejects.toMatchObject({
      code: 'TIMEOUT'
    });

    expect(engine.entries).toHaveLength(1);
    expect(engine.entries[0]).toMatchObject({ clientRequestId: 'timeout-1', status: 'pending' });
  });

  it('重试 failed 条目：改回 pending 后推送成功', async () => {
    const { api, createMovement } = createdApi();
    const { save, calls } = createdSave();
    const engine = new SyncEngine({
      api,
      saveEntries: save,
      initialEntries: [
        mkEntry({ clientRequestId: 'retry-1', status: 'failed', errorCode: 'NETWORK_ERROR', errorMessage: '中断' })
      ]
    });

    const result = await engine.retryFailedEntry('retry-1');

    expect(createMovement).toHaveBeenCalledWith(
      expect.objectContaining({ clientRequestId: 'retry-1' })
    );
    expect(result.syncedCount).toBe(1);
    expect(engine.entries[0]).toMatchObject({
      status: 'synced',
      errorCode: null,
      errorMessage: null
    });
    expect(calls.some((batch) => batch[0]?.status === 'pending')).toBe(true);
  });

  it('只允许重试 failed 条目', async () => {
    const { api } = createdApi();
    const { save } = createdSave();
    const engine = new SyncEngine({
      api,
      saveEntries: save,
      initialEntries: [mkEntry({ clientRequestId: 'pending-1' })]
    });

    await expect(engine.retryFailedEntry('pending-1')).rejects.toMatchObject({
      code: 'VALIDATION_ERROR'
    });
    await expect(engine.retryFailedEntry('missing')).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('删除 pending / failed，拒绝删除 synced 留底', async () => {
    const { api } = createdApi();
    const { save, calls } = createdSave();
    const engine = new SyncEngine({
      api,
      saveEntries: save,
      initialEntries: [
        mkEntry({ clientRequestId: 'pending-1' }),
        mkEntry({ clientRequestId: 'failed-1', status: 'failed', errorCode: 'X' }),
        mkEntry({ clientRequestId: 'synced-1', status: 'synced', syncedIds: ['mv-1'] })
      ]
    });

    await engine.deleteJournalEntry('pending-1');
    await engine.deleteJournalEntry('failed-1');

    expect(engine.entries.map((entry) => entry.clientRequestId)).toEqual(['synced-1']);
    expect(calls.at(-1)).toHaveLength(1);
    expect(calls.at(-1)?.[0]?.clientRequestId).toBe('synced-1');

    const before = calls.length;
    await expect(engine.deleteJournalEntry('synced-1')).rejects.toMatchObject({
      code: 'VALIDATION_ERROR'
    });
    await expect(engine.deleteJournalEntry('missing')).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(calls.length).toBe(before);
    expect(engine.entries).toHaveLength(1);
  });
});
