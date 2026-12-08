import { beforeEach, expect, jest, test } from '@jest/globals';
import { fireEvent, render, waitFor } from '@testing-library/react-native';
import { ApiError } from '@factory-cloud-datasnyc/shared';
import type {
  Movement,
  MovementExcelExport,
  Paginated,
  StatsToday,
  StockRow,
} from '@factory-cloud-datasnyc/shared';
import { saveStoredSession } from '../src/auth/tokenStore';
import { HomeScreen } from '../src/screens/HomeScreen';
import { LoginScreen } from '../src/screens/LoginScreen';
import { MovementsScreen } from '../src/screens/MovementsScreen';
import { StockScreen } from '../src/screens/StockScreen';
import { shiftBusinessDate, todayInShanghai } from '../src/lib/businessDate';

const mockStatsToday = jest.fn<() => Promise<StatsToday>>();
const mockListMovements = jest.fn<(query: unknown) => Promise<Paginated<Movement>>>();
const mockListStock = jest.fn<(query: unknown) => Promise<Paginated<StockRow>>>();
const mockLogin = jest.fn<(username: string, password: string) => Promise<unknown>>();
const mockExportMovementDetailsExcel =
  jest.fn<(range: unknown) => Promise<MovementExcelExport>>();
const mockDeliverExcelFile =
  jest.fn<(result: MovementExcelExport, occurredOn: string) => Promise<void>>();

jest.mock('../src/api/client', () => ({
  apiClient: {
    statsToday: () => mockStatsToday(),
    listMovements: (query: unknown) => mockListMovements(query),
    listStock: (query: unknown) => mockListStock(query),
    login: (username: string, password: string) => mockLogin(username, password),
    exportMovementDetailsExcel: (range: unknown) => mockExportMovementDetailsExcel(range),
  },
}));

jest.mock('../src/lib/excelDelivery', () => ({
  deliverExcelFile: (result: MovementExcelExport, occurredOn: string) =>
    mockDeliverExcelFile(result, occurredOn),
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
  mockExportMovementDetailsExcel.mockReset();
  mockDeliverExcelFile.mockReset();
  mockStatsToday.mockResolvedValue(STATS);
  mockListMovements.mockResolvedValue(MOVEMENT_PAGE);
  mockListStock.mockResolvedValue(STOCK_PAGE);
  mockExportMovementDetailsExcel.mockResolvedValue({
    fileName: '简易出入库表-2026-11-29.xlsx',
    base64: 'UEsDBAoAAAAA',
    rowCount: 2,
  });
  mockDeliverExcelFile.mockResolvedValue(undefined);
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
  await fireEvent.changeText(view.getByLabelText('搜索物料、职工或去向'), ' 钢丝2.0 ');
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

test('流水页分页浏览：下一页/上一页按页请求并展示页码与总数', async () => {
  const page1: Paginated<Movement> = { items: [MOVEMENT], total: 45, page: 1, pageSize: 20 };
  const page2: Paginated<Movement> = { items: [SECOND_MOVEMENT], total: 45, page: 2, pageSize: 20 };
  mockListMovements.mockReset();
  mockListMovements.mockResolvedValue(page1);
  mockListMovements.mockResolvedValueOnce(page1).mockResolvedValueOnce(page2);

  const view = await render(<MovementsScreen onSessionExpired={jest.fn()} />);
  await view.findByText('钢丝2.0');
  expect(view.getByText('第 1 / 3 页 · 共 45 条')).toBeTruthy();
  expect(view.getByTestId('movements-prev-page').props.accessibilityState.disabled).toBe(true);
  expect(view.getByTestId('movements-next-page').props.accessibilityState.disabled).toBe(false);

  await fireEvent.press(view.getByTestId('movements-next-page'));
  await waitFor(() => expect(view.getByText('镀锌钢丝4.0')).toBeTruthy());
  expect(mockListMovements).toHaveBeenLastCalledWith(
    expect.objectContaining({ page: 2, pageSize: 20 }),
  );
  expect(view.getByText('第 2 / 3 页 · 共 45 条')).toBeTruthy();
  expect(view.getByTestId('movements-prev-page').props.accessibilityState.disabled).toBe(false);

  await fireEvent.press(view.getByTestId('movements-prev-page'));
  await waitFor(() =>
    expect(mockListMovements).toHaveBeenLastCalledWith(expect.objectContaining({ page: 1 })),
  );
  expect(await view.findByText('钢丝2.0')).toBeTruthy();
  expect(view.getByText('第 1 / 3 页 · 共 45 条')).toBeTruthy();
});

test('流水页在后续页修改搜索条件时自动回到第 1 页', async () => {
  const page1: Paginated<Movement> = { items: [MOVEMENT], total: 45, page: 1, pageSize: 20 };
  const page2: Paginated<Movement> = { items: [SECOND_MOVEMENT], total: 45, page: 2, pageSize: 20 };
  mockListMovements.mockReset();
  mockListMovements.mockResolvedValue(page1);
  mockListMovements.mockResolvedValueOnce(page1).mockResolvedValueOnce(page2);

  const view = await render(<MovementsScreen onSessionExpired={jest.fn()} />);
  await view.findByText('钢丝2.0');
  await fireEvent.press(view.getByTestId('movements-next-page'));
  await waitFor(() => expect(view.getByText('镀锌钢丝4.0')).toBeTruthy());
  expect(view.getByText('第 2 / 3 页 · 共 45 条')).toBeTruthy();

  await fireEvent.changeText(view.getByLabelText('搜索物料、职工或去向'), '钢丝');
  await fireEvent.press(view.getByText('查询'));
  await waitFor(() =>
    expect(mockListMovements).toHaveBeenLastCalledWith(
      expect.objectContaining({ keyword: '钢丝', page: 1 }),
    ),
  );
  expect(await view.findByText('第 1 / 3 页 · 共 45 条')).toBeTruthy();
});

test('流水页翻页请求中禁用上一页/下一页，连点不会重复请求', async () => {
  const page1: Paginated<Movement> = { items: [MOVEMENT], total: 45, page: 1, pageSize: 20 };
  const page2: Paginated<Movement> = { items: [SECOND_MOVEMENT], total: 45, page: 2, pageSize: 20 };
  let resolvePage2!: (value: Paginated<Movement>) => void;
  mockListMovements.mockReset();
  mockListMovements
    .mockResolvedValueOnce(page1)
    .mockImplementationOnce(
      () =>
        new Promise<Paginated<Movement>>((resolve) => {
          resolvePage2 = resolve;
        }),
    );

  const view = await render(<MovementsScreen onSessionExpired={jest.fn()} />);
  await view.findByText('钢丝2.0');
  await fireEvent.press(view.getByTestId('movements-next-page'));

  await waitFor(() =>
    expect(view.getByTestId('movements-next-page').props.accessibilityState.disabled).toBe(true),
  );
  expect(view.getByTestId('movements-prev-page').props.accessibilityState.disabled).toBe(true);
  await fireEvent.press(view.getByTestId('movements-next-page'));
  expect(mockListMovements).toHaveBeenCalledTimes(2);

  resolvePage2(page2);
  await waitFor(() => expect(view.getByText('镀锌钢丝4.0')).toBeTruthy());
  expect(view.getByText('第 2 / 3 页 · 共 45 条')).toBeTruthy();
});

test('流水页导出流水表默认本月至今，可改时间段并交付真实文件，不受列表筛选限制', async () => {
  const view = await render(<MovementsScreen onSessionExpired={jest.fn()} />);
  await view.findByText('钢丝2.0');

  const fromInput = view.getByTestId('export-from-input');
  const toInput = view.getByTestId('export-to-input');
  const today = todayInShanghai();
  expect(fromInput.props.value).toBe(`${today.slice(0, 7)}-01`);
  expect(toInput.props.value).toBe(today);
  expect(view.getByText('导出流水表 Excel')).toBeTruthy();
  expect(view.getByText('明细 + 出入库汇总')).toBeTruthy();
  expect(view.getByText('导出流水表')).toBeTruthy();

  await fireEvent.changeText(view.getByLabelText('搜索物料、职工或去向'), '钢丝');
  await fireEvent.changeText(view.getByLabelText('开始日期'), '2026-11-01');
  await fireEvent.changeText(view.getByLabelText('结束日期'), '2026-11-28');
  await fireEvent.press(view.getByText('查询'));
  await waitFor(() =>
    expect(mockListMovements).toHaveBeenLastCalledWith(
      expect.objectContaining({ keyword: '钢丝', from: '2026-11-01', to: '2026-11-28' }),
    ),
  );

  await fireEvent.changeText(fromInput, '2026-11-20');
  await fireEvent.changeText(toInput, '2026-11-29');
  await fireEvent.press(view.getByTestId('export-excel-button'));
  expect(await view.findByText('确认导出流水表')).toBeTruthy();
  expect(view.getByText('2026-11-20 至 2026-11-29')).toBeTruthy();
  await fireEvent.press(view.getByTestId('export-confirm-button'));

  await waitFor(() =>
    expect(mockExportMovementDetailsExcel).toHaveBeenCalledWith({
      from: '2026-11-20',
      to: '2026-11-29',
    }),
  );
  expect(mockExportMovementDetailsExcel).toHaveBeenCalledTimes(1);
  expect(mockDeliverExcelFile).toHaveBeenCalledWith(
    expect.objectContaining({ fileName: '简易出入库表-2026-11-29.xlsx' }),
    '2026-11-29',
  );
  expect(await view.findByText('Excel 已生成')).toBeTruthy();
  expect(view.getByText(/共 2 条流水记录/)).toBeTruthy();
});

test('流水页导出支持今天/近 7 天/本月快捷切换时间段', async () => {
  const view = await render(<MovementsScreen onSessionExpired={jest.fn()} />);
  await view.findByText('钢丝2.0');
  const today = todayInShanghai();

  await fireEvent.press(view.getByTestId('export-preset-today'));
  expect(view.getByTestId('export-from-input').props.value).toBe(today);
  expect(view.getByTestId('export-to-input').props.value).toBe(today);

  await fireEvent.press(view.getByTestId('export-preset-last7'));
  expect(view.getByTestId('export-from-input').props.value).toBe(shiftBusinessDate(today, -6));
  expect(view.getByTestId('export-to-input').props.value).toBe(today);

  await fireEvent.press(view.getByTestId('export-preset-month'));
  expect(view.getByTestId('export-from-input').props.value).toBe(`${today.slice(0, 7)}-01`);
  expect(view.getByTestId('export-to-input').props.value).toBe(today);
});

test('流水页导出取消后不请求接口', async () => {
  const view = await render(<MovementsScreen onSessionExpired={jest.fn()} />);
  await view.findByText('钢丝2.0');
  await fireEvent.changeText(view.getByTestId('export-from-input'), '2026-11-20');
  await fireEvent.changeText(view.getByTestId('export-to-input'), '2026-11-29');
  await fireEvent.press(view.getByTestId('export-excel-button'));
  expect(await view.findByText('确认导出流水表')).toBeTruthy();
  await fireEvent.press(view.getByTestId('export-cancel-button'));

  expect(view.queryByText('确认导出流水表')).toBeNull();
  expect(mockExportMovementDetailsExcel).not.toHaveBeenCalled();
  expect(mockDeliverExcelFile).not.toHaveBeenCalled();
});

test('流水页导出零记录仍交付空流水表并提示', async () => {
  mockExportMovementDetailsExcel.mockResolvedValue({
    fileName: '简易出入库表-2026-11-29.xlsx',
    base64: 'UEsDBAoAAAAA',
    rowCount: 0,
  });
  const view = await render(<MovementsScreen onSessionExpired={jest.fn()} />);
  await view.findByText('钢丝2.0');
  await fireEvent.changeText(view.getByTestId('export-from-input'), '2026-11-29');
  await fireEvent.changeText(view.getByTestId('export-to-input'), '2026-11-29');
  await fireEvent.press(view.getByTestId('export-excel-button'));
  await fireEvent.press(view.getByTestId('export-confirm-button'));

  await waitFor(() =>
    expect(mockDeliverExcelFile).toHaveBeenCalledWith(
      expect.objectContaining({ rowCount: 0 }),
      '2026-11-29',
    ),
  );
  expect(await view.findByText('该时间段没有流水记录，已生成空表')).toBeTruthy();
  expect(view.getByText(/有效的 \.xlsx/)).toBeTruthy();
});

test('流水页导出失败展示错误并可重试', async () => {
  mockExportMovementDetailsExcel
    .mockRejectedValueOnce(new ApiError('NETWORK_ERROR', '网络不可用'))
    .mockResolvedValueOnce({
      fileName: '简易出入库表-2026-11-29.xlsx',
      base64: 'UEsDBAoAAAAA',
      rowCount: 1,
    });
  const view = await render(<MovementsScreen onSessionExpired={jest.fn()} />);
  await view.findByText('钢丝2.0');
  await fireEvent.changeText(view.getByTestId('export-from-input'), '2026-11-29');
  await fireEvent.changeText(view.getByTestId('export-to-input'), '2026-11-29');
  await fireEvent.press(view.getByTestId('export-excel-button'));
  await fireEvent.press(view.getByTestId('export-confirm-button'));

  expect(await view.findByText('网络不可用')).toBeTruthy();
  expect(mockDeliverExcelFile).not.toHaveBeenCalled();

  await fireEvent.press(view.getByText('重试'));
  await waitFor(() => expect(mockExportMovementDetailsExcel).toHaveBeenCalledTimes(2));
  expect(await view.findByText('Excel 已生成')).toBeTruthy();
});

test('流水页导出提交中禁用按钮并避免重复请求', async () => {
  let resolveExport!: (value: MovementExcelExport) => void;
  mockExportMovementDetailsExcel.mockReturnValue(
    new Promise<MovementExcelExport>((resolve) => {
      resolveExport = resolve;
    }),
  );
  const view = await render(<MovementsScreen onSessionExpired={jest.fn()} />);
  await view.findByText('钢丝2.0');
  await fireEvent.changeText(view.getByTestId('export-from-input'), '2026-11-29');
  await fireEvent.changeText(view.getByTestId('export-to-input'), '2026-11-29');
  await fireEvent.press(view.getByTestId('export-excel-button'));
  await fireEvent.press(view.getByTestId('export-confirm-button'));

  expect(await view.findByText('正在生成…')).toBeTruthy();
  const button = view.getByTestId('export-excel-button');
  expect(button.props.accessibilityState.disabled).toBe(true);
  await fireEvent.press(button);
  expect(mockExportMovementDetailsExcel).toHaveBeenCalledTimes(1);

  resolveExport({
    fileName: '简易出入库表-2026-11-29.xlsx',
    base64: 'UEsDBAoAAAAA',
    rowCount: 1,
  });
  expect(await view.findByText('Excel 已生成')).toBeTruthy();
  expect(view.getByTestId('export-excel-button').props.accessibilityState.disabled).toBe(false);
});

test('流水页导出日期无效或开始晚于结束时不发请求', async () => {
  const view = await render(<MovementsScreen onSessionExpired={jest.fn()} />);
  await view.findByText('钢丝2.0');
  await fireEvent.changeText(view.getByTestId('export-from-input'), '2026-02-30');

  expect(view.getByTestId('export-date-error')).toBeTruthy();
  expect(view.getByTestId('export-excel-button').props.accessibilityState.disabled).toBe(true);
  await fireEvent.press(view.getByTestId('export-excel-button'));
  expect(mockExportMovementDetailsExcel).not.toHaveBeenCalled();

  await fireEvent.changeText(view.getByTestId('export-from-input'), '2026-12-10');
  await fireEvent.changeText(view.getByTestId('export-to-input'), '2026-12-01');
  expect(view.getByText('开始日期不能晚于结束日期。')).toBeTruthy();
  expect(view.getByTestId('export-excel-button').props.accessibilityState.disabled).toBe(true);
  expect(view.queryByText('确认导出流水表')).toBeNull();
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
  expect(view.getByText('老板 / 管理员登录')).toBeTruthy();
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
    user: { id: 'u-logger', displayName: '张录入', role: 'logger', permissions: ['movements:write'] },
  });
  const onLoggedIn = jest.fn();
  const view = await render(
    <LoginScreen onLoggedIn={onLoggedIn} notice={null} storageAvailable />,
  );
  await fireEvent.changeText(view.getByLabelText('用户名'), 'logger1');
  await fireEvent.changeText(view.getByLabelText('密码'), 'password123');
  await fireEvent.press(view.getByText('登录'));
  expect(await view.findByText('手机端仅限老板或管理员账号（boss / admin）登录。')).toBeTruthy();
  expect(onLoggedIn).not.toHaveBeenCalled();
  expect(jest.mocked(saveStoredSession)).not.toHaveBeenCalled();
});

test('服务端 403 同样提示仅限老板或管理员账号登录', async () => {
  mockLogin.mockRejectedValueOnce(new ApiError('FORBIDDEN', '手机端仅限老板或管理员账号登录。'));
  const onLoggedIn = jest.fn();
  const view = await render(
    <LoginScreen onLoggedIn={onLoggedIn} notice={null} storageAvailable />,
  );
  await fireEvent.changeText(view.getByLabelText('用户名'), 'logger1');
  await fireEvent.changeText(view.getByLabelText('密码'), 'password123');
  await fireEvent.press(view.getByText('登录'));
  expect(await view.findByText('手机端仅限老板或管理员账号（boss / admin）登录。')).toBeTruthy();
  expect(onLoggedIn).not.toHaveBeenCalled();
});

test('admin 角色登录保存会话并交给 App', async () => {
  mockLogin.mockResolvedValueOnce({
    token: 'admin-token',
    user: { id: 'u-admin', displayName: '李海燕', role: 'admin', permissions: [] },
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

test('boss 角色登录保存会话并交给 App', async () => {
  mockLogin.mockResolvedValueOnce({
    token: 'boss-token',
    user: { id: 'u-boss', displayName: '陈老板', role: 'boss', permissions: [] },
  });
  const onLoggedIn = jest.fn();
  const view = await render(
    <LoginScreen onLoggedIn={onLoggedIn} notice={null} storageAvailable />,
  );
  await fireEvent.changeText(view.getByLabelText('用户名'), 'boss');
  await fireEvent.changeText(view.getByLabelText('密码'), 'password123');
  await fireEvent.press(view.getByText('登录'));
  await waitFor(() =>
    expect(onLoggedIn).toHaveBeenCalledWith(
      expect.objectContaining({
        token: 'boss-token',
        user: expect.objectContaining({ role: 'boss' }),
      }),
      true,
    ),
  );
  expect(jest.mocked(saveStoredSession)).toHaveBeenCalledTimes(1);
});
