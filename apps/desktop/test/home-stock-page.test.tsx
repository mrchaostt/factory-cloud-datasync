import { describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { HomePage } from '../src/pages/HomePage';
import { StockPage } from '../src/pages/StockPage';
import {
  createFakeApi,
  mkPage,
  mkStats,
  mkStockRow,
  pageProps,
  renderWithApi
} from './helpers';

describe('HomePage', () => {
  it('展示今日入库/出库的记录数、总数量与总重量', async () => {
    const onCreate = vi.fn();
    renderWithApi(
      <HomePage {...pageProps} onCreate={onCreate} />,
      createFakeApi({ statsToday: vi.fn(async () => mkStats()) })
    );
    expect(await screen.findByText('513.000')).toBeInTheDocument();
    expect(screen.getByText('2026年11月27日 星期五')).toBeInTheDocument();
    expect(screen.getByText('1572.500')).toBeInTheDocument();
    expect(screen.getByText('126.000')).toBeInTheDocument();
    expect(screen.getByText('243.600')).toBeInTheDocument();
    expect(screen.getByText('3')).toBeInTheDocument();
    expect(screen.getByText('2')).toBeInTheDocument();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /新增出库/ }));
    expect(onCreate).toHaveBeenCalledWith('out');
  });

  it('空数据统计为 0 并提示', async () => {
    renderWithApi(
      <HomePage
        {...pageProps}
        onCreate={() => {}}
      />,
      createFakeApi({
        statsToday: vi.fn(async () => ({
          date: '2026-11-27',
          in: { recordCount: 0, quantity: '0.000', weightKg: '0.000' },
          out: { recordCount: 0, quantity: '0.000', weightKg: '0.000' }
        }))
      })
    );
    expect(await screen.findByText('今日暂无入库记录')).toBeInTheDocument();
    expect(screen.getByText('今日暂无出库记录')).toBeInTheDocument();
  });
});

describe('StockPage', () => {
  it('按物料名称展示累计入库/出库/结存并可筛选重置', async () => {
    const api = createFakeApi({
      listStock: vi.fn(async () => mkPage([mkStockRow()], 1, 20, 1))
    });
    renderWithApi(<StockPage {...pageProps} />, api);
    await screen.findByText('钢丝2.0');
    expect(screen.getByText('20.000 件')).toBeInTheDocument();
    expect(screen.getByText('15.000 件')).toBeInTheDocument();
    expect(screen.getByText('5.000 件')).toBeInTheDocument();
    expect(screen.getByText('共 1 条 · 每页 20 条')).toBeInTheDocument();

    const user = userEvent.setup();
    await user.type(screen.getByLabelText('搜索关键字'), '钢丝');
    await user.click(screen.getByRole('button', { name: '查询' }));
    await waitFor(() => expect(api.listStock).toHaveBeenLastCalledWith(expect.objectContaining({ keyword: '钢丝', page: 1 })));

    await user.click(screen.getByRole('button', { name: '重置' }));
    await waitFor(() => expect(api.listStock).toHaveBeenLastCalledWith(expect.objectContaining({ keyword: undefined, page: 1 })));
    expect((screen.getByLabelText('搜索关键字') as HTMLInputElement).value).toBe('');
  });

  it('结存空态', async () => {
    renderWithApi(
      <StockPage {...pageProps} />,
      createFakeApi({ listStock: vi.fn(async () => mkPage([], 1, 20, 0)) })
    );
    await screen.findByText('暂无结存数据');
  });
});