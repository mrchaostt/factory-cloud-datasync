import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ApiError } from '@factory-cloud-datasnyc/shared';
import type { ExportSaveResult } from '../electron/bridge';
import {
  MovementExportDialog,
  type MovementExportMode
} from '../src/components/MovementExportDialog';
import { shanghaiDateISO } from '../src/lib/format';
import { createFakeApi, mkMovementExport } from './helpers';

function setup(
  options: {
    api?: ReturnType<typeof createFakeApi>;
    saveExport?: (input: { fileName: string; base64: string }) => Promise<ExportSaveResult>;
    mode?: MovementExportMode;
  } = {}
) {
  const api = options.api ?? createFakeApi();
  // 默认保存结果按导出模式给对应文件名，避免流水表用例串用职工产量统计的文件名。
  const defaultFileName =
    options.mode === 'workers'
      ? '职工产量统计-2026-11-01_至_2026-11-30.xlsx'
      : '简易出入库表-2026-11-01_至_2026-11-30.xlsx';
  const saveExport =
    options.saveExport ??
    vi.fn(async () => ({
      saved: true,
      canceled: false,
      fileName: defaultFileName,
      filePath: `/tmp/${defaultFileName}`
    }));
  const onClose = vi.fn();
  const onRequireLogin = vi.fn();
  render(
    <MovementExportDialog
      open
      mode={options.mode}
      api={api}
      saveExport={saveExport}
      onClose={onClose}
      onRequireLogin={onRequireLogin}
    />
  );
  return { api, saveExport, onClose, onRequireLogin };
}

describe('MovementExportDialog · 流水表（mode="movements"）', () => {
  it('标题与说明按流水表口径：9 列表头、附出入库汇总与查询表、不含职工信息', () => {
    setup();
    expect(screen.getByRole('dialog')).toHaveAccessibleName('导出流水表到 Excel');
    expect(screen.getByText(/读取全部入库与出库明细/)).toBeInTheDocument();
    expect(
      screen.getAllByText(/日期、编号、商品名称、单价、入库、出库、备注、入库重量、出库重量/).length
    ).toBeGreaterThan(0);
    expect(screen.getByText(/不含职工信息/)).toBeInTheDocument();
    expect(screen.getByText(/「出入库汇总」/)).toBeInTheDocument();
  });

  it('默认本月 1 日至今天', () => {
    setup();
    const today = shanghaiDateISO();
    const firstDay = `${today.slice(0, 7)}-01`;
    expect(screen.getByLabelText('开始日期')).toHaveValue(firstDay);
    expect(screen.getByLabelText('结束日期')).toHaveValue(today);
  });

  it('按时间段调用 exportMovementDetailsExcel 并按流水条数展示摘要', async () => {
    const { api, saveExport } = setup({
      api: createFakeApi({
        exportMovementDetailsExcel: vi.fn(async () =>
          mkMovementExport({
            fileName: '简易出入库表-2026-11-01_至_2026-11-27.xlsx',
            rowCount: 5
          })
        )
      }),
      saveExport: vi.fn(async () => ({
        saved: true,
        canceled: false,
        fileName: '简易出入库表-2026-11-01_至_2026-11-27.xlsx',
        filePath: '/tmp/简易出入库表-2026-11-01_至_2026-11-27.xlsx'
      }))
    });
    const user = userEvent.setup();

    fireEvent.change(screen.getByLabelText('开始日期'), { target: { value: '2026-11-01' } });
    fireEvent.change(screen.getByLabelText('结束日期'), { target: { value: '2026-11-27' } });
    await user.click(screen.getByRole('button', { name: '生成并保存…' }));

    expect(await screen.findByText('已保存 2026-11-01 至 2026-11-27 的流水表')).toBeInTheDocument();
    expect(api.exportMovementDetailsExcel).toHaveBeenCalledWith({
      from: '2026-11-01',
      to: '2026-11-27'
    });
    expect(api.exportWorkerProductionExcel).not.toHaveBeenCalled();
    expect(saveExport).toHaveBeenCalledWith({
      fileName: '简易出入库表-2026-11-01_至_2026-11-27.xlsx',
      base64: 'UEsDBAoAAAAAAAAAIQAAAAAAAAAAAAAAAA=='
    });
    expect(screen.getByText(/^共 5 条流水记录 · 文件：/)).toBeInTheDocument();
  });

  it('生成中文案按入出库流水口径', async () => {
    let resolveExport: (value: ReturnType<typeof mkMovementExport>) => void = () => {};
    const pending = new Promise<ReturnType<typeof mkMovementExport>>((resolve) => {
      resolveExport = resolve;
    });
    const { api } = setup({
      api: createFakeApi({ exportMovementDetailsExcel: vi.fn(() => pending) })
    });
    const user = userEvent.setup();

    fireEvent.change(screen.getByLabelText('开始日期'), { target: { value: '2026-11-01' } });
    fireEvent.change(screen.getByLabelText('结束日期'), { target: { value: '2026-11-27' } });
    await user.click(screen.getByRole('button', { name: '生成并保存…' }));

    expect(await screen.findByRole('button', { name: '生成中…' })).toBeDisabled();
    expect(
      screen.getByText('正在读取 2026-11-01 至 2026-11-27 的入出库流水并生成工作簿…')
    ).toBeInTheDocument();
    expect(api.exportMovementDetailsExcel).toHaveBeenCalledTimes(1);

    resolveExport(mkMovementExport());
    expect(await screen.findByText(/已保存 .* 的流水表/)).toBeInTheDocument();
  });

  it('零记录仍生成并保存空流水表', async () => {
    const { api, saveExport } = setup({
      api: createFakeApi({
        exportMovementDetailsExcel: vi.fn(async () => mkMovementExport({ rowCount: 0 }))
      })
    });
    const user = userEvent.setup();

    await user.click(screen.getByRole('button', { name: '生成并保存…' }));

    expect(await screen.findByText('所选时间段没有流水记录')).toBeInTheDocument();
    expect(screen.getByText(/已保存空流水表/)).toBeInTheDocument();
    expect(api.exportMovementDetailsExcel).toHaveBeenCalledTimes(1);
    expect(saveExport).toHaveBeenCalledTimes(1);
  });

  it('取消保存提示按流水记录口径', async () => {
    const saveExport = vi.fn(async () => ({ saved: false, canceled: true }));
    setup({ saveExport });
    const user = userEvent.setup();

    await user.click(screen.getByRole('button', { name: '生成并保存…' }));
    expect(await screen.findByText('已生成，但未保存')).toBeInTheDocument();
    expect(
      screen.getByText(/已生成 2 条流水记录；你取消了保存位置选择。/)
    ).toBeInTheDocument();
  });

  it('开始日期晚于结束日期时禁止导出', async () => {
    setup();
    fireEvent.change(screen.getByLabelText('开始日期'), { target: { value: '2026-12-10' } });
    fireEvent.change(screen.getByLabelText('结束日期'), { target: { value: '2026-12-01' } });
    expect(screen.getByText('开始日期不能晚于结束日期。')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '生成并保存…' })).toBeDisabled();
  });

  it('支持「今天」快捷按钮', async () => {
    setup();
    const user = userEvent.setup();
    const today = shanghaiDateISO();

    await user.click(screen.getByRole('button', { name: '今天' }));
    expect(screen.getByLabelText('开始日期')).toHaveValue(today);
    expect(screen.getByLabelText('结束日期')).toHaveValue(today);
  });
});

describe('MovementExportDialog · 职工产量（mode="workers"）', () => {
  it('保留「产量汇总 + 按职工明细」结构说明', () => {
    setup({ mode: 'workers' });
    expect(screen.getByRole('dialog')).toHaveAccessibleName('导出职工产量到 Excel');
    expect(screen.getByText(/「产量汇总」/)).toBeInTheDocument();
    expect(screen.getByText(/按每位职工独立建表/)).toBeInTheDocument();
  });

  it('按时间段调用 exportWorkerProductionExcel 并按职工/条数展示摘录', async () => {
    const { api } = setup({
      mode: 'workers',
      api: createFakeApi({
        exportWorkerProductionExcel: vi.fn(async () =>
          mkMovementExport({
            fileName: '职工产量统计-2026-11-01_至_2026-11-27.xlsx',
            rowCount: 5,
            workerCount: 2
          })
        )
      })
    });
    const user = userEvent.setup();

    fireEvent.change(screen.getByLabelText('开始日期'), { target: { value: '2026-11-01' } });
    fireEvent.change(screen.getByLabelText('结束日期'), { target: { value: '2026-11-27' } });
    await user.click(screen.getByRole('button', { name: '生成并保存…' }));

    expect(await screen.findByText('已保存 2026-11-01 至 2026-11-27 的产量统计')).toBeInTheDocument();
    expect(api.exportWorkerProductionExcel).toHaveBeenCalledWith({
      from: '2026-11-01',
      to: '2026-11-27'
    });
    expect(api.exportMovementDetailsExcel).not.toHaveBeenCalled();
    expect(screen.getByText(/共 2 名职工、5 条入库记录/)).toBeInTheDocument();
  });

  it('保存职工产量表时向主进程声明 requireManager，由主进程二次校验管理角色', async () => {
    const { saveExport } = setup({
      mode: 'workers',
      api: createFakeApi({
        exportWorkerProductionExcel: vi.fn(async () =>
          mkMovementExport({
            fileName: '职工产量统计-2026-11-01_至_2026-11-27.xlsx',
            rowCount: 2,
            workerCount: 1
          })
        )
      })
    });
    const user = userEvent.setup();

    await user.click(screen.getByRole('button', { name: '生成并保存…' }));

    expect(await screen.findByText(/已保存 .* 的产量统计/)).toBeInTheDocument();
    expect(saveExport).toHaveBeenCalledTimes(1);
    expect(saveExport).toHaveBeenCalledWith(
      expect.objectContaining({
        fileName: '职工产量统计-2026-11-01_至_2026-11-27.xlsx',
        requireManager: true
      })
    );
  });

  it('生成中文案按职工生产记录口径', async () => {
    let resolveExport: (value: ReturnType<typeof mkMovementExport>) => void = () => {};
    const pending = new Promise<ReturnType<typeof mkMovementExport>>((resolve) => {
      resolveExport = resolve;
    });
    const { api } = setup({
      mode: 'workers',
      api: createFakeApi({ exportWorkerProductionExcel: vi.fn(() => pending) })
    });
    const user = userEvent.setup();

    await user.click(screen.getByRole('button', { name: '生成并保存…' }));
    expect(await screen.findByRole('button', { name: '生成中…' })).toBeDisabled();
    expect(screen.getByText(/的职工生产记录并生成工作簿…/)).toBeInTheDocument();
    expect(api.exportWorkerProductionExcel).toHaveBeenCalledTimes(1);

    resolveExport(mkMovementExport());
    expect(await screen.findByText(/已保存 .* 的产量统计/)).toBeInTheDocument();
  });

  it('零记录仍生成并保存空汇总表', async () => {
    const { api, saveExport } = setup({
      mode: 'workers',
      api: createFakeApi({
        exportWorkerProductionExcel: vi.fn(async () => ({
          ...mkMovementExport({ rowCount: 0 }),
          workerCount: 0
        }))
      })
    });
    const user = userEvent.setup();

    await user.click(screen.getByRole('button', { name: '生成并保存…' }));

    expect(await screen.findByText('所选时间段没有生产记录')).toBeInTheDocument();
    expect(screen.getByText(/已保存空汇总表/)).toBeInTheDocument();
    expect(api.exportWorkerProductionExcel).toHaveBeenCalledTimes(1);
    expect(saveExport).toHaveBeenCalledTimes(1);
  });

  it('取消保存可重新选择位置而不重复请求接口，提示按职工/条数口径', async () => {
    const saveExport = vi
      .fn()
      .mockResolvedValueOnce({ saved: false, canceled: true })
      .mockResolvedValueOnce({
        saved: true,
        canceled: false,
        fileName: '职工产量统计-2026-11-30.xlsx',
        filePath: '/tmp/职工产量统计-2026-11-30.xlsx'
      });
    const { api } = setup({ mode: 'workers', saveExport });
    const user = userEvent.setup();

    await user.click(screen.getByRole('button', { name: '生成并保存…' }));
    expect(await screen.findByText('已生成，但未保存')).toBeInTheDocument();
    expect(
      screen.getByText(/已生成 1 名职工、3 条记录；你取消了保存位置选择。/)
    ).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '重新选择保存位置' }));
    expect(await screen.findByText(/已保存 .* 的产量统计/)).toBeInTheDocument();
    expect(api.exportWorkerProductionExcel).toHaveBeenCalledTimes(1);
    expect(saveExport).toHaveBeenCalledTimes(2);
  });
});

describe('MovementExportDialog · 公共失败路径', () => {
  it('导出失败显示错误并可重试', async () => {
    const exportMovementDetailsExcel = vi
      .fn()
      .mockRejectedValueOnce(new ApiError('NETWORK_ERROR', '网络不可用，请检查连接后重试。'))
      .mockResolvedValueOnce(mkMovementExport());
    const { api } = setup({ api: createFakeApi({ exportMovementDetailsExcel }) });
    const user = userEvent.setup();

    await user.click(screen.getByRole('button', { name: '生成并保存…' }));
    expect(await screen.findByText('网络不可用，导出未生成')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '重试' }));
    expect(await screen.findByText(/已保存 .* 的流水表/)).toBeInTheDocument();
    expect(api.exportMovementDetailsExcel).toHaveBeenCalledTimes(2);
  });

  it('401 给出重新登录入口', async () => {
    const { onRequireLogin } = setup({
      api: createFakeApi({
        exportMovementDetailsExcel: vi.fn(async () => {
          throw new ApiError('UNAUTHORIZED', '登录已过期，请重新登录。');
        })
      })
    });
    const user = userEvent.setup();

    await user.click(screen.getByRole('button', { name: '生成并保存…' }));
    await user.click(await screen.findByRole('button', { name: '重新登录' }));
    expect(onRequireLogin).toHaveBeenCalledTimes(1);
  });
});
