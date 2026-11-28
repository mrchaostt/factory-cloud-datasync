import { beforeEach, expect, jest, test } from '@jest/globals';
import { fireEvent, render, waitFor, within } from '@testing-library/react-native';
import type { Movement, Worker, WorkerProductionResult } from '@factory-cloud-datasnyc/shared';
import { productionRange, WorkersScreen } from '../src/screens/WorkersScreen';

const mockListWorkers = jest.fn<(query: unknown) => Promise<Worker[]>>();
const mockCreateWorker = jest.fn<(input: unknown) => Promise<Worker>>();
const mockUpdateWorker = jest.fn<(id: string, patch: unknown) => Promise<Worker>>();
const mockDeleteWorker = jest.fn<(id: string) => Promise<void>>();
const mockGetWorkerProduction =
  jest.fn<(id: string, query: unknown) => Promise<WorkerProductionResult>>();

jest.mock('../src/api/client', () => ({
  apiClient: {
    listWorkers: (query: unknown) => mockListWorkers(query),
    createWorker: (input: unknown) => mockCreateWorker(input),
    updateWorker: (id: string, patch: unknown) => mockUpdateWorker(id, patch),
    deleteWorker: (id: string) => mockDeleteWorker(id),
    getWorkerProduction: (id: string, query: unknown) => mockGetWorkerProduction(id, query),
  },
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
  active: true,
  createdAt: new Date(2026, 9, 1, 8, 0, 0).toISOString(),
  updatedAt: new Date(2026, 10, 20, 8, 0, 0).toISOString(),
  deactivatedAt: null,
};

const INACTIVE_WORKER: Worker = {
  ...ACTIVE_WORKER,
  id: 'wk-2',
  name: '李师傅',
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
  createdBy: 'u-viewer',
  createdByName: '李海燕',
  updatedBy: 'u-viewer',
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
  mockListWorkers.mockResolvedValue([ACTIVE_WORKER, INACTIVE_WORKER]);
  mockCreateWorker.mockResolvedValue(ACTIVE_WORKER);
  mockUpdateWorker.mockResolvedValue(ACTIVE_WORKER);
  mockDeleteWorker.mockResolvedValue(undefined);
  mockGetWorkerProduction.mockResolvedValue(PRODUCTION);
});

test('工人列表展示在厂/已离厂状态，并按姓名与包含已离厂筛选', async () => {
  const view = await render(<WorkersScreen onSessionExpired={jest.fn()} />);
  expect(await view.findByText('王师傅')).toBeTruthy();
  expect(view.getByText('李师傅')).toBeTruthy();
  expect(view.getByText('在厂')).toBeTruthy();
  expect(view.getByText('已离厂')).toBeTruthy();
  expect(mockListWorkers).toHaveBeenCalledWith({ keyword: undefined, includeInactive: false });

  await fireEvent.changeText(view.getByLabelText('搜索工人姓名'), ' 王 ');
  await fireEvent.press(view.getByText('查询'));
  await waitFor(() =>
    expect(mockListWorkers).toHaveBeenLastCalledWith({ keyword: '王', includeInactive: false }),
  );

  await fireEvent.press(view.getByTestId('worker-include-inactive'));
  await waitFor(() =>
    expect(mockListWorkers).toHaveBeenLastCalledWith({ keyword: '王', includeInactive: true }),
  );
});

test('新增工人弹窗校验姓名并调用 createWorker', async () => {
  const view = await render(<WorkersScreen onSessionExpired={jest.fn()} />);
  await view.findByText('王师傅');
  await fireEvent.press(view.getByTestId('worker-add-button'));

  await fireEvent.changeText(view.getByLabelText('工人姓名'), '赵师傅');
  await fireEvent.press(view.getByText('保存'));
  await waitFor(() => expect(mockCreateWorker).toHaveBeenCalledWith({ name: '赵师傅' }));
  expect(view.queryByTestId('worker-create-modal')).toBeNull();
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

test('工人详情按规格展示产量汇总与明细，并支持方向筛选', async () => {
  const view = await render(<WorkersScreen onSessionExpired={jest.fn()} />);
  await view.findByText('王师傅');
  await fireEvent.press(view.getByTestId('worker-production-wk-1'));

  expect(await view.findByTestId('production-worker-name')).toBeTruthy();
  expect(view.getByText('名字下按成品规格汇总产量，可直接用于计算工资。')).toBeTruthy();
  const itemCard = view.getByTestId('production-item');
  expect(within(itemCard).getByText('钢丝2.0')).toBeTruthy();
  expect(within(itemCard).getByText('3 笔')).toBeTruthy();
  expect(within(itemCard).getByText('12.500 件')).toBeTruthy();
  expect(within(itemCard).getByText('1440.000 千克')).toBeTruthy();
  expect(within(itemCard).getByText('0.000 件')).toBeTruthy();
  expect(within(itemCard).getByText('0.000 千克')).toBeTruthy();
  expect(view.getByText('明细记录')).toBeTruthy();
  expect(view.getAllByText('王师傅').length).toBeGreaterThan(0);

  expect(mockGetWorkerProduction).toHaveBeenCalledWith(
    'wk-1',
    expect.objectContaining({
      from: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
      to: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
      direction: undefined,
    }),
  );

  await fireEvent.press(view.getByTestId('production-direction-out'));
  await waitFor(() =>
    expect(mockGetWorkerProduction).toHaveBeenLastCalledWith(
      'wk-1',
      expect.objectContaining({ direction: 'out' }),
    ),
  );

  await fireEvent.press(view.getByTestId('production-range-all'));
  await waitFor(() =>
    expect(mockGetWorkerProduction).toHaveBeenLastCalledWith('wk-1', {
      from: undefined,
      to: undefined,
      direction: 'out',
    }),
  );

  await fireEvent.press(view.getByTestId('worker-detail-back'));
  expect(view.getByText('工人')).toBeTruthy();
});

test('日期范围快捷值按本月、近30天与全部计算', () => {
  const today = new Date(2026, 10, 28);
  expect(productionRange('month', today)).toEqual({ from: '2026-11-01', to: '2026-11-28' });
  expect(productionRange('last30', today)).toEqual({ from: '2026-10-30', to: '2026-11-28' });
  expect(productionRange('all', today)).toEqual({});
});
