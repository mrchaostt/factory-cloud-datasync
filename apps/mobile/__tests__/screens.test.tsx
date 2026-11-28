import { beforeEach, expect, jest, test } from '@jest/globals';
import { fireEvent, render, waitFor } from '@testing-library/react-native';
import { ApiError } from '@factory-cloud-datasnyc/shared';
import type { Movement, Paginated, StatsToday, StockRow } from '@factory-cloud-datasnyc/shared';
import { saveStoredSession } from '../src/auth/tokenStore';
import { HomeScreen } from '../src/screens/HomeScreen';
import { LoginScreen } from '../src/screens/LoginScreen';
import { MovementsScreen } from '../src/screens/MovementsScreen';
import { StockScreen } from '../src/screens/StockScreen';

const mockStatsToday = jest.fn<() => Promise<StatsToday>>();
const mockListMovements = jest.fn<(query: unknown) => Promise<Paginated<Movement>>>();
const mockListStock = jest.fn<(query: unknown) => Promise<Paginated<StockRow>>>();
const mockLogin = jest.fn<(username: string, password: string) => Promise<unknown>>();

jest.mock('../src/api/client', () => ({
  apiClient: {
    statsToday: () => mockStatsToday(),
    listMovements: (query: unknown) => mockListMovements(query),
    listStock: (query: unknown) => mockListStock(query),
    login: (username: string, password: string) => mockLogin(username, password),
  },
}));

jest.mock('../src/hooks/useAppActiveRefresh', () => ({
  useAppActiveRefresh: () => undefined,
}));

jest.mock('../src/auth/tokenStore', () => ({
  saveStoredSession: jest.fn(async () => true),
  loadStoredSession: jest.fn(async () => ({ session: null, persistent: true })),
  clearStoredSession: jest.fn(async () => undefined),
}));

jest.mock('@expo/vector-icons/Feather', () => {
  const React = require('react');
  const { View } = require('react-native');
  return function FeatherMock() {
    return React.createElement(View);
  };
});

const MOVEMENT: Movement = {
  id: 'mv-1',
  direction: 'in',
  occurredOn: '2026-11-27',
  materialId: 'mat-1',
  materialName: '钢丝2.0',
  workerId: 'wk-1',
  workerName: '王师傅',
  quantity: '12.500',
  weightKg: '1440.000',
  createdBy: 'u-admin',
  createdByName: '李海燕',
  updatedBy: 'u-admin',
  updatedByName: '李海燕',
  createdAt: new Date(2026, 10, 27, 9, 5, 3).toISOString(),
  updatedAt: new Date(2026, 10, 27, 9, 5, 3).toISOString(),
};

const SECOND_MOVEMENT: Movement = {
  ...MOVEMENT,
  id: 'mv-2',
  materialName: '镀锌钢丝4.0',
  quantity: '3.000',
  weightKg: '18.000',
};

const STOCK: StockRow = {
  materialId: 'mat-1',
  materialName: '钢丝2.0',
  inQty: '10.000',
  inWeight: '120.500',
  outQty: '2.000',
  outWeight: '24.000',
  balanceQty: '8.000',
  balanceWeight: '96.500',
};

const STATS: StatsToday = {
  date: '2026-11-27',
  in: { recordCount: 3, quantity: '513.000', weightKg: '1572.500' },
  out: { recordCount: 3, quantity: '126.000', weightKg: '243.600' },
};

const MOVEMENT_PAGE: Paginated<Movement> = {
  items: [MOVEMENT],
  total: 2,
  page: 1,
  pageSize: 20,
};

const STOCK_PAGE: Paginated<StockRow> = {
  items: [STOCK],
  total: 1,
  page: 1,
  pageSize: 20,
};

beforeEach(() => {
  jest.mocked(saveStoredSession).mockClear();
  mockStatsToday.mockReset();
  mockListMovements.mockReset();
  mockListStock.mockReset();
  mockLogin.mockReset();
  mockStatsToday.mockResolvedValue(STATS);
  mockListMovements.mockResolvedValue(MOVEMENT_PAGE);
  mockListStock.mockResolvedValue(STOCK_PAGE);
});

test('首页渲染今日入库/出库统计并显示最后刷新时间', async () => {
  const view = await render(<HomeScreen onSessionExpired={jest.fn()} sessionInMemory={false} />);
  expect(await view.findByText('513 件')).toBeTruthy();
  expect(view.queryByText(/513\.000/)).toBeNull();
  expect(view.getByText('2026年11月27日 星期五')).toBeTruthy();
  expect(view.getByText('今日入库')).toBeTruthy();
  expect(view.getByText('今日出库')).toBeTruthy();
  expect(view.getByText('126 件')).toBeTruthy();
  expect(view.getByText(/最后刷新 \d{2}:\d{2}:\d{2}/)).toBeTruthy();
});

test('首页 401 时给出重新登录动作', async () => {
  const onSessionExpired = jest.fn();
  mockStatsToday.mockReset();
  mockStatsToday.mockRejectedValue(new ApiError('UNAUTHORIZED', '登录已过期'));
  const view = await render(<HomeScreen onSessionExpired={onSessionExpired} sessionInMemory={false} />);
  expect(await view.findByText('登录已过期')).toBeTruthy();
  await fireEvent.press(view.getByText('重新登录'));
  expect(onSessionExpired).toHaveBeenCalledTimes(1);
});

test('流水页渲染只读列表与刷新时间，无写入口', async () => {
  const view = await render(<MovementsScreen onSessionExpired={jest.fn()} />);
  expect(await view.findByText('钢丝2.0')).toBeTruthy();
  expect(view.getByText('流水')).toBeTruthy();
  expect(view.getByText('只读 · 按日期倒序')).toBeTruthy();
  expect(view.getByText(/最后刷新 \d{2}:\d{2}:\d{2}/)).toBeTruthy();
  expect(view.queryByText('编辑')).toBeNull();
  expect(view.queryByText('删除')).toBeNull();
  expect(view.queryByText('新增入库')).toBeNull();
  expect(view.queryByText('新增出库')).toBeNull();
});

test('流水页搜索把关键字、起止日期与方向交给列表接口，支持清空日期', async () => {
  const view = await render(<MovementsScreen onSessionExpired={jest.fn()} />);
  await view.findByText('钢丝2.0');
  await fireEvent.changeText(view.getByLabelText('搜索物料、工人或去向'), ' 钢丝2.0 ');
  await fireEvent.changeText(view.getByLabelText('开始日期'), '2026-11-01');
  await fireEvent.changeText(view.getByLabelText('结束日期'), '2026-11-28');
  await fireEvent.press(view.getByText('查询'));
  await waitFor(() =>
    expect(mockListMovements).toHaveBeenLastCalledWith(
      expect.objectContaining({
        keyword: '钢丝2.0',
        direction: undefined,
        from: '2026-11-01',
        to: '2026-11-28',
        page: 1,
      }),
    ),
  );
  await fireEvent.press(view.getByTestId('search-date-clear'));
  await waitFor(() =>
    expect(mockListMovements).toHaveBeenLastCalledWith(
      expect.objectContaining({
        keyword: '钢丝2.0',
        direction: undefined,
        from: undefined,
        to: undefined,
        page: 1,
      }),
    ),
  );
});

test('流水页加载更多追加下一页', async () => {
  mockListMovements.mockReset();
  mockListMovements.mockResolvedValueOnce(MOVEMENT_PAGE).mockResolvedValueOnce({
    items: [SECOND_MOVEMENT],
    total: 2,
    page: 2,
    pageSize: 20,
  });
  const view = await render(<MovementsScreen onSessionExpired={jest.fn()} />);
  await view.findByText('钢丝2.0');
  await fireEvent.press(view.getByText('加载更多'));
  await waitFor(() => expect(view.getByText('镀锌钢丝4.0')).toBeTruthy());
  expect(mockListMovements).toHaveBeenLastCalledWith(expect.objectContaining({ page: 2 }));
  expect(view.getByText('已显示全部 2 条')).toBeTruthy();
});

test('结存页按物料名称展示数量与重量，并支持按时间查询', async () => {
  const view = await render(<StockScreen onSessionExpired={jest.fn()} />);
  expect(await view.findByText('累计入库')).toBeTruthy();
  expect(view.getByText('结存')).toBeTruthy();
  expect(view.getByText('按物料名称汇总')).toBeTruthy();
  expect(view.getByText('钢丝2.0')).toBeTruthy();
  expect(view.getByText('10 件')).toBeTruthy();
  expect(view.getByText('120.500 吨')).toBeTruthy();
  expect(view.getByText('8 件')).toBeTruthy();
  expect(view.getByText('96.500 吨')).toBeTruthy();

  await fireEvent.changeText(view.getByLabelText('开始日期'), '2026-11-01');
  await fireEvent.changeText(view.getByLabelText('结束日期'), '2026-11-28');
  await fireEvent.press(view.getByText('查询'));
  await waitFor(() =>
    expect(mockListStock).toHaveBeenLastCalledWith(
      expect.objectContaining({
        keyword: undefined,
        from: '2026-11-01',
        to: '2026-11-28',
        page: 1,
      }),
    ),
  );
});

test('登录页不预填账号、无底部提示块，空表单不发请求', async () => {
  const view = await render(<LoginScreen onLoggedIn={jest.fn()} notice={null} storageAvailable />);
  expect(view.getByText('老板登录')).toBeTruthy();
  expect(view.getByLabelText('用户名').props.value).toBe('');
  expect(view.getByLabelText('密码').props.value).toBe('');
  expect(view.queryByText(/录入员账号只能登录工厂电脑/)).toBeNull();
  expect(view.queryByText(/手机端不缓存数据/)).toBeNull();
  await fireEvent.press(view.getByText('登录'));
  expect(await view.findByText('请填写完整')).toBeTruthy();
  expect(mockLogin).not.toHaveBeenCalled();
});

test('logger 角色登录被手机端拦截且不保存会话', async () => {
  mockLogin.mockResolvedValueOnce({
    token: 'logger-token',
    user: { id: 'u-logger', displayName: '张录入', role: 'logger' },
  });
  const onLoggedIn = jest.fn();
  const view = await render(
    <LoginScreen onLoggedIn={onLoggedIn} notice={null} storageAvailable />,
  );
  await fireEvent.changeText(view.getByLabelText('用户名'), 'logger1');
  await fireEvent.changeText(view.getByLabelText('密码'), 'password123');
  await fireEvent.press(view.getByText('登录'));
  expect(await view.findByText('手机端仅限老板账号（admin）登录。')).toBeTruthy();
  expect(onLoggedIn).not.toHaveBeenCalled();
  expect(jest.mocked(saveStoredSession)).not.toHaveBeenCalled();
});

test('服务端 403 同样提示仅限老板账号登录', async () => {
  mockLogin.mockRejectedValueOnce(new ApiError('FORBIDDEN', '手机端仅限老板账号登录。'));
  const onLoggedIn = jest.fn();
  const view = await render(
    <LoginScreen onLoggedIn={onLoggedIn} notice={null} storageAvailable />,
  );
  await fireEvent.changeText(view.getByLabelText('用户名'), 'logger1');
  await fireEvent.changeText(view.getByLabelText('密码'), 'password123');
  await fireEvent.press(view.getByText('登录'));
  expect(await view.findByText('手机端仅限老板账号（admin）登录。')).toBeTruthy();
  expect(onLoggedIn).not.toHaveBeenCalled();
});

test('admin 角色登录保存会话并交给 App', async () => {
  mockLogin.mockResolvedValueOnce({
    token: 'admin-token',
    user: { id: 'u-admin', displayName: '李海燕', role: 'admin' },
  });
  const onLoggedIn = jest.fn();
  const view = await render(
    <LoginScreen onLoggedIn={onLoggedIn} notice={null} storageAvailable />,
  );
  await fireEvent.changeText(view.getByLabelText('用户名'), 'owner');
  await fireEvent.changeText(view.getByLabelText('密码'), 'password123');
  await fireEvent.press(view.getByText('登录'));
  await waitFor(() =>
    expect(onLoggedIn).toHaveBeenCalledWith(
      expect.objectContaining({
        token: 'admin-token',
        user: expect.objectContaining({ role: 'admin' }),
      }),
      true,
    ),
  );
  expect(jest.mocked(saveStoredSession)).toHaveBeenCalledTimes(1);
});