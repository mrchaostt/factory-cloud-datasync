import Feather from '@expo/vector-icons/Feather';
import { useRef, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import type { MovementExcelExport, MovementExportRange } from '@factory-cloud-datasnyc/shared';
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

export type ExcelExportMode = 'movements' | 'workers';

export interface ExcelExportCardProps {
  /** `movements` = 流水表（出入库明细）；`workers` = 职工产量统计。默认流水表。 */
  mode?: ExcelExportMode;
  onSessionExpired: () => void;
}

interface ExportCopy {
  title: string;
  badge: string;
  subtitle: string;
  buttonLabel: string;
  buttonAccessibilityLabel: string;
  confirmTitle: string;
  sheetStructure: string;
  dataRange: string;
  emptyTitle: string;
  emptyMessage: (label: string) => string;
  successMessage: (label: string, result: MovementExcelExport) => string;
  shareDialogTitle: string;
  export: (range: MovementExportRange) => Promise<MovementExcelExport>;
}

const EXPORT_COPY: Record<ExcelExportMode, ExportCopy> = {
  movements: {
    title: '导出流水表 Excel',
    badge: '明细 + 出入库汇总',
    subtitle:
      '选择时间段（北京时间），按原表格式导出全部入库与出库明细（不含职工信息），附出入库汇总与查询表。',
    buttonLabel: '导出流水表',
    buttonAccessibilityLabel: '导出流水表到 Excel',
    confirmTitle: '确认导出流水表',
    sheetStructure:
      '原表 10 张工作表（明细表含日期、商品名称、入库/出库数量与重量，附出入库汇总与查询表，不含职工信息）',
    dataRange: '所选时间段全部入库与出库流水，不受当前列表筛选影响',
    emptyTitle: '该时间段没有流水记录，已生成空表',
    emptyMessage: (label) => `${label}没有流水记录；文件仍是有效的 .xlsx，可在系统分享面板保存。`,
    successMessage: (label, result) =>
      `${label}共 ${result.rowCount} 条流水记录，已打开系统分享/保存面板。`,
    shareDialogTitle: '保存或分享流水表 Excel',
    export: (range) => apiClient.exportMovementDetailsExcel(range),
  },
  workers: {
    title: '导出职工产量 Excel',
    badge: '汇总 + 按职工明细',
    subtitle:
      '选择时间段（北京时间），按职工、规格、数量、重量生成 .xlsx；首表为产量汇总，后续每名职工一个明细表。',
    buttonLabel: '导出到 Excel',
    buttonAccessibilityLabel: '导出到 Excel',
    confirmTitle: '确认导出职工产量',
    sheetStructure: '第 1 张「产量汇总」（按职工与规格统计数量、重量），后续每名职工 1 张明细表',
    dataRange: '所选时间段全部入库生产记录，不受当前列表筛选影响',
    emptyTitle: '该时间段没有生产记录，已生成空表',
    emptyMessage: (label) => `${label}没有入库生产记录；文件仍是有效的 .xlsx，可在系统分享面板保存。`,
    successMessage: (label, result) => {
      const workerCount = result.workerCount ?? 0;
      return `${label}共 ${workerCount} 名职工、${result.rowCount} 条记录，已打开系统分享/保存面板。`;
    },
    shareDialogTitle: '保存或分享职工产量 Excel',
    export: (range) => apiClient.exportWorkerProductionExcel(range),
  },
};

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

function currentMonthFrom(today: string): string {
  return `${today.slice(0, 7)}-01`;
}

function lastMonthRange(today: string): MovementExportRange {
  const [y = 2026, m = 1] = today.split('-').map(Number);
  const pad2 = (n: number) => String(n).padStart(2, '0');
  const start = new Date(Date.UTC(y, m - 2, 1));
  const end = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 0));
  return {
    from: `${start.getUTCFullYear()}-${pad2(start.getUTCMonth() + 1)}-01`,
    to: `${end.getUTCFullYear()}-${pad2(end.getUTCMonth() + 1)}-${pad2(end.getUTCDate())}`,
  };
}

function formatRangeLabel(range: MovementExportRange): string {
  if (range.from === range.to) {
    return formatDateFullCNFromISO(range.from);
  }
  return `${range.from} 至 ${range.to}`;
}

/**
 * 手机端 Excel 导出卡片：支持按时间段导出（起止日期独立于列表筛选，默认本月 1 日至今）。
 * - `mode="movements"`：导出「简易出入库表」流水明细（含出入库汇总与查询表，不含职工信息）；
 * - `mode="workers"`：导出「产量汇总 + 按职工明细」职工产量工作簿。
 * 确认后在本机生成 .xlsx 并交给系统分享/保存面板。
 */
export function ExcelExportCard({ mode = 'movements', onSessionExpired }: ExcelExportCardProps) {
  const copy = EXPORT_COPY[mode];
  const [fromDate, setFromDate] = useState(() => currentMonthFrom(todayInShanghai()));
  const [toDate, setToDate] = useState(() => todayInShanghai());
  const [confirmVisible, setConfirmVisible] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [notice, setNotice] = useState<ExportNotice | null>(null);
  const submittingRef = useRef(false);

  const fromValid = isValidBusinessDate(fromDate);
  const toValid = isValidBusinessDate(toDate);
  const orderValid = !fromValid || !toValid || fromDate <= toDate;
  const rangeValid = fromValid && toValid && orderValid;

  const runExport = async (range: MovementExportRange) => {
    if (
      submittingRef.current ||
      !isValidBusinessDate(range.from) ||
      !isValidBusinessDate(range.to) ||
      range.from > range.to
    ) {
      return;
    }
    submittingRef.current = true;
    setSubmitting(true);
    setNotice(null);

    let result: MovementExcelExport;
    try {
      result = await copy.export(range);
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
      await deliverExcelFile(result, range.to, copy.shareDialogTitle);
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

    const label = formatRangeLabel(range);
    setNotice(
      result.rowCount === 0
        ? {
            tone: 'warn',
            title: copy.emptyTitle,
            message: copy.emptyMessage(label),
            action: null,
          }
        : {
            tone: 'success',
            title: 'Excel 已生成',
            message: copy.successMessage(label, result),
            action: null,
          },
    );
    submittingRef.current = false;
    setSubmitting(false);
  };

  const openConfirm = () => {
    if (submitting || submittingRef.current) {
      return;
    }
    if (!rangeValid) {
      setNotice({
        tone: 'danger',
        title: '时间段无效',
        message: !orderValid
          ? '开始日期不能晚于结束日期。'
          : '请填写有效的起止日期（YYYY-MM-DD）后再导出。',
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
    const range: MovementExportRange = { from: fromDate, to: toDate };
    setConfirmVisible(false);
    void runExport(range);
  };

  const applyPreset = (preset: 'today' | 'last7' | 'thisMonth' | 'lastMonth') => {
    const today = todayInShanghai();
    if (preset === 'today') {
      setFromDate(today);
      setToDate(today);
    } else if (preset === 'last7') {
      setFromDate(shiftBusinessDate(today, -6));
      setToDate(today);
    } else if (preset === 'thisMonth') {
      setFromDate(currentMonthFrom(today));
      setToDate(today);
    } else {
      const range = lastMonthRange(today);
      setFromDate(range.from);
      setToDate(range.to);
    }
    setNotice(null);
  };

  const noticeActions: BannerAction[] | undefined =
    notice?.action === 'relogin'
      ? [{ label: '重新登录', primary: true, onPress: onSessionExpired }]
      : notice?.action === 'retry'
        ? [{ label: '重试', primary: true, onPress: () => void runExport({ from: fromDate, to: toDate }) }]
        : undefined;

  return (
    <View style={styles.card} testID="excel-export-card">
      <View style={styles.titleRow}>
        <Feather name="download" size={16} color={colors.brand} />
        <Text style={styles.title}>{copy.title}</Text>
        <View style={styles.badge}>
          <Text style={styles.badgeText}>{copy.badge}</Text>
        </View>
      </View>
      <Text style={styles.subtitle}>{copy.subtitle}</Text>

      <View style={styles.rangeRow}>
        <TextInput
          value={fromDate}
          onChangeText={(value) => {
            setFromDate(value);
            setNotice(null);
          }}
          editable={!submitting}
          placeholder="YYYY-MM-DD"
          placeholderTextColor={colors.ink4}
          returnKeyType="done"
          autoCapitalize="none"
          autoCorrect={false}
          maxLength={10}
          style={[styles.dateInput, !fromValid || !orderValid ? styles.dateInputInvalid : null]}
          accessibilityLabel="导出开始日期"
          testID="export-from-input"
        />
        <Text style={styles.rangeSep}>至</Text>
        <TextInput
          value={toDate}
          onChangeText={(value) => {
            setToDate(value);
            setNotice(null);
          }}
          editable={!submitting}
          placeholder="YYYY-MM-DD"
          placeholderTextColor={colors.ink4}
          returnKeyType="done"
          autoCapitalize="none"
          autoCorrect={false}
          maxLength={10}
          style={[styles.dateInput, !toValid || !orderValid ? styles.dateInputInvalid : null]}
          accessibilityLabel="导出结束日期"
          testID="export-to-input"
        />
      </View>

      <View style={styles.presetRow}>
        <Pressable
          accessibilityRole="button"
          testID="export-preset-today"
          disabled={submitting}
          onPress={() => applyPreset('today')}
          style={styles.presetButton}
        >
          <Text style={styles.presetText}>今天</Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          testID="export-preset-last7"
          disabled={submitting}
          onPress={() => applyPreset('last7')}
          style={styles.presetButton}
        >
          <Text style={styles.presetText}>近 7 天</Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          testID="export-preset-month"
          disabled={submitting}
          onPress={() => applyPreset('thisMonth')}
          style={styles.presetButton}
        >
          <Text style={styles.presetText}>本月</Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          testID="export-preset-last-month"
          disabled={submitting}
          onPress={() => applyPreset('lastMonth')}
          style={styles.presetButton}
        >
          <Text style={styles.presetText}>上月</Text>
        </Pressable>
      </View>

      {!fromValid || !toValid ? (
        <Text style={styles.dateError} testID="export-date-error">
          日期格式应为 YYYY-MM-DD，且必须是有效日期。
        </Text>
      ) : !orderValid ? (
        <Text style={styles.dateError} testID="export-date-error">
          开始日期不能晚于结束日期。
        </Text>
      ) : null}

      <Text style={styles.note}>
        不受上方列表筛选影响；文件在本机生成后交给系统分享/保存面板。
      </Text>

      <Pressable
        accessibilityRole="button"
        accessibilityLabel={copy.buttonAccessibilityLabel}
        testID="export-excel-button"
        disabled={submitting || !rangeValid}
        onPress={openConfirm}
        style={[styles.exportButton, submitting || !rangeValid ? styles.exportButtonDisabled : null]}
      >
        {submitting ? (
          <ActivityIndicator color={colors.surface} />
        ) : (
          <Feather name="upload" size={14} color={colors.surface} />
        )}
        <Text style={styles.exportText}>{submitting ? '正在生成…' : copy.buttonLabel}</Text>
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
        title={copy.confirmTitle}
        onClose={cancelConfirm}
        testID="export-confirm"
      >
        <View style={styles.summary}>
          <Text style={styles.summaryLabel}>统计时间段</Text>
          <Text style={styles.summaryValue}>{formatRangeLabel({ from: fromDate, to: toDate })}</Text>
          <Text style={styles.summaryLabel}>工作表结构</Text>
          <Text style={styles.summaryValue}>{copy.sheetStructure}</Text>
          <Text style={styles.summaryLabel}>数据范围</Text>
          <Text style={styles.summaryValue}>{copy.dataRange}</Text>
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
    backgroundColor: colors.brandTint,
  },
  badgeText: {
    fontSize: 10,
    color: colors.brand,
  },
  subtitle: {
    fontSize: 11.5,
    lineHeight: 17,
    color: colors.ink3,
  },
  rangeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  rangeSep: {
    fontSize: 12,
    color: colors.ink3,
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
  presetRow: {
    flexDirection: 'row',
    gap: 6,
  },
  presetButton: {
    flex: 1,
    height: 30,
    borderWidth: 1,
    borderColor: colors.line2,
    borderRadius: radius.sm,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.surface2,
  },
  presetText: {
    fontSize: 12,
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
