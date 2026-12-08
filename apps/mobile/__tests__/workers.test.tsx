import { beforeEach, expect, jest, test } from '@jest/globals';
import { fireEvent, render, waitFor, within } from '@testing-library/react-native';
import type {
  Movement,
  MovementExcelExport,
  Worker,
  WorkerProductionResult,
} from '@factory-cloud-datasnyc/shared';
import { productionRange, WorkersScreen } from '../src/screens/WorkersScreen';

const mockListWorkers = jest.fn<(query: unknown) => Promise<Worker[]>>();
const mockCreateWorker = jest.fn<(input: unknown) => Promise<Worker>>();
const mockUpdateWorker = jest.fn<(id: string, patch: unknown) => Promise<Worker>>();
const mockDeleteWorker = jest.fn<(id: string) => Promise<void>>();
const mockGetWorkerProduction =
  jest.fn<(id: string, query: unknown) => Promise<WorkerProductionResult>>();
const mockExportWorkerProductionExcel =
  jest.fn<(range: unknown) => Promise<MovementExcelExport>>();
const mockDeliverExcelFile =
  jest.fn<(result: MovementExcelExport, occurredOn: string) => Promise<void>>();

jest.mock('../src/api/client', () => ({
  apiClient: {
    listWorkers: (query: unknown) => mockListWorkers(query),
    createWorker: (input: unknown) => mockCreateWorker(input),
    updateWorker: (id: string, patch: unknown) => mockUpdateWorker(id, patch),
    deleteWorker: (id: string) => mockDeleteWorker(id),
    getWorkerProduction: (id: string, query: unknown) => mockGetWorkerProduction(id, query),
    exportWorkerProductionExcel: (range: unknown) => mockExportWorkerProductionExcel(range),
  },
}));

jest.mock('../src/lib/excelDelivery', () => ({
  deliverExcelFile: (result: MovementExcelExport, occurredOn: string) =>
    mockDeliverExcelFile(result, occurredOn),
}));

jest.mock('@expo/vector-icons/Feather', () => {
  const React = require('react');
  const { View } = require('react-native');
  return function FeatherMock() {
    return React.createElement(View);
  };
});

const ACTIVE_WORKER: Worker = {
  id: 'wk-1',
  name: '王师傅',
  phone: '13800138000',
  active: true,
  createdAt: new Date(2026, 9, 1, 8, 0, 0).toISOString(),
  updatedAt: new Date(2026, 10, 20, 8, 0, 0).toISOString(),
  deactivatedAt: null,
};

const INACTIVE_WORKER: Worker = {
  ...ACTIVE_WORKER,
  id: 'wk-2',
  name: '李师傅',
  phone: null,
  active: false,
  deactivatedAt: new Date(2026, 10, 20, 8, 0, 0).toISOString(),
};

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

const PRODUCTION: WorkerProductionResult = {
  worker: ACTIVE_WORKER,
  from: '2026-11-01',
  to: '2026-11-28',
  direction: null,
  items: [
    {
      materialId: 'mat-1',
      materialName: '钢丝2.0',
      recordCount: 3,
      inQty: '12.500',
      inWeight: '1440.000',
      outQty: '0.000',
      outWeight: '0.000',
    },
  ],
  movements: [MOVEMENT],
};

beforeEach(() => {
  mockListWorkers.mockReset();
  mockCreateWorker.mockReset();
  mockUpdateWorker.mockReset();
  mockDeleteWorker.mockReset();
  mockGetWorkerProduction.mockReset();
  mockExportWorkerProductionExcel.mockReset();
  mockDeliverExcelFile.mockReset();
  mockListWorkers.mockResolvedValue([ACTIVE_WORKER, INACTIVE_WORKER]);
  mockCreateWorker.mockResolvedValue(ACTIVE_WORKER);
  mockUpdateWorker.mockResolvedValue(ACTIVE_WORKER);
  mockDeleteWorker.mockResolvedValue(undefined);
  mockGetWorkerProduction.mockResolvedValue(PRODUCTION);
  mockExportWorkerProductionExcel.mockResolvedValue({
    fileName: '职工产量统计-2026-11-29.xlsx',
    base64: 'UEsDBAoAAAAA',
    rowCount: 4,
    workerCount: 2,
  });
  mockDeliverExcelFile.mockResolvedValue(undefined);
});

test('职工列表展示电话与在厂/已离厂状态，并按姓名或电话与包含已离厂筛选', async () => {
  const view = await render(<WorkersScreen onSessionExpired={jest.fn()} />);
  expect(await view.findByText('王师傅')).toBeTruthy();
  expect(view.getByText('电话：13800138000')).toBeTruthy();
  expect(view.getByText('李师傅')).toBeTruthy();
  expect(view.queryByTestId('worker-phone-wk-2')).toBeNull();
  expect(view.getByText('在厂')).toBeTruthy();
  expect(view.getByText('已离厂')).toBeTruthy();
  expect(mockListWorkers).toHaveBeenCalledWith({ keyword: undefined, includeInactive: false });

  await fireEvent.changeText(view.getByLabelText('搜索职工姓名或电话'), ' 13800 ');
  await fireEvent.press(view.getByText('查询'));
  await waitFor(() =>
    expect(mockListWorkers).toHaveBeenLastCalledWith({ keyword: '13800', includeInactive: false }),
  );

  await fireEvent.press(view.getByTestId('worker-include-inactive'));
  await waitFor(() =>
    expect(mockListWorkers).toHaveBeenLastCalledWith({ keyword: '13800', includeInactive: true }),
  );
});

test('新增与编辑职工弹窗支持电话号码并调用接口', async () => {
  const view = await render(<WorkersScreen onSessionExpired={jest.fn()} />);
  await view.findByText('王师傅');
  await fireEvent.press(view.getByTestId('worker-add-button'));

  await fireEvent.changeText(view.getByLabelText('职工姓名'), '赵师傅');
  await fireEvent.changeText(view.getByLabelText('电话号码'), '13900139000');
  await fireEvent.press(view.getByText('保存'));
  await waitFor(() =>
    expect(mockCreateWorker).toHaveBeenCalledWith({ name: '赵师傅', phone: '13900139000' }),
  );
  expect(view.queryByTestId('worker-create-modal')).toBeNull();

  await fireEvent.press(view.getByTestId('worker-rename-wk-1'));
  const editModal = view.getByTestId('worker-rename-modal');
  expect(within(editModal).getByLabelText('电话号码').props.value).toBe('13800138000');
  await fireEvent.changeText(within(editModal).getByLabelText('电话号码'), '13700137000');
  await fireEvent.press(within(editModal).getByText('保存'));
  await waitFor(() =>
    expect(mockUpdateWorker).toHaveBeenCalledWith('wk-1', {
      name: '王师傅',
      phone: '13700137000',
    }),
  );
});

test('离厂需二次确认并提示历史流水不受影响，恢复调用 updateWorker', async () => {
  const view = await render(<WorkersScreen onSessionExpired={jest.fn()} />);
  await view.findByText('王师傅');
  await fireEvent.press(view.getByTestId('worker-deactivate-wk-1'));
  const confirmModal = view.getByTestId('worker-deactivate-modal');
  expect(
    within(confirmModal).getByText('离厂不会删除历史流水，仅从在厂列表移除，之后可随时恢复。'),
  ).toBeTruthy();
  await fireEvent.press(within(confirmModal).getByTestId('worker-confirm-deactivate'));
  await waitFor(() => expect(mockDeleteWorker).toHaveBeenCalledWith('wk-1'));

  await fireEvent.press(view.getByTestId('worker-restore-wk-2'));
  await waitFor(() =>
    expect(mockUpdateWorker).toHaveBeenCalledWith('wk-2', { active: true }),
  );
});

test('职工详情仅展示纯入库产量汇总与明细，无出库方向切换', async () => {
  const view = await render(<WorkersScreen onSessionExpired={jest.fn()} />);
  await view.findByText('王师傅');
  await fireEvent.press(view.getByTestId('worker-production-wk-1'));

  expect(await view.findByTestId('production-worker-name')).toBeTruthy();
  expect(view.getByTestId('production-worker-phone').props.children).toEqual(['电话：', '13800138000']);
  expect(view.getByText('入库产量统计')).toBeTruthy();
  expect(view.getByText('入库产量统计（不含出库），按成品规格汇总，可直接用于计算工资。')).toBeTruthy();
  expect(view.queryByTestId('production-direction-out')).toBeNull();
  expect(view.queryByTestId('production-direction-all')).toBeNull();

  const itemCard = view.getByTestId('production-item');
  expect(within(itemCard).getByText('钢丝2.0')).toBeTruthy();
  expect(within(itemCard).getByText('3 笔')).toBeTruthy();
  expect(within(itemCard).getByText('入库数量')).toBeTruthy();
  expect(within(itemCard).getByText('12.5 件')).toBeTruthy();
  expect(within(itemCard).getByText('入库重量')).toBeTruthy();
  expect(within(itemCard).getByText('1440.000 吨')).toBeTruthy();
  expect(within(itemCard).queryByText('出库数量')).toBeNull();
  expect(within(itemCard).queryByText('出库重量')).toBeNull();
  expect(view.getByText('入库明细')).toBeTruthy();
  expect(view.getByText('职工：王师傅')).toBeTruthy();

  expect(mockGetWorkerProduction).toHaveBeenCalledWith(
    'wk-1',
    expect.objectContaining({
      from: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
      to: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
    }),
  );

  await fireEvent.press(view.getByTestId('production-range-all'));
  await waitFor(() =>
    expect(mockGetWorkerProduction).toHaveBeenLastCalledWith('wk-1', {
      from: undefined,
      to: undefined,
    }),
  );

  await fireEvent.press(view.getByTestId('worker-detail-back'));
  expect(view.getByText('职工')).toBeTruthy();
});

test('职工列表展示职工产量导出卡片，可导出所选时间段并调用 exportWorkerProductionExcel', async () => {
  const view = await render(<WorkersScreen onSessionExpired={jest.fn()} />);
  await view.findByText('王师傅');

  expect(view.getByTestId('excel-export-card')).toBeTruthy();
  expect(view.getByText('导出职工产量 Excel')).toBeTruthy();
  expect(view.getByText('汇总 + 按职工明细')).toBeTruthy();
  expect(view.getByLabelText('导出到 Excel')).toBeTruthy();

  await fireEvent.changeText(view.getByTestId('export-from-input'), '2026-11-01');
  await fireEvent.changeText(view.getByTestId('export-to-input'), '2026-11-29');
  await fireEvent.press(view.getByTestId('export-excel-button'));

  expect(await view.findByText('确认导出职工产量')).toBeTruthy();
  await fireEvent.press(view.getByTestId('export-confirm-button'));

  await waitFor(() =>
    expect(mockExportWorkerProductionExcel).toHaveBeenCalledWith({
      from: '2026-11-01',
      to: '2026-11-29',
    }),
  );
  expect(mockDeliverExcelFile).toHaveBeenCalledWith(
    expect.objectContaining({ fileName: '职工产量统计-2026-11-29.xlsx' }),
    '2026-11-29',
  );
  expect(await view.findByText('Excel 已生成')).toBeTruthy();
  expect(view.getByText(/共 2 名职工、4 条记录/)).toBeTruthy();
});

test('日期范围快捷值按本月、近30天与全部计算', () => {
  const today = new Date(2026, 10, 28);
  expect(productionRange('month', today)).toEqual({ from: '2026-11-01', to: '2026-11-28' });
  expect(productionRange('last30', today)).toEqual({ from: '2026-10-30', to: '2026-11-28' });
  expect(productionRange('all', today)).toEqual({});
});
