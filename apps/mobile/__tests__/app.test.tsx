import { beforeEach, expect, jest, test } from '@jest/globals';
import { act, fireEvent, render, waitFor, within } from '@testing-library/react-native';
import { ApiError } from '@factory-cloud-datasnyc/shared';
import type { StatsToday, User, UserAccount } from '@factory-cloud-datasnyc/shared';
import App from '../App';
import {
  clearStoredSession,
  loadStoredSession,
  saveStoredSession,
} from '../src/auth/tokenStore';

const mockMe = jest.fn<() => Promise<User>>();
const mockStatsToday = jest.fn<() => Promise<StatsToday>>();
const mockListUsers = jest.fn<() => Promise<UserAccount[]>>();
const mockUpdateUser = jest.fn<(id: string, input: unknown) => Promise<UserAccount>>();

jest.mock('../src/api/client', () => ({
  apiClient: {
    me: () => mockMe(),
    statsToday: () => mockStatsToday(),
    listUsers: () => mockListUsers(),
    updateUser: (id: string, input: unknown) => mockUpdateUser(id, input),
  },
  setApiToken: jest.fn(),
}));

jest.mock('../src/auth/tokenStore', () => ({
  loadStoredSession: jest.fn(async () => ({
    session: {
      token: 'logger-token',
      user: {
        id: 'u-logger',
        displayName: '张录入',
        role: 'logger',
        permissions: ['movements:write'],
      },
    },
    persistent: true,
  })),
  saveStoredSession: jest.fn(async () => true),
  clearStoredSession: jest.fn(async () => undefined),
}));

jest.mock('../src/lib/excelDelivery', () => ({
  deliverExcelFile: jest.fn(async () => undefined),
}));

jest.mock('@expo/vector-icons/Feather', () => {
  const React = require('react');
  const { View } = require('react-native');
  return function FeatherMock() {
    return React.createElement(View);
  };
});

jest.mock('react-native-safe-area-context', () => {
  const React = require('react');
  const { View } = require('react-native');
  const insets = { top: 0, bottom: 0, left: 0, right: 0 };
  return {
    SafeAreaProvider: ({ children }: { children?: React.ReactNode }) =>
      React.createElement(View, null, children),
    SafeAreaView: ({ children, style }: { children?: React.ReactNode; style?: unknown }) =>
      React.createElement(View, { style }, children),
    useSafeAreaInsets: () => insets,
    useSafeAreaFrame: () => ({ x: 0, y: 0, width: 390, height: 844 }),
  };
});

const STATS: StatsToday = {
  date: '2026-11-27',
  in: { recordCount: 3, quantity: '513.000', weightKg: '1572.500' },
  out: { recordCount: 3, quantity: '126.000', weightKg: '243.600' },
};

const BOSS_USER: User = {
  id: 'u-boss',
  displayName: '陈老板',
  role: 'boss',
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

function storeBossSession() {
  jest.mocked(loadStoredSession).mockResolvedValueOnce({
    session: { token: 'boss-token', user: BOSS_USER },
    persistent: true,
  });
}

beforeEach(() => {
  mockMe.mockReset();
  mockStatsToday.mockReset();
  mockListUsers.mockReset();
  mockUpdateUser.mockReset();
  jest.mocked(loadStoredSession).mockReset();
  jest.mocked(saveStoredSession).mockClear();
  jest.mocked(clearStoredSession).mockClear();
  mockMe.mockResolvedValue(BOSS_USER);
  mockStatsToday.mockResolvedValue(STATS);
  mockListUsers.mockResolvedValue([BOSS_ACCOUNT]);
  mockUpdateUser.mockImplementation(async (id, input) => {
    const patch = input as Partial<UserAccount>;
    return { ...BOSS_ACCOUNT, id, ...patch };
  });
});

test('启动时发现缓存的 logger 会话会清除缓存并回到登录页', async () => {
  jest.mocked(loadStoredSession).mockResolvedValueOnce({
    session: {
      token: 'logger-token',
      user: {
        id: 'u-logger',
        displayName: '张录入',
        role: 'logger',
        permissions: ['movements:write'],
      },
    },
    persistent: true,
  });
  const view = await render(<App />);
  expect(await view.findByText('手机端仅限老板或管理员账号（boss / admin）登录。')).toBeTruthy();
  expect(await view.findByText('老板 / 管理员登录')).toBeTruthy();
  await waitFor(() => expect(jest.mocked(clearStoredSession)).toHaveBeenCalledTimes(1));
  expect(jest.mocked(loadStoredSession)).toHaveBeenCalledTimes(1);
  expect(mockMe).not.toHaveBeenCalled();
  expect(view.queryByText('今日入库')).toBeNull();
});

test('缓存会话恢复时调用 /auth/me 核对身份，并持久化最新资料', async () => {
  storeBossSession();
  const view = await render(<App />);
  await waitFor(() => expect(view.getByText('今日入库')).toBeTruthy());

  expect(mockMe).toHaveBeenCalledTimes(1);
  await waitFor(() =>
    expect(jest.mocked(saveStoredSession)).toHaveBeenCalledWith({
      token: 'boss-token',
      user: expect.objectContaining({ id: 'u-boss', displayName: '陈老板', role: 'boss' }),
    }),
  );
  expect(jest.mocked(clearStoredSession)).not.toHaveBeenCalled();
});

test('服务端返回更新后的显示名时同步界面并写回会话', async () => {
  storeBossSession();
  mockMe.mockResolvedValueOnce({ ...BOSS_USER, displayName: '陈总裁' });
  const view = await render(<App />);
  await waitFor(() => expect(view.getByText('今日入库')).toBeTruthy());

  await fireEvent.press(view.getByLabelText('管理'));
  expect(await view.findByText('陈总裁')).toBeTruthy();
  expect(jest.mocked(saveStoredSession)).toHaveBeenCalledWith({
    token: 'boss-token',
    user: expect.objectContaining({ displayName: '陈总裁', role: 'boss' }),
  });
});

test('/auth/me 返回 logger 角色时清空会话并回到登录页', async () => {
  storeBossSession();
  mockMe.mockResolvedValueOnce({
    id: 'u-boss',
    displayName: '陈老板',
    role: 'logger',
    permissions: ['movements:write'],
  });
  const view = await render(<App />);
  expect(await view.findByText('手机端仅限老板或管理员账号（boss / admin）登录。')).toBeTruthy();
  expect(view.queryByText('今日入库')).toBeNull();
  await waitFor(() => expect(jest.mocked(clearStoredSession)).toHaveBeenCalled());
});

test('/auth/me 返回 FORBIDDEN 时按服务端文案清空会话', async () => {
  storeBossSession();
  mockMe.mockRejectedValueOnce(
    new ApiError('FORBIDDEN', '手机端仅限老板或管理员账号登录。', { status: 403 }),
  );
  const view = await render(<App />);
  expect(await view.findByText('手机端仅限老板或管理员账号登录。')).toBeTruthy();
  expect(view.queryByText('今日入库')).toBeNull();
  await waitFor(() => expect(jest.mocked(clearStoredSession)).toHaveBeenCalled());
});

test('/auth/me 返回 UNAUTHORIZED 时提示重新登录并清空会话', async () => {
  storeBossSession();
  mockMe.mockRejectedValueOnce(new ApiError('UNAUTHORIZED', '登录已过期', { status: 401 }));
  const view = await render(<App />);
  expect(await view.findByText('登录已过期，请重新登录。')).toBeTruthy();
  await waitFor(() => expect(jest.mocked(clearStoredSession)).toHaveBeenCalled());
});

test('/auth/me 网络不可用时保留缓存会话，App 仍可用', async () => {
  storeBossSession();
  mockMe.mockRejectedValueOnce(new ApiError('NETWORK_ERROR', '网络不可用'));
  const view = await render(<App />);
  expect(await view.findByText('今日入库')).toBeTruthy();
  expect(view.queryByText('老板 / 管理员登录')).toBeNull();
  expect(jest.mocked(clearStoredSession)).not.toHaveBeenCalled();
});

test('管理页改自己的显示名后写回会话，重启后仍是新名字', async () => {
  storeBossSession();
  const view = await render(<App />);
  await waitFor(() => expect(view.getByText('今日入库')).toBeTruthy());
  await fireEvent.press(view.getByLabelText('管理'));
  await view.findByText('账号与角色');

  await fireEvent.press(view.getByTestId('edit-user-boss'));
  const modal = view.getByTestId('manage-edit-modal');
  await fireEvent.changeText(within(modal).getByLabelText('编辑显示名'), '陈总裁');
  await fireEvent.press(view.getByTestId('manage-confirm-edit'));

  await waitFor(() =>
    expect(mockUpdateUser).toHaveBeenCalledWith('u-boss', { displayName: '陈总裁' }),
  );
  await waitFor(() =>
    expect(jest.mocked(saveStoredSession)).toHaveBeenCalledWith({
      token: 'boss-token',
      user: expect.objectContaining({ displayName: '陈总裁', role: 'boss' }),
    }),
  );
  // 重启后读取新会话仍显示新显示名
  storeBossSession();
  mockMe.mockResolvedValueOnce({ ...BOSS_USER, displayName: '陈总裁' });
  const restarted = await render(<App />);
  await waitFor(() => expect(restarted.getByText('今日入库')).toBeTruthy());
  await fireEvent.press(restarted.getByLabelText('管理'));
  expect(await restarted.findByText('陈总裁')).toBeTruthy();
});

test('显示名保存进行中退出登录：保存不会把会话写回本地', async () => {
  storeBossSession();
  const view = await render(<App />);
  await waitFor(() => expect(view.getByText('今日入库')).toBeTruthy());
  await fireEvent.press(view.getByLabelText('管理'));
  await view.findByText('账号与角色');

  await fireEvent.press(view.getByTestId('edit-user-boss'));
  const modal = view.getByTestId('manage-edit-modal');
  await fireEvent.changeText(within(modal).getByLabelText('编辑显示名'), '陈总裁');

  // 提交时让写盘挂起，模拟「保存中」与「退出登录」竞争
  let releaseSave!: (value: boolean) => void;
  jest.mocked(saveStoredSession).mockImplementationOnce(
    () =>
      new Promise<boolean>((resolve) => {
        releaseSave = resolve;
      }),
  );
  await fireEvent.press(view.getByTestId('manage-confirm-edit'));
  await waitFor(() => expect(mockUpdateUser).toHaveBeenCalled());

  await fireEvent.press(view.getByTestId('manage-logout'));
  expect(await view.findByText('老板 / 管理员登录')).toBeTruthy();
  const clearsBeforeResolve = jest.mocked(clearStoredSession).mock.calls.length;
  releaseSave(true);
  await waitFor(() =>
    expect(jest.mocked(clearStoredSession).mock.calls.length).toBeGreaterThan(clearsBeforeResolve),
  );
  expect(view.queryByText('今日入库')).toBeNull();
});

test('启动校验进行中退出登录：在途 /auth/me 结果不会恢复会话', async () => {
  storeBossSession();
  let resolveMe!: (value: User) => void;
  mockMe.mockImplementationOnce(
    () =>
      new Promise<User>((resolve) => {
        resolveMe = resolve;
      }),
  );
  const view = await render(<App />);
  await waitFor(() => expect(view.getByText('今日入库')).toBeTruthy());
  await fireEvent.press(view.getByLabelText('管理'));
  await fireEvent.press(view.getByTestId('manage-logout'));
  expect(await view.findByText('老板 / 管理员登录')).toBeTruthy();

  // 迟到的 /auth/me 结果必须被会话代次拦下，不能把用户带回已退出的会话
  resolveMe({ ...BOSS_USER, displayName: '陈总裁' });
  await waitFor(() => expect(mockMe).toHaveBeenCalledTimes(1));
  expect(view.queryByText('今日入库')).toBeNull();
  expect(view.queryByText('陈总裁')).toBeNull();
});

test('同一会话内本人改显示名后，迟到的 /auth/me 旧资料不会覆盖新值', async () => {
  storeBossSession();
  let resolveMe!: (value: User) => void;
  mockMe.mockImplementationOnce(
    () =>
      new Promise<User>((resolve) => {
        resolveMe = resolve;
      }),
  );
  const view = await render(<App />);
  // 缓存会话已恢复、界面可用，但启动校验的 /auth/me 仍挂起
  await waitFor(() => expect(view.getByText('今日入库')).toBeTruthy());
  await fireEvent.press(view.getByLabelText('管理'));
  await view.findByText('账号与角色');

  // /auth/me 在途期间，自己把显示名改成「新老板名」
  await fireEvent.press(view.getByTestId('edit-user-boss'));
  const modal = view.getByTestId('manage-edit-modal');
  await fireEvent.changeText(within(modal).getByLabelText('编辑显示名'), '新老板名');
  await fireEvent.press(view.getByTestId('manage-confirm-edit'));

  await waitFor(() =>
    expect(jest.mocked(saveStoredSession)).toHaveBeenCalledWith({
      token: 'boss-token',
      user: expect.objectContaining({ displayName: '新老板名', role: 'boss' }),
    }),
  );

  // 迟到的 /auth/me 带回旧显示名，必须被资料代次拦下，不能回写旧值
  await act(async () => {
    resolveMe({ ...BOSS_USER, displayName: '旧老板名' });
  });
  expect(mockMe).toHaveBeenCalledTimes(1);
  expect(view.getByText('新老板名')).toBeTruthy();
  expect(view.queryByText('旧老板名')).toBeNull();
  expect(jest.mocked(saveStoredSession)).not.toHaveBeenCalledWith({
    token: 'boss-token',
    user: expect.objectContaining({ displayName: '旧老板名' }),
  });
});
