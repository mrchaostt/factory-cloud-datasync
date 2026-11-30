import { describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ApiError } from '@factory-cloud-datasnyc/shared';
import type { DesktopBridge } from '../electron/bridge';
import { App } from '../src/App';
import { SECURE_STORAGE_NOTICE } from '../src/lib/bridge';
import {
  ADMIN_USER,
  LOGGER_USER,
  createFakeApi,
  mkLoginResult,
  mkMaterial,
  mkMovement,
  mkPage,
  mkStats,
  mkStockRow,
  mkWorker,
  mkWorkerProduction
} from './helpers';

function mkBridge(overrides: Partial<DesktopBridge> = {}): DesktopBridge {
  return Object.assign(
    {
      loadSession: vi.fn(async () => ({ session: null, encryptionAvailable: true })),
      saveSession: vi.fn(async () => ({ persisted: true, encryptionAvailable: true })),
      clearSession: vi.fn(async () => undefined),
      getConfig: vi.fn(async () => ({ apiBaseUrl: 'http://127.0.0.1:3000' })),
      setConfig: vi.fn(async (patch: { apiBaseUrl?: string }) => ({
        ok: true,
        config: { apiBaseUrl: patch.apiBaseUrl ?? 'http://127.0.0.1:3000' }
      })),
      saveExport: vi.fn(async () => ({ saved: true, canceled: false, fileName: '导出.xlsx' }))
    } satisfies DesktopBridge,
    overrides
  );
}

const MAT = mkMaterial('m-1', '钢丝2.0');

async function login(user: ReturnType<typeof userEvent.setup>) {
  await user.type(await screen.findByLabelText('用户名'), 'logger01');
  await user.type(screen.getByLabelText('密码'), 'demo1234');
  await user.click(screen.getByRole('button', { name: '登录' }));
}

describe('App', () => {
  it('登录 → 首页统计；安全存储不可用时提示仅内存保存', async () => {
    const api = createFakeApi();
    const bridge = mkBridge({
      saveSession: vi.fn(async () => ({ persisted: false, encryptionAvailable: false }))
    });
    render(<App bridge={bridge} createApi={() => api} />);

    const user = userEvent.setup();
    await login(user);

    expect(await screen.findByText('513')).toBeInTheDocument();
    expect(screen.getByText('今日入库 / 出库汇总 · 按北京时间统计')).toBeInTheDocument();
    expect(screen.queryByText(/Asia\/Shanghai/)).not.toBeInTheDocument();
    expect(screen.queryByText('数据以云端为唯一来源')).not.toBeInTheDocument();
    expect(document.querySelector('.side-note')).toBeNull();
    expect(bridge.saveSession).toHaveBeenCalledWith({ token: 'token-1', user: LOGGER_USER });
    expect(await screen.findByText(SECURE_STORAGE_NOTICE)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '登录' })).not.toBeInTheDocument();
  });

  it('已保存会话直接进入首页；加密不可用时同样提示', async () => {
    const api = createFakeApi();
    const bridge = mkBridge({
      loadSession: vi.fn(async () => ({
        session: { token: 'saved-token', user: LOGGER_USER },
        encryptionAvailable: false
      }))
    });
    render(<App bridge={bridge} createApi={() => api} />);
    expect(await screen.findByText('513')).toBeInTheDocument();
    expect(screen.getByText(SECURE_STORAGE_NOTICE)).toBeInTheDocument();
    expect(api.setToken).toHaveBeenCalledWith('saved-token');
  });

  it('退出登录会清空安全存储并回到登录页', async () => {
    const api = createFakeApi();
    const bridge = mkBridge({
      loadSession: vi.fn(async () => ({
        session: { token: 'saved-token', user: LOGGER_USER },
        encryptionAvailable: true
      }))
    });
    render(<App bridge={bridge} createApi={() => api} />);
    const user = userEvent.setup();
    await screen.findByText('513');
    await user.click(screen.getByRole('button', { name: '退出登录' }));
    expect(bridge.clearSession).toHaveBeenCalled();
    expect(await screen.findByRole('button', { name: '登录' })).toBeInTheDocument();
  });

  it('读请求 401 重新登录后回到原页面', async () => {
    const listMovements = vi
      .fn()
      .mockResolvedValueOnce(mkPage([mkMovement()], 1, 20, 1))
      .mockRejectedValueOnce(new ApiError('UNAUTHORIZED', '登录已过期，请重新登录。'))
      .mockResolvedValue(mkPage([mkMovement()], 1, 20, 1));
    const api = createFakeApi({
      statsToday: vi.fn(async () => mkStats()),
      listMovements
    });
    render(<App bridge={mkBridge()} createApi={() => api} />);

    const user = userEvent.setup();
    await login(user);
    await screen.findByText('513');
    await user.click(screen.getByRole('button', { name: '流水' }));
    await screen.findByText('钢丝2.0');

    await user.click(screen.getByRole('button', { name: /刷新/ }));
    await user.click(await screen.findByRole('button', { name: '重新登录' }));
    await login(user);

    await waitFor(() => expect(listMovements).toHaveBeenCalledTimes(3));
    expect(await screen.findByRole('heading', { name: '流水' })).toBeInTheDocument();
    expect(await screen.findByText('钢丝2.0')).toBeInTheDocument();
  });

  it('401 后重新登录会恢复刚才的表单内容', async () => {
    const worker = mkWorker('w-1', '张三');
    const api = createFakeApi({
      login: vi.fn(async () => mkLoginResult()),
      statsToday: vi.fn(async () => mkStats()),
      listMovements: vi.fn(async () => mkPage([mkMovement()], 1, 20, 1)),
      listWorkers: vi.fn(async () => [worker]),
      quickMaterials: vi.fn(async () => [MAT]),
      listStock: vi.fn(async () => mkPage([mkStockRow()])),
      createMovement: vi.fn(async () => {
        throw new ApiError('UNAUTHORIZED', '登录已过期，请重新登录。');
      })
    });
    const bridge = mkBridge();
    render(<App bridge={bridge} createApi={() => api} />);

    const user = userEvent.setup();
    await login(user);
    await screen.findByText('513');

    await user.click(await screen.findByRole('button', { name: /新增出库/ }));
    await user.type(screen.getByLabelText('出库去向'), '华东机械厂');
    await user.click(await screen.findByRole('button', { name: '钢丝2.0' }));
    await user.type(screen.getByLabelText('第 1 条出库数量'), '3');
    await user.type(screen.getByLabelText('第 1 条出库重量'), '0.6');
    await user.click(screen.getByRole('button', { name: '保存' }));

    await user.click(await screen.findByRole('button', { name: '重新登录' }));
    expect(await screen.findByText('登录已过期，请重新登录。登录后会回到刚才的表单。')).toBeInTheDocument();

    await login(user);
    const dialog = await screen.findByRole('dialog', { name: '新增出库' });
    expect(dialog).toBeInTheDocument();
    await waitFor(() =>
      expect((screen.getByLabelText('第 1 条规格物料名称') as HTMLInputElement).value).toBe('钢丝2.0')
    );
    expect((screen.getByLabelText('出库去向') as HTMLInputElement).value).toBe('华东机械厂');
    expect((screen.getByLabelText('第 1 条出库数量') as HTMLInputElement).value).toBe('3');
    expect((screen.getByLabelText('第 1 条出库重量') as HTMLInputElement).value).toBe('0.600');
  });

  it('修改密码：少于 6 位拦截，6 位及以上成功后清除本地会话并返回登录页', async () => {
    const changePassword = vi.fn(async () => undefined);
    const api = createFakeApi({ changePassword });
    const bridge = mkBridge({
      loadSession: vi.fn(async () => ({
        session: { token: 'saved-token', user: LOGGER_USER },
        encryptionAvailable: true
      }))
    });
    render(<App bridge={bridge} createApi={() => api} />);

    const user = userEvent.setup();
    await screen.findByText('513');
    await user.click(screen.getByRole('button', { name: '修改密码' }));
    await user.type(screen.getByLabelText('原密码'), 'old123');
    await user.type(screen.getByLabelText('新密码'), '12345');
    await user.type(screen.getByLabelText('确认新密码'), '12345');
    await user.click(screen.getByRole('button', { name: '确认修改' }));
    expect(await screen.findByText('新密码至少 6 位。')).toBeInTheDocument();
    expect(changePassword).not.toHaveBeenCalled();

    await user.clear(screen.getByLabelText('新密码'));
    await user.clear(screen.getByLabelText('确认新密码'));
    await user.type(screen.getByLabelText('新密码'), 'new123');
    await user.type(screen.getByLabelText('确认新密码'), 'new123');
    await user.click(screen.getByRole('button', { name: '确认修改' }));

    await waitFor(() =>
      expect(changePassword).toHaveBeenCalledWith({
        currentPassword: 'old123',
        newPassword: 'new123'
      })
    );
    expect(bridge.clearSession).toHaveBeenCalled();
    expect(await screen.findByRole('button', { name: '登录' })).toBeInTheDocument();
  });

  it('工人管理页：支持电话展示、新增、编辑、标记离厂与按人产量统计', async () => {
    const w1 = mkWorker('w-1', '张三', { phone: '13800138000' });
    const w2 = mkWorker('w-2', '李四', { phone: '13900139000' });
    const listWorkers = vi.fn(async () => [w1]);
    const createWorker = vi.fn(async () => w2);
    const updateWorker = vi.fn(async (_id: string, patch: { name?: string; phone?: string | null }) => ({
      ...w1,
      name: patch.name ?? w1.name,
      phone: patch.phone !== undefined ? patch.phone : w1.phone
    }));
    const deleteWorker = vi.fn(async () => undefined);
    const getWorkerProduction = vi.fn(async () =>
      mkWorkerProduction({
        worker: w1,
        items: [
          {
            materialId: 'm-1',
            materialName: '钢丝2.0',
            recordCount: 2,
            inQty: '10.000',
            inWeight: '1.500',
            outQty: '0.000',
            outWeight: '0.000'
          }
        ],
        movements: [
          mkMovement({
            id: 'mv-in-1',
            direction: 'in',
            workerId: 'w-1',
            workerName: '张三',
            materialName: '钢丝2.0',
            quantity: '10.000',
            weightKg: '1.500'
          })
        ]
      })
    );
    const api = createFakeApi({
      listWorkers,
      createWorker,
      updateWorker,
      deleteWorker,
      getWorkerProduction
    });
    const bridge = mkBridge({
      loadSession: vi.fn(async () => ({
        session: { token: 'saved-token', user: LOGGER_USER },
        encryptionAvailable: true
      }))
    });
    render(<App bridge={bridge} createApi={() => api} />);

    const user = userEvent.setup();
    await screen.findByText('513');
    await user.click(screen.getByRole('button', { name: '工人' }));
    expect(await screen.findByText('张三')).toBeInTheDocument();
    expect(screen.getByText('13800138000')).toBeInTheDocument();

    // 页面主体清爽，默认不展开入库产量统计面板
    expect(screen.queryByText('成品规格产量汇总')).not.toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    // 点击「查看产量」按钮弹出独立模态框展示该工人入库产量细节（含电话）
    await user.click(screen.getByRole('button', { name: '查看产量 张三' }));
    await waitFor(() => expect(getWorkerProduction).toHaveBeenCalledWith('w-1', expect.any(Object)));
    const prodDialog = await screen.findByRole('dialog', {
      name: /张三 · #w-1 · 13800138000 · 在厂 — 入库产量统计/
    });
    expect(prodDialog).toBeInTheDocument();
    expect(screen.getByText('成品规格产量汇总')).toBeInTheDocument();
    expect(screen.queryByLabelText('产量方向筛选')).not.toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: '成品规格（物料）' })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: '入库数量（件）' })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: '入库重量（吨）' })).toBeInTheDocument();
    expect(screen.queryByRole('columnheader', { name: '出库数量' })).not.toBeInTheDocument();
    expect(screen.getAllByText('10')).toHaveLength(2);
    expect(screen.queryByText('10.000')).not.toBeInTheDocument();

    // 关闭弹窗回到工人列表
    await user.click(screen.getByRole('button', { name: '关闭' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    // 新增工人（含电话）
    await user.click(screen.getByRole('button', { name: /新增工人/ }));
    await user.type(screen.getByLabelText('工人姓名'), '李四');
    await user.type(screen.getByLabelText('电话号码'), '13900139000');
    await user.click(screen.getByRole('button', { name: '确认新增' }));
    await waitFor(() =>
      expect(createWorker).toHaveBeenCalledWith({ name: '李四', phone: '13900139000' })
    );

    // 编辑工人（姓名 + 电话）
    await user.click(screen.getByRole('button', { name: '编辑 张三' }));
    const nameInput = screen.getByLabelText('工人姓名');
    const phoneInput = screen.getByLabelText('电话号码');
    await user.clear(nameInput);
    await user.type(nameInput, '张三丰');
    await user.clear(phoneInput);
    await user.type(phoneInput, '13700137000');
    await user.click(screen.getByRole('button', { name: '保存修改' }));
    await waitFor(() =>
      expect(updateWorker).toHaveBeenCalledWith('w-1', { name: '张三丰', phone: '13700137000' })
    );

    // 标记离厂
    await user.click(screen.getByRole('button', { name: '标记离厂 张三' }));
    expect(await screen.findByText('标记离厂后，历史流水仍保留其姓名记录。')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '确认标记离厂' }));
    await waitFor(() => expect(deleteWorker).toHaveBeenCalledWith('w-1'));
  });

  it('admin（老板）账号管理页：仅展示徽章无角色切换、禁建老板、支持删除录入员与 6 位密码校验', async () => {
    const createUser = vi.fn(async (input) => ({
      id: 'u-new',
      username: input.username,
      displayName: input.displayName,
      role: 'logger' as const,
      enabled: true,
      createdAt: '2026-04-02T00:00:00.000Z'
    }));
    const deleteUser = vi.fn(async () => undefined);
    const api = createFakeApi({
      listUsers: vi.fn(async () => [
        {
          id: 'u-admin',
          username: 'boss',
          displayName: '老板',
          role: 'admin' as const,
          enabled: true,
          createdAt: '2026-04-01T00:00:00.000Z'
        },
        {
          id: 'u-1',
          username: 'logger01',
          displayName: '张录入',
          role: 'logger' as const,
          enabled: true,
          createdAt: '2026-04-01T00:00:00.000Z'
        }
      ]),
      createUser,
      deleteUser
    });
    const bridge = mkBridge({
      loadSession: vi.fn(async () => ({
        session: { token: 'saved-token', user: ADMIN_USER },
        encryptionAvailable: true
      }))
    });
    render(<App bridge={bridge} createApi={() => api} />);

    const user = userEvent.setup();
    await screen.findByText('513');
    expect(screen.getByText('老板 · admin')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '账号' }));
    expect(await screen.findByText('logger01')).toBeInTheDocument();

    // 无角色切换下拉框，仅展示徽章
    expect(screen.queryByLabelText('角色 logger01')).not.toBeInTheDocument();
    expect(screen.getByText('老板 admin')).toBeInTheDocument();
    expect(screen.getByText('录入员 logger')).toBeInTheDocument();

    // admin 账号不提供停用与删除按钮
    expect(screen.queryByRole('button', { name: '停用 boss' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '删除 boss' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '重置密码 boss' })).toBeInTheDocument();

    // 新增账号弹窗：无角色下拉框，固定创建 logger，6 位密码校验
    await user.click(screen.getByRole('button', { name: /新增账号/ }));
    expect(screen.getByText('新增录入员账号（老板账号唯一，不可新增）')).toBeInTheDocument();
    expect(screen.queryByLabelText('账号角色')).not.toBeInTheDocument();
    await user.type(screen.getByLabelText('用户名'), 'logger02');
    await user.type(screen.getByLabelText('显示名'), '李录入');
    await user.type(screen.getByLabelText('初始密码'), '12345');
    await user.click(screen.getByRole('button', { name: '确认新增' }));
    expect(await screen.findByText('初始密码至少 6 位。')).toBeInTheDocument();
    expect(createUser).not.toHaveBeenCalled();

    await user.clear(screen.getByLabelText('初始密码'));
    await user.type(screen.getByLabelText('初始密码'), '123456');
    await user.click(screen.getByRole('button', { name: '确认新增' }));
    await waitFor(() =>
      expect(createUser).toHaveBeenCalledWith({
        username: 'logger02',
        displayName: '李录入',
        role: 'logger',
        password: '123456'
      })
    );

    // 删除录入员（二次确认）
    await user.click(screen.getByRole('button', { name: '删除 logger01' }));
    expect(await screen.findByRole('dialog', { name: '删除录入员「logger01」？' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '确认删除' }));
    await waitFor(() => expect(deleteUser).toHaveBeenCalledWith('u-1'));
  });

  it('工人产量统计单边日期展示：仅 from 显示「起」，仅 to 显示「截至」', async () => {
    const w1 = mkWorker('w-1', '张三');
    const getWorkerProduction = vi.fn(
      async (_id: string, query?: { from?: string; to?: string }) =>
        mkWorkerProduction({
          worker: w1,
          from: query?.from ?? null,
          to: query?.to ?? null
        })
    );
    const api = createFakeApi({
      listWorkers: vi.fn(async () => [w1]),
      getWorkerProduction
    });
    const bridge = mkBridge({
      loadSession: vi.fn(async () => ({
        session: { token: 'saved-token', user: LOGGER_USER },
        encryptionAvailable: true
      }))
    });
    render(<App bridge={bridge} createApi={() => api} />);

    const user = userEvent.setup();
    await screen.findByText('513');
    await user.click(screen.getByRole('button', { name: '工人' }));
    await user.click(await screen.findByText('张三'));
    await screen.findByText('成品规格产量汇总');

    // 仅填 from
    await user.click(screen.getByRole('button', { name: '清空筛选' }));
    await user.type(screen.getByLabelText('产量开始日期'), '2026-11-01');
    const queryBtns1 = screen.getAllByRole('button', { name: '查询' });
    await user.click(queryBtns1[queryBtns1.length - 1]!);
    expect(await screen.findByText(/2026-11-01 起/)).toBeInTheDocument();

    // 仅填 to
    await user.click(screen.getByRole('button', { name: '清空筛选' }));
    await user.type(screen.getByLabelText('产量结束日期'), '2026-11-28');
    const queryBtns2 = screen.getAllByRole('button', { name: '查询' });
    await user.click(queryBtns2[queryBtns2.length - 1]!);
    expect(await screen.findByText(/截至 2026-11-28/)).toBeInTheDocument();
  });

  it('admin 在账号页 401 后换 logger 登录，回退至首页而不暴露账号页', async () => {
    const api = createFakeApi({
      login: vi.fn(async () => mkLoginResult(LOGGER_USER)),
      listUsers: vi.fn(async () => {
        throw new ApiError('UNAUTHORIZED', '登录已过期，请重新登录。');
      })
    });
    const bridge = mkBridge({
      loadSession: vi.fn(async () => ({
        session: { token: 'admin-token', user: ADMIN_USER },
        encryptionAvailable: true
      }))
    });
    render(<App bridge={bridge} createApi={() => api} />);

    const user = userEvent.setup();
    await screen.findByText('513');
    await user.click(screen.getByRole('button', { name: '账号' }));
    await user.click(await screen.findByRole('button', { name: '重新登录' }));
    await login(user);

    expect(await screen.findByRole('heading', { name: '首页' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: '账号' })).not.toBeInTheDocument();
  });
});