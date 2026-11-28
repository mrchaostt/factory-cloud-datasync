import { expect, jest, test } from '@jest/globals';
import { fireEvent, render } from '@testing-library/react-native';
import type { Movement, StockRow } from '@factory-cloud-datasnyc/shared';
import { MovementCard } from '../src/components/MovementCard';
import { RefreshStamp } from '../src/components/RefreshStamp';
import { StatCard } from '../src/components/StatCard';
import { StockCard } from '../src/components/StockCard';
import { TabBar } from '../src/components/TabBar';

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
  createdBy: 'u-viewer',
  createdByName: '李海燕',
  updatedBy: 'u-viewer',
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

test('入库流水卡片展示工人、去尾零数量、3位小数重量与朝下箭头，且无编辑/删除入口', async () => {
  const view = await render(<MovementCard item={MOVEMENT} />);
  expect(view.getByText('钢丝2.0')).toBeTruthy();
  expect(view.getByText('入库')).toBeTruthy();
  expect(view.getByTestId('feather-arrow-down')).toBeTruthy();
  expect(view.getByText('12.5 件')).toBeTruthy();
  expect(view.getByText('1440.000 吨')).toBeTruthy();
  expect(view.getByText('创建人 李海燕')).toBeTruthy();
  expect(view.getByText('工人：王师傅')).toBeTruthy();
  expect(view.getByText('11-27')).toBeTruthy();
  expect(view.queryByText('编辑')).toBeNull();
  expect(view.queryByText('删除')).toBeNull();
});

test('入库流水缺少工人时回退为 —，出库流水展示朝上箭头与去向且缺失时回退为 —', async () => {
  const inMissing: Movement = { ...MOVEMENT, direction: 'in', workerId: null, workerName: null };
  const inView = await render(<MovementCard item={inMissing} />);
  expect(inView.getByText('工人：—')).toBeTruthy();
  expect(inView.getByTestId('movement-worker-name').props.children).toBe('工人：—');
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
  expect(outView.queryByText('未关联工人')).toBeNull();

  const outMissing: Movement = { ...outWithDest, destination: null };
  const outMissingView = await render(<MovementCard item={outMissing} />);
  expect(outMissingView.getByText('去向：—')).toBeTruthy();
  expect(outMissingView.queryByText('未关联工人')).toBeNull();
});

test('底部导航提供首页、流水、结存、工人、管理五个入口', async () => {
  const onChange = jest.fn();
  const view = await render(<TabBar active="home" onChange={onChange} />);
  expect(view.getByLabelText('首页')).toBeTruthy();
  expect(view.getByLabelText('流水')).toBeTruthy();
  expect(view.getByLabelText('结存')).toBeTruthy();
  expect(view.getByLabelText('工人')).toBeTruthy();
  expect(view.getByLabelText('管理')).toBeTruthy();
  await fireEvent.press(view.getByLabelText('工人'));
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