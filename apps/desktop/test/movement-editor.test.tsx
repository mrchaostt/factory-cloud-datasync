import { describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MovementEditor } from '../src/components/MovementEditor';
import { ToastProvider } from '../src/components/Toast';
import {
  createFakeApi,
  mkLoginResult,
  mkMaterial,
  mkMovement,
  mkPage,
  mkStockRow,
  mkWorker,
  noop
} from './helpers';

const MAT = mkMaterial('m-1', '钢丝2.0');
const WORKER = mkWorker('w-1', '张三');

/** canWrite 对应 hasPermission(user, 'movements:write')：boss / admin / 授权录入员为 true */
function setup(canWrite = true) {
  const api = createFakeApi({
    login: vi.fn(async () => mkLoginResult()),
    quickMaterials: vi.fn(async () => [MAT]),
    listStock: vi.fn(async () => mkPage([mkStockRow()])),
    listMaterials: vi.fn(async () => []),
    listWorkers: vi.fn(async () => [WORKER]),
    createMaterial: vi.fn(async (name: string) => mkMaterial('m-new', name)),
    createMovement: vi.fn(async () => mkMovement())
  });
  const onSaved = vi.fn();
  render(
    <ToastProvider>
      <MovementEditor
        request={{ mode: 'create', direction: 'out', nonce: 1 }}
        api={api}
        canWrite={canWrite}
        actorLabel={(id) => id}
        onClose={noop}
        onSaved={onSaved}
        onRequireLogin={noop}
        onTimeout={noop}
      />
    </ToastProvider>
  );
  return { api, onSaved };
}

async function fillUnknown() {
  const user = userEvent.setup();
  await user.type(await screen.findByLabelText('出库去向'), '华东机械厂');
  await user.type(await screen.findByLabelText('第 1 条规格物料名称'), '镀锌钢丝4.0');
  await user.type(screen.getByLabelText('第 1 条出库数量'), '1');
  await user.type(screen.getByLabelText('第 1 条出库重量'), '2');
  await user.click(screen.getByRole('button', { name: '保存' }));
  return user;
}

describe('MovementEditor 内联新建物料', () => {
  it('未知名称保存时先弹确认，确认新建后继续保存并使用新物料 id', async () => {
    const { api, onSaved } = setup(true);
    const user = await fillUnknown();

    expect(await screen.findByRole('dialog', { name: '新建物料「镀锌钢丝4.0」？' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '确认新建' }));

    await waitFor(() => expect(api.createMaterial).toHaveBeenCalledWith('镀锌钢丝4.0'));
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

  it('返回修改不写主数据也不保存', async () => {
    const { api, onSaved } = setup(true);
    const user = await fillUnknown();
    await screen.findByRole('dialog', { name: '新建物料「镀锌钢丝4.0」？' });
    await user.click(screen.getByRole('button', { name: '返回修改' }));

    expect(api.createMaterial).not.toHaveBeenCalled();
    expect(api.createMovement).not.toHaveBeenCalled();
    expect(onSaved).not.toHaveBeenCalled();
    expect((screen.getByLabelText('第 1 条规格物料名称') as HTMLInputElement).value).toBe('镀锌钢丝4.0');
  });

  it('没有流水写入权限的账号不能新建物料：表单内提示且不写主数据', async () => {
    const { api, onSaved } = setup(false);
    await fillUnknown();

    expect(await screen.findByText('没有操作权限')).toBeInTheDocument();
    expect(await screen.findByText('当前账号没有流水录入权限，不能新建物料。')).toBeInTheDocument();
    expect(api.createMaterial).not.toHaveBeenCalled();
    expect(api.createMovement).not.toHaveBeenCalled();
    expect(onSaved).not.toHaveBeenCalled();
  });
});
