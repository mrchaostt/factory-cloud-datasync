import { describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ApiError } from '@factory-cloud-datasnyc/shared';
import { MovementsPage } from '../src/pages/MovementsPage';
import { shanghaiDateISO } from '../src/lib/format';
import {
  createFakeApi,
  mkMovement,
  mkMovementExport,
  mkPage,
  mkWorker,
  pageProps,
  renderWithApi
} from './helpers';

const WORKER = mkWorker('w-1', '张三');

const PAGE_1 = Array.from({ length: 20 }, (_, index) =>
  mkMovement({ id: `mv-${index + 1}`, materialName: `物料${index + 1}` })
);
const PAGE_2 = Array.from({ length: 5 }, (_, index) =>
  mkMovement({ id: `mv-${index + 21}`, materialName: `物料${index + 21}` })
);

function setup(api = createFakeApi()) {
  const onRequireLogin = vi.fn();
  renderWithApi(
    <MovementsPage
      {...pageProps}
      onRequireLogin={onRequireLogin}
      actorLabel={(id) => (id === 'u-editor' ? '王建国' : id)}
    />,
    api
  );
  return { api, onRequireLogin };
}

describe('MovementsPage', () => {
  it('首屏按 page/pageSize 取数并显示创建人', async () => {
    const api = createFakeApi({
      listMovements: vi.fn(async (query) =>
        query?.page === 2 ? mkPage(PAGE_2, 2, 20, 25) : mkPage(PAGE_1, 1, 20, 25)
      )
    });
    setup(api);
    await screen.findByText('物料1');
    expect(api.listMovements).toHaveBeenCalledWith(
      expect.objectContaining({ page: 1, pageSize: 20 })
    );
    expect(screen.getAllByRole('row')).toHaveLength(21);
    expect(screen.getAllByText('王建国').length).toBe(20);
    expect(screen.getByText('共 25 条流水 · 每页 20 条')).toBeInTheDocument();
    // 流水页本身不提供新增入口；数量展示为整数
    expect(screen.queryByRole('button', { name: /新增入库/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /新增出库/ })).not.toBeInTheDocument();
    expect(screen.getAllByText('5').length).toBe(20);
    expect(screen.queryByText('5.000')).not.toBeInTheDocument();
  });

  it('创建人优先展示接口返回的展示名而非 UUID', async () => {
    const api = createFakeApi({
      listMovements: vi.fn(async () =>
        mkPage([
          mkMovement({
            id: 'mv-show',
            createdBy: 'u-other',
            createdByName: '赵六'
          })
        ])
      )
    });
    setup(api);
    await screen.findByText('钢丝2.0');
    expect(screen.getByText('赵六')).toBeInTheDocument();
    expect(screen.queryByText('u-other')).not.toBeInTheDocument();
  });

  it('工人 / 去向列：入库展示工人姓名，出库展示出库去向，缺失显示 —', async () => {
    const api = createFakeApi({
      listMovements: vi.fn(async () =>
        mkPage([
          mkMovement({
            id: 'mv-worker',
            direction: 'in',
            workerId: 'w-1',
            workerName: '张三',
            materialName: '钢丝2.0'
          }),
          mkMovement({
            id: 'mv-out-dest',
            direction: 'out',
            workerId: null,
            workerName: null,
            destination: '华东机械厂',
            materialName: '钢丝1.8'
          }),
          mkMovement({
            id: 'mv-legacy',
            direction: 'in',
            workerId: null,
            workerName: null,
            materialName: '钢丝1.6'
          })
        ])
      )
    });
    setup(api);
    await screen.findByText('钢丝2.0');
    expect(screen.getByRole('columnheader', { name: '职工 / 去向' })).toBeInTheDocument();
    expect(screen.getByPlaceholderText('搜索物料 / 职工 / 去向')).toBeInTheDocument();
    expect(screen.getByText('张三')).toBeInTheDocument();
    expect(screen.getByText('华东机械厂')).toBeInTheDocument();
    expect(screen.getAllByText('—')).toHaveLength(1);
  });

  it('支持按工人筛选并传 workerId', async () => {
    const api = createFakeApi({
      listWorkers: vi.fn(async () => [WORKER]),
      listMovements: vi.fn(async () => mkPage([mkMovement({ workerName: '张三' })]))
    });
    setup(api);
    await screen.findByText('钢丝2.0');
    const user = userEvent.setup();
    await user.selectOptions(screen.getByLabelText('职工筛选'), 'w-1');
    await user.click(screen.getByRole('button', { name: '查询' }));
    await waitFor(() =>
      expect(api.listMovements).toHaveBeenLastCalledWith(
        expect.objectContaining({ workerId: 'w-1', page: 1 })
      )
    );
  });

  it('翻页只取当页且筛选条不重建', async () => {
    const api = createFakeApi({
      listMovements: vi.fn(async (query) =>
        query?.page === 2 ? mkPage(PAGE_2, 2, 20, 25) : mkPage(PAGE_1, 1, 20, 25)
      )
    });
    setup(api);
    await screen.findByText('物料1');
    const keywordInput = screen.getByLabelText('搜索关键字');

    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: '下一页' }));

    await screen.findByText('物料21');
    expect(screen.queryByText('物料1')).not.toBeInTheDocument();
    expect(screen.getByLabelText('搜索关键字')).toBe(keywordInput);
    expect(api.listMovements).toHaveBeenLastCalledWith(expect.objectContaining({ page: 2 }));
    expect(screen.getAllByRole('row')).toHaveLength(6);
  });

  it('筛选后重置：输入框与工人下拉清空并回到第 1 页全量', async () => {
    const api = createFakeApi({
      listWorkers: vi.fn(async () => [WORKER]),
      listMovements: vi.fn(async (query) =>
        query?.page === 2 ? mkPage(PAGE_2, 2, 20, 25) : mkPage(PAGE_1, 1, 20, 25)
      )
    });
    setup(api);
    await screen.findByText('物料1');
    const user = userEvent.setup();

    await user.type(screen.getByLabelText('搜索关键字'), '钢丝2.0');
    await user.selectOptions(screen.getByLabelText('方向筛选'), 'out');
    await user.selectOptions(screen.getByLabelText('职工筛选'), 'w-1');
    fireEvent.change(screen.getByLabelText('开始日期'), { target: { value: '2026-11-01' } });
    fireEvent.change(screen.getByLabelText('结束日期'), { target: { value: '2026-11-27' } });
    await user.click(screen.getByRole('button', { name: '查询' }));

    await waitFor(() =>
      expect(api.listMovements).toHaveBeenLastCalledWith(
        expect.objectContaining({
          keyword: '钢丝2.0',
          direction: 'out',
          from: '2026-11-01',
          to: '2026-11-27',
          workerId: 'w-1',
          page: 1
        })
      )
    );

    await user.click(screen.getByRole('button', { name: '重置' }));
    await waitFor(() =>
      expect(api.listMovements).toHaveBeenLastCalledWith(
        expect.objectContaining({
          keyword: undefined,
          direction: undefined,
          from: undefined,
          to: undefined,
          workerId: undefined,
          page: 1
        })
      )
    );
    expect((screen.getByLabelText('搜索关键字') as HTMLInputElement).value).toBe('');
    expect((screen.getByLabelText('方向筛选') as HTMLSelectElement).value).toBe('');
    expect((screen.getByLabelText('职工筛选') as HTMLSelectElement).value).toBe('');
    expect((screen.getByLabelText('开始日期') as HTMLInputElement).value).toBe('');
    expect((screen.getByLabelText('结束日期') as HTMLInputElement).value).toBe('');
  });

  it('删除后页码越界时回落到有效页', async () => {
    const api = createFakeApi({
      listMovements: vi.fn(async (query) => {
        if (query?.page === 2) {
          // 模拟第 3 页最后一条被删后：请求第 2 页但总数只剩 1 页
          return { items: [], total: 20, page: 2, pageSize: 20 };
        }
        return mkPage(PAGE_1, 1, 20, 20);
      })
    });
    setup(api);
    await screen.findByText('物料1');
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: '下一页' }));
    await waitFor(() => expect(api.listMovements).toHaveBeenLastCalledWith(expect.objectContaining({ page: 1 })));
    await screen.findByText('物料1');
  });

  it('空结果显示空态', async () => {
    setup(createFakeApi({ listMovements: vi.fn(async () => mkPage([], 1, 20, 0)) }));
    await screen.findByText('暂无流水记录');
    expect(screen.queryByRole('button', { name: /新增入库/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /新增出库/ })).not.toBeInTheDocument();
  });

  it('导出入口按上海业务当天导出流水表，不受列表日期筛选影响', async () => {
    const exportMovementDetailsExcel = vi.fn(async () => mkMovementExport());
    const saveExport = vi.fn(async () => ({
      saved: true,
      canceled: false,
      fileName: '简易出入库表.xlsx'
    }));
    const api = createFakeApi({
      listMovements: vi.fn(async () => mkPage(PAGE_1, 1, 20, 25)),
      exportMovementDetailsExcel
    });
    renderWithApi(
      <MovementsPage
        {...pageProps}
        actorLabel={(id) => id}
        saveExport={saveExport}
      />,
      api
    );
    await screen.findByText('物料1');

    const user = userEvent.setup();
    fireEvent.change(screen.getByLabelText('开始日期'), { target: { value: '2026-11-01' } });
    fireEvent.change(screen.getByLabelText('结束日期'), { target: { value: '2026-11-27' } });
    await user.click(screen.getByRole('button', { name: '查询' }));

    await user.click(screen.getByRole('button', { name: '导出流水表' }));
    const expectedDate = shanghaiDateISO();
    const expectedFrom = `${expectedDate.slice(0, 7)}-01`;
    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveAccessibleName('导出流水表到 Excel');
    const dialogFrom = dialog.querySelector('input[aria-label="开始日期"]') as HTMLInputElement;
    const dialogTo = dialog.querySelector('input[aria-label="结束日期"]') as HTMLInputElement;
    expect(dialogFrom).toHaveValue(expectedFrom);
    expect(dialogTo).toHaveValue(expectedDate);
    expect(screen.getByText(/读取全部入库与出库明细/)).toBeInTheDocument();
    expect(screen.getByText(/不含职工信息/)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '生成并保存…' }));
    await waitFor(() =>
      expect(exportMovementDetailsExcel).toHaveBeenCalledWith({
        from: expectedFrom,
        to: expectedDate
      })
    );
    expect(saveExport).toHaveBeenCalledTimes(1);
  });

  it('canWrite=false 时流水页保持只读：无编辑 / 删除操作列', async () => {
    const onEdit = vi.fn();
    const onDelete = vi.fn();
    const api = createFakeApi({
      listMovements: vi.fn(async () => mkPage([mkMovement()]))
    });
    renderWithApi(
      <MovementsPage
        {...pageProps}
        actorLabel={(id) => id}
        canWrite={false}
        onEdit={onEdit}
        onDelete={onDelete}
      />,
      api
    );
    await screen.findByText('钢丝2.0');
    expect(screen.queryByRole('columnheader', { name: '操作' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '编辑 钢丝2.0' })).not.toBeInTheDocument();
  });

  it('canWrite=true 时提供编辑 / 删除操作并回传整条流水', async () => {
    const onEdit = vi.fn();
    const onDelete = vi.fn();
    const record = mkMovement({ id: 'mv-actions', materialName: '钢丝2.0' });
    const api = createFakeApi({
      listMovements: vi.fn(async () => mkPage([record]))
    });
    renderWithApi(
      <MovementsPage
        {...pageProps}
        actorLabel={(id) => id}
        canWrite
        onEdit={onEdit}
        onDelete={onDelete}
      />,
      api
    );
    await screen.findByText('钢丝2.0');
    expect(screen.getByRole('columnheader', { name: '操作' })).toBeInTheDocument();

    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: '编辑 钢丝2.0' }));
    expect(onEdit).toHaveBeenCalledWith(record);
    await user.click(screen.getByRole('button', { name: '删除 钢丝2.0' }));
    expect(onDelete).toHaveBeenCalledWith(record);
  });

  it('401 给出重新登录动作', async () => {
    const { onRequireLogin } = setup(
      createFakeApi({
        listMovements: vi.fn(async () => {
          throw new ApiError('UNAUTHORIZED', '登录已过期，请重新登录。');
        })
      })
    );
    await screen.findByText('登录已过期');
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: '重新登录' }));
    expect(onRequireLogin).toHaveBeenCalledTimes(1);
  });
});