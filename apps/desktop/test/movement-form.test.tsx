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
  renderWithApi
} from './helpers';

const MAT = mkMaterial('m-1', '钢丝2.0');

function setup(options: {
  mode?: 'create' | 'edit';
  direction?: 'in' | 'out';
  record?: ReturnType<typeof mkMovement> | null;
  draft?: { direction: 'in' | 'out'; occurredOn: string; materialName: string; quantity: string; weightKg: string } | null;
  api?: ReturnType<typeof createFakeApi>;
  ensureMaterial?: (name: string) => Promise<ReturnType<typeof mkMaterial> | null>;
} = {}) {
  const api =
    options.api ??
    createFakeApi({
      quickMaterials: vi.fn(async () => [MAT]),
      listStock: vi.fn(async () => mkPage([mkStockRow()])),
      listMaterials: vi.fn(async () => [MAT])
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
      draft={options.draft ?? null}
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

async function fillQuantity(quantity: string, weight: string) {
  const user = userEvent.setup();
  const qty = screen.getByLabelText(/出库数量|入库数量/);
  const weightInput = screen.getByLabelText(/出库重量|入库重量/);
  await user.clear(qty);
  await user.type(qty, quantity);
  await user.clear(weightInput);
  await user.type(weightInput, weight);
  return user;
}

describe('MovementForm', () => {
  it('出库选中物料后显示当前结存', async () => {
    const user = userEvent.setup();
    setup();
    await user.click(await screen.findByRole('button', { name: '钢丝2.0' }));
    await waitFor(() => expect(screen.getByText(/^当前结存/)).toBeInTheDocument());
    expect(screen.getByText('5.000 件')).toBeInTheDocument();
    expect(screen.getByText('0.750 千克')).toBeInTheDocument();
  });

  it('409 显示可用结存与不足项，并保留已填内容', async () => {
    const api = createFakeApi({
      quickMaterials: vi.fn(async () => [MAT]),
      listStock: vi.fn(async () => mkPage([mkStockRow()])),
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
    await user.click(await screen.findByRole('button', { name: '钢丝2.0' }));
    await fillQuantity('10', '0.5');
    await user.click(screen.getByRole('button', { name: '保存出库' }));

    await waitFor(() => expect(screen.getByText('「钢丝2.0」数量不足，保存已取消')).toBeInTheDocument());
    expect(screen.getByText(/可用 5\.000 件/)).toBeInTheDocument();
    expect(screen.getByText(/超出 5\.000 件/)).toBeInTheDocument();
    expect(screen.getByText(/重量充足/)).toBeInTheDocument();
    expect((screen.getByLabelText('出库数量') as HTMLInputElement).value).toBe('10.000');
    expect((screen.getByLabelText('出库重量') as HTMLInputElement).value).toBe('0.500');
    expect(onSaved).not.toHaveBeenCalled();
  });

  it('保存并继续：保留方向与日期、清空物料/数量/重量、焦点回物料框', async () => {
    const { api, onSaved } = setup();
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: '钢丝2.0' }));
    await fillQuantity('2', '0.4');
    const dateInput = screen.getByLabelText('入出库日期') as HTMLInputElement;
    const dateBefore = dateInput.value;
    await user.click(screen.getByRole('button', { name: '保存并继续' }));

    await waitFor(() => expect(onSaved).toHaveBeenCalledWith('continue', expect.objectContaining({
      direction: 'out',
      materialId: 'm-1',
      quantity: '2.000',
      weightKg: '0.400'
    })));
    expect(api.createMovement).toHaveBeenCalledTimes(1);
    await waitFor(() => expect((screen.getByLabelText('物料名称') as HTMLInputElement).value).toBe(''));
    expect((screen.getByLabelText('出库数量') as HTMLInputElement).value).toBe('');
    expect((screen.getByLabelText('出库重量') as HTMLInputElement).value).toBe('');
    expect((screen.getByLabelText('入出库日期') as HTMLInputElement).value).toBe(dateBefore);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText('物料名称')));
  });

  it('提交中禁用 chips、物料框与按钮', async () => {
    let release: (value: ReturnType<typeof mkMovement>) => void = () => {};
    const api = createFakeApi({
      quickMaterials: vi.fn(async () => [MAT]),
      listStock: vi.fn(async () => mkPage([mkStockRow()])),
      createMovement: vi.fn(
        () =>
          new Promise<ReturnType<typeof mkMovement>>((resolve) => {
            release = resolve;
          })
      )
    });
    setup({ api });
    const user = userEvent.setup();
    const chip = await screen.findByRole('button', { name: '钢丝2.0' });
    await user.click(chip);
    await fillQuantity('1', '0.2');
    await user.click(screen.getByRole('button', { name: '保存出库' }));

    await waitFor(() => expect(screen.getByRole('button', { name: '保存中…' })).toBeDisabled());
    expect(chip).toBeDisabled();
    expect(screen.getByLabelText('物料名称')).toBeDisabled();
    expect(screen.getByLabelText('出库数量')).toBeDisabled();
    expect(screen.getByRole('button', { name: '保存并继续' })).toBeDisabled();

    release(mkMovement());
    await waitFor(() => expect(screen.getByRole('button', { name: '保存出库' })).toBeEnabled());
  });

  it('超时提示「结果未知」且提供核对流水，不自动重试', async () => {
    const api = createFakeApi({
      quickMaterials: vi.fn(async () => [MAT]),
      listStock: vi.fn(async () => mkPage([mkStockRow()])),
      createMovement: vi.fn(async () => {
        throw new ApiError('TIMEOUT', '请求超时，结果未知，请先刷新核对。');
      })
    });
    const { onTimeout } = setup({ api });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: '钢丝2.0' }));
    await fillQuantity('1', '0.2');
    await user.click(screen.getByRole('button', { name: '保存出库' }));

    await waitFor(() => expect(screen.getByText('结果未知，请先刷新流水核对。')).toBeInTheDocument());
    expect(api.createMovement).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole('button', { name: '核对流水' }));
    expect(onTimeout).toHaveBeenCalledTimes(1);
  });

  it('断网提示未保存并保留已填内容，不生成待发记录', async () => {
    const api = createFakeApi({
      quickMaterials: vi.fn(async () => [MAT]),
      listStock: vi.fn(async () => mkPage([mkStockRow()])),
      createMovement: vi.fn(async () => {
        throw new ApiError('NETWORK_ERROR', '网络不可用，请检查连接后重试。');
      })
    });
    const { onSaved, onRequireLogin, onTimeout } = setup({ api });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: '钢丝2.0' }));
    await fillQuantity('4', '0.8');
    await user.click(screen.getByRole('button', { name: '保存出库' }));

    await waitFor(() => expect(screen.getByText('网络不可用，记录未保存')).toBeInTheDocument());
    expect((screen.getByLabelText('出库数量') as HTMLInputElement).value).toBe('4.000');
    expect((screen.getByLabelText('出库重量') as HTMLInputElement).value).toBe('0.800');
    expect(api.createMovement).toHaveBeenCalledTimes(1);
    expect(onSaved).not.toHaveBeenCalled();
    expect(onRequireLogin).not.toHaveBeenCalled();
    expect(onTimeout).not.toHaveBeenCalled();
  });

  it('401 提供重新登录并回传完整草稿', async () => {
    const api = createFakeApi({
      quickMaterials: vi.fn(async () => [MAT]),
      listStock: vi.fn(async () => mkPage([mkStockRow()])),
      createMovement: vi.fn(async () => {
        throw new ApiError('UNAUTHORIZED', '登录已过期，请重新登录。');
      })
    });
    const { onRequireLogin } = setup({ api });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: '钢丝2.0' }));
    await fillQuantity('3', '0.6');
    await user.click(screen.getByRole('button', { name: '保存出库' }));

    await waitFor(() => expect(screen.getByText('登录已过期')).toBeInTheDocument());
    await user.click(screen.getByRole('button', { name: '重新登录' }));
    expect(onRequireLogin).toHaveBeenCalledWith({
      direction: 'out',
      occurredOn: expect.any(String),
      materialName: '钢丝2.0',
      quantity: '3.000',
      weightKg: '0.600'
    });
  });

  it('未知名称提交前走新建物料确认，确认后用新物料 id 提交', async () => {
    const api = createFakeApi({
      quickMaterials: vi.fn(async () => [MAT]),
      listStock: vi.fn(async () => mkPage([mkStockRow()])),
      listMaterials: vi.fn(async () => []),
      createMovement: vi.fn(async () => mkMovement())
    });
    const ensureMaterial = vi.fn(async (name: string) => mkMaterial('m-new', name));
    const { onSaved } = setup({ api, ensureMaterial });
    const user = userEvent.setup();
    await user.type(screen.getByLabelText('物料名称'), '镀锌钢丝4.0');
    await fillQuantity('1', '2');
    await user.click(screen.getByRole('button', { name: '保存出库' }));

    await waitFor(() => expect(ensureMaterial).toHaveBeenCalledWith('镀锌钢丝4.0'));
    await waitFor(() =>
      expect(onSaved).toHaveBeenCalledWith(
        'save',
        expect.objectContaining({ materialId: 'm-new', quantity: '1.000', weightKg: '2.000' })
      )
    );
  });

  it('本地校验失败定位到物料框', async () => {
    setup();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: '保存出库' }));
    expect(screen.getByText('请选择或输入物料名称。')).toBeInTheDocument();
    expect(screen.getByLabelText('物料名称')).toHaveClass('is-invalid');
    expect(document.activeElement).toBe(screen.getByLabelText('物料名称'));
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
    expect(screen.getByText('7.000 件')).toBeInTheDocument();
    expect(screen.getByText('1.250 千克')).toBeInTheDocument();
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
    expect(screen.getByText('7.000 件')).toBeInTheDocument();
    expect(screen.getByText('1.250 千克')).toBeInTheDocument();
    expect(screen.getByText(/创建人/)).toBeInTheDocument();
    expect(screen.getByText('赵六')).toBeInTheDocument();
    expect(screen.getByText('钱七')).toBeInTheDocument();
    expect(screen.queryByText('u-other')).not.toBeInTheDocument();
    expect(screen.getByText(/最后修改人/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '保存修改' })).toBeInTheDocument();
  });
});