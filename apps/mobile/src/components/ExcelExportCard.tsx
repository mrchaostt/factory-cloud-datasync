import Feather from '@expo/vector-icons/Feather';
import { useRef, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import type { MovementExcelExport } from '@factory-cloud-datasnyc/shared';
import { apiClient } from '../api/client';
import { Banner, type BannerAction, type BannerTone } from './Banner';
import { ModalSheet } from './ModalSheet';
import { toApiError, describeError } from '../lib/apiError';
import {
  isValidBusinessDate,
  shiftBusinessDate,
  todayInShanghai,
} from '../lib/businessDate';
import { deliverExcelFile } from '../lib/excelDelivery';
import { formatDateFullCNFromISO } from '../lib/format';
import { colors, radius } from '../theme';

export interface ExcelExportCardProps {
  onSessionExpired: () => void;
}

interface ExportNotice {
  tone: BannerTone;
  title: string;
  message: string;
  action: 'relogin' | 'retry' | null;
}

function errorMessage(error: unknown): string {
  return error instanceof Error && error.message.length > 0
    ? error.message
    : '请检查存储空间与系统分享权限后重试。';
}

/**
 * 流水页 Excel 导出：业务日期独立于列表筛选，默认上海当天；
 * 确认后请求单日全量数据，写成真实 .xlsx 再交给 Android 系统分享/保存面板。
 */
export function ExcelExportCard({ onSessionExpired }: ExcelExportCardProps) {
  const [exportDate, setExportDate] = useState(() => todayInShanghai());
  const [confirmVisible, setConfirmVisible] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [notice, setNotice] = useState<ExportNotice | null>(null);
  const submittingRef = useRef(false);

  const dateValid = isValidBusinessDate(exportDate);

  const runExport = async (date: string) => {
    if (submittingRef.current || !isValidBusinessDate(date)) {
      return;
    }
    submittingRef.current = true;
    setSubmitting(true);
    setNotice(null);

    let result: MovementExcelExport;
    try {
      result = await apiClient.exportMovementsExcel(date);
    } catch (caught) {
      const description = describeError(toApiError(caught));
      setNotice({
        tone: 'danger',
        title: description.title === '加载失败' ? '导出失败' : description.title,
        message: description.message,
        action: description.action,
      });
      submittingRef.current = false;
      setSubmitting(false);
      return;
    }

    try {
      await deliverExcelFile(result, date);
    } catch (caught) {
      setNotice({
        tone: 'danger',
        title: '文件保存失败',
        message: errorMessage(caught),
        action: 'retry',
      });
      submittingRef.current = false;
      setSubmitting(false);
      return;
    }

    const dateLabel = formatDateFullCNFromISO(date);
    setNotice(
      result.rowCount === 0
        ? {
            tone: 'warn',
            title: '当天没有记录，已生成空表',
            message: `${dateLabel}没有入库/出库记录；文件仍是有效的 .xlsx，可在系统分享面板保存。`,
            action: null,
          }
        : {
            tone: 'success',
            title: 'Excel 已生成',
            message: `${dateLabel}共 ${result.rowCount} 条记录，已打开系统分享/保存面板。`,
            action: null,
          },
    );
    submittingRef.current = false;
    setSubmitting(false);
  };

  const openConfirm = () => {
    if (submitting || !dateValid) {
      setNotice({
        tone: 'danger',
        title: '日期无效',
        message: '请选择有效的业务日期（YYYY-MM-DD）后再导出。',
        action: null,
      });
      return;
    }
    setNotice(null);
    setConfirmVisible(true);
  };

  const cancelConfirm = () => {
    setConfirmVisible(false);
  };

  const confirmExport = () => {
    const date = exportDate;
    setConfirmVisible(false);
    void runExport(date);
  };

  const changeDate = (next: string) => {
    setExportDate(next);
    setNotice(null);
  };

  const noticeActions: BannerAction[] | undefined =
    notice?.action === 'relogin'
      ? [{ label: '重新登录', primary: true, onPress: onSessionExpired }]
      : notice?.action === 'retry'
        ? [{ label: '重试', primary: true, onPress: () => void runExport(exportDate) }]
        : undefined;

  return (
    <View style={styles.card} testID="excel-export-card">
      <View style={styles.titleRow}>
        <Feather name="download" size={16} color={colors.brand} />
        <Text style={styles.title}>导出到 Excel</Text>
        <View style={styles.badge}>
          <Text style={styles.badgeText}>不含工人姓名</Text>
        </View>
      </View>
      <Text style={styles.subtitle}>
        选择业务日期（北京时间），读取当天全部入库/出库记录，在本机生成 .xlsx 文件；不受上方列表筛选影响。
      </Text>

      <View style={styles.dateRow}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="前一天"
          testID="export-date-prev"
          disabled={submitting}
          onPress={() => changeDate(shiftBusinessDate(exportDate, -1))}
          style={styles.stepButton}
        >
          <Feather name="chevron-left" size={16} color={colors.ink2} />
        </Pressable>
        <TextInput
          value={exportDate}
          onChangeText={changeDate}
          editable={!submitting}
          placeholder="YYYY-MM-DD"
          placeholderTextColor={colors.ink4}
          returnKeyType="done"
          autoCapitalize="none"
          autoCorrect={false}
          maxLength={10}
          style={[styles.dateInput, !dateValid ? styles.dateInputInvalid : null]}
          accessibilityLabel="导出业务日期"
          testID="export-date-input"
        />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="后一天"
          testID="export-date-next"
          disabled={submitting}
          onPress={() => changeDate(shiftBusinessDate(exportDate, 1))}
          style={styles.stepButton}
        >
          <Feather name="chevron-right" size={16} color={colors.ink2} />
        </Pressable>
        <Pressable
          accessibilityRole="button"
          testID="export-date-today"
          disabled={submitting}
          onPress={() => changeDate(todayInShanghai())}
          style={styles.todayButton}
        >
          <Text style={styles.todayText}>今天</Text>
        </Pressable>
      </View>

      {dateValid ? null : (
        <Text style={styles.dateError} testID="export-date-error">
          日期格式应为 YYYY-MM-DD，且必须是有效日期。
        </Text>
      )}

      <Text style={styles.note}>
        另存为新的 .xlsx，不覆盖原表；文件在本机生成后交给系统分享/保存面板，任何列都不写入工人姓名。
      </Text>

      <Pressable
        accessibilityRole="button"
        accessibilityLabel="导出到 Excel"
        testID="export-excel-button"
        disabled={submitting || !dateValid}
        onPress={openConfirm}
        style={[styles.exportButton, submitting || !dateValid ? styles.exportButtonDisabled : null]}
      >
        {submitting ? (
          <ActivityIndicator color={colors.surface} />
        ) : (
          <Feather name="upload" size={14} color={colors.surface} />
        )}
        <Text style={styles.exportText}>{submitting ? '正在生成…' : '导出到 Excel'}</Text>
      </Pressable>

      {notice ? (
        <View style={styles.notice}>
          <Banner
            tone={notice.tone}
            title={notice.title}
            message={notice.message}
            actions={noticeActions}
          />
        </View>
      ) : null}

      <ModalSheet
        visible={confirmVisible}
        title="确认导出当天流水"
        onClose={cancelConfirm}
        testID="export-confirm"
      >
        <View style={styles.summary}>
          <Text style={styles.summaryLabel}>业务日期</Text>
          <Text style={styles.summaryValue}>{formatDateFullCNFromISO(exportDate)}</Text>
          <Text style={styles.summaryLabel}>导出范围</Text>
          <Text style={styles.summaryValue}>当天全部入库/出库记录，不受当前列表筛选影响</Text>
          <Text style={styles.summaryLabel}>记录为 0 时</Text>
          <Text style={styles.summaryValue}>仍生成一份只有表头的有效 .xlsx</Text>
        </View>
        <View style={styles.warning}>
          <Feather name="shield" size={14} color={colors.warn} />
          <Text style={styles.warningText}>
            不导出工人姓名；在本机生成新的 .xlsx，不覆盖任何原表。
          </Text>
        </View>
        <View style={styles.actions}>
          <Pressable
            accessibilityRole="button"
            testID="export-cancel-button"
            onPress={cancelConfirm}
            style={styles.cancelButton}
          >
            <Text style={styles.cancelText}>取消</Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            testID="export-confirm-button"
            onPress={confirmExport}
            style={styles.confirmButton}
          >
            <Text style={styles.confirmText}>确认导出</Text>
          </Pressable>
        </View>
      </ModalSheet>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    gap: 8,
    paddingVertical: 12,
    paddingHorizontal: 12,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radius.lg,
    backgroundColor: colors.surface,
  },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
  },
  title: {
    fontSize: 14,
    fontWeight: '600',
    color: colors.ink,
  },
  badge: {
    marginLeft: 'auto',
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 3,
    backgroundColor: colors.warnTint,
  },
  badgeText: {
    fontSize: 10,
    color: colors.warn,
  },
  subtitle: {
    fontSize: 11.5,
    lineHeight: 17,
    color: colors.ink3,
  },
  dateRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  stepButton: {
    width: 32,
    height: 34,
    borderWidth: 1,
    borderColor: colors.line2,
    borderRadius: radius.sm,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.surface2,
  },
  dateInput: {
    flex: 1,
    height: 34,
    paddingHorizontal: 8,
    paddingVertical: 0,
    borderWidth: 1,
    borderColor: colors.line2,
    borderRadius: radius.sm,
    backgroundColor: colors.surface,
    color: colors.ink,
    fontSize: 13,
    textAlign: 'center',
    textAlignVertical: 'center',
  },
  dateInputInvalid: {
    borderColor: colors.danger,
  },
  todayButton: {
    height: 34,
    paddingHorizontal: 10,
    borderWidth: 1,
    borderColor: colors.line2,
    borderRadius: radius.sm,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.surface2,
  },
  todayText: {
    fontSize: 12.5,
    color: colors.ink2,
  },
  dateError: {
    fontSize: 11,
    color: colors.danger,
  },
  note: {
    fontSize: 10.5,
    lineHeight: 16,
    color: colors.ink4,
  },
  exportButton: {
    height: 36,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    borderRadius: radius.sm,
    backgroundColor: colors.brand,
  },
  exportButtonDisabled: {
    opacity: 0.55,
  },
  exportText: {
    fontSize: 13,
    fontWeight: '600',
    color: colors.surface,
  },
  notice: {
    marginTop: 2,
  },
  summary: {
    gap: 4,
  },
  summaryLabel: {
    marginTop: 4,
    fontSize: 11,
    color: colors.ink4,
  },
  summaryValue: {
    fontSize: 13,
    lineHeight: 19,
    color: colors.ink,
  },
  warning: {
    flexDirection: 'row',
    gap: 7,
    paddingVertical: 8,
    paddingHorizontal: 9,
    borderRadius: radius.sm,
    backgroundColor: colors.warnTint,
  },
  warningText: {
    flex: 1,
    fontSize: 11.5,
    lineHeight: 17,
    color: colors.warn,
  },
  actions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: 8,
  },
  cancelButton: {
    height: 34,
    paddingHorizontal: 14,
    borderWidth: 1,
    borderColor: colors.line2,
    borderRadius: radius.sm,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cancelText: {
    fontSize: 12.5,
    color: colors.ink2,
  },
  confirmButton: {
    height: 34,
    paddingHorizontal: 14,
    borderRadius: radius.sm,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.brand,
  },
  confirmText: {
    fontSize: 12.5,
    fontWeight: '600',
    color: colors.surface,
  },
});
