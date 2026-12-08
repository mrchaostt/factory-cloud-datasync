import { Directory, File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import type { MovementExcelExport } from '@factory-cloud-datasnyc/shared';
import { buildExportFileName } from './excelFile';

const EXPORT_DIRECTORY = 'movements-export';

export const XLSX_MIME_TYPE =
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

/**
 * 把导出的 base64 写成 App 缓存目录里的真实 .xlsx，再交给系统分享/保存面板。
 * 缓存目录在 App 私有空间内；每次导出先清掉上一次的临时副本，避免残留。
 * `dialogTitle` 由调用方按导出类型传入，空串时回退为通用文案。
 */
export async function deliverExcelFile(
  result: MovementExcelExport,
  occurredOn: string,
  dialogTitle: string = '保存或分享 Excel',
): Promise<void> {
  if (result.base64.length === 0) {
    throw new Error('生成的 Excel 文件为空。');
  }
  if (!Number.isInteger(result.rowCount) || result.rowCount < 0) {
    throw new Error('生成的记录数无效。');
  }

  if (!(await Sharing.isAvailableAsync())) {
    throw new Error('当前设备不支持系统分享，无法保存 Excel 文件。');
  }

  const directory = new Directory(Paths.cache, EXPORT_DIRECTORY);
  if (directory.exists) {
    directory.delete();
  }
  directory.create({ intermediates: true });

  try {
    const file = new File(directory, buildExportFileName(result.fileName, occurredOn));
    file.create({ overwrite: true });
    await file.write(result.base64, { encoding: 'base64' });
    await Sharing.shareAsync(file.uri, {
      mimeType: XLSX_MIME_TYPE,
      dialogTitle: dialogTitle.trim() || '保存或分享 Excel',
      UTI: 'org.openxmlformats.spreadsheetml.sheet',
    });
  } catch (error) {
    // 写入或拉起分享失败时清掉半成品；成功分享的文件留给系统保存，由下次导出清理。
    try {
      if (directory.exists) {
        directory.delete();
      }
    } catch {
      // 清理失败不覆盖原始错误
    }
    throw error;
  }
}
