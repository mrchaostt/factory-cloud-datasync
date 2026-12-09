import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ApiError } from '@factory-cloud-datasnyc/shared';
import { WorkersPage } from '../src/pages/WorkersPage';
import { MovementExportDialog } from '../src/components/MovementExportDialog';
import { ToastProvider } from '../src/components/Toast';
import { ApiProvider, type DesktopApi } from '../src/lib/api-context';
import { shanghaiDateISO } from '../src/lib/format';
import {
  createFakeApi,
  mkMovement,
  mkMovementExport,
  mkWorker,
  mkWorkerProduction,
  pageProps,
  renderWithApi
} from './helpers';

const WORKER_1 = mkWorker('w-1111', '张三', { phone: '13800138000' });
const WORKER_2 = mkWorker('w-2222', '李四', { phone: '13900139000' });
const LEFT_WORKER = mkWorker('w-3333', '王五', {
  active: false,
  deactivatedAt: '2026-11-25T02:00:00.000Z'
});

const PRODUCTION = mkWorkerProduction({
  worker: WORKER_1,
  from: '2026-11-01',
  to: '2026-11-30',
  items: [
    {
      materialId: 'm-1',
      materialName: '钢丝2.0',
      recordCount: 2,
      inQty: '10.000',
      inWeight: '1.500',
      outQty: '0.000',
      outWeight: '0.000'
    },
    {
      materialId: 'm-2',
      materialName: '铁丝1.5',
      recordCount: 1,
      inQty: '4.000',
      inWeight: '0.600',
      outQty: '0.000',
      outWeight: '0.000'
    }
  ],
  movements: [
    mkMovement({
      id: 'mv-in-1',
      direction: 'in',
      workerId: 'w-1111',
      workerName: '张三',
      materialName: '钢丝2.0',
      quantity: '10.000',
      weightKg: '1.500'
    })
  ]
});

function setup(overrides: Partial<DesktopApi> = {}) {
  const api = createFakeApi({
    listWorkers: vi.fn(async () => [WORKER_1, WORKER_2]),
    getWorkerProduction: vi.fn(async () => PRODUCTION),
    ...overrides
  });
  const onRequireLogin = vi.fn();
  const onWorkersChanged = vi.fn();
  renderWithApi(
    <ToastProvider>
      <WorkersPage
        {...pageProps}
        onRequireLogin={onRequireLogin}
        actorLabel={(id) => (id === 'u-editor' ? '王建国' : id)}
        onWorkersChanged={onWorkersChanged}
      />
    </ToastProvider>,
    api
  );
  return { api, onRequireLogin, onWorkersChanged };
}

describe('WorkersPage', () => {
  it('加载职工列表并显示文案使用「职工」口径', async () => {
    const { api } = setup();
    expect(await screen.findByText('张三')).toBeInTheDocument();
    expect(screen.getByText('李四')).toBeInTheDocument();
    expect(screen.getByText('13800138000')).toBeInTheDocument();
    expect(screen.getByText('共 2 名职工 · 每页 6 名')).toBeInTheDocument();
    expect(api.listWorkers).toHaveBeenCalledWith({ keyword: undefined, includeInactive: false });
    expect(screen.queryByText(/工人/)).not.toBeInTheDocument();
  });

  it('关键字与「显示已离厂」筛选会带上查询参数', async () => {
    const listWorkers = vi.fn(async () => [WORKER_1]);
    const { api } = setup({ listWorkers });
    await screen.findByText('张三');

    const user = userEvent.setup();
    await user.type(screen.getByLabelText('搜索关键字'), '张');
    await user.click(screen.getByRole('button', { name: '查询' }));
    await waitFor(() =>
      expect(listWorkers).toHaveBeenLastCalledWith({ keyword: '张', includeInactive: false })
    );

    await user.click(screen.getByLabelText('显示已离厂'));
    await waitFor(() =>
      expect(listWorkers).toHaveBeenLastCalledWith({ keyword: '张', includeInactive: true })
    );
    expect(api.listWorkers).toHaveBeenCalled();
  });

  it('空姓名拦截且不发请求；新增成功后调用 onWorkersChanged', async () => {
    const createWorker = vi.fn(async (input: { name: string; phone?: string | null }) =>
      mkWorker('w-new', input.name, { phone: input.phone ?? null })
    );
    const { onWorkersChanged } = setup({ createWorker });
    await screen.findByText('张三');

    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /新增职工/ }));
    await user.click(screen.getByRole('button', { name: '确认新增' }));
    expect(await screen.findByText('职工姓名不能为空。')).toBeInTheDocument();
    expect(createWorker).not.toHaveBeenCalled();

    await user.type(screen.getByLabelText('职工姓名'), '赵六');
    await user.type(screen.getByLabelText('电话号码'), '13700137000');
    await user.click(screen.getByRole('button', { name: '确认新增' }));
    await waitFor(() =>
      expect(createWorker).toHaveBeenCalledWith({ name: '赵六', phone: '13700137000' })
    );
    expect(onWorkersChanged).toHaveBeenCalledTimes(1);
    expect(await screen.findByText('已新增职工「赵六」')).toBeInTheDocument();
  });

  it('编辑职工保存修改并调用 onWorkersChanged', async () => {
    const updateWorker = vi.fn(async (id: string, patch: { name?: string }) =>
      mkWorker(id, patch.name ?? '张三', { phone: '13800138000' })
    );
    const { onWorkersChanged } = setup({ updateWorker });
    await screen.findByText('张三');

    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: '编辑 张三' }));
    const nameInput = await screen.findByLabelText('职工姓名');
    expect((nameInput as HTMLInputElement).value).toBe('张三');
    await user.clear(nameInput);
    await user.type(nameInput, '张三丰');
    await user.click(screen.getByRole('button', { name: '保存修改' }));

    await waitFor(() => expect(updateWorker).toHaveBeenCalledWith('w-1111', {
      name: '张三丰',
      phone: '13800138000'
    }));
    expect(onWorkersChanged).toHaveBeenCalledTimes(1);
  });

  it('标记离厂需要二次确认，确认后调用删除接口与 onWorkersChanged', async () => {
    const deleteWorker = vi.fn(async () => undefined);
    const { onWorkersChanged } = setup({ deleteWorker });
    await screen.findByText('张三');

    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: '标记离厂 张三' }));
    expect(await screen.findByText('离厂职工不会出现在录入单据的默认候选里；如需再次使用，可随时恢复在厂。')).toBeInTheDocument();
    expect(deleteWorker).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: '确认标记离厂' }));
    await waitFor(() => expect(deleteWorker).toHaveBeenCalledWith('w-1111'));
    expect(onWorkersChanged).toHaveBeenCalledTimes(1);
    expect(await screen.findByText('已将「张三」标记为离厂')).toBeInTheDocument();
  });

  it('已离厂职工可恢复在厂并调用 onWorkersChanged', async () => {
    const updateWorker = vi.fn(async (id: string, patch: { active?: boolean }) =>
      mkWorker(id, '王五', { active: patch.active ?? false })
    );
    const { onWorkersChanged } = setup({
      listWorkers: vi.fn(async () => [LEFT_WORKER]),
      updateWorker
    });
    await screen.findByText('王五');

    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: '恢复在厂 王五' }));
    await waitFor(() => expect(updateWorker).toHaveBeenCalledWith('w-3333', { active: true }));
    expect(onWorkersChanged).toHaveBeenCalledTimes(1);
    expect(await screen.findByText('已将「王五」恢复在厂')).toBeInTheDocument();
  });

  it('查看产量：分规格汇总与流水明细，日期筛选透传', async () => {
    const getWorkerProduction = vi.fn(async () => PRODUCTION);
    setup({ getWorkerProduction });
    await screen.findByText('张三');

    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: '查看产量 张三' }));
    const dialog = await screen.findByRole('dialog');

    expect(await screen.findByText('成品规格产量汇总')).toBeInTheDocument();
    expect(screen.getByText('铁丝1.5')).toBeInTheDocument();
    expect(screen.getByText('2 种规格', { exact: false })).toBeInTheDocument();
    expect(dialog).toHaveAccessibleName(
      '张三 · #w-11 · 13800138000 · 在厂 — 入库产量统计'
    );

    fireEvent.change(screen.getByLabelText('产量开始日期'), { target: { value: '2026-11-05' } });
    fireEvent.change(screen.getByLabelText('产量结束日期'), { target: { value: '2026-11-20' } });
    await user.click(within(dialog).getByRole('button', { name: '查询' }));
    await waitFor(() =>
      expect(getWorkerProduction).toHaveBeenLastCalledWith('w-1111', {
        from: '2026-11-05',
        to: '2026-11-20'
      })
    );
  });

  it('开始日期晚于结束日期时提示且不发请求', async () => {
    const getWorkerProduction = vi.fn(async () => PRODUCTION);
    setup({ getWorkerProduction });
    await screen.findByText('张三');

    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: '查看产量 张三' }));
    const dialog = await screen.findByRole('dialog');
    await screen.findByText('成品规格产量汇总');
    const callsBefore = getWorkerProduction.mock.calls.length;

    fireEvent.change(screen.getByLabelText('产量开始日期'), { target: { value: '2026-11-20' } });
    fireEvent.change(screen.getByLabelText('产量结束日期'), { target: { value: '2026-11-05' } });
    await user.click(within(dialog).getByRole('button', { name: '查询' }));

    expect(await screen.findByText('开始日期不能晚于结束日期。')).toBeInTheDocument();
    expect(getWorkerProduction.mock.calls).toHaveLength(callsBefore);
  });

  it('清空筛选按全部日期重新查询', async () => {
    const getWorkerProduction = vi.fn(async () => PRODUCTION);
    setup({ getWorkerProduction });
    await screen.findByText('张三');

    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: '查看产量 张三' }));
    const dialog = await screen.findByRole('dialog');
    await screen.findByText('成品规格产量汇总');

    await user.click(within(dialog).getByRole('button', { name: '清空筛选' }));
    await waitFor(() =>
      expect(getWorkerProduction).toHaveBeenLastCalledWith('w-1111', {
        from: undefined,
        to: undefined
      })
    );
  });

  it('列表 401 提示重新登录并触发 onRequireLogin', async () => {
    const { onRequireLogin } = setup({
      listWorkers: vi.fn(async () => {
        throw new ApiError('UNAUTHORIZED', '登录已过期，请重新登录。');
      })
    });

    expect(await screen.findByText('登录已过期')).toBeInTheDocument();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: '重新登录' }));
    expect(onRequireLogin).toHaveBeenCalledTimes(1);
  });

  it('日期倒挂报错后关闭并切换职工，清除残留错误并恢复已生效日期区间', async () => {
    const getWorkerProduction = vi.fn(async (workerId: string) =>
      mkWorkerProduction({
        ...PRODUCTION,
        worker: workerId === WORKER_2.id ? WORKER_2 : WORKER_1
      })
    );
    setup({ getWorkerProduction });
    await screen.findByText('张三');

    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: '查看产量 张三' }));
    const dialog1 = await screen.findByRole('dialog');
    await screen.findByText('成品规格产量汇总');

    const initialFrom = (screen.getByLabelText('产量开始日期') as HTMLInputElement).value;
    const initialTo = (screen.getByLabelText('产量结束日期') as HTMLInputElement).value;

    fireEvent.change(screen.getByLabelText('产量开始日期'), { target: { value: '2026-11-25' } });
    fireEvent.change(screen.getByLabelText('产量结束日期'), { target: { value: '2026-11-05' } });
    await user.click(within(dialog1).getByRole('button', { name: '查询' }));
    expect(await screen.findByText('开始日期不能晚于结束日期。')).toBeInTheDocument();

    // 关闭弹窗后打开另一名职工，错误提示消失且输入框恢复为生效区间
    await user.click(within(dialog1).getByRole('button', { name: '关闭' }));
    await user.click(screen.getByRole('button', { name: '查看产量 李四' }));
    await screen.findByText('成品规格产量汇总');

    expect(screen.queryByText('开始日期不能晚于结束日期。')).not.toBeInTheDocument();
    expect((screen.getByLabelText('产量开始日期') as HTMLInputElement).value).toBe(initialFrom);
    expect((screen.getByLabelText('产量结束日期') as HTMLInputElement).value).toBe(initialTo);
  });

  it('产量统计单边日期展示：仅 from 显示「起」，仅 to 显示「截至」', async () => {
    const getWorkerProduction = vi
      .fn()
      .mockResolvedValueOnce(mkWorkerProduction({ ...PRODUCTION, from: '2026-11-10', to: null }))
      .mockResolvedValueOnce(mkWorkerProduction({ ...PRODUCTION, from: null, to: '2026-11-20' }));
    setup({ getWorkerProduction });
    await screen.findByText('张三');

    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: '查看产量 张三' }));
    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByText(/2026-11-10 起/)).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('产量开始日期'), { target: { value: '' } });
    fireEvent.change(screen.getByLabelText('产量结束日期'), { target: { value: '2026-11-20' } });
    await user.click(within(dialog).getByRole('button', { name: '查询' }));
    expect(await within(dialog).findByText(/截至 2026-11-20/)).toBeInTheDocument();
  });

  it('编辑清空电话传 phone: null，标记离厂和产量查询 401 均触发 onRequireLogin', async () => {
    const updateWorker = vi.fn(async (id: string, patch: { name?: string; phone?: string | null }) =>
      mkWorker(id, patch.name ?? '张三', { phone: patch.phone ?? null })
    );
    const deleteWorker = vi.fn(async () => {
      throw new ApiError('UNAUTHORIZED', '登录已过期，请重新登录。');
    });
    const getWorkerProduction = vi.fn(async () => {
      throw new ApiError('UNAUTHORIZED', '登录已过期，请重新登录。');
    });
    const { onRequireLogin } = setup({ updateWorker, deleteWorker, getWorkerProduction });
    await screen.findByText('张三');

    const user = userEvent.setup();
    // 清空电话
    await user.click(screen.getByRole('button', { name: '编辑 张三' }));
    await user.clear(await screen.findByLabelText('电话号码'));
    await user.click(screen.getByRole('button', { name: '保存修改' }));
    await waitFor(() =>
      expect(updateWorker).toHaveBeenCalledWith('w-1111', { name: '张三', phone: null })
    );

    // 标记离厂 401：关闭确认弹窗并触发 onRequireLogin
    await user.click(screen.getByRole('button', { name: '标记离厂 张三' }));
    await user.click(await screen.findByRole('button', { name: '确认标记离厂' }));
    await waitFor(() => expect(onRequireLogin).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('button', { name: '确认标记离厂' })).not.toBeInTheDocument();

    // 产量查询 401：弹窗内点击重新登录触发 onRequireLogin
    await user.click(screen.getByRole('button', { name: '查看产量 张三' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(await within(dialog).findByRole('button', { name: '重新登录' }));
    expect(onRequireLogin).toHaveBeenCalledTimes(2);
  });

  it('顶部按钮可导出职工产量：打开产量弹窗并调用 exportWorkerProductionExcel', async () => {
    const exportWorkerProductionExcel = vi.fn(async () =>
      mkMovementExport({
        fileName: '职工产量统计-2026-11-01_至_2026-11-30.xlsx',
        rowCount: 6,
        workerCount: 2
      })
    );
    const saveExport = vi.fn(async () => ({
      saved: true,
      canceled: false,
      fileName: '职工产量统计-2026-11-01_至_2026-11-30.xlsx'
    }));
    const api = createFakeApi({
      listWorkers: vi.fn(async () => [WORKER_1, WORKER_2]),
      getWorkerProduction: vi.fn(async () => PRODUCTION),
      exportWorkerProductionExcel
    });
    renderWithApi(
      <ToastProvider>
        <WorkersPage
          {...pageProps}
          actorLabel={(id) => id}
          saveExport={saveExport}
        />
      </ToastProvider>,
      api
    );
    await screen.findByText('张三');

    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: '导出职工产量' }));

    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveAccessibleName('导出职工产量到 Excel');
    expect(within(dialog).getByText(/「产量汇总」/)).toBeInTheDocument();

    await user.click(within(dialog).getByRole('button', { name: '生成并保存…' }));
    await waitFor(() => expect(exportWorkerProductionExcel).toHaveBeenCalledTimes(1));
    expect(exportWorkerProductionExcel).toHaveBeenCalledWith({
      from: `${shanghaiDateISO().slice(0, 7)}-01`,
      to: shanghaiDateISO()
    });
    expect(saveExport).toHaveBeenCalledTimes(1);
    expect(await screen.findByText(/共 2 名职工、6 条入库记录/)).toBeInTheDocument();
  });

  it('canExportWorkerProduction=false（仅 workers:manage 的录入员）时隐藏职工产量导出入口', async () => {
    const api = createFakeApi({
      listWorkers: vi.fn(async () => [WORKER_1, WORKER_2]),
      getWorkerProduction: vi.fn(async () => PRODUCTION)
    });
    renderWithApi(
      <ToastProvider>
        <WorkersPage
          {...pageProps}
          actorLabel={(id) => id}
          canExportWorkerProduction={false}
        />
      </ToastProvider>,
      api
    );
    await screen.findByText('张三');

    expect(screen.queryByRole('button', { name: '导出职工产量' })).not.toBeInTheDocument();
    // 职工维护入口仍然可用
    expect(screen.getByRole('button', { name: /新增职工/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '编辑 张三' })).toBeInTheDocument();
  });

  it('canExportWorkerProduction=true（老板 / 管理员）时展示职工产量导出入口', async () => {
    const api = createFakeApi({
      listWorkers: vi.fn(async () => [WORKER_1]),
      getWorkerProduction: vi.fn(async () => PRODUCTION)
    });
    renderWithApi(
      <ToastProvider>
        <WorkersPage
          {...pageProps}
          actorLabel={(id) => id}
          canExportWorkerProduction
        />
      </ToastProvider>,
      api
    );
    await screen.findByText('张三');
    expect(screen.getByRole('button', { name: '导出职工产量' })).toBeInTheDocument();
  });

  it('导出权限被收回（true → false）时立即关闭已打开的导出弹窗', async () => {
    const api = createFakeApi({
      listWorkers: vi.fn(async () => [WORKER_1]),
      getWorkerProduction: vi.fn(async () => PRODUCTION)
    });
    const common = {
      ...pageProps,
      actorLabel: (id: string) => id
    };
    const view = renderWithApi(
      <ToastProvider>
        <WorkersPage {...common} canExportWorkerProduction />
      </ToastProvider>,
      api
    );
    await screen.findByText('张三');

    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: '导出职工产量' }));
    expect(await screen.findByRole('dialog', { name: '导出职工产量到 Excel' })).toBeInTheDocument();

    // 同一弹窗的权限被收回：不得残留导出界面
    view.rerender(
      <ApiProvider api={api}>
        <ToastProvider>
          <WorkersPage {...common} canExportWorkerProduction={false} />
        </ToastProvider>
      </ApiProvider>
    );

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.queryByRole('button', { name: '导出职工产量' })).not.toBeInTheDocument();
  });

  it('导出弹窗在 canExport=false 时即便调用残留回调也不会发起导出请求', async () => {
    const exportWorkerProductionExcel = vi.fn(async () =>
      mkMovementExport({ fileName: '职工产量统计.xlsx', rowCount: 1 })
    );
    const saveExport = vi.fn(async () => ({ saved: true, canceled: false, fileName: 'x.xlsx' }));
    const api = createFakeApi({ exportWorkerProductionExcel });
    const onRequireLogin = vi.fn();
    const view = render(
      <ApiProvider api={api}>
        <MovementExportDialog
          open
          mode="workers"
          api={api}
          saveExport={saveExport}
          canExport={false}
          onClose={() => undefined}
          onRequireLogin={onRequireLogin}
        />
      </ApiProvider>
    );

    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: '生成并保存…' }));
    expect(exportWorkerProductionExcel).not.toHaveBeenCalled();
    expect(saveExport).not.toHaveBeenCalled();
    view.unmount();
  });

  it('导出仍在途时权限被收回：迟到的生成结果不会再触发保存落盘', async () => {
    const pending: {
      resolve: ((value: ReturnType<typeof mkMovementExport>) => void) | null;
    } = { resolve: null };
    const exportWorkerProductionExcel = vi.fn(
      () =>
        new Promise<ReturnType<typeof mkMovementExport>>((resolve) => {
          pending.resolve = resolve;
        })
    );
    const saveExport = vi.fn(async () => ({ saved: true, canceled: false, fileName: 'x.xlsx' }));
    const api = createFakeApi({
      listWorkers: vi.fn(async () => [WORKER_1]),
      getWorkerProduction: vi.fn(async () => PRODUCTION),
      exportWorkerProductionExcel
    });
    const common = {
      ...pageProps,
      actorLabel: (id: string) => id,
      saveExport
    };
    const view = renderWithApi(
      <ToastProvider>
        <WorkersPage {...common} canExportWorkerProduction />
      </ToastProvider>,
      api
    );
    await screen.findByText('张三');

    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: '导出职工产量' }));
    const dialog = await screen.findByRole('dialog', { name: '导出职工产量到 Excel' });
    await user.click(within(dialog).getByRole('button', { name: '生成并保存…' }));
    await waitFor(() => expect(exportWorkerProductionExcel).toHaveBeenCalledTimes(1));

    // 生成请求仍在途时，账号的导出权限被收回
    view.rerender(
      <ApiProvider api={api}>
        <ToastProvider>
          <WorkersPage {...common} canExportWorkerProduction={false} />
        </ToastProvider>
      </ApiProvider>
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    // 迟到的生成结果此刻才返回：不得再弹出保存对话框，也不得写盘
    pending.resolve?.(mkMovementExport({ fileName: '职工产量统计.xlsx', rowCount: 3 }));
    await act(async () => {
      await Promise.resolve();
    });
    expect(saveExport).not.toHaveBeenCalled();
  });
});
