import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ApiError } from '@factory-cloud-datasnyc/shared';
import type { ExportSaveResult } from '../electron/bridge';
import { MovementExportDialog } from '../src/components/MovementExportDialog';
import { shanghaiDateISO } from '../src/lib/format';
import { createFakeApi, mkMovementExport } from './helpers';

function setup(options: {
  api?: ReturnType<typeof createFakeApi>;
  saveExport?: (input: { fileName: string; base64: string }) => Promise<ExportSaveResult>;
} = {}) {
  const api = options.api ?? createFakeApi();
  const saveExport =
    options.saveExport ??
    vi.fn(async () => ({
      saved: true,
      canceled: false,
      fileName: '出入库流水_2026-11-30.xlsx',
      filePath: '/tmp/出入库流水_2026-11-30.xlsx'
    }));
  const onClose = vi.fn();
  const onRequireLogin = vi.fn();
  render(
    <MovementExportDialog
      open
      api={api}
      saveExport={saveExport}
      onClose={onClose}
      onRequireLogin={onRequireLogin}
    />
  );
  return { api, saveExport, onClose, onRequireLogin };
}

describe('MovementExportDialog', () => {
  it('默认上海业务当天，显示目标明细表且不导出工人姓名', () => {
    setup();
    expect(screen.getByLabelText(/业务日期/)).toHaveValue(shanghaiDateISO());
    expect(screen.getByText('明细表（第 5 个工作表，表头第 2 行）')).toBeInTheDocument();
    expect(
      screen.getByText('读取所选日期的流水后在本机生成新 .xlsx，保存时由你选择位置；不覆盖原模板或已有文件')
    ).toBeInTheDocument();
    expect(screen.getByText('不导出；创建人姓名也不写入表格')).toBeInTheDocument();
    expect(screen.getByText('不导出工人姓名、创建人姓名；工人信息只用于筛选和云端产量统计。')).toBeInTheDocument();
    expect(screen.queryByText('张三')).not.toBeInTheDocument();
  });

  it('日期可改；生成后按所选日期调用接口并保存到用户选定文件', async () => {
    const { api, saveExport } = setup();
    const user = userEvent.setup();

    fireEvent.change(screen.getByLabelText(/业务日期/), { target: { value: '2026-11-27' } });
    await user.click(screen.getByRole('button', { name: '生成并保存…' }));

    expect(await screen.findByText('已保存 2026-11-27 的 3 条流水')).toBeInTheDocument();
    expect(api.exportMovementsExcel).toHaveBeenCalledWith('2026-11-27');
    expect(saveExport).toHaveBeenCalledWith({
      fileName: '出入库流水_2026-11-30.xlsx',
      base64: 'UEsDBAoAAAAAAAAAIQAAAAAAAAAAAAAAAA=='
    });
    expect(screen.getByText(/位置：\/tmp\/出入库流水_2026-11-30\.xlsx/)).toBeInTheDocument();
  });

  it('提交中显示生成中并禁止重复点击', async () => {
    let resolveExport: (value: ReturnType<typeof mkMovementExport>) => void = () => {};
    const pending = new Promise<ReturnType<typeof mkMovementExport>>((resolve) => {
      resolveExport = resolve;
    });
    const { api } = setup({
      api: createFakeApi({ exportMovementsExcel: vi.fn(() => pending) })
    });
    const user = userEvent.setup();

    await user.click(screen.getByRole('button', { name: '生成并保存…' }));

    expect(await screen.findByRole('button', { name: '生成中…' })).toBeDisabled();
    expect(screen.getByText(/正在读取/)).toBeInTheDocument();
    expect(api.exportMovementsExcel).toHaveBeenCalledTimes(1);

    resolveExport(mkMovementExport());
    expect(await screen.findByText(/已保存 .* 的 3 条流水/)).toBeInTheDocument();
  });

  it('零记录仍生成并保存仅含表头的空表', async () => {
    const { api, saveExport } = setup({
      api: createFakeApi({
        exportMovementsExcel: vi.fn(async () => mkMovementExport({ rowCount: 0 }))
      })
    });
    const user = userEvent.setup();

    await user.click(screen.getByRole('button', { name: '生成并保存…' }));

    expect(await screen.findByText('所选日期没有流水')).toBeInTheDocument();
    expect(screen.getByText(/已保存仅含表头的空表/)).toBeInTheDocument();
    expect(api.exportMovementsExcel).toHaveBeenCalledTimes(1);
    expect(saveExport).toHaveBeenCalledTimes(1);
  });

  it('导出失败显示错误并可重试', async () => {
    const exportMovementsExcel = vi
      .fn()
      .mockRejectedValueOnce(new ApiError('NETWORK_ERROR', '网络不可用，请检查连接后重试。'))
      .mockResolvedValueOnce(mkMovementExport());
    const { api } = setup({ api: createFakeApi({ exportMovementsExcel }) });
    const user = userEvent.setup();

    await user.click(screen.getByRole('button', { name: '生成并保存…' }));
    expect(await screen.findByText('网络不可用，导出未生成')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '重试' }));
    expect(await screen.findByText(/已保存 .* 的 3 条流水/)).toBeInTheDocument();
    expect(api.exportMovementsExcel).toHaveBeenCalledTimes(2);
  });

  it('取数超时提示未生成文件并可重试，不误报结果未知', async () => {
    const exportMovementsExcel = vi
      .fn()
      .mockRejectedValueOnce(new ApiError('TIMEOUT', '请求超时，请稍后重试。'))
      .mockResolvedValueOnce(mkMovementExport());
    const { api } = setup({ api: createFakeApi({ exportMovementsExcel }) });
    const user = userEvent.setup();

    await user.click(screen.getByRole('button', { name: '生成并保存…' }));
    expect(await screen.findByText('请求超时，导出未生成')).toBeInTheDocument();
    expect(screen.queryByText(/结果未知/)).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '重试' }));
    expect(await screen.findByText(/已保存 .* 的 3 条流水/)).toBeInTheDocument();
    expect(api.exportMovementsExcel).toHaveBeenCalledTimes(2);
  });

  it('取消保存后可在不重复生成的前提下重新选择位置', async () => {
    const saveExport = vi
      .fn<() => Promise<ExportSaveResult>>()
      .mockResolvedValueOnce({ saved: false, canceled: true })
      .mockResolvedValueOnce({ saved: true, canceled: false, fileName: '流水.xlsx' });
    const { api } = setup({ saveExport });
    const user = userEvent.setup();

    await user.click(screen.getByRole('button', { name: '生成并保存…' }));
    expect(await screen.findByText('已生成，但未保存')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '重新选择保存位置' }));
    expect(await screen.findByText(/已保存 .* 的 3 条流水/)).toBeInTheDocument();
    expect(api.exportMovementsExcel).toHaveBeenCalledTimes(1);
    expect(saveExport).toHaveBeenCalledTimes(2);
  });

  it('目标已存在时提示自动改名并保留旧文件', async () => {
    const saveExport = vi.fn(async () => ({
      saved: true,
      canceled: false,
      fileName: '流水 (2).xlsx',
      filePath: '/tmp/流水 (2).xlsx',
      renamed: true
    }));
    const { api } = setup({ saveExport });
    const user = userEvent.setup();

    await user.click(screen.getByRole('button', { name: '生成并保存…' }));

    expect(
      await screen.findByText(/目标位置已有同名文件，已自动另存为新文件；旧文件未改动/)
    ).toBeInTheDocument();
    expect(screen.getByText(/流水 \(2\)\.xlsx/)).toBeInTheDocument();
    expect(api.exportMovementsExcel).toHaveBeenCalledTimes(1);
  });

  it('已保存后可另存新名称，复用已生成字节且不重新请求接口', async () => {
    const saveExport = vi
      .fn<(input: { fileName: string; base64: string }) => Promise<ExportSaveResult>>()
      .mockResolvedValueOnce({
        saved: true,
        canceled: false,
        fileName: '流水.xlsx',
        filePath: '/tmp/流水.xlsx'
      })
      .mockResolvedValueOnce({ saved: false, canceled: true });
    const { api } = setup({ saveExport });
    const user = userEvent.setup();

    await user.click(screen.getByRole('button', { name: '生成并保存…' }));
    expect(await screen.findByText(/已保存 .* 的 3 条流水/)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '另存为新文件' }));

    expect(await screen.findByText('已生成，本次未另存')).toBeInTheDocument();
    expect(screen.getByText(/上一份文件仍在：流水\.xlsx/)).toBeInTheDocument();
    expect(api.exportMovementsExcel).toHaveBeenCalledTimes(1);
    expect(saveExport).toHaveBeenCalledTimes(2);
    expect(saveExport.mock.calls[1]?.[0]).toEqual(saveExport.mock.calls[0]?.[0]);
  });

  it('401 提供重新登录动作', async () => {
    const { onRequireLogin } = setup({
      api: createFakeApi({
        exportMovementsExcel: vi.fn(async () => {
          throw new ApiError('UNAUTHORIZED', '登录已过期，请重新登录。');
        })
      })
    });
    const user = userEvent.setup();

    await user.click(screen.getByRole('button', { name: '生成并保存…' }));
    expect(await screen.findByText('登录已过期')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '重新登录' }));
    expect(onRequireLogin).toHaveBeenCalledTimes(1);
  });
});
