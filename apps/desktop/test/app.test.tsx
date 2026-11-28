import { describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ApiError } from '@factory-cloud-datasnyc/shared';
import type { DesktopBridge } from '../electron/bridge';
import { App } from '../src/App';
import { SECURE_STORAGE_NOTICE } from '../src/lib/bridge';
import {
  EDITOR_USER,
  VIEWER_USER,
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
      }))
    } satisfies DesktopBridge,
    overrides
  );
}

const MAT = mkMaterial('m-1', '钢丝2.0');

async function login(user: ReturnType<typeof userEvent.setup>) {
  await user.type(await screen.findByLabelText('用户名'), 'editor01');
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
    expect(bridge.saveSession).toHaveBeenCalledWith({ token: 'token-1', user: EDITOR_USER });
    expect(await screen.findByText(SECURE_STORAGE_NOTICE)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '登录' })).not.toBeInTheDocument();
  });

  it('已保存会话直接进入首页；加密不可用时同样提示', async () => {
    const api = createFakeApi();
    const bridge = mkBridge({
      loadSession: vi.fn(async () => ({
        session: { token: 'saved-token', user: EDITOR_USER },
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
        session: { token: 'saved-token', user: EDITOR_USER },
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

  it('修改密码成功后清除本地会话并返回登录页', async () => {
    const changePassword = vi.fn(async () => undefined);
    const api = createFakeApi({ changePassword });
    const bridge = mkBridge({
      loadSession: vi.fn(async () => ({
        session: { token: 'saved-token', user: EDITOR_USER },
        encryptionAvailable: true
      }))
    });
    render(<App bridge={bridge} createApi={() => api} />);

    const user = userEvent.setup();
    await screen.findByText('513');
    await user.click(screen.getByRole('button', { name: '修改密码' }));
    await user.type(screen.getByLabelText('原密码'), 'oldpass123');
    await user.type(screen.getByLabelText('新密码'), 'newpass123');
    await user.type(screen.getByLabelText('确认新密码'), 'newpass123');
    await user.click(screen.getByRole('button', { name: '确认修改' }));

    await waitFor(() =>
      expect(changePassword).toHaveBeenCalledWith({
        currentPassword: 'oldpass123',
        newPassword: 'newpass123'
      })
    );
    expect(bridge.clearSession).toHaveBeenCalled();
    expect(await screen.findByRole('button', { name: '登录' })).toBeInTheDocument();
  });

  it('工人管理页：支持新增、改名、标记离厂与按人产量统计', async () => {
    const w1 = mkWorker('w-1', '张三');
    const w2 = mkWorker('w-2', '李四');
    const listWorkers = vi.fn(async () => [w1]);
    const createWorker = vi.fn(async () => w2);
    const updateWorker = vi.fn(async (_id: string, patch: { name?: string }) => ({
      ...w1,
      name: patch.name ?? w1.name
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
        session: { token: 'saved-token', user: EDITOR_USER },
        encryptionAvailable: true
      }))
    });
    render(<App bridge={bridge} createApi={() => api} />);

    const user = userEvent.setup();
    await screen.findByText('513');
    await user.click(screen.getByRole('button', { name: '工人' }));
    expect(await screen.findByText('张三')).toBeInTheDocument();

    // 页面主体清爽，默认不展开入库产量统计面板
    expect(screen.queryByText('成品规格产量汇总')).not.toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    // 点击「查看产量」按钮弹出独立模态框展示该工人入库产量细节
    await user.click(screen.getByRole('button', { name: '查看产量 张三' }));
    await waitFor(() => expect(getWorkerProduction).toHaveBeenCalledWith('w-1', expect.any(Object)));
    const prodDialog = await screen.findByRole('dialog', { name: /张三 · #w-1 · 在厂 — 入库产量统计/ });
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

    // 新增工人
    await user.click(screen.getByRole('button', { name: /新增工人/ }));
    await user.type(screen.getByLabelText('工人姓名'), '李四');
    await user.click(screen.getByRole('button', { name: '确认新增' }));
    await waitFor(() => expect(createWorker).toHaveBeenCalledWith({ name: '李四' }));

    // 改名
    await user.click(screen.getByRole('button', { name: '改名 张三' }));
    const nameInput = screen.getByLabelText('工人姓名');
    await user.clear(nameInput);
    await user.type(nameInput, '张三丰');
    await user.click(screen.getByRole('button', { name: '保存姓名' }));
    await waitFor(() => expect(updateWorker).toHaveBeenCalledWith('w-1', { name: '张三丰' }));

    // 标记离厂
    await user.click(screen.getByRole('button', { name: '标记离厂 张三' }));
    expect(await screen.findByText('标记离厂后，历史流水仍保留其姓名记录。')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '确认标记离厂' }));
    await waitFor(() => expect(deleteWorker).toHaveBeenCalledWith('w-1'));
  });

  it('viewer（老板）登录可见账号管理页，editor 不可见', async () => {
    const api = createFakeApi({
      listUsers: vi.fn(async () => [
        {
          id: 'u-1',
          username: 'editor01',
          displayName: '张录入',
          role: 'editor' as const,
          enabled: true,
          createdAt: '2026-04-01T00:00:00.000Z'
        }
      ])
    });
    const bridge = mkBridge({
      loadSession: vi.fn(async () => ({
        session: { token: 'saved-token', user: VIEWER_USER },
        encryptionAvailable: true
      }))
    });
    render(<App bridge={bridge} createApi={() => api} />);

    const user = userEvent.setup();
    await screen.findByText('513');
    await user.click(screen.getByRole('button', { name: '账号' }));
    expect(await screen.findByText('editor01')).toBeInTheDocument();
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
        session: { token: 'saved-token', user: EDITOR_USER },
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

  it('viewer 在账号页 401 后换 editor 登录，回退至首页而不暴露账号页', async () => {
    const api = createFakeApi({
      login: vi.fn(async () => mkLoginResult(EDITOR_USER)),
      listUsers: vi.fn(async () => {
        throw new ApiError('UNAUTHORIZED', '登录已过期，请重新登录。');
      })
    });
    const bridge = mkBridge({
      loadSession: vi.fn(async () => ({
        session: { token: 'viewer-token', user: VIEWER_USER },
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