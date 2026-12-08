import { describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AccountsPage } from '../src/pages/AccountsPage';
import { ToastProvider } from '../src/components/Toast';
import type { DesktopApi } from '../src/lib/api-context';
import { ApiError, type Permission, type User, type UserAccount } from '@factory-cloud-datasnyc/shared';
import {
  ADMIN_USER,
  BOSS_USER,
  LOGGER_USER,
  createFakeApi,
  mkUserAccount,
  pageProps,
  renderWithApi
} from './helpers';

const BOSS_ACCOUNT: UserAccount = mkUserAccount('u-boss', 'boss', {
  displayName: '陈老板',
  role: 'boss',
  permissions: []
});

const ADMIN_ACCOUNT: UserAccount = mkUserAccount('u-admin', 'manager', {
  displayName: '管理员',
  role: 'admin',
  permissions: []
});

const LOGGER_ACCOUNT: UserAccount = mkUserAccount('u-logger', 'logger01', {
  displayName: '王建国',
  role: 'logger',
  permissions: ['movements:write']
});

const READONLY_LOGGER_ACCOUNT: UserAccount = mkUserAccount('u-readonly', 'viewer01', {
  displayName: '只读员',
  role: 'logger',
  permissions: []
});

function setup(
  currentUser: User,
  users: UserAccount[],
  overrides: Partial<DesktopApi> = {}
) {
  const api = createFakeApi({
    listUsers: vi.fn(async () => users),
    ...overrides
  });
  const onCurrentUserUpdated = vi.fn();
  renderWithApi(
    <ToastProvider>
      <AccountsPage
        {...pageProps}
        currentUser={currentUser}
        onCurrentUserUpdated={onCurrentUserUpdated}
      />
    </ToastProvider>,
    api
  );
  return { api, onCurrentUserUpdated };
}

describe('AccountsPage · 列表与权限摘要', () => {
  it('展示用户名 / 显示名 / 角色 / 权限 / 状态 / 创建时间 / 操作列', async () => {
    setup(BOSS_USER, [BOSS_ACCOUNT, ADMIN_ACCOUNT, LOGGER_ACCOUNT, READONLY_LOGGER_ACCOUNT]);
    expect(await screen.findByText('logger01')).toBeInTheDocument();

    for (const header of ['用户名', '显示名', '角色', '权限', '状态', '创建时间', '操作']) {
      expect(screen.getByRole('columnheader', { name: header })).toBeInTheDocument();
    }

    expect(screen.getByText('老板 boss')).toBeInTheDocument();
    expect(screen.getByText('管理员 admin')).toBeInTheDocument();
    expect(screen.getAllByText('录入员 logger')).toHaveLength(2);

    expect(screen.getByText('全部权限 + 管理管理员')).toBeInTheDocument();
    expect(screen.getByText('全部业务权限')).toBeInTheDocument();
    expect(screen.getByText('流水写入')).toBeInTheDocument();
    expect(screen.getByText('仅查看')).toBeInTheDocument();
  });

  it('录入员权限按项渲染标签，多名录入员不会串号', async () => {
    setup(BOSS_USER, [
      BOSS_ACCOUNT,
      LOGGER_ACCOUNT,
      mkUserAccount('u-both', 'logger02', {
        displayName: '双权限',
        permissions: ['movements:write', 'workers:manage']
      })
    ]);
    await screen.findByText('logger02');
    const row = screen.getByText('logger02').closest('tr') as HTMLElement;
    expect(within(row).getByText('流水写入')).toBeInTheDocument();
    expect(within(row).getByText('职工管理')).toBeInTheDocument();
  });

  it('列表加载 401 时提示重新登录并回调', async () => {
    const onRequireLogin = vi.fn();
    const api = createFakeApi({
      listUsers: vi.fn(async () => {
        throw new ApiError('UNAUTHORIZED', '登录已过期，请重新登录。');
      })
    });
    renderWithApi(
      <ToastProvider>
        <AccountsPage
          {...pageProps}
          onRequireLogin={onRequireLogin}
          currentUser={BOSS_USER}
        />
      </ToastProvider>,
      api
    );
    expect(await screen.findByText('登录已过期')).toBeInTheDocument();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: '重新登录' }));
    expect(onRequireLogin).toHaveBeenCalledTimes(1);
  });
});

describe('AccountsPage · 行内按钮按共享 helper 显隐', () => {
  it('boss 自己：有编辑与重置密码，无停用 / 删除；可管理管理员与录入员', async () => {
    setup(BOSS_USER, [BOSS_ACCOUNT, ADMIN_ACCOUNT, LOGGER_ACCOUNT]);
    await screen.findByText('boss');

    expect(screen.getByRole('button', { name: '编辑 boss' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '重置密码 boss' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '停用 boss' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '删除 boss' })).not.toBeInTheDocument();

    for (const username of ['manager', 'logger01']) {
      expect(screen.getByRole('button', { name: `编辑 ${username}` })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: `重置密码 ${username}` })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: `停用 ${username}` })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: `删除 ${username}` })).toBeInTheDocument();
    }
  });

  it('管理员：只能编辑 / 重置自己，可管理录入员，不能动老板与其它管理员', async () => {
    setup(ADMIN_USER, [BOSS_ACCOUNT, ADMIN_ACCOUNT, LOGGER_ACCOUNT]);
    await screen.findByText('manager');

    expect(screen.getByRole('button', { name: '编辑 manager' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '重置密码 manager' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '停用 manager' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '删除 manager' })).not.toBeInTheDocument();

    expect(screen.queryByRole('button', { name: '编辑 boss' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '重置密码 boss' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '停用 boss' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '删除 boss' })).not.toBeInTheDocument();

    expect(screen.getByRole('button', { name: '编辑 logger01' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '停用 logger01' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '删除 logger01' })).toBeInTheDocument();
  });
});

describe('AccountsPage · 编辑账号', () => {
  it('boss 编辑自己的显示名：提交仅 displayName 并回调 onCurrentUserUpdated', async () => {
    const updated = mkUserAccount('u-boss', 'boss', {
      displayName: '陈总',
      role: 'boss',
      permissions: []
    });
    const updateUser = vi.fn(async () => updated);
    const { onCurrentUserUpdated } = setup(BOSS_USER, [BOSS_ACCOUNT], { updateUser });
    await screen.findByText('boss');

    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: '编辑 boss' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('编辑账号「boss」')).toBeInTheDocument();
    // 编辑自己的账号不可改角色 / 权限，只提交 displayName
    expect(within(dialog).queryByLabelText('编辑账号角色')).not.toBeInTheDocument();
    const displayInput = within(dialog).getByLabelText('编辑显示名');
    await user.clear(displayInput);
    await user.type(displayInput, '陈总');
    await user.click(within(dialog).getByRole('button', { name: '保存修改' }));

    await waitFor(() => expect(updateUser).toHaveBeenCalledWith('u-boss', { displayName: '陈总' }));
    expect(onCurrentUserUpdated).toHaveBeenCalledWith(updated);
  });

  it('boss 编辑管理员：角色下拉默认为管理员且不展示权限勾选，提交 role', async () => {
    const updateUser = vi.fn(async () =>
      mkUserAccount('u-admin', 'manager', { displayName: '管理员甲', role: 'admin', permissions: [] })
    );
    setup(BOSS_USER, [ADMIN_ACCOUNT], { updateUser });
    await screen.findByText('manager');

    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: '编辑 manager' }));
    const dialog = await screen.findByRole('dialog');

    const roleSelect = within(dialog).getByLabelText('编辑账号角色') as HTMLSelectElement;
    expect(roleSelect.value).toBe('admin');
    expect(screen.queryByLabelText('编辑权限 流水写入')).not.toBeInTheDocument();
    expect(within(dialog).getByText(/管理员默认拥有全部业务权限/)).toBeInTheDocument();

    const displayInput = within(dialog).getByLabelText('编辑显示名');
    await user.clear(displayInput);
    await user.type(displayInput, '管理员甲');
    await user.click(within(dialog).getByRole('button', { name: '保存修改' }));

    await waitFor(() =>
      expect(updateUser).toHaveBeenCalledWith('u-admin', {
        displayName: '管理员甲',
        role: 'admin'
      })
    );
  });

  it('boss 编辑录入员：勾选权限并按项覆盖提交，可为空数组（仅查看）', async () => {
    const updateUser = vi.fn(async () =>
      mkUserAccount('u-logger', 'logger01', {
        displayName: '王建国',
        role: 'logger',
        permissions: ['workers:manage']
      })
    );
    setup(BOSS_USER, [LOGGER_ACCOUNT], { updateUser });
    await screen.findByText('logger01');

    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: '编辑 logger01' }));
    const dialog = await screen.findByRole('dialog');

    const movements = within(dialog).getByLabelText('编辑权限 流水写入') as HTMLInputElement;
    const workers = within(dialog).getByLabelText('编辑权限 职工管理') as HTMLInputElement;
    expect(movements.checked).toBe(true);
    expect(workers.checked).toBe(false);

    await user.click(movements); // 取消流水写入
    await user.click(workers); // 勾选职工管理
    await user.click(within(dialog).getByRole('button', { name: '保存修改' }));

    await waitFor(() =>
      expect(updateUser).toHaveBeenCalledWith('u-logger', {
        displayName: '王建国',
        role: 'logger',
        permissions: ['workers:manage']
      })
    );
  });

  it('管理员编辑录入员：不能改角色，但可按项调整录入员权限', async () => {
    const updateUser = vi.fn(async () =>
      mkUserAccount('u-logger', 'logger01', {
        displayName: '王建国（改）',
        role: 'logger',
        permissions: ['movements:write', 'workers:manage']
      })
    );
    setup(ADMIN_USER, [ADMIN_ACCOUNT, LOGGER_ACCOUNT], { updateUser });
    await screen.findByText('logger01');

    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: '编辑 logger01' }));
    const dialog = await screen.findByRole('dialog');
    // 管理员不能调整角色，但目标仍是录入员，因此可调整权限
    expect(within(dialog).queryByLabelText('编辑账号角色')).not.toBeInTheDocument();
    const workers = within(dialog).getByLabelText('编辑权限 职工管理') as HTMLInputElement;
    expect(workers.checked).toBe(false);

    const displayInput = within(dialog).getByLabelText('编辑显示名');
    await user.clear(displayInput);
    await user.type(displayInput, '王建国（改）');
    await user.click(workers);
    await user.click(within(dialog).getByRole('button', { name: '保存修改' }));

    await waitFor(() =>
      expect(updateUser).toHaveBeenCalledWith('u-logger', {
        displayName: '王建国（改）',
        permissions: ['movements:write', 'workers:manage']
      })
    );
  });

  it('boss 把管理员降级为录入员：权限默认勾选「流水写入」并按该权限提交', async () => {
    const updateUser = vi.fn(async () =>
      mkUserAccount('u-admin', 'manager', {
        displayName: '管理员',
        role: 'logger',
        permissions: ['movements:write']
      })
    );
    setup(BOSS_USER, [ADMIN_ACCOUNT], { updateUser });
    await screen.findByText('manager');

    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: '编辑 manager' }));
    const dialog = await screen.findByRole('dialog');

    const roleSelect = within(dialog).getByLabelText('编辑账号角色') as HTMLSelectElement;
    expect(roleSelect.value).toBe('admin');
    expect(within(dialog).queryByLabelText('编辑权限 流水写入')).not.toBeInTheDocument();

    await user.selectOptions(roleSelect, 'logger');

    // 降级后权限区出现，且默认勾选「流水写入」，不会变成只读账号
    const movements = within(dialog).getByLabelText('编辑权限 流水写入') as HTMLInputElement;
    expect(movements.checked).toBe(true);
    expect((within(dialog).getByLabelText('编辑权限 职工管理') as HTMLInputElement).checked).toBe(
      false
    );

    await user.click(within(dialog).getByRole('button', { name: '保存修改' }));
    await waitFor(() =>
      expect(updateUser).toHaveBeenCalledWith('u-admin', {
        displayName: '管理员',
        role: 'logger',
        permissions: ['movements:write']
      })
    );
  });

  it('boss 把管理员降级后再提升回管理员：不提交 permissions', async () => {
    const updateUser = vi.fn(async () =>
      mkUserAccount('u-admin', 'manager', {
        displayName: '管理员',
        role: 'admin',
        permissions: []
      })
    );
    setup(BOSS_USER, [ADMIN_ACCOUNT], { updateUser });
    await screen.findByText('manager');

    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: '编辑 manager' }));
    const dialog = await screen.findByRole('dialog');
    const roleSelect = within(dialog).getByLabelText('编辑账号角色') as HTMLSelectElement;

    await user.selectOptions(roleSelect, 'logger');
    await user.selectOptions(roleSelect, 'admin');
    expect(within(dialog).queryByLabelText('编辑权限 流水写入')).not.toBeInTheDocument();

    await user.click(within(dialog).getByRole('button', { name: '保存修改' }));
    await waitFor(() =>
      expect(updateUser).toHaveBeenCalledWith('u-admin', {
        displayName: '管理员',
        role: 'admin'
      })
    );
  });

  it('编辑显示名为空时拦截且不发请求', async () => {
    const updateUser = vi.fn(async () => LOGGER_ACCOUNT);
    setup(BOSS_USER, [LOGGER_ACCOUNT], { updateUser });
    await screen.findByText('logger01');

    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: '编辑 logger01' }));
    const dialog = await screen.findByRole('dialog');
    await user.clear(within(dialog).getByLabelText('编辑显示名'));
    await user.click(within(dialog).getByRole('button', { name: '保存修改' }));

    expect(await screen.findByText('请输入显示名。')).toBeInTheDocument();
    expect(updateUser).not.toHaveBeenCalled();
  });
});

describe('AccountsPage · 新增账号', () => {
  it('boss 新增管理员：不提交 permissions，仅断言 role', async () => {
    const createUser = vi.fn(async (input: {
      username: string;
      displayName: string;
      role?: 'admin' | 'logger';
      permissions?: string[];
      password: string;
    }) =>
      mkUserAccount('u-new', input.username, {
        displayName: input.displayName,
        role: input.role ?? 'logger',
        permissions: (input.permissions ?? []) as Permission[]
      })
    );
    setup(BOSS_USER, [BOSS_ACCOUNT], { createUser });
    await screen.findByText('boss');

    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /新增账号/ }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText('用户名'), 'manager2');
    await user.type(within(dialog).getByLabelText('显示名'), '管理员二号');
    await user.selectOptions(within(dialog).getByLabelText('账号角色'), 'admin');
    // 选管理员后不显示权限勾选
    expect(within(dialog).queryByLabelText('流水写入')).not.toBeInTheDocument();
    expect(within(dialog).getByText(/管理员默认拥有全部业务权限/)).toBeInTheDocument();
    await user.type(within(dialog).getByLabelText('初始密码'), 'abc123');
    await user.click(within(dialog).getByRole('button', { name: '确认新增' }));

    await waitFor(() =>
      expect(createUser).toHaveBeenCalledWith({
        username: 'manager2',
        displayName: '管理员二号',
        role: 'admin',
        password: 'abc123'
      })
    );
  });

  it('boss 新增录入员：默认勾选流水写入，可追加职工管理', async () => {
    const createUser = vi.fn(async (input: {
      username: string;
      displayName: string;
      role?: 'admin' | 'logger';
      permissions?: string[];
      password: string;
    }) =>
      mkUserAccount('u-new', input.username, {
        displayName: input.displayName,
        role: input.role ?? 'logger',
        permissions: (input.permissions ?? []) as Permission[]
      })
    );
    setup(BOSS_USER, [BOSS_ACCOUNT], { createUser });
    await screen.findByText('boss');

    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /新增账号/ }));
    const dialog = await screen.findByRole('dialog');
    expect((within(dialog).getByLabelText('流水写入') as HTMLInputElement).checked).toBe(true);
    expect((within(dialog).getByLabelText('职工管理') as HTMLInputElement).checked).toBe(false);

    await user.type(within(dialog).getByLabelText('用户名'), 'logger02');
    await user.type(within(dialog).getByLabelText('显示名'), '李录入');
    await user.click(within(dialog).getByLabelText('职工管理'));
    await user.type(within(dialog).getByLabelText('初始密码'), 'abc123');
    await user.click(within(dialog).getByRole('button', { name: '确认新增' }));

    await waitFor(() =>
      expect(createUser).toHaveBeenCalledWith({
        username: 'logger02',
        displayName: '李录入',
        role: 'logger',
        permissions: ['movements:write', 'workers:manage'],
        password: 'abc123'
      })
    );
  });

  it('管理员新增账号：固定录入员、无角色下拉，提示固定文案', async () => {
    const createUser = vi.fn(async (input: { username: string; displayName: string }) =>
      mkUserAccount('u-new', input.username, {
        displayName: input.displayName,
        role: 'logger',
        permissions: ['movements:write']
      })
    );
    setup(ADMIN_USER, [ADMIN_ACCOUNT], { createUser });
    await screen.findByText('manager');

    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /新增账号/ }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('当前为管理员账号，可新增录入员账号。')).toBeInTheDocument();
    expect(within(dialog).queryByLabelText('账号角色')).not.toBeInTheDocument();

    await user.type(within(dialog).getByLabelText('用户名'), 'logger03');
    await user.type(within(dialog).getByLabelText('显示名'), '新录入');
    await user.type(within(dialog).getByLabelText('初始密码'), 'abc123');
    await user.click(within(dialog).getByRole('button', { name: '确认新增' }));

    await waitFor(() =>
      expect(createUser).toHaveBeenCalledWith({
        username: 'logger03',
        displayName: '新录入',
        role: 'logger',
        permissions: ['movements:write'],
        password: 'abc123'
      })
    );
  });
});

describe('AccountsPage · 启停 / 删除 / 权限边界', () => {
  it('停用录入员后再启用会以取反后的 enabled 提交', async () => {
    const updateUser = vi.fn(async () => mkUserAccount('u-logger', 'logger01', { enabled: false }));
    setup(BOSS_USER, [LOGGER_ACCOUNT], { updateUser });
    await screen.findByText('logger01');

    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: '停用 logger01' }));
    await waitFor(() =>
      expect(updateUser).toHaveBeenCalledWith('u-logger', { enabled: false })
    );
  });

  it('删除录入员需二次确认后才调用接口', async () => {
    const deleteUser = vi.fn(async () => undefined);
    setup(BOSS_USER, [LOGGER_ACCOUNT], { deleteUser });
    await screen.findByText('logger01');

    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: '删除 logger01' }));
    expect(
      await screen.findByRole('dialog', { name: '删除录入员「logger01」？' })
    ).toBeInTheDocument();
    expect(deleteUser).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: '确认删除' }));
    await waitFor(() => expect(deleteUser).toHaveBeenCalledWith('u-logger'));
  });

  it('没有权限的行不渲染编辑 / 停用 / 删除按钮（boss 目标对管理员）', async () => {
    setup(ADMIN_USER, [BOSS_ACCOUNT]);
    await screen.findByText('boss');
    expect(screen.queryByRole('button', { name: '编辑 boss' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '停用 boss' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '删除 boss' })).not.toBeInTheDocument();
  });

  it('录入员（非管理角色）不会渲染任何管理按钮，但仍能查看列表', async () => {
    setup(LOGGER_USER, [BOSS_ACCOUNT, LOGGER_ACCOUNT]);
    await screen.findByText('logger01');
    expect(screen.queryByRole('button', { name: '编辑 boss' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '编辑 logger01' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '删除 logger01' })).not.toBeInTheDocument();
  });
});
