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
    expect(await screen.findByText('513')).toBeInTheDocument();
    expect(screen.queryByText('513.000')).not.toBeInTheDocument();
    expect(screen.getByText('2026年11月27日 星期五')).toBeInTheDocument();
    expect(screen.getByText(/数量为整数（件），重量保留 3 位小数（吨）/)).toBeInTheDocument();
    expect(screen.getByText('1572.500')).toBeInTheDocument();
    expect(screen.getByText('126')).toBeInTheDocument();
    expect(screen.queryByText('126.000')).not.toBeInTheDocument();
    expect(screen.getByText('243.600')).toBeInTheDocument();
    expect(screen.getByText('3')).toBeInTheDocument();
    expect(screen.getByText('2')).toBeInTheDocument();
    // 入库箭头朝下、出库箭头朝上
    const inTag = document.querySelector('.tag--in svg path');
    const outTag = document.querySelector('.tag--out svg path');
    expect(inTag?.getAttribute('d')).toBe('M12 5v14M6 13l6 6 6-6');
    expect(outTag?.getAttribute('d')).toBe('M12 19V5M6 11l6-6 6 6');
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
    expect(screen.getByText('20 件')).toBeInTheDocument();
    expect(screen.getByText('15 件')).toBeInTheDocument();
    expect(screen.getByText('5 件')).toBeInTheDocument();
    expect(screen.queryByText('20.000 件')).not.toBeInTheDocument();
    expect(screen.getByText('共 1 条 · 每页 20 条')).toBeInTheDocument();

    const user = userEvent.setup();
    await user.type(screen.getByLabelText('搜索关键字'), '钢丝');
    await user.type(screen.getByLabelText('开始日期'), '2026-11-01');
    await user.type(screen.getByLabelText('结束日期'), '2026-11-28');
    await user.click(screen.getByRole('button', { name: '查询' }));
    await waitFor(() =>
      expect(api.listStock).toHaveBeenLastCalledWith(
        expect.objectContaining({
          keyword: '钢丝',
          from: '2026-11-01',
          to: '2026-11-28',
          page: 1
        })
      )
    );

    await user.click(screen.getByRole('button', { name: '重置' }));
    await waitFor(() =>
      expect(api.listStock).toHaveBeenLastCalledWith(
        expect.objectContaining({
          keyword: undefined,
          from: undefined,
          to: undefined,
          page: 1
        })
      )
    );
    expect((screen.getByLabelText('搜索关键字') as HTMLInputElement).value).toBe('');
    expect((screen.getByLabelText('开始日期') as HTMLInputElement).value).toBe('');
    expect((screen.getByLabelText('结束日期') as HTMLInputElement).value).toBe('');
  });

  it('结存空态', async () => {
    renderWithApi(
      <StockPage {...pageProps} />,
      createFakeApi({ listStock: vi.fn(async () => mkPage([], 1, 20, 0)) })
    );
    await screen.findByText('暂无结存数据');
  });
});