import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ApiError, type User, type UserAccount } from '@factory-cloud-datasnyc/shared';
import type { DesktopBridge } from '../electron/bridge';
import { App } from '../src/App';
import { SECURE_STORAGE_NOTICE } from '../src/lib/bridge';
import {
  ADMIN_USER,
  BOSS_USER,
  LOGGER_USER,
  READONLY_LOGGER_USER,
  createFakeApi,
  mkLoginResult,
  mkMaterial,
  mkMovement,
  mkPage,
  mkStats,
  mkStockRow,
  mkUserAccount,
  mkWorker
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

const USERS_FIXTURE: UserAccount[] = [
  {
    id: 'u-boss',
    username: 'boss',
    displayName: '陈老板',
    role: 'boss',
    enabled: true,
    createdAt: '2026-04-01T00:00:00.000Z',
    permissions: []
  },
  {
    id: 'u-admin',
    username: 'manager',
    displayName: '管理员',
    role: 'admin',
    enabled: true,
    createdAt: '2026-04-01T00:00:00.000Z',
    permissions: []
  },
  {
    id: 'u-1',
    username: 'logger01',
    displayName: '张录入',
    role: 'logger',
    enabled: true,
    createdAt: '2026-04-01T00:00:00.000Z',
    permissions: ['movements:write']
  }
];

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

  it('恢复会话时调用 api.me() 校正角色与权限，并写回安全存储', async () => {
    // 缓存里是录入员，服务端已把它提升为管理员
    const freshAdmin: User = {
      id: LOGGER_USER.id,
      username: 'logger01',
      displayName: '王建国（升管理员）',
      role: 'admin',
      permissions: []
    };
    const me = vi.fn(async () => freshAdmin);
    const api = createFakeApi({ me });
    const saveSession = vi.fn(async () => ({ persisted: true, encryptionAvailable: true }));
    const bridge = mkBridge({
      saveSession,
      loadSession: vi.fn(async () => ({
        session: { token: 'saved-token', user: LOGGER_USER },
        encryptionAvailable: true
      }))
    });
    render(<App bridge={bridge} createApi={() => api} />);

    await waitFor(() => expect(me).toHaveBeenCalledTimes(1));
    // 角色 / 权限 / 显示名按服务端最新资料刷新
    expect(await screen.findByText('管理员 · admin')).toBeInTheDocument();
    expect(screen.getAllByText('王建国（升管理员）').length).toBeGreaterThan(0);
    // 原本对录入员隐藏的入口现在出现
    expect(screen.getByRole('button', { name: '角色与账号' })).toBeInTheDocument();
    expect(saveSession).toHaveBeenCalledWith({ token: 'saved-token', user: freshAdmin });
  });

  it('恢复会话时 me() 返回 401：回到登录页并要求重新登录', async () => {
    const api = createFakeApi({
      me: vi.fn(async () => {
        throw new ApiError('UNAUTHORIZED', '登录已过期，请重新登录。');
      })
    });
    const bridge = mkBridge({
      loadSession: vi.fn(async () => ({
        session: { token: 'stale-token', user: LOGGER_USER },
        encryptionAvailable: true
      }))
    });
    render(<App bridge={bridge} createApi={() => api} />);

    expect(await screen.findByRole('button', { name: '登录' })).toBeInTheDocument();
    expect(await screen.findByText('登录已过期，请重新登录。')).toBeInTheDocument();
    expect(bridge.clearSession).toHaveBeenCalled();
  });

  it('恢复会话时 me() 网络不可用：保留缓存会话继续离线工作', async () => {
    const api = createFakeApi({
      me: vi.fn(async () => {
        throw new ApiError('NETWORK_ERROR', '网络不可用，请稍后重试。');
      })
    });
    const bridge = mkBridge({
      loadSession: vi.fn(async () => ({
        session: { token: 'cached-token', user: LOGGER_USER },
        encryptionAvailable: true
      }))
    });
    render(<App bridge={bridge} createApi={() => api} />);

    // 仍停留在应用内，缓存资料与权限继续可用
    expect(await screen.findByText('513')).toBeInTheDocument();
    expect(screen.getByText('录入员 · logger')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '登录' })).not.toBeInTheDocument();
    expect(bridge.clearSession).not.toHaveBeenCalled();
  });

  it('登录状态下重新联网会再次调用 api.me() 校正角色与权限', async () => {
    const api = createFakeApi();
    render(<App bridge={mkBridge()} createApi={() => api} />);

    const user = userEvent.setup();
    await login(user);
    await screen.findByText('513');
    const callsBefore = (api.me as unknown as { mock: { calls: unknown[] } }).mock.calls.length;

    fireEvent(window, new Event('online'));
    await waitFor(() =>
      expect((api.me as unknown as { mock: { calls: unknown[] } }).mock.calls.length).toBe(
        callsBefore + 1
      )
    );
  });

  it('退出登录后，迟到的 me() 结果不会把用户重新登回应用', async () => {
    const pending: { resolve: ((user: User) => void) | null } = { resolve: null };
    const me = vi.fn(
      () =>
        new Promise<User>((resolve) => {
          pending.resolve = resolve;
        })
    );
    const api = createFakeApi({ me });
    const bridge = mkBridge({
      loadSession: vi.fn(async () => ({
        session: { token: 'saved-token', user: LOGGER_USER },
        encryptionAvailable: true
      }))
    });
    const saveSession = bridge.saveSession as unknown as { mock: { calls: unknown[] } };
    render(<App bridge={bridge} createApi={() => api} />);

    const user = userEvent.setup();
    await screen.findByText('513');
    await user.click(screen.getByRole('button', { name: '退出登录' }));
    await screen.findByRole('button', { name: '登录' });

    const savesBefore = saveSession.mock.calls.length;
    pending.resolve?.({ ...LOGGER_USER, displayName: '迟到的资料' });
    await waitFor(() => expect(saveSession.mock.calls.length).toBe(savesBefore));

    // 仍未登录，且没有把迟到资料写回会话
    expect(screen.getByRole('button', { name: '登录' })).toBeInTheDocument();
    expect(screen.queryByText('迟到的资料')).not.toBeInTheDocument();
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

  it('logger 登录时侧边栏不显示职工与角色与账号入口', async () => {
    const api = createFakeApi();
    render(<App bridge={mkBridge()} createApi={() => api} />);

    const user = userEvent.setup();
    await login(user);
    await screen.findByText('513');

    expect(screen.queryByRole('button', { name: '职工' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '角色与账号' })).not.toBeInTheDocument();
  });

  it('无流水写权限的录入员：首页与同步页隐藏新增入库 / 出库入口', async () => {
    const api = createFakeApi({
      login: vi.fn(async () => mkLoginResult(READONLY_LOGGER_USER))
    });
    render(<App bridge={mkBridge()} createApi={() => api} />);

    const user = userEvent.setup();
    await login(user);
    await screen.findByText('513');

    expect(screen.queryByRole('button', { name: /新增入库/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /新增出库/ })).not.toBeInTheDocument();
    expect(screen.getByText(/当前账号为只读权限/)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /^同步/ }));
    expect(screen.queryByRole('button', { name: /新增入库/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /新增出库/ })).not.toBeInTheDocument();
  });

  it('有流水写权限的录入员：首页可见新增入库 / 出库并能打开表单', async () => {
    const api = createFakeApi();
    render(<App bridge={mkBridge()} createApi={() => api} />);

    const user = userEvent.setup();
    await login(user);
    await screen.findByText('513');

    expect(screen.getByRole('button', { name: /新增入库/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /新增出库/ })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /新增出库/ }));
    expect(await screen.findByRole('dialog', { name: '新增出库' })).toBeInTheDocument();
  });

  it('拥有 workers:manage 的录入员可见职工入口，但看不到角色与账号入口', async () => {
    const worker = mkWorker('w-1', '张三', { phone: '13800138000' });
    const loggerWorkerManager = mkUserAccount('u-logger-sm', 'logger02', {
      displayName: '李录入',
      role: 'logger',
      permissions: ['movements:write', 'workers:manage']
    });
    const api = createFakeApi({
      login: vi.fn(async () =>
        mkLoginResult({
          id: loggerWorkerManager.id,
          displayName: loggerWorkerManager.displayName,
          role: 'logger',
          permissions: loggerWorkerManager.permissions
        })
      ),
      listWorkers: vi.fn(async () => [worker])
    });
    render(<App bridge={mkBridge()} createApi={() => api} />);

    const user = userEvent.setup();
    await login(user);
    await screen.findByText('513');

    expect(screen.getByRole('button', { name: '职工' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '角色与账号' })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '职工' }));
    expect(await screen.findByRole('heading', { name: '职工' })).toBeInTheDocument();
    // 录入员即使有 workers:manage，也不能导出全厂职工产量
    expect(screen.queryByRole('button', { name: '导出职工产量' })).not.toBeInTheDocument();
  });

  it('admin（管理员）登录时侧边栏显示职工与角色与账号入口，可进入职工管理页查看职工列表', async () => {
    const worker = mkWorker('w-1', '张三', { phone: '13800138000' });
    const api = createFakeApi({
      login: vi.fn(async () => mkLoginResult(ADMIN_USER)),
      listWorkers: vi.fn(async () => [worker])
    });
    render(<App bridge={mkBridge()} createApi={() => api} />);

    const user = userEvent.setup();
    await login(user);
    await screen.findByText('513');

    expect(screen.getByRole('button', { name: '职工' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '角色与账号' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '职工' }));
    expect(await screen.findByRole('heading', { name: '职工' })).toBeInTheDocument();
    expect(await screen.findByText('张三')).toBeInTheDocument();
    expect(screen.getByText('13800138000')).toBeInTheDocument();
    expect(screen.getByText('共 1 名职工 · 每页 6 名')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '导出职工产量' })).toBeInTheDocument();
  });

  it('admin 在职工页 401 后换 logger 登录，回退至首页而不暴露职工页', async () => {
    const api = createFakeApi({
      login: vi.fn(async () => mkLoginResult(LOGGER_USER)),
      me: vi.fn(async () => ADMIN_USER),
      listWorkers: vi.fn(async () => {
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
    await user.click(screen.getByRole('button', { name: '职工' }));
    await user.click(await screen.findByRole('button', { name: '重新登录' }));
    await login(user);

    expect(await screen.findByRole('heading', { name: '首页' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: '职工' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '职工' })).not.toBeInTheDocument();
  });

  it('boss 账号管理页：可切换角色、可重置与删除、新增管理员与录入员权限、6 位密码校验', async () => {
    const createUser = vi.fn(async (input: {
      username: string;
      displayName: string;
      role?: 'admin' | 'logger';
      permissions?: string[];
    }) =>
      mkUserAccount('u-new', input.username, {
        displayName: input.displayName,
        role: input.role ?? 'logger',
        permissions: (input.permissions ?? []) as never
      })
    );
    const updateUser = vi.fn(async (id: string, patch: { enabled?: boolean }) =>
      mkUserAccount(id, 'logger01', { enabled: patch.enabled ?? true })
    );
    const deleteUser = vi.fn(async () => undefined);
    const api = createFakeApi({
      me: vi.fn(async () => BOSS_USER),
      listUsers: vi.fn(async () => USERS_FIXTURE),
      createUser,
      updateUser,
      deleteUser
    });
    const bridge = mkBridge({
      loadSession: vi.fn(async () => ({
        session: { token: 'saved-token', user: BOSS_USER },
        encryptionAvailable: true
      }))
    });
    render(<App bridge={bridge} createApi={() => api} />);

    const user = userEvent.setup();
    await screen.findByText('513');
    expect(screen.getByText('老板 · boss')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '角色与账号' }));
    expect(await screen.findByText('logger01')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: '角色与账号' })).toBeInTheDocument();

    // 角色徽章与权限摘要
    expect(screen.getByText('老板 boss')).toBeInTheDocument();
    expect(screen.getByText('管理员 admin')).toBeInTheDocument();
    expect(screen.getByText('录入员 logger')).toBeInTheDocument();
    expect(screen.getByText('全部权限 + 管理管理员')).toBeInTheDocument();
    expect(screen.getByText('全部业务权限')).toBeInTheDocument();

    // boss 自己：可编辑显示名与重置密码，但不能停用 / 删除自己
    expect(screen.getByRole('button', { name: '编辑 boss' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '重置密码 boss' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '停用 boss' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '删除 boss' })).not.toBeInTheDocument();

    // boss 可管理管理员与录入员
    expect(screen.getByRole('button', { name: '停用 manager' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '删除 manager' })).toBeInTheDocument();

    // 新增账号弹窗：boss 可在录入员与管理员之间切换，录入员可勾选权限
    await user.click(screen.getByRole('button', { name: /新增账号/ }));
    expect(screen.getByText(/老板账号唯一，不可新增/)).toBeInTheDocument();
    expect(screen.getByLabelText('账号角色')).toBeInTheDocument();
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
        permissions: ['movements:write'],
        password: '123456'
      })
    );

    // 删除录入员（二次确认）
    await user.click(screen.getByRole('button', { name: '删除 logger01' }));
    expect(
      await screen.findByRole('dialog', { name: '删除录入员「logger01」？' })
    ).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '确认删除' }));
    await waitFor(() => expect(deleteUser).toHaveBeenCalledWith('u-1'));
  });

  it('管理员自改显示名后侧边栏立即同步', async () => {
    const updateUser = vi.fn(async () =>
      mkUserAccount('u-admin', 'manager', {
        displayName: '新管理员',
        role: 'admin',
        permissions: []
      })
    );
    const api = createFakeApi({
      me: vi.fn(async () => ADMIN_USER),
      listUsers: vi.fn(async () => USERS_FIXTURE),
      updateUser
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
    await user.click(screen.getByRole('button', { name: '角色与账号' }));
    await screen.findByText('logger01');

    await user.click(screen.getByRole('button', { name: '编辑 manager' }));
    const dialog = await screen.findByRole('dialog', { name: '编辑账号「manager」' });
    const displayInput = within(dialog).getByLabelText('编辑显示名');
    await user.clear(displayInput);
    await user.type(displayInput, '新管理员');
    await user.click(within(dialog).getByRole('button', { name: '保存修改' }));

    await waitFor(() =>
      expect(updateUser).toHaveBeenCalledWith('u-admin', { displayName: '新管理员' })
    );
    // 侧边栏账号卡与顶栏 chip 都使用最新显示名
    expect(await screen.findAllByText('新管理员')).not.toHaveLength(0);
    expect(screen.getByText('管理员 · admin')).toBeInTheDocument();
    // 自己改的资料立即落盘，重启后不会回退成旧显示名
    expect(bridge.saveSession).toHaveBeenCalledWith({
      token: 'saved-token',
      user: {
        id: 'u-admin',
        username: 'manager',
        displayName: '新管理员',
        role: 'admin',
        permissions: []
      }
    });
  });

  it('me() 在途时自改显示名：保留新名字，但仍应用服务端返回的降级角色与权限', async () => {
    const pending: { resolve: ((user: User) => void) | null } = { resolve: null };
    const me = vi.fn(
      () =>
        new Promise<User>((resolve) => {
          pending.resolve = resolve;
        })
    );
    const updateUser = vi.fn(async () =>
      mkUserAccount('u-admin', 'manager', {
        displayName: '新名字',
        role: 'admin',
        permissions: []
      })
    );
    const api = createFakeApi({
      me,
      listUsers: vi.fn(async () => USERS_FIXTURE),
      updateUser
    });
    const saveSession = vi.fn(async (_session: Parameters<DesktopBridge['saveSession']>[0]) => ({
      persisted: true,
      encryptionAvailable: true
    }));
    const bridge = mkBridge({
      saveSession,
      loadSession: vi.fn(async () => ({
        session: { token: 'saved-token', user: ADMIN_USER },
        encryptionAvailable: true
      }))
    });
    render(<App bridge={bridge} createApi={() => api} />);

    const user = userEvent.setup();
    await screen.findByText('513');
    // me() 仍挂起时，自己到账号页把显示名改掉
    await user.click(screen.getByRole('button', { name: '角色与账号' }));
    await screen.findByText('logger01');
    await user.click(screen.getByRole('button', { name: '编辑 manager' }));
    const dialog = await screen.findByRole('dialog', { name: '编辑账号「manager」' });
    await user.clear(within(dialog).getByLabelText('编辑显示名'));
    await user.type(within(dialog).getByLabelText('编辑显示名'), '新名字');
    await user.click(within(dialog).getByRole('button', { name: '保存修改' }));

    await waitFor(() =>
      expect(document.querySelector('.side-user__name')?.textContent).toBe('新名字')
    );
    const savesAfterEdit = saveSession.mock.calls.length;

    // 初始 me() 此刻才返回旧显示名 + 已降级为录入员：
    // 显示名保留新的「新名字」，但角色 / 权限必须按服务端的 logger 生效
    pending.resolve?.({
      ...ADMIN_USER,
      displayName: '旧名字',
      role: 'logger',
      permissions: []
    });
    await act(async () => {
      await Promise.resolve();
    });

    // 侧边栏仍是新名字，但角色与导航已按降级后的录入员渲染
    await waitFor(() =>
      expect(document.querySelector('.side-user__name')?.textContent).toBe('新名字')
    );
    expect(screen.queryByRole('button', { name: '角色与账号' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '职工' })).not.toBeInTheDocument();
    expect(await screen.findByRole('heading', { name: '首页' })).toBeInTheDocument();

    // 落盘的是合并结果：新显示名 + 服务端的最新角色
    expect(saveSession.mock.calls.length).toBeGreaterThan(savesAfterEdit);
    const lastSaved = saveSession.mock.calls.at(-1)?.[0] as { user: User } | undefined;
    expect(lastSaved?.user).toMatchObject({
      id: 'u-admin',
      displayName: '新名字',
      role: 'logger',
      permissions: []
    });
    const savedNames = saveSession.mock.calls.map(
      ([arg]) => (arg as { user: User }).user.displayName
    );
    expect(savedNames).not.toContain('旧名字');
  });

  it('迟到的旧会话写盘不会覆盖新登录（A 挂起 → 登出 → 登录 B 后仍以 B 为准）', async () => {
    type SessionArg = Parameters<DesktopBridge['saveSession']>[0];
    let disk: SessionArg | null = null;
    const readDisk = (): SessionArg | null => disk;
    const pendingSaves: Array<() => void> = [];
    const saveSession = vi.fn((session: SessionArg) => {
      if (session.token === 'admin-token') {
        // A：模拟磁盘很慢，直到用例手动放行
        return new Promise<{ persisted: boolean; encryptionAvailable: boolean }>((resolve) => {
          pendingSaves.push(() => {
            disk = session;
            resolve({ persisted: true, encryptionAvailable: true });
          });
        });
      }
      disk = session;
      return Promise.resolve({ persisted: true, encryptionAvailable: true });
    });
    const api = createFakeApi({
      me: vi.fn(async () => ADMIN_USER),
      login: vi.fn(async () => mkLoginResult(LOGGER_USER))
    });
    const bridge = mkBridge({
      saveSession,
      clearSession: vi.fn(async () => {
        disk = null;
      }),
      loadSession: vi.fn(async () => ({
        session: { token: 'admin-token', user: ADMIN_USER },
        encryptionAvailable: true
      }))
    });
    render(<App bridge={bridge} createApi={() => api} />);

    const user = userEvent.setup();
    await screen.findByText('513');
    // A 的写盘已发起且挂起
    await waitFor(() => expect(pendingSaves.length).toBe(1));

    await user.click(screen.getByRole('button', { name: '退出登录' }));
    await screen.findByRole('button', { name: '登录' });
    await login(user);
    await screen.findByText('513');
    await waitFor(() =>
      expect(saveSession).toHaveBeenCalledWith({ token: 'token-1', user: LOGGER_USER })
    );
    expect(readDisk()?.token).toBe('token-1');

    // A 的写盘此刻才落地：必须被校正回 B，磁盘最终仍是 B 的会话
    for (const release of pendingSaves.splice(0)) release();
    await act(async () => {
      await Promise.resolve();
    });
    await waitFor(() => expect(readDisk()?.token).toBe('token-1'));
    expect(readDisk()?.user.displayName).toBe(LOGGER_USER.displayName);
  });

  it('自改显示名后退出登录：迟到的落盘会在登出后自动清盘，不会复活会话', async () => {
    const updateUser = vi.fn(async () =>
      mkUserAccount('u-admin', 'manager', {
        displayName: '新管理员',
        role: 'admin',
        permissions: []
      })
    );
    const api = createFakeApi({
      me: vi.fn(async () => ADMIN_USER),
      listUsers: vi.fn(async () => USERS_FIXTURE),
      updateUser
    });
    // 模拟磁盘慢：saveSession 挂起，直到用例手动放行
    const pendingSaves: Array<() => void> = [];
    const saveSession = vi.fn(
      (_session: { token: string; user: { displayName: string } }) =>
        new Promise<{ persisted: boolean; encryptionAvailable: boolean }>((resolve) => {
          pendingSaves.push(() => resolve({ persisted: true, encryptionAvailable: true }));
        })
    );
    const bridge = mkBridge({
      saveSession,
      loadSession: vi.fn(async () => ({
        session: { token: 'saved-token', user: ADMIN_USER },
        encryptionAvailable: true
      }))
    });
    render(<App bridge={bridge} createApi={() => api} />);

    const user = userEvent.setup();
    await screen.findByText('513');
    // 放行 me() 校正产生的写盘
    for (const release of pendingSaves.splice(0)) release();
    await user.click(screen.getByRole('button', { name: '角色与账号' }));
    await screen.findByText('logger01');
    await user.click(screen.getByRole('button', { name: '编辑 manager' }));
    const dialog = await screen.findByRole('dialog', { name: '编辑账号「manager」' });
    await user.clear(within(dialog).getByLabelText('编辑显示名'));
    await user.type(within(dialog).getByLabelText('编辑显示名'), '新管理员');
    await user.click(within(dialog).getByRole('button', { name: '保存修改' }));
    await waitFor(() => expect(updateUser).toHaveBeenCalled());

    // 自改显示名触发的写盘仍挂起时退出登录
    await user.click(screen.getByRole('button', { name: '退出登录' }));
    await screen.findByRole('button', { name: '登录' });
    const clearCallsBefore = (bridge.clearSession as unknown as { mock: { calls: unknown[] } }).mock
      .calls.length;

    // 迟到的写盘此时才落地
    for (const release of pendingSaves.splice(0)) release();
    await waitFor(() =>
      expect(
        (bridge.clearSession as unknown as { mock: { calls: unknown[] } }).mock.calls.length
      ).toBeGreaterThan(clearCallsBefore)
    );

    const savedUsers = saveSession.mock.calls.map(
      ([arg]) => (arg as { user: { displayName: string } }).user.displayName
    );
    expect(savedUsers).toContain('新管理员');
    // 会话没有被复活：仍停留在登录页
    expect(screen.getByRole('button', { name: '登录' })).toBeInTheDocument();
  });

  it('admin（管理员）在角色与账号页只能管理录入员：看不到管理员的操作按钮', async () => {
    const api = createFakeApi({
      me: vi.fn(async () => ADMIN_USER),
      listUsers: vi.fn(async () => USERS_FIXTURE)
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
    expect(screen.getByText('管理员 · admin')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '角色与账号' }));
    await screen.findByText('logger01');

    // 管理员不能管理其它管理员，也不能管理老板
    expect(screen.queryByRole('button', { name: '删除 boss' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '删除 manager' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '停用 manager' })).not.toBeInTheDocument();
    // 管理员自己可编辑显示名与重置密码，但不能停用 / 删除自己
    expect(screen.getByRole('button', { name: '编辑 manager' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '重置密码 manager' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '删除 manager' })).not.toBeInTheDocument();
    // 可管理录入员
    expect(screen.getByRole('button', { name: '停用 logger01' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '删除 logger01' })).toBeInTheDocument();

    // 新增账号：管理员固定创建录入员
    await user.click(screen.getByRole('button', { name: /新增账号/ }));
    expect(screen.getByText('当前为管理员账号，可新增录入员账号。')).toBeInTheDocument();
    expect(screen.queryByLabelText('账号角色')).not.toBeInTheDocument();
  });

  it('并发的 me() 只有最后一次发起的结果生效：迟到的旧结果不会恢复已收回的管理权限', async () => {
    const pending: Array<{ resolve: (user: User) => void }> = [];
    const me = vi.fn(
      () =>
        new Promise<User>((resolve) => {
          pending.push({ resolve });
        })
    );
    const saveSession = vi.fn(async () => ({ persisted: true, encryptionAvailable: true }));
    const api = createFakeApi({ me });
    const bridge = mkBridge({
      saveSession,
      loadSession: vi.fn(async () => ({
        session: { token: 'saved-token', user: ADMIN_USER },
        encryptionAvailable: true
      }))
    });
    render(<App bridge={bridge} createApi={() => api} />);

    await screen.findByText('513');
    // 缓存会话是管理员：管理入口可见，重启后的第一次 me()（me#1）已发起并挂起
    expect(screen.getByRole('button', { name: '角色与账号' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '职工' })).toBeInTheDocument();
    await waitFor(() => expect(me).toHaveBeenCalledTimes(1));

    // 重新联网触发第二次 me()（me#2），两者并发在途
    fireEvent(window, new Event('online'));
    await waitFor(() => expect(me).toHaveBeenCalledTimes(2));

    // me#2（最后发起）先返回：账号已在别处被降级为录入员
    await act(async () => {
      pending[1]?.resolve({ ...ADMIN_USER, role: 'logger', permissions: [] });
    });
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: '角色与账号' })).not.toBeInTheDocument()
    );
    expect(screen.queryByRole('button', { name: '职工' })).not.toBeInTheDocument();
    await waitFor(() =>
      expect(saveSession).toHaveBeenCalledWith({
        token: 'saved-token',
        user: { ...ADMIN_USER, role: 'logger', permissions: [] }
      })
    );
    const savesBefore = saveSession.mock.calls.length;

    // me#1（更早发起、更晚返回）带回过期的 admin 资料：必须整单作废
    await act(async () => {
      pending[0]?.resolve(ADMIN_USER);
    });
    await act(async () => {
      await Promise.resolve();
    });

    // 管理入口仍然缺席，也绝不把过期的 admin 会话写回磁盘
    expect(screen.queryByRole('button', { name: '角色与账号' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '职工' })).not.toBeInTheDocument();
    expect(screen.getByText('录入员 · logger')).toBeInTheDocument();
    expect(saveSession.mock.calls.length).toBe(savesBefore);
    const savedUsers = (saveSession.mock.calls as unknown as Array<[{ user: User }]>).map(
      ([arg]) => arg.user
    );
    expect(savedUsers.every((saved) => saved.role === 'logger')).toBe(true);
  });

  it('admin 在账号页 401 后换 logger 登录，回退至首页而不暴露账号页', async () => {
    const api = createFakeApi({
      login: vi.fn(async () => mkLoginResult(LOGGER_USER)),
      me: vi.fn(async () => ADMIN_USER),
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
    await user.click(screen.getByRole('button', { name: '角色与账号' }));
    await user.click(await screen.findByRole('button', { name: '重新登录' }));
    await login(user);

    expect(await screen.findByRole('heading', { name: '首页' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: '角色与账号' })).not.toBeInTheDocument();
  });
});