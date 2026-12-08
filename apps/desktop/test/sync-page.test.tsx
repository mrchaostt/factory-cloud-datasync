import { describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  SYNC_PAGE_SIZE,
  SyncPage,
  type SyncPageEntry,
  type SyncPageProps
} from '../src/pages/SyncPage';

function mkEntry(index: number, overrides: Partial<SyncPageEntry> = {}): SyncPageEntry {
  const num = String(index).padStart(2, '0');
  return {
    clientRequestId: `req-${num}`,
    createdAt: `2026-12-03T08:${String(index % 60).padStart(2, '0')}:00.000Z`,
    updatedAt: `2026-12-03T08:${String(index % 60).padStart(2, '0')}:00.000Z`,
    status: 'pending',
    direction: 'in',
    occurredOn: '2026-12-03',
    workerId: `w-${num}`,
    workerName: `工人${num}`,
    destination: null,
    items: [
      {
        materialId: `m-${num}`,
        materialName: `钢丝${num}`,
        quantity: '10.000',
        weightKg: '1.500'
      }
    ],
    errorCode: null,
    errorMessage: null,
    syncedIds: [],
    ...overrides
  };
}

function renderSyncPage(overrides: Partial<SyncPageProps> = {}) {
  const props: SyncPageProps = {
    online: true,
    lastMasterCacheAt: '2026-12-03T08:00:00.000Z',
    entries: [],
    syncing: false,
    onSyncNow: vi.fn(),
    onRetryItem: vi.fn(),
    onDeleteItem: vi.fn(),
    ...overrides
  };
  const result = render(<SyncPage {...props} />);
  return { ...result, props };
}

describe('SyncPage', () => {
  it('以紧凑单行表格展示入库/出库、状态、日期、职工/去向及单/多规格明细与完整 title', () => {
    const entries: SyncPageEntry[] = [
      mkEntry(1, {
        clientRequestId: 'req-in-single',
        status: 'pending',
        direction: 'in',
        occurredOn: '2026-12-01',
        workerName: '张三',
        destination: null,
        items: [
          {
            materialId: 'm-1',
            materialName: '钢丝2.0',
            quantity: '10.000',
            weightKg: '1.500'
          }
        ]
      }),
      mkEntry(2, {
        clientRequestId: 'req-out-multi',
        status: 'synced',
        direction: 'out',
        occurredOn: '2026-12-02',
        workerId: null,
        workerName: null,
        destination: '华东机械厂',
        items: [
          {
            materialId: 'm-1',
            materialName: '钢丝2.0',
            quantity: '10.000',
            weightKg: '1.500'
          },
          {
            materialId: 'm-2',
            materialName: '镀锌丝1.8',
            quantity: '25.000',
            weightKg: '3.250'
          },
          {
            materialId: 'm-3',
            materialName: '黑退火丝1.6',
            quantity: '5.500',
            weightKg: '0.800'
          }
        ],
        syncedIds: ['mv-1', 'mv-2', 'mv-3']
      }),
      mkEntry(3, {
        clientRequestId: 'req-empty-items',
        status: 'pending',
        direction: 'out',
        occurredOn: '2026-12-03',
        workerId: null,
        workerName: null,
        destination: null,
        items: []
      })
    ];

    renderSyncPage({ entries });

    const table = screen.getByRole('table');
    const rows = within(table).getAllByRole('row');
    expect(rows).toHaveLength(4); // 1 表头 + 3 数据行

    // 第一行：入库单规格
    const row1 = rows[1]!;
    expect(within(row1).getByText('入库')).toBeInTheDocument();
    expect(within(row1).getByText('待同步')).toBeInTheDocument();
    expect(within(row1).getByText('2026-12-01')).toBeInTheDocument();
    expect(within(row1).getByText('张三')).toHaveAttribute('title', '张三');
    const singleItemsCell = within(row1).getByText('钢丝2.0 × 10 件 / 1.500 吨');
    expect(singleItemsCell).toHaveAttribute('title', '钢丝2.0 × 10 件 / 1.500 吨');
    expect(within(row1).getByRole('button', { name: '删除' })).toBeInTheDocument();

    // 第二行：出库多规格 + 已同步留底
    const row2 = rows[2]!;
    expect(within(row2).getByText('出库')).toBeInTheDocument();
    expect(within(row2).getByText('已同步')).toBeInTheDocument();
    expect(within(row2).getByText('2026-12-02')).toBeInTheDocument();
    expect(within(row2).getByText('华东机械厂')).toHaveAttribute('title', '华东机械厂');
    const multiItemsCell = within(row2).getByText('钢丝2.0 × 10 件 / 1.500 吨 等 3 项');
    expect(multiItemsCell).toHaveAttribute(
      'title',
      [
        '钢丝2.0 × 10 件 / 1.500 吨',
        '镀锌丝1.8 × 25 件 / 3.250 吨',
        '黑退火丝1.6 × 5.5 件 / 0.800 吨'
      ].join('\n')
    );
    const syncedText = within(row2).getByText('已入账 3 条');
    expect(syncedText).toHaveAttribute('title', expect.stringContaining('req-out-multi'));

    // 第三行：0 条规格且无去向时显示 —
    const row3 = rows[3]!;
    expect(within(row3).getAllByText('—')).toHaveLength(2);
  });

  it('失败记录单行显示错误原因与重试/删除按钮，点击触发回调且离线禁用重试', async () => {
    const user = userEvent.setup();
    const onRetryItem = vi.fn();
    const onDeleteItem = vi.fn();
    const failedEntry = mkEntry(1, {
      clientRequestId: 'req-failed-1',
      status: 'failed',
      direction: 'out',
      destination: '南方工贸',
      errorCode: 'INSUFFICIENT_STOCK',
      errorMessage: '钢丝2.0 库存不足，当前结存 0.500 吨'
    });

    const { rerender, props } = renderSyncPage({
      online: true,
      entries: [failedEntry],
      onRetryItem,
      onDeleteItem
    });

    const rows = within(screen.getByRole('table')).getAllByRole('row');
    expect(rows).toHaveLength(2);
    const row = rows[1]!;

    const alert = within(row).getByRole('alert');
    expect(alert).toHaveTextContent('INSUFFICIENT_STOCK：钢丝2.0 库存不足，当前结存 0.500 吨');
    expect(alert).toHaveAttribute(
      'title',
      'INSUFFICIENT_STOCK：钢丝2.0 库存不足，当前结存 0.500 吨'
    );

    const retryBtn = within(row).getByRole('button', { name: '重试' });
    const deleteBtn = within(row).getByRole('button', { name: '删除' });
    expect(retryBtn).toBeEnabled();
    expect(deleteBtn).toBeEnabled();

    await user.click(retryBtn);
    await user.click(deleteBtn);
    expect(onRetryItem).toHaveBeenCalledTimes(1);
    expect(onRetryItem).toHaveBeenCalledWith('req-failed-1');
    expect(onDeleteItem).toHaveBeenCalledTimes(1);
    expect(onDeleteItem).toHaveBeenCalledWith('req-failed-1');

    // 离线时禁用重试，但保留删除可用
    rerender(<SyncPage {...props} online={false} />);
    expect(screen.getByRole('button', { name: '重试' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '删除' })).toBeEnabled();
  });

  it('超过 20 条记录时支持分页、翻页与切换筛选 Tab 自动回到第 1 页', async () => {
    const user = userEvent.setup();
    expect(SYNC_PAGE_SIZE).toBe(20);

    const entries: SyncPageEntry[] = Array.from({ length: 25 }, (_, i) =>
      mkEntry(i + 1, {
        status: i < 22 ? 'pending' : 'failed',
        errorCode: i >= 22 ? 'NETWORK_ERROR' : null,
        errorMessage: i >= 22 ? '连接超时' : null
      })
    );

    renderSyncPage({ entries });

    const table = screen.getByRole('table');
    expect(within(table).getAllByRole('row')).toHaveLength(21); // 表头 + 20 条
    expect(screen.getByText('工人01')).toBeInTheDocument();
    expect(screen.getByText('工人20')).toBeInTheDocument();
    expect(screen.queryByText('工人21')).not.toBeInTheDocument();
    expect(screen.getByText('第 1 / 2 页')).toBeInTheDocument();
    expect(screen.getByText('共 25 条 · 每页 20 条')).toBeInTheDocument();

    // 翻到第 2 页
    await user.click(screen.getByRole('button', { name: '下一页' }));
    expect(within(screen.getByRole('table')).getAllByRole('row')).toHaveLength(6); // 表头 + 5 条
    expect(screen.getByText('工人21')).toBeInTheDocument();
    expect(screen.getByText('工人25')).toBeInTheDocument();
    expect(screen.queryByText('工人01')).not.toBeInTheDocument();
    expect(screen.getByText('第 2 / 2 页')).toBeInTheDocument();

    // 切换筛选 Tab 到「待同步」（22 条，共 2 页）应自动重置回第 1 页
    await user.click(screen.getByRole('button', { name: /待同步/ }));
    expect(screen.getByText('第 1 / 2 页')).toBeInTheDocument();
    expect(screen.getByText('工人01')).toBeInTheDocument();
    expect(screen.queryByText('工人21')).not.toBeInTheDocument();
  });

  it('第 2 页记录减少导致超出总页数时自动裁剪回第 1 页且正常展示记录', async () => {
    const user = userEvent.setup();
    const initialEntries = Array.from({ length: 23 }, (_, i) => mkEntry(i + 1));

    const { rerender, props } = renderSyncPage({ entries: initialEntries });

    await user.click(screen.getByRole('button', { name: '下一页' }));
    expect(screen.getByText('第 2 / 2 页')).toBeInTheDocument();
    expect(screen.getByText('工人21')).toBeInTheDocument();

    // 模拟第 2 页记录被删/同步减少到仅剩 12 条（仅 1 页）
    const shrunkEntries = initialEntries.slice(0, 12);
    rerender(<SyncPage {...props} entries={shrunkEntries} />);

    const rows = within(screen.getByRole('table')).getAllByRole('row');
    expect(rows).toHaveLength(13); // 表头 + 12 条，不会出现空表
    expect(screen.getByText('工人01')).toBeInTheDocument();
    expect(screen.getByText('工人12')).toBeInTheDocument();
    expect(screen.getByText('第 1 / 1 页')).toBeInTheDocument();
    expect(screen.getByText('共 12 条 · 每页 20 条')).toBeInTheDocument();
  });

  it('无记录时在卡片内展示空状态，不渲染空表格或分页器', () => {
    renderSyncPage({ entries: [] });

    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    expect(screen.getByText('暂无本地同步记录')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '下一页' })).not.toBeInTheDocument();
  });

  it('syncing 为 true 时，失败行重试按钮切为「同步中…」且禁用，失败行与待同步行删除按钮均禁用', () => {
    const entries: SyncPageEntry[] = [
      mkEntry(1, {
        clientRequestId: 'req-failed-syncing',
        status: 'failed',
        direction: 'out',
        destination: '华东机械厂',
        errorCode: 'NETWORK_ERROR',
        errorMessage: '连接超时'
      }),
      mkEntry(2, {
        clientRequestId: 'req-pending-syncing',
        status: 'pending',
        direction: 'in',
        workerName: '李四'
      })
    ];

    renderSyncPage({ online: true, syncing: true, entries });

    const rows = within(screen.getByRole('table')).getAllByRole('row');
    expect(rows).toHaveLength(3); // 1 表头 + 2 数据行

    const failedRow = rows[1]!;
    expect(within(failedRow).queryByRole('button', { name: '重试' })).not.toBeInTheDocument();
    expect(within(failedRow).getByRole('button', { name: '同步中…' })).toBeDisabled();
    expect(within(failedRow).getByRole('button', { name: '删除' })).toBeDisabled();

    const pendingRow = rows[2]!;
    expect(within(pendingRow).getByRole('button', { name: '删除' })).toBeDisabled();
  });

  it('非空列表切换到无匹配数据的筛选 Tab 时展示对应空状态且不渲染表格与分页器', async () => {
    const user = userEvent.setup();
    const entries: SyncPageEntry[] = [
      mkEntry(1, { status: 'pending', workerName: '张三' }),
      mkEntry(2, { status: 'pending', workerName: '李四' })
    ];

    renderSyncPage({ entries });
    expect(screen.getByRole('table')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /同步失败/ }));

    expect(screen.getByText('没有同步失败记录')).toBeInTheDocument();
    expect(screen.getByText('失败记录会保留原因，可逐条重试或删除。')).toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '上一页' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '下一页' })).not.toBeInTheDocument();
    expect(screen.queryByText(/第 \d+ \/ \d+ 页/)).not.toBeInTheDocument();
  });
});
