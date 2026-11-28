import { beforeEach, expect, jest, test } from '@jest/globals';
import { fireEvent, render, waitFor, within } from '@testing-library/react-native';
import { ApiError } from '@factory-cloud-datasnyc/shared';
import type { User, UserAccount } from '@factory-cloud-datasnyc/shared';
import { ManageScreen } from '../src/screens/ManageScreen';

const mockListUsers = jest.fn<() => Promise<UserAccount[]>>();
const mockChangePassword = jest.fn<(input: unknown) => Promise<void>>();
const mockCreateUser = jest.fn<(input: unknown) => Promise<UserAccount>>();
const mockUpdateUser = jest.fn<(id: string, input: unknown) => Promise<UserAccount>>();
const mockResetUserPassword = jest.fn<(id: string, input: unknown) => Promise<void>>();

jest.mock('../src/api/client', () => ({
  apiClient: {
    listUsers: () => mockListUsers(),
    changePassword: (input: unknown) => mockChangePassword(input),
    createUser: (input: unknown) => mockCreateUser(input),
    updateUser: (id: string, input: unknown) => mockUpdateUser(id, input),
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

const CURRENT_USER: User = { id: 'u-viewer', displayName: '李海燕', role: 'viewer' };

const OWNER_ACCOUNT: UserAccount = {
  id: 'u-viewer',
  username: 'owner',
  displayName: '李海燕',
  role: 'viewer',
  enabled: true,
  createdAt: new Date(2026, 9, 1, 8, 0, 0).toISOString(),
};

const EDITOR_ACCOUNT: UserAccount = {
  id: 'u-editor',
  username: 'editor1',
  displayName: '张录入',
  role: 'editor',
  enabled: true,
  createdAt: new Date(2026, 9, 1, 8, 0, 0).toISOString(),
};

beforeEach(() => {
  mockListUsers.mockReset();
  mockChangePassword.mockReset();
  mockCreateUser.mockReset();
  mockUpdateUser.mockReset();
  mockResetUserPassword.mockReset();
  mockListUsers.mockResolvedValue([OWNER_ACCOUNT, EDITOR_ACCOUNT]);
  mockChangePassword.mockResolvedValue(undefined);
  mockCreateUser.mockResolvedValue({
    ...OWNER_ACCOUNT,
    id: 'u-viewer-2',
    username: 'owner2',
    displayName: '王老板',
  });
  mockUpdateUser.mockImplementation(async (id) => ({
    ...(id === 'u-editor' ? EDITOR_ACCOUNT : OWNER_ACCOUNT),
  }));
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

test('管理页展示当前老板账号与全部账号的角色、启停状态', async () => {
  const view = await renderManage();
  expect(await view.findByText('张录入')).toBeTruthy();
  const ownerCard = view.getByTestId('user-account-owner');
  const editorCard = view.getByTestId('user-account-editor1');
  expect(within(ownerCard).getByText('老板 viewer')).toBeTruthy();
  expect(within(editorCard).getByText('录入员 editor')).toBeTruthy();
  expect(within(ownerCard).getByText('当前登录账号')).toBeTruthy();
  expect(within(editorCard).getAllByText('启用').length).toBeGreaterThan(0);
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

test('新密码不足 8 位或两次不一致时不提交', async () => {
  const onSignedOut = jest.fn();
  const view = await renderManage(onSignedOut);
  await view.findByText('张录入');
  await fireEvent.changeText(view.getByLabelText('原密码'), 'oldpass123');
  await fireEvent.changeText(view.getByLabelText('新密码'), 'short');
  await fireEvent.changeText(view.getByLabelText('确认新密码'), 'short');
  await fireEvent.press(view.getByTestId('manage-change-password'));
  expect(view.getByText('密码至少 8 位。')).toBeTruthy();

  await fireEvent.changeText(view.getByLabelText('新密码'), 'newpass123');
  await fireEvent.changeText(view.getByLabelText('确认新密码'), 'different123');
  await fireEvent.press(view.getByTestId('manage-change-password'));
  expect(view.getByText('两次输入的新密码不一致。')).toBeTruthy();
  expect(mockChangePassword).not.toHaveBeenCalled();
  expect(onSignedOut).not.toHaveBeenCalled();
});

test('老板可为其他角色重置密码，成功后提示对方需重新登录', async () => {
  const onSignedOut = jest.fn();
  const view = await renderManage(onSignedOut);
  await view.findByText('张录入');
  await fireEvent.press(view.getByTestId('reset-password-editor1'));
  await fireEvent.changeText(view.getByLabelText('重置后的新密码'), 'tempPass123');
  await fireEvent.press(view.getByText('确认重置'));
  await waitFor(() =>
    expect(mockResetUserPassword).toHaveBeenCalledWith('u-editor', {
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
    expect(mockResetUserPassword).toHaveBeenCalledWith('u-viewer', {
      newPassword: 'ownerPass123',
    }),
  );
  expect(onSignedOut).toHaveBeenCalledWith('密码已重置，请重新登录。');
});

test('支持切换角色与启停账号', async () => {
  const view = await renderManage();
  await view.findByText('张录入');
  await fireEvent.press(view.getByTestId('toggle-role-editor1'));
  await waitFor(() =>
    expect(mockUpdateUser).toHaveBeenCalledWith('u-editor', { role: 'viewer' }),
  );
  await fireEvent.press(view.getByTestId('toggle-enabled-editor1'));
  await waitFor(() =>
    expect(mockUpdateUser).toHaveBeenCalledWith('u-editor', { enabled: false }),
  );
});

test('切换自己的角色后要求重新登录，避免界面身份与服务端权限不一致', async () => {
  const onSignedOut = jest.fn();
  const view = await renderManage(onSignedOut);
  await view.findByText('张录入');
  await fireEvent.press(view.getByTestId('toggle-role-owner'));
  await waitFor(() =>
    expect(mockUpdateUser).toHaveBeenCalledWith('u-viewer', { role: 'editor' }),
  );
  expect(onSignedOut).toHaveBeenCalledWith('账号角色已变更，请重新登录。');
});

test('服务端 400 拒绝停用最后一个老板账号时展示服务端文案', async () => {
  mockUpdateUser.mockReset();
  mockUpdateUser.mockRejectedValueOnce(
    new ApiError('VALIDATION_ERROR', '不能停用最后一个老板账号。'),
  );
  const view = await renderManage();
  await view.findByText('张录入');
  await fireEvent.press(view.getByTestId('toggle-enabled-owner'));
  expect(await view.findByText('不能停用最后一个老板账号。')).toBeTruthy();
  expect(view.getByText('操作失败')).toBeTruthy();
});

test('新增账号支持选择角色并调用 createUser', async () => {
  const view = await renderManage();
  await view.findByText('张录入');
  await fireEvent.press(view.getByTestId('manage-add-user'));
  await fireEvent.changeText(view.getByLabelText('用户名'), 'owner2');
  await fireEvent.changeText(view.getByLabelText('显示名'), '王老板');
  await fireEvent.changeText(view.getByLabelText('初始密码'), 'password123');
  await fireEvent.press(view.getByTestId('create-role-viewer'));
  await fireEvent.press(view.getByText('创建账号'));
  await waitFor(() =>
    expect(mockCreateUser).toHaveBeenCalledWith({
      username: 'owner2',
      displayName: '王老板',
      role: 'viewer',
      password: 'password123',
    }),
  );
  expect(await view.findByText('账号 owner2 已创建。')).toBeTruthy();
});

test('退出登录清空当前会话', async () => {
  const onSignedOut = jest.fn();
  const view = await renderManage(onSignedOut);
  await view.findByText('张录入');
  await fireEvent.press(view.getByTestId('manage-logout'));
  expect(onSignedOut).toHaveBeenCalledWith(null);
});
