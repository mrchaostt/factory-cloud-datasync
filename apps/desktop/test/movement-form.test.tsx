import { describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ApiError } from '@factory-cloud-datasnyc/shared';
import { MovementForm } from '../src/components/MovementForm';
import {
  createFakeApi,
  mkMaterial,
  mkMovement,
  mkPage,
  mkStockRow,
  mkWorker,
  renderWithApi
} from './helpers';

const MAT = mkMaterial('m-1', '钢丝2.0');
const MAT2 = mkMaterial('m-2', '钢丝1.6');
const WORKER = mkWorker('w-1', '张三');

function setup(options: {
  mode?: 'create' | 'edit';
  direction?: 'in' | 'out';
  record?: ReturnType<typeof mkMovement> | null;
  api?: ReturnType<typeof createFakeApi>;
  ensureMaterial?: (name: string) => Promise<ReturnType<typeof mkMaterial> | null>;
} = {}) {
  const api =
    options.api ??
    createFakeApi({
      quickMaterials: vi.fn(async () => [MAT]),
      listStock: vi.fn(async () => mkPage([mkStockRow()])),
      listMaterials: vi.fn(async () => [MAT]),
      listWorkers: vi.fn(async () => [WORKER])
    });
  const onSaved = vi.fn();
  const onCancel = vi.fn();
  const onRequireLogin = vi.fn();
  const onTimeout = vi.fn();
  const ensureMaterial = options.ensureMaterial ?? vi.fn(async (name: string) => mkMaterial('m-new', name));
  const view = renderWithApi(
    <MovementForm
      mode={options.mode ?? 'create'}
      direction={options.direction ?? 'out'}
      record={options.record ?? null}
      draft={null}
      api={api}
      actorLabel={(id) => (id === 'u-editor' ? '王建国' : id)}
      ensureMaterial={ensureMaterial}
      onSaved={onSaved}
      onCancel={onCancel}
      onRequireLogin={onRequireLogin}
      onTimeout={onTimeout}
    />,
    api
  );
  return { ...view, api, onSaved, onCancel, onRequireLogin, onTimeout, ensureMaterial };
}

async function pickWorker(user: ReturnType<typeof userEvent.setup>, name = '张三') {
  const input = screen.getByLabelText('职工姓名');
  await user.click(input);
  await user.type(input, name);
  const option = await screen.findByRole('option', {
    name: new RegExp(`^${name}$`)
  });
  await user.click(option);
}

async function fillDestination(user: ReturnType<typeof userEvent.setup>, value = '华东机械厂') {
  const input = screen.getByLabelText('出库去向');
  await user.clear(input);
  await user.type(input, value);
}

async function fillQuantity(quantity: string, weight: string, line = 0) {
  const user = userEvent.setup();
  const qty = screen.getByLabelText(new RegExp(`第 ${line + 1} 条(出库|入库)数量`));
  const weightInput = screen.getByLabelText(new RegExp(`第 ${line + 1} 条(出库|入库)重量`));
  await user.clear(qty);
  await user.type(qty, quantity);
  await user.clear(weightInput);
  await user.type(weightInput, weight);
  return user;
}

describe('MovementForm', () => {
  it('入库表单：无方向切换、日期为「入库日期」、无工人下方提示、底部仅「保存」按钮、默认 2 张规格卡', () => {
    setup({ direction: 'in' });
    expect(screen.queryByRole('button', { name: '入库' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '出库' })).not.toBeInTheDocument();
    expect(screen.getByLabelText('入库日期')).toBeInTheDocument();
    expect(screen.queryByLabelText('入出库日期')).not.toBeInTheDocument();
    expect(screen.queryByText(/实时搜索在厂职工|同名职工/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '保存' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '保存并继续' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '取消' })).not.toBeInTheDocument();
    expect(screen.getByText('规格 #1')).toBeInTheDocument();
    expect(screen.getByText('规格 #2')).toBeInTheDocument();
    expect(screen.getAllByText('吨').length).toBeGreaterThanOrEqual(2);
  });

  it('出库表单：日期为「出库日期」、无方向切换、底部仅「保存」按钮', () => {
    setup({ direction: 'out' });
    expect(screen.queryByRole('button', { name: '入库' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '出库' })).not.toBeInTheDocument();
    expect(screen.getByLabelText('出库日期')).toBeInTheDocument();
    expect(screen.queryByLabelText('入出库日期')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '保存' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '保存并继续' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '取消' })).not.toBeInTheDocument();
  });

  it('入库工人必填（隐藏出库去向）：未选择工人时保存提示并聚焦工人框', async () => {
    setup({ direction: 'in' });
    expect(screen.queryByLabelText('出库去向')).not.toBeInTheDocument();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: '保存' }));
    expect(screen.getByText('请选择职工。')).toBeInTheDocument();
    expect(screen.getByLabelText('职工姓名')).toHaveClass('is-invalid');
    expect(document.activeElement).toBe(screen.getByLabelText('职工姓名'));
  });

  it('出库隐藏工人、出库去向可空：留空可直接提交 destination: null', async () => {
    const { api, onSaved } = setup({ direction: 'out' });
    expect(screen.queryByLabelText('职工姓名')).not.toBeInTheDocument();
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: '钢丝2.0' }));
    await user.type(screen.getByLabelText('第 1 条出库数量'), '1');
    await user.type(screen.getByLabelText('第 1 条出库重量'), '0.100');
    await user.click(screen.getByRole('button', { name: '保存' }));
    await waitFor(() =>
      expect(onSaved).toHaveBeenCalledWith(
        'continue',
        expect.objectContaining({ direction: 'out', count: 1 })
      )
    );
    expect(api.createMovement).toHaveBeenCalledWith(
      expect.objectContaining({ direction: 'out', destination: null })
    );
  });

  it('出库选中物料后显示当前结存（单位为吨）', async () => {
    const user = userEvent.setup();
    setup();
    await user.click(await screen.findByRole('button', { name: '钢丝2.0' }));
    await waitFor(() => expect(screen.getByText(/^当前结存/)).toBeInTheDocument());
    expect(screen.getByText('5 件')).toBeInTheDocument();
    expect(screen.getByText('0.750 吨')).toBeInTheDocument();
  });

  it('409 显示可用结存与不足项，并保留已填内容', async () => {
    const api = createFakeApi({
      quickMaterials: vi.fn(async () => [MAT]),
      listStock: vi.fn(async () => mkPage([mkStockRow()])),
      listWorkers: vi.fn(async () => [WORKER]),
      createMovement: vi.fn(async () => {
        throw new ApiError('INSUFFICIENT_STOCK', '结存不足，操作已回滚。', {
          status: 409,
          details: {
            materialId: 'm-1',
            materialName: '钢丝2.0',
            // #7-2 真实接口：这里是事务回滚前的「操作后结存」
            quantityBalance: '-5.000',
            weightBalance: '0.750',
            items: [{ materialId: 'm-1', materialName: '钢丝2.0' }]
          }
        });
      })
    });
    const { onSaved } = setup({ api });
    const user = userEvent.setup();
    await fillDestination(user);
    await user.click(await screen.findByRole('button', { name: '钢丝2.0' }));
    await fillQuantity('10', '0.5');
    await user.click(screen.getByRole('button', { name: '保存' }));

    await waitFor(() => expect(screen.getByText('「钢丝2.0」数量不足，保存已取消')).toBeInTheDocument());
    expect(screen.getByText(/可用 5 件/)).toBeInTheDocument();
    expect(screen.getByText(/超出 5 件/)).toBeInTheDocument();
    expect(screen.getByText(/重量充足：可用 1\.250 吨/)).toBeInTheDocument();
    expect((screen.getByLabelText('第 1 条出库数量') as HTMLInputElement).value).toBe('10');
    expect((screen.getByLabelText('第 1 条出库重量') as HTMLInputElement).value).toBe('0.500');
    expect(onSaved).not.toHaveBeenCalled();
  });

  it('新建默认 2 张规格卡：只填 #1 留空 #2 直接提交单条 createMovement', async () => {
    const { api, onSaved } = setup({ direction: 'out' });
    const user = userEvent.setup();
    await fillDestination(user, '华东机械厂');
    await user.click(await screen.findByRole('button', { name: '钢丝2.0' }));
    await fillQuantity('2', '0.4', 0);
    const dateBefore = (screen.getByLabelText('出库日期') as HTMLInputElement).value;
    await user.click(screen.getByRole('button', { name: '保存' }));

    await waitFor(() =>
      expect(onSaved).toHaveBeenCalledWith(
        'continue',
        expect.objectContaining({
          direction: 'out',
          count: 1
        })
      )
    );
    expect(api.createMovement).toHaveBeenCalledWith({
      direction: 'out',
      occurredOn: dateBefore,
      destination: '华东机械厂',
      materialId: 'm-1',
      quantity: '2',
      weightKg: '0.400'
    });
    expect(api.createMovementsBatch).not.toHaveBeenCalled();
  });

  it('新建默认 2 张规格卡：入库只填 #1 留空 #2 提交 workerId 且不传 destination', async () => {
    const { api, onSaved } = setup({ direction: 'in' });
    const user = userEvent.setup();
    await pickWorker(user);
    await user.click(await screen.findByRole('button', { name: '钢丝2.0' }));
    await fillQuantity('2', '0.4', 0);
    const dateBefore = (screen.getByLabelText('入库日期') as HTMLInputElement).value;
    await user.click(screen.getByRole('button', { name: '保存' }));

    await waitFor(() =>
      expect(onSaved).toHaveBeenCalledWith(
        'continue',
        expect.objectContaining({
          direction: 'in',
          count: 1
        })
      )
    );
    expect(api.createMovement).toHaveBeenCalledWith({
      direction: 'in',
      occurredOn: dateBefore,
      workerId: 'w-1',
      materialId: 'm-1',
      quantity: '2',
      weightKg: '0.400'
    });
  });

  it('半填 #2 触发校验提示并定位到缺失字段', async () => {
    const { api } = setup({ direction: 'out' });
    const user = userEvent.setup();
    await fillDestination(user, '华东机械厂');
    await user.click(await screen.findByRole('button', { name: '钢丝2.0' }));
    await fillQuantity('2', '0.4', 0);
    // 第 2 张卡只填物料，不填数量和重量
    await user.type(screen.getByLabelText('第 2 条规格物料名称'), '钢丝1.6');
    await user.click(screen.getByRole('button', { name: '保存' }));

    expect(screen.getByText('第 2 条规格：数量必须为正整数。')).toBeInTheDocument();
    expect(screen.getByLabelText('第 2 条出库数量')).toHaveClass('is-invalid');
    expect(document.activeElement).toBe(screen.getByLabelText('第 2 条出库数量'));
    expect(api.createMovement).not.toHaveBeenCalled();
    expect(api.createMovementsBatch).not.toHaveBeenCalled();
  });

  it('出库多规格：两张默认卡都填走 createMovementsBatch 并提交 destination（不传 workerId）', async () => {
    const api = createFakeApi({
      quickMaterials: vi.fn(async () => [MAT, MAT2]),
      listStock: vi.fn(async () => mkPage([mkStockRow()])),
      listMaterials: vi.fn(async () => [MAT, MAT2]),
      listWorkers: vi.fn(async () => [WORKER]),
      createMovement: vi.fn(async () => mkMovement()),
      createMovementsBatch: vi.fn(async () => [mkMovement(), mkMovement({ id: 'mv-2' })])
    });
    const { onSaved } = setup({ api, direction: 'out' });
    const user = userEvent.setup();
    await fillDestination(user, '华东机械厂');
    await user.click(await screen.findByRole('button', { name: '钢丝2.0' }));
    await fillQuantity('2', '0.4', 0);

    await user.click(screen.getByLabelText('第 2 条规格物料名称'));
    await user.type(screen.getByLabelText('第 2 条规格物料名称'), '钢丝1.6');
    await fillQuantity('3', '0.6', 1);

    await user.click(screen.getByRole('button', { name: '保存' }));

    await waitFor(() =>
      expect(api.createMovementsBatch).toHaveBeenCalledWith({
        direction: 'out',
        occurredOn: expect.any(String),
        destination: '华东机械厂',
        items: [
          { materialId: 'm-1', quantity: '2', weightKg: '0.400' },
          { materialId: 'm-2', quantity: '3', weightKg: '0.600' }
        ]
      })
    );
    expect(api.createMovement).not.toHaveBeenCalled();
    expect(onSaved).toHaveBeenCalledWith(
      'continue',
      expect.objectContaining({ direction: 'out', count: 2 })
    );
  });

  it('多规格可添加和删除行，删除后回到单行', async () => {
    const api = createFakeApi({
      quickMaterials: vi.fn(async () => [MAT]),
      listStock: vi.fn(async () => mkPage([mkStockRow()])),
      listWorkers: vi.fn(async () => [WORKER])
    });
    setup({ api });
    const user = userEvent.setup();
    expect(screen.getByLabelText('第 2 条规格物料名称')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /添加一条规格/ }));
    expect(screen.getByLabelText('第 3 条规格物料名称')).toBeInTheDocument();
    await user.click(screen.getByLabelText('删除第 3 条规格'));
    expect(screen.queryByLabelText('第 3 条规格物料名称')).not.toBeInTheDocument();
    await user.click(screen.getByLabelText('删除第 2 条规格'));
    expect(screen.queryByLabelText('第 2 条规格物料名称')).not.toBeInTheDocument();
    expect(screen.getByLabelText('物料名称')).toBeInTheDocument();
  });

  it('常用物料芯片严格跟随当前聚焦的物料框（已有值的行也可直接切换）', async () => {
    const api = createFakeApi({
      quickMaterials: vi.fn(async () => [MAT, MAT2]),
      listStock: vi.fn(async () => mkPage([mkStockRow()])),
      listMaterials: vi.fn(async () => [MAT, MAT2]),
      listWorkers: vi.fn(async () => [WORKER])
    });
    setup({ api, direction: 'out' });
    const user = userEvent.setup();

    // 第 1 条先选「钢丝2.0」
    await user.click(await screen.findByRole('button', { name: '钢丝2.0' }));
    expect((screen.getByLabelText('第 1 条规格物料名称') as HTMLInputElement).value).toBe('钢丝2.0');

    // 光标聚焦第 2 条物料框 → 点「钢丝1.6」只改第 2 条，第 1 条保持不变
    const line2 = screen.getByLabelText('第 2 条规格物料名称');
    await user.click(line2);
    expect(document.activeElement).toBe(line2);
    await user.click(screen.getByRole('button', { name: '钢丝1.6' }));
    expect((screen.getByLabelText('第 2 条规格物料名称') as HTMLInputElement).value).toBe('钢丝1.6');
    expect((screen.getByLabelText('第 1 条规格物料名称') as HTMLInputElement).value).toBe('钢丝2.0');
    // 芯片高亮跟随聚焦行，且点击芯片不抢走物料框焦点
    expect(screen.getByRole('button', { name: '钢丝1.6' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: '钢丝2.0' })).toHaveAttribute('aria-pressed', 'false');
    expect(document.activeElement).toBe(line2);

    // 光标移回第 1 条物料框（本身已有值）→ 点「钢丝1.6」直接切换第 1 条
    const line1 = screen.getByLabelText('第 1 条规格物料名称');
    await user.click(line1);
    expect(document.activeElement).toBe(line1);
    await user.click(screen.getByRole('button', { name: '钢丝1.6' }));
    expect((screen.getByLabelText('第 1 条规格物料名称') as HTMLInputElement).value).toBe('钢丝1.6');
    expect(screen.getByRole('button', { name: '钢丝1.6' })).toHaveAttribute('aria-pressed', 'true');
    expect(document.activeElement).toBe(line1);
  });

  it('提交中禁用 chips、物料框与按钮', async () => {
    let release: (value: ReturnType<typeof mkMovement>) => void = () => {};
    const api = createFakeApi({
      quickMaterials: vi.fn(async () => [MAT]),
      listStock: vi.fn(async () => mkPage([mkStockRow()])),
      listWorkers: vi.fn(async () => [WORKER]),
      createMovement: vi.fn(
        () =>
          new Promise<ReturnType<typeof mkMovement>>((resolve) => {
            release = resolve;
          })
      )
    });
    setup({ api });
    const user = userEvent.setup();
    await fillDestination(user);
    const chip = await screen.findByRole('button', { name: '钢丝2.0' });
    await user.click(chip);
    await fillQuantity('1', '0.2');
    await user.click(screen.getByRole('button', { name: '保存' }));

    await waitFor(() => expect(screen.getByRole('button', { name: '保存中…' })).toBeDisabled());
    expect(chip).toBeDisabled();
    expect(screen.getByLabelText('第 1 条规格物料名称')).toBeDisabled();
    expect(screen.getByLabelText('第 1 条出库数量')).toBeDisabled();
    expect(screen.getByRole('button', { name: /添加一条规格/ })).toBeDisabled();

    release(mkMovement());
    await waitFor(() => expect(screen.getByRole('button', { name: '保存' })).toBeEnabled());
  });

  it('超时提示「结果未知」且提供核对流水，不自动重试', async () => {
    const api = createFakeApi({
      quickMaterials: vi.fn(async () => [MAT]),
      listStock: vi.fn(async () => mkPage([mkStockRow()])),
      listWorkers: vi.fn(async () => [WORKER]),
      createMovement: vi.fn(async () => {
        throw new ApiError('TIMEOUT', '请求超时，结果未知，请先刷新核对。');
      })
    });
    const { onTimeout } = setup({ api });
    const user = userEvent.setup();
    await fillDestination(user);
    await user.click(await screen.findByRole('button', { name: '钢丝2.0' }));
    await fillQuantity('1', '0.2');
    await user.click(screen.getByRole('button', { name: '保存' }));

    await waitFor(() => expect(screen.getByText('结果未知，请先刷新流水核对。')).toBeInTheDocument());
    expect(api.createMovement).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole('button', { name: '核对流水' }));
    expect(onTimeout).toHaveBeenCalledTimes(1);
  });

  it('断网提示未保存并保留已填内容，不生成待发记录', async () => {
    const api = createFakeApi({
      quickMaterials: vi.fn(async () => [MAT]),
      listStock: vi.fn(async () => mkPage([mkStockRow()])),
      listWorkers: vi.fn(async () => [WORKER]),
      createMovement: vi.fn(async () => {
        throw new ApiError('NETWORK_ERROR', '网络不可用，请检查连接后重试。');
      })
    });
    const { onSaved, onRequireLogin, onTimeout } = setup({ api });
    const user = userEvent.setup();
    await fillDestination(user);
    await user.click(await screen.findByRole('button', { name: '钢丝2.0' }));
    await fillQuantity('4', '0.8');
    await user.click(screen.getByRole('button', { name: '保存' }));

    await waitFor(() => expect(screen.getByText('网络不可用，记录未保存')).toBeInTheDocument());
    expect((screen.getByLabelText('第 1 条出库数量') as HTMLInputElement).value).toBe('4');
    expect((screen.getByLabelText('第 1 条出库重量') as HTMLInputElement).value).toBe('0.800');
    expect(api.createMovement).toHaveBeenCalledTimes(1);
    expect(onSaved).not.toHaveBeenCalled();
    expect(onRequireLogin).not.toHaveBeenCalled();
    expect(onTimeout).not.toHaveBeenCalled();
  });

  it('401 提供重新登录并回传出库去向与全部规格草稿', async () => {
    const api = createFakeApi({
      quickMaterials: vi.fn(async () => [MAT]),
      listStock: vi.fn(async () => mkPage([mkStockRow()])),
      listWorkers: vi.fn(async () => [WORKER]),
      createMovement: vi.fn(async () => {
        throw new ApiError('UNAUTHORIZED', '登录已过期，请重新登录。');
      })
    });
    const { onRequireLogin } = setup({ api });
    const user = userEvent.setup();
    await fillDestination(user, '华东机械厂');
    await user.click(await screen.findByRole('button', { name: '钢丝2.0' }));
    await fillQuantity('3', '0.6');
    await user.click(screen.getByRole('button', { name: '保存' }));

    await waitFor(() => expect(screen.getByText('登录已过期')).toBeInTheDocument());
    await user.click(screen.getByRole('button', { name: '重新登录' }));
    expect(onRequireLogin).toHaveBeenCalledWith({
      direction: 'out',
      occurredOn: expect.any(String),
      worker: null,
      workerName: '',
      destination: '华东机械厂',
      lines: [
        {
          material: MAT,
          materialName: '钢丝2.0',
          quantity: '3',
          weightKg: '0.600'
        },
        {
          material: null,
          materialName: '',
          quantity: '',
          weightKg: ''
        }
      ]
    });
  });

  it('未知名称提交前走新建物料确认，确认后用新物料 id 提交', async () => {
    const api = createFakeApi({
      quickMaterials: vi.fn(async () => [MAT]),
      listStock: vi.fn(async () => mkPage([mkStockRow()])),
      listMaterials: vi.fn(async () => []),
      listWorkers: vi.fn(async () => [WORKER]),
      createMovement: vi.fn(async () => mkMovement())
    });
    const ensureMaterial = vi.fn(async (name: string) => mkMaterial('m-new', name));
    const { onSaved } = setup({ api, ensureMaterial });
    const user = userEvent.setup();
    await fillDestination(user, '华东机械厂');
    await user.type(screen.getByLabelText('第 1 条规格物料名称'), '镀锌钢丝4.0');
    await fillQuantity('1', '2');
    await user.click(screen.getByRole('button', { name: '保存' }));

    await waitFor(() => expect(ensureMaterial).toHaveBeenCalledWith('镀锌钢丝4.0'));
    await waitFor(() =>
      expect(onSaved).toHaveBeenCalledWith(
        'continue',
        expect.objectContaining({ direction: 'out', count: 1 })
      )
    );
    expect(api.createMovement).toHaveBeenCalledWith(
      expect.objectContaining({
        materialId: 'm-new',
        destination: '华东机械厂',
        quantity: '1',
        weightKg: '2.000'
      })
    );
  });

  it('本地校验失败定位到第一张卡物料框', async () => {
    setup();
    const user = userEvent.setup();
    await fillDestination(user);
    await user.click(screen.getByRole('button', { name: '保存' }));
    expect(screen.getByText('请至少填写一条规格产量。')).toBeInTheDocument();
    expect(screen.getByLabelText('第 1 条规格物料名称')).toHaveClass('is-invalid');
    expect(document.activeElement).toBe(screen.getByLabelText('第 1 条规格物料名称'));
  });

  it('编辑出库：物料改名后按 materialId 命中结存行', async () => {
    const record = mkMovement({
      id: 'mv-rename',
      direction: 'out',
      materialId: 'm-1',
      materialName: '钢丝2.0',
      quantity: '2.000',
      weightKg: '0.500'
    });
    const api = createFakeApi({
      quickMaterials: vi.fn(async () => []),
      listStock: vi.fn(async () =>
        mkPage([
          mkStockRow({ materialId: 'm-1', materialName: '钢丝2.0（新名）', balanceQty: '5.000', balanceWeight: '0.750' })
        ])
      ),
      listMaterials: vi.fn(async () => [])
    });
    setup({ mode: 'edit', direction: 'out', record, api });
    await waitFor(() => expect(screen.getByText('不含本条')).toBeInTheDocument());
    // 5 + 2 = 7，说明按 materialId 命中了改名后的结存行
    expect(screen.getByText('7 件')).toBeInTheDocument();
    expect(screen.getByText('1.250 吨')).toBeInTheDocument();
  });

  it('编辑出库显示修改人，结存标注「不含本条」并扣除本条', async () => {
    const record = mkMovement({
      id: 'mv-9',
      direction: 'out',
      materialId: 'm-1',
      materialName: '钢丝2.0',
      quantity: '2.000',
      weightKg: '0.500',
      createdBy: 'u-other',
      createdByName: '赵六',
      updatedBy: 'u-other',
      updatedByName: '钱七'
    });
    setup({ mode: 'edit', direction: 'out', record });
    await waitFor(() => expect(screen.getByText('不含本条')).toBeInTheDocument());
    expect(screen.getByText('7 件')).toBeInTheDocument();
    expect(screen.getByText('1.250 吨')).toBeInTheDocument();
    expect(screen.getByText(/创建人/)).toBeInTheDocument();
    expect(screen.getByText('赵六')).toBeInTheDocument();
    expect(screen.getByText('钱七')).toBeInTheDocument();
    expect(screen.queryByText('u-other')).not.toBeInTheDocument();
    expect(screen.getByText(/最后修改人/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '保存' })).toBeInTheDocument();
  });

  it('入库只输入姓名未点选下拉且存在多名同名工人时，提示按编号选择并聚焦工人框', async () => {
    const api = createFakeApi({
      quickMaterials: vi.fn(async () => [MAT]),
      listStock: vi.fn(async () => mkPage([mkStockRow()])),
      listWorkers: vi.fn(async () => [mkWorker('w-1', '张三'), mkWorker('w-2', '张三')])
    });
    setup({ api, direction: 'in' });
    const user = userEvent.setup();
    await user.type(screen.getByLabelText('职工姓名'), '张三');
    await user.click(await screen.findByRole('button', { name: '钢丝2.0' }));
    await fillQuantity('1', '0.2');
    await user.click(screen.getByRole('button', { name: '保存' }));

    expect(
      await screen.findByText('存在多名同名职工，请从下拉列表中按编号选择具体职工。')
    ).toBeInTheDocument();
    expect(screen.getByLabelText('职工姓名')).toHaveClass('is-invalid');
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByLabelText('职工姓名'))
    );
    expect(api.createMovement).not.toHaveBeenCalled();
  });

  it('数量框拒绝小数（如 1.5），接受正整数（如 120）且不补 .000', async () => {
    const { api, onSaved } = setup({ direction: 'out' });
    const user = userEvent.setup();
    await fillDestination(user, '华东机械厂');
    await user.click(await screen.findByRole('button', { name: '钢丝2.0' }));
    await fillQuantity('1.5', '0.4', 0);
    await user.click(screen.getByRole('button', { name: '保存' }));

    expect(screen.getByText('数量必须为正整数。')).toBeInTheDocument();
    expect(api.createMovement).not.toHaveBeenCalled();

    await fillQuantity('120', '0.4', 0);
    expect((screen.getByLabelText('第 1 条出库数量') as HTMLInputElement).value).toBe('120');
    await user.click(screen.getByRole('button', { name: '保存' }));

    await waitFor(() =>
      expect(onSaved).toHaveBeenCalledWith(
        'continue',
        expect.objectContaining({ direction: 'out', count: 1 })
      )
    );
    expect(api.createMovement).toHaveBeenCalledWith(
      expect.objectContaining({
        quantity: '120',
        weightKg: '0.400'
      })
    );
  });

  it('编辑模式旧数据 120.000 回填为整数 120', () => {
    const record = mkMovement({
      id: 'mv-edit-int',
      direction: 'in',
      quantity: '120.000',
      weightKg: '2.500'
    });
    setup({ mode: 'edit', direction: 'in', record });
    expect((screen.getByLabelText('入库数量') as HTMLInputElement).value).toBe('120');
    expect((screen.getByLabelText('入库重量') as HTMLInputElement).value).toBe('2.500');
  });
});
