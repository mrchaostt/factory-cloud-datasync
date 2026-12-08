import { beforeEach, expect, jest, test } from '@jest/globals';
import { fireEvent, render, waitFor, within } from '@testing-library/react-native';
import type { User, UserAccount } from '@factory-cloud-datasnyc/shared';
import { ManageScreen } from '../src/screens/ManageScreen';

const mockListUsers = jest.fn<() => Promise<UserAccount[]>>();
const mockChangePassword = jest.fn<(input: unknown) => Promise<void>>();
const mockCreateUser = jest.fn<(input: unknown) => Promise<UserAccount>>();
const mockUpdateUser = jest.fn<(id: string, input: unknown) => Promise<UserAccount>>();
const mockDeleteUser = jest.fn<(id: string) => Promise<void>>();
const mockResetUserPassword = jest.fn<(id: string, input: unknown) => Promise<void>>();

jest.mock('../src/api/client', () => ({
  apiClient: {
    listUsers: () => mockListUsers(),
    changePassword: (input: unknown) => mockChangePassword(input),
    createUser: (input: unknown) => mockCreateUser(input),
    updateUser: (id: string, input: unknown) => mockUpdateUser(id, input),
    deleteUser: (id: string) => mockDeleteUser(id),
    resetUserPassword: (id: string, input: unknown) => mockResetUserPassword(id, input),
  },
}));

jest.mock('@expo/vector-icons/Feather', () => {
  const React = require('react');
  const { View } = require('react-native');
  return function FeatherMock() {
    return React.createElement(View);
  };
});

const BOSS_USER: User = {
  id: 'u-boss',
  displayName: '陈老板',
  role: 'boss',
  permissions: [],
};

const ADMIN_USER: User = {
  id: 'u-admin',
  displayName: '李海燕',
  role: 'admin',
  permissions: [],
};

const BOSS_ACCOUNT: UserAccount = {
  id: 'u-boss',
  username: 'boss',
  displayName: '陈老板',
  role: 'boss',
  enabled: true,
  createdAt: new Date(2026, 9, 1, 8, 0, 0).toISOString(),
  permissions: [],
};

const ADMIN_ACCOUNT: UserAccount = {
  id: 'u-admin',
  username: 'admin1',
  displayName: '李海燕',
  role: 'admin',
  enabled: true,
  createdAt: new Date(2026, 9, 1, 8, 0, 0).toISOString(),
  permissions: [],
};

const LOGGER_ACCOUNT: UserAccount = {
  id: 'u-logger',
  username: 'logger1',
  displayName: '张录入',
  role: 'logger',
  enabled: true,
  createdAt: new Date(2026, 9, 1, 8, 0, 0).toISOString(),
  permissions: ['movements:write'],
};

const VIEWER_LOGGER_ACCOUNT: UserAccount = {
  id: 'u-viewer',
  username: 'viewer1',
  displayName: '王查看',
  role: 'logger',
  enabled: false,
  createdAt: new Date(2026, 9, 1, 8, 0, 0).toISOString(),
  permissions: [],
};

beforeEach(() => {
  mockListUsers.mockReset();
  mockChangePassword.mockReset();
  mockCreateUser.mockReset();
  mockUpdateUser.mockReset();
  mockDeleteUser.mockReset();
  mockResetUserPassword.mockReset();
  mockListUsers.mockResolvedValue([BOSS_ACCOUNT, ADMIN_ACCOUNT, LOGGER_ACCOUNT, VIEWER_LOGGER_ACCOUNT]);
  mockChangePassword.mockResolvedValue(undefined);
  mockCreateUser.mockImplementation(async (input) => {
    const body = input as { username: string; displayName: string; role: 'admin' | 'logger' };
    return {
      ...LOGGER_ACCOUNT,
      id: 'u-created',
      username: body.username,
      displayName: body.displayName,
      role: body.role,
      permissions: [],
    };
  });
  mockUpdateUser.mockImplementation(async (id, input) => {
    const patch = input as Partial<UserAccount>;
    const base = [BOSS_ACCOUNT, ADMIN_ACCOUNT, LOGGER_ACCOUNT, VIEWER_LOGGER_ACCOUNT].find(
      (account) => account.id === id,
    ) ?? LOGGER_ACCOUNT;
    return { ...base, ...patch, permissions: patch.permissions ?? base.permissions };
  });
  mockDeleteUser.mockResolvedValue(undefined);
  mockResetUserPassword.mockResolvedValue(undefined);
});

function renderManage(currentUser: User, onSignedOut = jest.fn(), onCurrentUserUpdated = jest.fn()) {
  return render(
    <ManageScreen
      currentUser={currentUser}
      onSessionExpired={jest.fn()}
      onSignedOut={onSignedOut}
      onCurrentUserUpdated={onCurrentUserUpdated}
    />,
  );
}

test('老板视角：角色徽标、权限摘要与可管理范围', async () => {
  const view = await renderManage(BOSS_USER);
  await view.findByText('张录入');

  const bossCard = view.getByTestId('user-account-boss');
  const adminCard = view.getByTestId('user-account-admin1');
  const loggerCard = view.getByTestId('user-account-logger1');

  expect(within(bossCard).getByText('老板 boss')).toBeTruthy();
  expect(within(adminCard).getByText('管理员 admin')).toBeTruthy();
  expect(within(loggerCard).getByText('录入员 logger')).toBeTruthy();

  expect(view.getByTestId('permissions-boss').props.children).toEqual([
    '权限：',
    '全部权限 · 可管理管理员',
  ]);
  expect(view.getByTestId('permissions-admin1').props.children).toEqual([
    '权限：',
    '全部业务权限',
  ]);
  expect(view.getByTestId('permissions-logger1').props.children).toEqual(['权限：', '流水写入']);
  expect(view.getByTestId('permissions-viewer1').props.children).toEqual(['权限：', '仅查看']);

  // 老板可编辑自己与他人，但不可停用/删除自己
  expect(within(bossCard).getByTestId('edit-user-boss')).toBeTruthy();
  expect(within(bossCard).queryByTestId('toggle-enabled-boss')).toBeNull();
  expect(within(bossCard).queryByTestId('delete-user-boss')).toBeNull();
  // 老板可管理管理员
  expect(within(adminCard).getByTestId('edit-user-admin1')).toBeTruthy();
  expect(within(adminCard).getByTestId('toggle-enabled-admin1')).toBeTruthy();
  expect(within(adminCard).getByTestId('delete-user-admin1')).toBeTruthy();
  expect(within(adminCard).getByTestId('reset-password-admin1')).toBeTruthy();
  expect(within(loggerCard).getByTestId('edit-user-logger1')).toBeTruthy();
  expect(within(loggerCard).getByTestId('delete-user-logger1')).toBeTruthy();
});

test('管理员视角：不可编辑/停用/删除老板，也不可编辑或重置管理员', async () => {
  const view = await renderManage(ADMIN_USER);
  await view.findByText('张录入');

  const bossCard = view.getByTestId('user-account-boss');
  const selfCard = view.getByTestId('user-account-admin1');
  const loggerCard = view.getByTestId('user-account-logger1');

  // 老板完全不可操作
  expect(within(bossCard).queryByTestId('edit-user-boss')).toBeNull();
  expect(within(bossCard).queryByTestId('reset-password-boss')).toBeNull();
  expect(within(bossCard).queryByTestId('toggle-enabled-boss')).toBeNull();
  expect(within(bossCard).queryByTestId('delete-user-boss')).toBeNull();

  // 管理员可编辑/重置自己，但不可停用/删除自己
  expect(within(selfCard).getByTestId('edit-user-admin1')).toBeTruthy();
  expect(within(selfCard).getByTestId('reset-password-admin1')).toBeTruthy();
  expect(within(selfCard).queryByTestId('toggle-enabled-admin1')).toBeNull();
  expect(within(selfCard).queryByTestId('delete-user-admin1')).toBeNull();

  // 管理员可管理录入员
  expect(within(loggerCard).getByTestId('edit-user-logger1')).toBeTruthy();
  expect(within(loggerCard).getByTestId('toggle-enabled-logger1')).toBeTruthy();
  expect(within(loggerCard).getByTestId('delete-user-logger1')).toBeTruthy();
});

test('老板编辑自己的显示名：只提交 displayName 并回传当前用户', async () => {
  const onCurrentUserUpdated = jest.fn();
  const view = await renderManage(BOSS_USER, jest.fn(), onCurrentUserUpdated);
  await view.findByText('张录入');

  await fireEvent.press(view.getByTestId('edit-user-boss'));
  const modal = view.getByTestId('manage-edit-modal');
  // 老板编辑自己：不可改自身角色，也不显示权限开关
  expect(within(modal).queryByTestId('edit-role-admin')).toBeNull();
  expect(within(modal).queryByTestId('edit-permission-movements-write')).toBeNull();
  await fireEvent.changeText(within(modal).getByLabelText('编辑显示名'), '陈总裁');
  await fireEvent.press(view.getByTestId('manage-confirm-edit'));

  await waitFor(() =>
    expect(mockUpdateUser).toHaveBeenCalledWith('u-boss', { displayName: '陈总裁' }),
  );
  expect(onCurrentUserUpdated).toHaveBeenCalledWith(
    expect.objectContaining({ id: 'u-boss', displayName: '陈总裁' }),
  );
  expect(await view.findByText('账号 boss 已保存。')).toBeTruthy();
});

test('管理员编辑自己的显示名：只提交 displayName，不携带角色与权限', async () => {
  const onCurrentUserUpdated = jest.fn();
  const view = await renderManage(ADMIN_USER, jest.fn(), onCurrentUserUpdated);
  await view.findByText('张录入');

  await fireEvent.press(view.getByTestId('edit-user-admin1'));
  await fireEvent.changeText(view.getByLabelText('编辑显示名'), '李经理');
  await fireEvent.press(view.getByTestId('manage-confirm-edit'));

  await waitFor(() =>
    expect(mockUpdateUser).toHaveBeenCalledWith('u-admin', { displayName: '李经理' }),
  );
  expect(onCurrentUserUpdated).toHaveBeenCalledWith(
    expect.objectContaining({ id: 'u-admin', displayName: '李经理' }),
  );
});

test('管理员编辑录入员可以改名但不能改角色，仅可调整权限', async () => {
  const view = await renderManage(ADMIN_USER);
  await view.findByText('张录入');

  await fireEvent.press(view.getByTestId('edit-user-logger1'));
  const modal = view.getByTestId('manage-edit-modal');
  expect(within(modal).queryByTestId('edit-role-admin')).toBeNull();
  expect(within(modal).queryByTestId('edit-role-logger')).toBeNull();
  expect(within(modal).getByTestId('edit-permission-movements-write')).toBeTruthy();

  await fireEvent.changeText(within(modal).getByLabelText('编辑显示名'), '张三');
  await fireEvent.press(within(modal).getByTestId('edit-permission-workers-manage'));
  await fireEvent.press(view.getByTestId('manage-confirm-edit'));

  await waitFor(() =>
    expect(mockUpdateUser).toHaveBeenCalledWith('u-logger', {
      displayName: '张三',
      permissions: ['movements:write', 'workers:manage'],
    }),
  );
});

test('老板把录入员提升为管理员时只提交角色，不提交权限', async () => {
  const view = await renderManage(BOSS_USER);
  await view.findByText('张录入');

  await fireEvent.press(view.getByTestId('edit-user-logger1'));
  const modal = view.getByTestId('manage-edit-modal');
  await fireEvent.press(within(modal).getByTestId('edit-role-admin'));
  // 角色切换为管理员后，权限开关隐藏（管理员天然拥有全部业务权限）
  expect(within(modal).queryByTestId('edit-permission-workers-manage')).toBeNull();
  await fireEvent.press(view.getByTestId('manage-confirm-edit'));

  await waitFor(() =>
    expect(mockUpdateUser).toHaveBeenCalledWith('u-logger', {
      displayName: '张录入',
      role: 'admin',
    }),
  );
});

test('老板把管理员降为录入员时默认授予流水写入权限', async () => {
  const view = await renderManage(BOSS_USER);
  await view.findByText('张录入');

  await fireEvent.press(view.getByTestId('edit-user-admin1'));
  const modal = view.getByTestId('manage-edit-modal');
  await fireEvent.press(within(modal).getByTestId('edit-role-logger'));

  // 降级后权限开关出现，且默认勾选「流水写入」而不是「仅查看」
  expect(
    within(modal).getByTestId('edit-permission-movements-write').props.accessibilityState,
  ).toEqual(expect.objectContaining({ checked: true }));
  expect(
    within(modal).getByTestId('edit-permission-workers-manage').props.accessibilityState,
  ).toEqual(expect.objectContaining({ checked: false }));

  await fireEvent.press(view.getByTestId('manage-confirm-edit'));

  await waitFor(() =>
    expect(mockUpdateUser).toHaveBeenCalledWith('u-admin', {
      displayName: '李海燕',
      role: 'logger',
      permissions: ['movements:write'],
    }),
  );
});

test('录入员升为管理员再切回录入员时丢弃临时勾选，恢复原有权限', async () => {
  const view = await renderManage(BOSS_USER);
  await view.findByText('张录入');

  await fireEvent.press(view.getByTestId('edit-user-logger1'));
  const modal = view.getByTestId('manage-edit-modal');
  // 录入员原有权限只有 movements:write；先手动勾上 workers:manage
  await fireEvent.press(within(modal).getByTestId('edit-permission-workers-manage'));
  expect(
    within(modal).getByTestId('edit-permission-workers-manage').props.accessibilityState,
  ).toEqual(expect.objectContaining({ checked: true }));

  await fireEvent.press(within(modal).getByTestId('edit-role-admin'));
  expect(within(modal).queryByTestId('edit-permission-workers-manage')).toBeNull();
  await fireEvent.press(within(modal).getByTestId('edit-role-logger'));

  // 切回录入员时回到该账号原始权限，而不是沿用切换前的临时勾选
  expect(
    within(modal).getByTestId('edit-permission-movements-write').props.accessibilityState,
  ).toEqual(expect.objectContaining({ checked: true }));
  expect(
    within(modal).getByTestId('edit-permission-workers-manage').props.accessibilityState,
  ).toEqual(expect.objectContaining({ checked: false }));
});

test('老板编辑本人不会触发 onCurrentUserUpdated 以外的账号回传', async () => {
  const onCurrentUserUpdated = jest.fn();
  const view = await renderManage(BOSS_USER, jest.fn(), onCurrentUserUpdated);
  await view.findByText('张录入');

  await fireEvent.press(view.getByTestId('edit-user-logger1'));
  await fireEvent.press(view.getByTestId('manage-confirm-edit'));

  await waitFor(() => expect(mockUpdateUser).toHaveBeenCalled());
  expect(onCurrentUserUpdated).not.toHaveBeenCalled();
});

test('老板新增管理员：不传 permissions', async () => {
  const view = await renderManage(BOSS_USER);
  await view.findByText('张录入');
  await fireEvent.press(view.getByTestId('manage-add-user'));
  const modal = view.getByTestId('manage-create-modal');
  expect(within(modal).getByTestId('create-role-admin')).toBeTruthy();

  await fireEvent.press(within(modal).getByTestId('create-role-admin'));
  expect(within(modal).queryByTestId('create-permission-movements-write')).toBeNull();

  await fireEvent.changeText(view.getByLabelText('用户名'), 'admin2');
  await fireEvent.changeText(view.getByLabelText('显示名'), '赵管理');
  await fireEvent.changeText(view.getByLabelText('初始密码'), 'pass12');
  await fireEvent.press(view.getByTestId('manage-confirm-create'));

  await waitFor(() =>
    expect(mockCreateUser).toHaveBeenCalledWith({
      username: 'admin2',
      displayName: '赵管理',
      role: 'admin',
      password: 'pass12',
    }),
  );
});

test('老板新增录入员：默认流水写入，可追加职工管理', async () => {
  const view = await renderManage(BOSS_USER);
  await view.findByText('张录入');
  await fireEvent.press(view.getByTestId('manage-add-user'));
  const modal = view.getByTestId('manage-create-modal');

  expect(
    within(modal).getByTestId('create-permission-movements-write').props.accessibilityState,
  ).toEqual(expect.objectContaining({ checked: true }));
  expect(
    within(modal).getByTestId('create-permission-workers-manage').props.accessibilityState,
  ).toEqual(expect.objectContaining({ checked: false }));

  await fireEvent.press(within(modal).getByTestId('create-permission-workers-manage'));
  await fireEvent.changeText(view.getByLabelText('用户名'), 'logger2');
  await fireEvent.changeText(view.getByLabelText('显示名'), '王录入');
  await fireEvent.changeText(view.getByLabelText('初始密码'), 'pass12');
  await fireEvent.press(view.getByTestId('manage-confirm-create'));

  await waitFor(() =>
    expect(mockCreateUser).toHaveBeenCalledWith({
      username: 'logger2',
      displayName: '王录入',
      role: 'logger',
      permissions: ['movements:write', 'workers:manage'],
      password: 'pass12',
    }),
  );
});

test('管理员新增账号固定为录入员，无角色选项', async () => {
  const view = await renderManage(ADMIN_USER);
  await view.findByText('张录入');
  await fireEvent.press(view.getByTestId('manage-add-user'));
  const modal = view.getByTestId('manage-create-modal');

  expect(within(modal).queryByTestId('create-role-admin')).toBeNull();
  expect(within(modal).getByText('角色：录入员 logger')).toBeTruthy();

  await fireEvent.changeText(view.getByLabelText('用户名'), 'logger2');
  await fireEvent.changeText(view.getByLabelText('显示名'), '王录入');
  await fireEvent.changeText(view.getByLabelText('初始密码'), 'pass12');
  await fireEvent.press(view.getByTestId('manage-confirm-create'));

  await waitFor(() =>
    expect(mockCreateUser).toHaveBeenCalledWith({
      username: 'logger2',
      displayName: '王录入',
      role: 'logger',
      permissions: ['movements:write'],
      password: 'pass12',
    }),
  );
});

test('编辑显示名为空时不提交', async () => {
  const view = await renderManage(BOSS_USER);
  await view.findByText('张录入');
  await fireEvent.press(view.getByTestId('edit-user-logger1'));
  await fireEvent.changeText(view.getByLabelText('编辑显示名'), '   ');
  await fireEvent.press(view.getByTestId('manage-confirm-edit'));

  expect(await view.findByText('请输入显示名。')).toBeTruthy();
  expect(mockUpdateUser).not.toHaveBeenCalled();
});

test('修改自己密码成功后清空会话并要求重新登录', async () => {
  const onSignedOut = jest.fn();
  const view = await renderManage(BOSS_USER, onSignedOut);
  await view.findByText('张录入');
  await fireEvent.changeText(view.getByLabelText('原密码'), 'oldpass123');
  await fireEvent.changeText(view.getByLabelText('新密码'), 'newpass123');
  await fireEvent.changeText(view.getByLabelText('确认新密码'), 'newpass123');
  await fireEvent.press(view.getByTestId('manage-change-password'));
  await waitFor(() =>
    expect(mockChangePassword).toHaveBeenCalledWith({
      currentPassword: 'oldpass123',
      newPassword: 'newpass123',
    }),
  );
  expect(onSignedOut).toHaveBeenCalledWith('密码已修改，请重新登录。');
});

test('新密码不足 6 位或两次不一致时不提交', async () => {
  const onSignedOut = jest.fn();
  const view = await renderManage(ADMIN_USER, onSignedOut);
  await view.findByText('张录入');
  await fireEvent.changeText(view.getByLabelText('原密码'), 'oldpass123');
  await fireEvent.changeText(view.getByLabelText('新密码'), '12345');
  await fireEvent.changeText(view.getByLabelText('确认新密码'), '12345');
  await fireEvent.press(view.getByTestId('manage-change-password'));
  expect(view.getByText('密码至少 6 位。')).toBeTruthy();

  await fireEvent.changeText(view.getByLabelText('新密码'), 'newpass123');
  await fireEvent.changeText(view.getByLabelText('确认新密码'), 'different123');
  await fireEvent.press(view.getByTestId('manage-change-password'));
  expect(view.getByText('两次输入的新密码不一致。')).toBeTruthy();
  expect(mockChangePassword).not.toHaveBeenCalled();
  expect(onSignedOut).not.toHaveBeenCalled();
});

test('重置录入员密码后提示对方需重新登录', async () => {
  const onSignedOut = jest.fn();
  const view = await renderManage(ADMIN_USER, onSignedOut);
  await view.findByText('张录入');
  await fireEvent.press(view.getByTestId('reset-password-logger1'));
  await fireEvent.changeText(view.getByLabelText('重置后的新密码'), 'tempPass123');
  await fireEvent.press(view.getByText('确认重置'));
  await waitFor(() =>
    expect(mockResetUserPassword).toHaveBeenCalledWith('u-logger', {
      newPassword: 'tempPass123',
    }),
  );
  expect(await view.findByText('密码已重置，对方需重新登录。')).toBeTruthy();
  expect(onSignedOut).not.toHaveBeenCalled();
});

test('重置自己的密码后直接退出并要求重新登录', async () => {
  const onSignedOut = jest.fn();
  const view = await renderManage(BOSS_USER, onSignedOut);
  await view.findByText('张录入');
  await fireEvent.press(view.getByTestId('reset-password-boss'));
  await fireEvent.changeText(view.getByLabelText('重置后的新密码'), 'ownerPass123');
  await fireEvent.press(view.getByText('确认重置'));
  await waitFor(() =>
    expect(mockResetUserPassword).toHaveBeenCalledWith('u-boss', {
      newPassword: 'ownerPass123',
    }),
  );
  expect(onSignedOut).toHaveBeenCalledWith('密码已重置，请重新登录。');
});

test('支持启停与二次确认删除账号', async () => {
  const view = await renderManage(BOSS_USER);
  await view.findByText('张录入');
  await fireEvent.press(view.getByTestId('toggle-enabled-logger1'));
  await waitFor(() =>
    expect(mockUpdateUser).toHaveBeenCalledWith('u-logger', { enabled: false }),
  );

  await fireEvent.press(view.getByTestId('delete-user-logger1'));
  const deleteModal = view.getByTestId('manage-delete-modal');
  await fireEvent.press(within(deleteModal).getByTestId('manage-confirm-delete'));
  await waitFor(() => expect(mockDeleteUser).toHaveBeenCalledWith('u-logger'));
  expect(await view.findByText('账号 logger1 已删除。')).toBeTruthy();
});

test('退出登录清空当前会话', async () => {
  const onSignedOut = jest.fn();
  const view = await renderManage(BOSS_USER, onSignedOut);
  await view.findByText('张录入');
  await fireEvent.press(view.getByTestId('manage-logout'));
  expect(onSignedOut).toHaveBeenCalledWith(null);
});
