import { beforeEach, expect, jest, test } from '@jest/globals';
import { deliverExcelFile, XLSX_MIME_TYPE } from '../src/lib/excelDelivery';

const mockDirectoryExists = { value: true };
const mockDirectoryConstructor = jest.fn();
const mockDirectoryDelete = jest.fn();
const mockDirectoryCreate = jest.fn();
const mockFileConstructor = jest.fn();
const mockFileCreate = jest.fn();
const mockFileWrite = jest.fn<(content: string, options: unknown) => Promise<void>>();
const mockIsAvailableAsync = jest.fn<() => Promise<boolean>>();
const mockShareAsync = jest.fn<(uri: string, options: unknown) => Promise<void>>();

jest.mock('expo-file-system', () => {
  class MockDirectory {
    constructor(...uris: unknown[]) {
      mockDirectoryConstructor(...uris);
    }

    get exists(): boolean {
      return mockDirectoryExists.value;
    }

    delete(): void {
      mockDirectoryDelete();
    }

    create(options: unknown): void {
      mockDirectoryCreate(options);
    }
  }

  class MockFile {
    uri = 'file:///cache/movements-export/report.xlsx';

    constructor(...uris: unknown[]) {
      mockFileConstructor(...uris);
    }

    create(options: unknown): void {
      mockFileCreate(options);
    }

    write(content: string, options: unknown): Promise<void> {
      return mockFileWrite(content, options);
    }
  }

  return {
    Directory: MockDirectory,
    File: MockFile,
    Paths: { cache: 'file:///cache' },
  };
});

jest.mock('expo-sharing', () => ({
  isAvailableAsync: () => mockIsAvailableAsync(),
  shareAsync: (uri: string, options: unknown) => mockShareAsync(uri, options),
}));

const RESULT = {
  fileName: '../../流水:导出?.xlsx',
  base64: 'UEsDBAoAAAAA',
  rowCount: 2,
};

beforeEach(() => {
  mockDirectoryExists.value = true;
  mockDirectoryConstructor.mockClear();
  mockDirectoryDelete.mockClear();
  mockDirectoryCreate.mockClear();
  mockFileConstructor.mockClear();
  mockFileCreate.mockClear();
  mockFileWrite.mockReset();
  mockIsAvailableAsync.mockReset();
  mockShareAsync.mockReset();
  mockFileWrite.mockResolvedValue(undefined);
  mockIsAvailableAsync.mockResolvedValue(true);
  mockShareAsync.mockResolvedValue(undefined);
});

test('把 base64 写成缓存目录里的真实 .xlsx 后交给系统分享', async () => {
  await deliverExcelFile(RESULT, '2026-11-29');

  expect(mockDirectoryConstructor).toHaveBeenCalledWith('file:///cache', 'movements-export');
  expect(mockDirectoryDelete).toHaveBeenCalledTimes(1);
  expect(mockDirectoryCreate).toHaveBeenCalledWith({ intermediates: true });
  expect(mockFileConstructor.mock.calls[0]?.[1]).toBe('流水_导出_.xlsx');
  expect(mockFileCreate).toHaveBeenCalledWith({ overwrite: true });
  expect(mockFileWrite).toHaveBeenCalledWith('UEsDBAoAAAAA', { encoding: 'base64' });
  expect(mockShareAsync).toHaveBeenCalledWith(
    'file:///cache/movements-export/report.xlsx',
    expect.objectContaining({
      mimeType: XLSX_MIME_TYPE,
      dialogTitle: '保存或分享 Excel',
      UTI: 'org.openxmlformats.spreadsheetml.sheet',
    }),
  );
  expect(mockDirectoryDelete).toHaveBeenCalledTimes(1);
});

test('自定义 dialogTitle 原样透传给系统分享面板', async () => {
  await deliverExcelFile(RESULT, '2026-11-29', '保存或分享流水表 Excel');

  expect(mockShareAsync).toHaveBeenCalledWith(
    'file:///cache/movements-export/report.xlsx',
    expect.objectContaining({ dialogTitle: '保存或分享流水表 Excel' }),
  );
});

test('dialogTitle 为空白时回退为通用文案', async () => {
  await deliverExcelFile(RESULT, '2026-11-29', '   ');

  expect(mockShareAsync).toHaveBeenCalledWith(
    'file:///cache/movements-export/report.xlsx',
    expect.objectContaining({ dialogTitle: '保存或分享 Excel' }),
  );
});

test('空文件或非法记录数在写盘前拒绝', async () => {
  await expect(
    deliverExcelFile({ ...RESULT, base64: '' }, '2026-11-29'),
  ).rejects.toThrow('生成的 Excel 文件为空。');
  await expect(
    deliverExcelFile({ ...RESULT, rowCount: -1 }, '2026-11-29'),
  ).rejects.toThrow('生成的记录数无效。');

  expect(mockIsAvailableAsync).not.toHaveBeenCalled();
  expect(mockDirectoryCreate).not.toHaveBeenCalled();
});

test('系统分享不可用时明确失败，不写临时文件', async () => {
  mockIsAvailableAsync.mockResolvedValue(false);

  await expect(deliverExcelFile(RESULT, '2026-11-29')).rejects.toThrow(
    '当前设备不支持系统分享，无法保存 Excel 文件。',
  );
  expect(mockDirectoryCreate).not.toHaveBeenCalled();
});

test('写盘或拉起分享失败时清理半成品并保留原始错误', async () => {
  mockShareAsync.mockRejectedValue(new Error('share failed'));

  await expect(deliverExcelFile(RESULT, '2026-11-29')).rejects.toThrow('share failed');
  expect(mockDirectoryDelete).toHaveBeenCalledTimes(2);
});
