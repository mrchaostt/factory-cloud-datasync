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

const CURRENT_USER: User = { id: 'u-admin', displayName: '李海燕', role: 'admin' };

const OWNER_ACCOUNT: UserAccount = {
  id: 'u-admin',
  username: 'owner',
  displayName: '李海燕',
  role: 'admin',
  enabled: true,
  createdAt: new Date(2026, 9, 1, 8, 0, 0).toISOString(),
};

const LOGGER_ACCOUNT: UserAccount = {
  id: 'u-logger',
  username: 'logger1',
  displayName: '张录入',
  role: 'logger',
  enabled: true,
  createdAt: new Date(2026, 9, 1, 8, 0, 0).toISOString(),
};

beforeEach(() => {
  mockListUsers.mockReset();
  mockChangePassword.mockReset();
  mockCreateUser.mockReset();
  mockUpdateUser.mockReset();
  mockDeleteUser.mockReset();
  mockResetUserPassword.mockReset();
  mockListUsers.mockResolvedValue([OWNER_ACCOUNT, LOGGER_ACCOUNT]);
  mockChangePassword.mockResolvedValue(undefined);
  mockCreateUser.mockResolvedValue({
    ...LOGGER_ACCOUNT,
    id: 'u-logger-2',
    username: 'logger2',
    displayName: '王录入',
  });
  mockUpdateUser.mockImplementation(async (id) => ({
    ...(id === 'u-logger' ? LOGGER_ACCOUNT : OWNER_ACCOUNT),
  }));
  mockDeleteUser.mockResolvedValue(undefined);
  mockResetUserPassword.mockResolvedValue(undefined);
});

function renderManage(onSignedOut = jest.fn()) {
  return render(
    <ManageScreen
      currentUser={CURRENT_USER}
      onSessionExpired={jest.fn()}
      onSignedOut={onSignedOut}
    />,
  );
}

test('管理页展示当前老板账号与全部账号的角色、启停状态，且无切换角色按钮、老板无停用/删除按钮', async () => {
  const view = await renderManage();
  expect(await view.findByText('张录入')).toBeTruthy();
  const ownerCard = view.getByTestId('user-account-owner');
  const loggerCard = view.getByTestId('user-account-logger1');
  expect(within(ownerCard).getByText('老板 admin')).toBeTruthy();
  expect(within(loggerCard).getByText('录入员 logger')).toBeTruthy();
  expect(within(ownerCard).getByText('当前登录账号')).toBeTruthy();
  expect(within(loggerCard).getAllByText('启用').length).toBeGreaterThan(0);
  expect(view.queryByText('改为老板')).toBeNull();
  expect(view.queryByText('改为录入员')).toBeNull();
  expect(within(ownerCard).queryByTestId('toggle-enabled-owner')).toBeNull();
  expect(within(ownerCard).queryByTestId('delete-user-owner')).toBeNull();
  expect(within(loggerCard).getByTestId('toggle-enabled-logger1')).toBeTruthy();
  expect(within(loggerCard).getByTestId('delete-user-logger1')).toBeTruthy();
  expect(view.queryByText('密码已修改，请重新登录。')).toBeNull();
});

test('修改自己密码成功后清空会话并要求重新登录', async () => {
  const onSignedOut = jest.fn();
  const view = await renderManage(onSignedOut);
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
  const view = await renderManage(onSignedOut);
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

test('老板可为录入员重置密码，成功后提示对方需重新登录', async () => {
  const onSignedOut = jest.fn();
  const view = await renderManage(onSignedOut);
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
  const view = await renderManage(onSignedOut);
  await view.findByText('张录入');
  await fireEvent.press(view.getByTestId('reset-password-owner'));
  await fireEvent.changeText(view.getByLabelText('重置后的新密码'), 'ownerPass123');
  await fireEvent.press(view.getByText('确认重置'));
  await waitFor(() =>
    expect(mockResetUserPassword).toHaveBeenCalledWith('u-admin', {
      newPassword: 'ownerPass123',
    }),
  );
  expect(onSignedOut).toHaveBeenCalledWith('密码已重置，请重新登录。');
});

test('支持启停与二次确认删除录入员账号', async () => {
  const view = await renderManage();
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

test('新增账号固定为录入员 logger，不提供老板选项', async () => {
  const view = await renderManage();
  await view.findByText('张录入');
  await fireEvent.press(view.getByTestId('manage-add-user'));
  const modal = view.getByTestId('manage-create-modal');
  expect(within(modal).getByText('仅可新增录入员账号，老板账号唯一。')).toBeTruthy();
  expect(within(modal).queryByTestId('create-role-admin')).toBeNull();
  await fireEvent.changeText(view.getByLabelText('用户名'), 'logger2');
  await fireEvent.changeText(view.getByLabelText('显示名'), '王录入');
  await fireEvent.changeText(view.getByLabelText('初始密码'), 'pass12');
  await fireEvent.press(view.getByText('创建账号'));
  await waitFor(() =>
    expect(mockCreateUser).toHaveBeenCalledWith({
      username: 'logger2',
      displayName: '王录入',
      role: 'logger',
      password: 'pass12',
    }),
  );
  expect(await view.findByText('账号 logger2 已创建。')).toBeTruthy();
});

test('退出登录清空当前会话', async () => {
  const onSignedOut = jest.fn();
  const view = await renderManage(onSignedOut);
  await view.findByText('张录入');
  await fireEvent.press(view.getByTestId('manage-logout'));
  expect(onSignedOut).toHaveBeenCalledWith(null);
});
