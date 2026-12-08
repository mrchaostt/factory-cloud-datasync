import { beforeEach, expect, jest, test } from '@jest/globals';
import { fireEvent, render, waitFor } from '@testing-library/react-native';
import type { Movement, MovementExcelExport, StockRow } from '@factory-cloud-datasnyc/shared';
import { ApiError } from '@factory-cloud-datasnyc/shared';
import { ExcelExportCard } from '../src/components/ExcelExportCard';
import { MovementCard } from '../src/components/MovementCard';
import { RefreshStamp } from '../src/components/RefreshStamp';
import { StatCard } from '../src/components/StatCard';
import { StockCard } from '../src/components/StockCard';
import { TabBar } from '../src/components/TabBar';
import { todayInShanghai } from '../src/lib/businessDate';

const mockExportMovementDetailsExcel =
  jest.fn<(range: unknown) => Promise<MovementExcelExport>>();
const mockExportWorkerProductionExcel =
  jest.fn<(range: unknown) => Promise<MovementExcelExport>>();
const mockDeliverExcelFile =
  jest.fn<(result: MovementExcelExport, occurredOn: string, dialogTitle?: string) => Promise<void>>();

jest.mock('../src/api/client', () => ({
  apiClient: {
    exportMovementDetailsExcel: (range: unknown) => mockExportMovementDetailsExcel(range),
    exportWorkerProductionExcel: (range: unknown) => mockExportWorkerProductionExcel(range),
  },
}));

jest.mock('../src/lib/excelDelivery', () => ({
  deliverExcelFile: (result: MovementExcelExport, occurredOn: string, dialogTitle?: string) =>
    mockDeliverExcelFile(result, occurredOn, dialogTitle),
}));

jest.mock('@expo/vector-icons/Feather', () => {
  const React = require('react');
  const { View } = require('react-native');
  return function FeatherMock({ name }: { name: string }) {
    return React.createElement(View, { testID: `feather-${name}` });
  };
});

jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

const MOVEMENT: Movement = {
  id: 'mv-1',
  direction: 'in',
  occurredOn: '2026-11-27',
  materialId: 'mat-1',
  materialName: '钢丝2.0',
  workerId: 'wk-1',
  workerName: '王师傅',
  destination: null,
  quantity: '12.500',
  weightKg: '1440.000',
  createdBy: 'u-admin',
  createdByName: '李海燕',
  updatedBy: 'u-admin',
  updatedByName: '李海燕',
  createdAt: new Date(2026, 10, 27, 9, 5, 3).toISOString(),
  updatedAt: new Date(2026, 10, 27, 9, 5, 3).toISOString(),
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

beforeEach(() => {
  mockExportMovementDetailsExcel.mockReset();
  mockExportWorkerProductionExcel.mockReset();
  mockDeliverExcelFile.mockReset();
  mockExportMovementDetailsExcel.mockResolvedValue({
    fileName: '简易出入库表-2026-11-29.xlsx',
    base64: 'UEsDBAoAAAAA',
    rowCount: 3,
  });
  mockExportWorkerProductionExcel.mockResolvedValue({
    fileName: '职工产量统计-2026-11-29.xlsx',
    base64: 'UEsDBAoAAAAA',
    rowCount: 2,
    workerCount: 2,
  });
  mockDeliverExcelFile.mockResolvedValue(undefined);
});

test('入库流水卡片展示职工、去尾零数量、3位小数重量与朝下箭头，且无编辑/删除入口', async () => {
  const view = await render(<MovementCard item={MOVEMENT} />);
  expect(view.getByText('钢丝2.0')).toBeTruthy();
  expect(view.getByText('入库')).toBeTruthy();
  expect(view.getByTestId('feather-arrow-down')).toBeTruthy();
  expect(view.getByText('12.5 件')).toBeTruthy();
  expect(view.getByText('1440.000 吨')).toBeTruthy();
  expect(view.getByText('创建人 李海燕')).toBeTruthy();
  expect(view.getByText('职工：王师傅')).toBeTruthy();
  expect(view.getByText('11-27')).toBeTruthy();
  expect(view.queryByText('编辑')).toBeNull();
  expect(view.queryByText('删除')).toBeNull();
});

test('流水卡片为紧凑单行横向滚动，全部字段同屏保留且不换行', async () => {
  const view = await render(<MovementCard item={MOVEMENT} />);
  const scroller = view.getByTestId('movement-card-scroll');
  expect(scroller.props.horizontal).toBe(true);
  expect(scroller.props.showsHorizontalScrollIndicator).toBe(false);

  expect(view.getByTestId('movement-card')).toBeTruthy();
  expect(view.getByText('入库')).toBeTruthy();
  expect(view.getByTestId('feather-arrow-down')).toBeTruthy();
  expect(view.getByText('钢丝2.0')).toBeTruthy();
  expect(view.getByText('12.5 件')).toBeTruthy();
  expect(view.getByText('1440.000 吨')).toBeTruthy();
  expect(view.getByText('职工：王师傅')).toBeTruthy();
  expect(view.getByText('11-27')).toBeTruthy();
  expect(view.getByText('创建人 李海燕')).toBeTruthy();
  expect(view.getByText('09:05:03')).toBeTruthy();
});

test('入库流水缺少职工时回退为 —，出库流水展示朝上箭头与去向且缺失时回退为 —', async () => {
  const inMissing: Movement = { ...MOVEMENT, direction: 'in', workerId: null, workerName: null };
  const inView = await render(<MovementCard item={inMissing} />);
  expect(inView.getByText('职工：—')).toBeTruthy();
  expect(inView.getByTestId('movement-worker-name').props.children).toBe('职工：—');
  expect(inView.getByTestId('feather-arrow-down')).toBeTruthy();

  const outWithDest: Movement = {
    ...MOVEMENT,
    direction: 'out',
    workerId: null,
    workerName: null,
    destination: '宏达五金',
  };
  const outView = await render(<MovementCard item={outWithDest} />);
  expect(outView.getByTestId('feather-arrow-up')).toBeTruthy();
  expect(outView.getByText('去向：宏达五金')).toBeTruthy();
  expect(outView.getByTestId('movement-destination').props.children).toBe('去向：宏达五金');
  expect(outView.queryByText('未关联职工')).toBeNull();

  const outMissing: Movement = { ...outWithDest, destination: null };
  const outMissingView = await render(<MovementCard item={outMissing} />);
  expect(outMissingView.getByText('去向：—')).toBeTruthy();
  expect(outMissingView.queryByText('未关联职工')).toBeNull();
});

test('底部导航提供首页、流水、结存、职工、管理五个入口', async () => {
  const onChange = jest.fn();
  const view = await render(<TabBar active="home" onChange={onChange} />);
  expect(view.getByLabelText('首页')).toBeTruthy();
  expect(view.getByLabelText('流水')).toBeTruthy();
  expect(view.getByLabelText('结存')).toBeTruthy();
  expect(view.getByLabelText('职工')).toBeTruthy();
  expect(view.getByLabelText('管理')).toBeTruthy();
  await fireEvent.press(view.getByLabelText('职工'));
  expect(onChange).toHaveBeenCalledWith('workers');
  await fireEvent.press(view.getByLabelText('管理'));
  expect(onChange).toHaveBeenCalledWith('manage');
});

test('结存卡片按物料名称展示累计入库/出库/当前结存的数量与重量', async () => {
  const view = await render(<StockCard item={STOCK} />);
  expect(view.getByText('钢丝2.0')).toBeTruthy();
  expect(view.getByText('累计入库')).toBeTruthy();
  expect(view.getByText('10 件')).toBeTruthy();
  expect(view.getByText('120.500 吨')).toBeTruthy();
  expect(view.getByText('累计出库')).toBeTruthy();
  expect(view.getByText('2 件')).toBeTruthy();
  expect(view.getByText('24.000 吨')).toBeTruthy();
  expect(view.getByText('当前结存')).toBeTruthy();
  expect(view.getByText('8 件')).toBeTruthy();
  expect(view.getByText('96.500 吨')).toBeTruthy();
});

test('统计卡展示记录数、整数数量、3位小数重量与入库朝下/出库朝上箭头', async () => {
  const view = await render(
    <StatCard direction="in" recordCount={3} quantity="513.000" weightKg="1572.500" />,
  );
  expect(view.getByText('今日入库')).toBeTruthy();
  expect(view.getByTestId('feather-arrow-down')).toBeTruthy();
  expect(view.getByText('3 条记录')).toBeTruthy();
  expect(view.getByText('513 件')).toBeTruthy();
  expect(view.queryByText(/513\.000/)).toBeNull();
  expect(view.getByText(/1572\.500/)).toBeTruthy();

  await view.rerender(
    <StatCard direction="out" recordCount={1} quantity="0.000" weightKg="0.000" />,
  );
  expect(view.getByText('今日出库')).toBeTruthy();
  expect(view.getByTestId('feather-arrow-up')).toBeTruthy();
  expect(view.getByText('0 件')).toBeTruthy();
});

test('刷新条依次优先展示刷新中、失败与最后刷新时间', async () => {
  const at = new Date(2026, 10, 27, 9, 5, 3);
  const view = await render(<RefreshStamp at={at} refreshing={false} error={false} />);
  expect(view.getByText('最后刷新 09:05:03')).toBeTruthy();

  await view.rerender(<RefreshStamp at={at} refreshing error={false} />);
  expect(view.getByText('刷新中…')).toBeTruthy();

  await view.rerender(<RefreshStamp at={at} refreshing={false} error />);
  expect(view.getByText('刷新失败')).toBeTruthy();
});

test('流水表模式导出卡片展示流水文案并调用 exportMovementDetailsExcel', async () => {
  const view = await render(<ExcelExportCard mode="movements" onSessionExpired={jest.fn()} />);

  expect(view.getByText('导出流水表 Excel')).toBeTruthy();
  expect(view.getByText('明细 + 出入库汇总')).toBeTruthy();
  expect(
    view.getByText(
      '选择时间段（北京时间），按原表格式导出全部入库与出库明细（不含职工信息），附出入库汇总与查询表。',
    ),
  ).toBeTruthy();
  expect(view.getByLabelText('导出流水表到 Excel')).toBeTruthy();
  expect(view.getByText('导出流水表')).toBeTruthy();

  const today = todayInShanghai();
  expect(view.getByTestId('export-from-input').props.value).toBe(`${today.slice(0, 7)}-01`);
  expect(view.getByTestId('export-to-input').props.value).toBe(today);

  await fireEvent.changeText(view.getByTestId('export-from-input'), '2026-11-20');
  await fireEvent.changeText(view.getByTestId('export-to-input'), '2026-11-29');
  await fireEvent.press(view.getByTestId('export-excel-button'));

  expect(await view.findByText('确认导出流水表')).toBeTruthy();
  expect(
    view.getByText(
      '原表 10 张工作表（明细表含日期、商品名称、入库/出库数量与重量，附出入库汇总与查询表，不含职工信息）',
    ),
  ).toBeTruthy();
  expect(view.getByText('所选时间段全部入库与出库流水，不受当前列表筛选影响')).toBeTruthy();

  await fireEvent.press(view.getByTestId('export-confirm-button'));
  await waitFor(() =>
    expect(mockExportMovementDetailsExcel).toHaveBeenCalledWith({
      from: '2026-11-20',
      to: '2026-11-29',
    }),
  );
  expect(mockExportWorkerProductionExcel).not.toHaveBeenCalled();
  expect(mockDeliverExcelFile).toHaveBeenCalledWith(
    expect.objectContaining({ fileName: '简易出入库表-2026-11-29.xlsx' }),
    '2026-11-29',
    '保存或分享流水表 Excel',
  );
  expect(await view.findByText('Excel 已生成')).toBeTruthy();
  expect(view.getByText(/共 3 条流水记录/)).toBeTruthy();
});

test('流水表模式零记录时提示已生成空表', async () => {
  mockExportMovementDetailsExcel.mockResolvedValue({
    fileName: '简易出入库表-2026-11-29.xlsx',
    base64: 'UEsDBAoAAAAA',
    rowCount: 0,
  });
  const view = await render(<ExcelExportCard mode="movements" onSessionExpired={jest.fn()} />);
  await fireEvent.changeText(view.getByTestId('export-from-input'), '2026-11-29');
  await fireEvent.changeText(view.getByTestId('export-to-input'), '2026-11-29');
  await fireEvent.press(view.getByTestId('export-excel-button'));
  await fireEvent.press(view.getByTestId('export-confirm-button'));

  expect(await view.findByText('该时间段没有流水记录，已生成空表')).toBeTruthy();
});

test('职工产量模式导出卡片保留原有文案并调用 exportWorkerProductionExcel', async () => {
  const view = await render(<ExcelExportCard mode="workers" onSessionExpired={jest.fn()} />);

  expect(view.getByText('导出职工产量 Excel')).toBeTruthy();
  expect(view.getByText('汇总 + 按职工明细')).toBeTruthy();
  expect(
    view.getByText(
      '选择时间段（北京时间），按职工、规格、数量、重量生成 .xlsx；首表为产量汇总，后续每名职工一个明细表。',
    ),
  ).toBeTruthy();
  expect(view.getByLabelText('导出到 Excel')).toBeTruthy();

  await fireEvent.changeText(view.getByTestId('export-from-input'), '2026-11-20');
  await fireEvent.changeText(view.getByTestId('export-to-input'), '2026-11-29');
  await fireEvent.press(view.getByTestId('export-excel-button'));

  expect(await view.findByText('确认导出职工产量')).toBeTruthy();
  expect(
    view.getByText('第 1 张「产量汇总」（按职工与规格统计数量、重量），后续每名职工 1 张明细表'),
  ).toBeTruthy();
  expect(view.getByText('所选时间段全部入库生产记录，不受当前列表筛选影响')).toBeTruthy();

  await fireEvent.press(view.getByTestId('export-confirm-button'));
  await waitFor(() =>
    expect(mockExportWorkerProductionExcel).toHaveBeenCalledWith({
      from: '2026-11-20',
      to: '2026-11-29',
    }),
  );
  expect(mockExportMovementDetailsExcel).not.toHaveBeenCalled();
  expect(mockDeliverExcelFile).toHaveBeenCalledWith(
    expect.objectContaining({ fileName: '职工产量统计-2026-11-29.xlsx' }),
    '2026-11-29',
    '保存或分享职工产量 Excel',
  );
  expect(await view.findByText('Excel 已生成')).toBeTruthy();
  expect(view.getByText(/共 2 名职工、2 条记录/)).toBeTruthy();
});

test('职工产量模式零记录时保留原有空表提示', async () => {
  mockExportWorkerProductionExcel.mockResolvedValue({
    fileName: '职工产量统计-2026-11-29.xlsx',
    base64: 'UEsDBAoAAAAA',
    rowCount: 0,
    workerCount: 0,
  });
  const view = await render(<ExcelExportCard mode="workers" onSessionExpired={jest.fn()} />);
  await fireEvent.changeText(view.getByTestId('export-from-input'), '2026-11-29');
  await fireEvent.changeText(view.getByTestId('export-to-input'), '2026-11-29');
  await fireEvent.press(view.getByTestId('export-excel-button'));
  await fireEvent.press(view.getByTestId('export-confirm-button'));

  expect(await view.findByText('该时间段没有生产记录，已生成空表')).toBeTruthy();
});

test('导出遇到 401 UNAUTHORIZED 时展示重新登录并在点击后触发 onSessionExpired', async () => {
  mockExportMovementDetailsExcel.mockRejectedValue(
    new ApiError('UNAUTHORIZED', '登录已过期', { status: 401 }),
  );
  const onSessionExpired = jest.fn();
  const view = await render(<ExcelExportCard mode="movements" onSessionExpired={onSessionExpired} />);

  await fireEvent.changeText(view.getByTestId('export-from-input'), '2026-11-29');
  await fireEvent.changeText(view.getByTestId('export-to-input'), '2026-11-29');
  await fireEvent.press(view.getByTestId('export-excel-button'));
  await fireEvent.press(view.getByTestId('export-confirm-button'));

  expect(await view.findByText('登录已过期')).toBeTruthy();
  expect(mockDeliverExcelFile).not.toHaveBeenCalled();

  await fireEvent.press(view.getByText('重新登录'));
  expect(onSessionExpired).toHaveBeenCalledTimes(1);
});