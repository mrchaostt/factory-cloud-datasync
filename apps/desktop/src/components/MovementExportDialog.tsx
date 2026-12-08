import { Fragment, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import {
  isOccurredOn,
  type MovementExcelExport,
  type MovementExportRange
} from '@factory-cloud-datasnyc/shared';
import type { ExportSaveInput, ExportSaveResult } from '../../electron/bridge';
import type { DesktopApi } from '../lib/api-context';
import { asApiError } from '../lib/errors';
import { shanghaiDateISO } from '../lib/format';
import { Banner, type BannerAction } from './Banner';
import { Icon } from './Icon';
import { Modal } from './Modal';

/** movements：流水表（全部入出库明细）；workers：职工产量统计（仅入库） */
export type MovementExportMode = 'movements' | 'workers';

export interface MovementExportDialogProps {
  open: boolean;
  api: DesktopApi;
  saveExport(input: ExportSaveInput): Promise<ExportSaveResult>;
  /** 默认按流水表导出 */
  mode?: MovementExportMode;
  /** 当前账号是否仍具备导出权限；为 false 时拒绝执行（防残留回调绕过 UI 隐藏） */
  canExport?: boolean;
  onClose(): void;
  onRequireLogin(): void;
}

interface ExportError {
  title: string;
  message: string;
  actions: BannerAction[];
}

type ExportOutcome =
  | {
      status: 'saved';
      range: MovementExportRange;
      rowCount: number;
      workerCount: number;
      fileName: string;
      filePath?: string;
      renamed?: boolean;
      exported: MovementExcelExport;
    }
  | {
      status: 'canceled';
      range: MovementExportRange;
      rowCount: number;
      workerCount: number;
      exported: MovementExcelExport;
      /** 此前已有一次成功保存，取消另存时不能显示成“未保存” */
      previousFileName?: string;
    };

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function shiftDateISO(iso: string, days: number): string {
  const [y = 2026, m = 1, d = 1] = iso.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() + days);
  return `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}`;
}

function monthRange(today: string, monthOffset = 0): MovementExportRange {
  const [y = 2026, m = 1] = today.split('-').map(Number);
  const start = new Date(Date.UTC(y, m - 1 + monthOffset, 1));
  const from = `${start.getUTCFullYear()}-${pad2(start.getUTCMonth() + 1)}-01`;
  if (monthOffset === 0) {
    return { from, to: today };
  }
  const end = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 0));
  const to = `${end.getUTCFullYear()}-${pad2(end.getUTCMonth() + 1)}-${pad2(end.getUTCDate())}`;
  return { from, to };
}

function formatRangeLabel(range: MovementExportRange): string {
  return range.from === range.to ? range.from : `${range.from} 至 ${range.to}`;
}

function errorTitle(code: string): string {
  if (code === 'UNAUTHORIZED') {
    return '登录已过期';
  }
  if (code === 'NETWORK_ERROR') {
    return '网络不可用，导出未生成';
  }
  if (code === 'TIMEOUT') {
    return '请求超时，导出未生成';
  }
  if (code === 'VALIDATION_ERROR') {
    return '时间段无效';
  }
  return '导出失败';
}

function savedMessage(
  mode: MovementExportMode,
  outcome: Extract<ExportOutcome, { status: 'saved' }>
): string {
  const summary =
    mode === 'movements'
      ? outcome.rowCount === 0
        ? `已保存空流水表：${outcome.fileName}`
        : `共 ${outcome.rowCount} 条流水记录 · 文件：${outcome.fileName}${outcome.filePath ? ` · 位置：${outcome.filePath}` : ''}`
      : outcome.rowCount === 0
        ? `已保存空汇总表：${outcome.fileName}`
        : `共 ${outcome.workerCount} 名职工、${outcome.rowCount} 条入库记录 · 文件：${outcome.fileName}${outcome.filePath ? ` · 位置：${outcome.filePath}` : ''}`;
  return outcome.renamed
    ? `目标位置已有同名文件，已自动另存为新文件；旧文件未改动。${summary}`
    : summary;
}

interface ExportCopy {
  title: string;
  callout: ReactNode;
  sheets: { title: string; description: string }[];
  rangeNote: string;
  busyNote(range: MovementExportRange): string;
  emptyTitle: string;
  savedTitle(range: MovementExportRange): string;
  canceledMessage(outcome: Extract<ExportOutcome, { status: 'canceled' }>): string;
}

function exportCopy(mode: MovementExportMode): ExportCopy {
  if (mode === 'movements') {
    return {
      title: '导出流水表到 Excel',
      callout: (
        <>
          按选定<strong>时间段</strong>读取全部入库与出库明细，在本机生成原表格式 <code>.xlsx</code>{' '}
          工作簿：明细表 9 列表头（日期、编号、商品名称、单价、入库、出库、备注、入库重量、出库重量），
          附出入库汇总与查询表，<strong>不含职工信息</strong>；不受流水列表筛选或分页限制。
        </>
      ),
      sheets: [
        {
          title: '明细表（第 5 个工作表）',
          description:
            '9 列表头：日期、编号、商品名称、单价、入库、出库、备注、入库重量、出库重量；仅含物料进出明细，不含职工与出库去向'
        },
        {
          title: '配套工作表',
          description:
            '「出入库汇总」按商品汇总入库/出库数量与重量，「查询」按日期或商品名称查入库/出库/库存汇总，另附主页、说明与商品名称等表'
        }
      ],
      rangeNote: '所选时间段内全部入库与出库明细；无记录时生成空明细表',
      busyNote: (range) => `正在读取 ${formatRangeLabel(range)} 的入出库流水并生成工作簿…`,
      emptyTitle: '所选时间段没有流水记录',
      savedTitle: (range) => `已保存 ${formatRangeLabel(range)} 的流水表`,
      canceledMessage: (outcome) =>
        outcome.rowCount === 0
          ? '已生成空流水表；你取消了保存位置选择。'
          : `已生成 ${outcome.rowCount} 条流水记录；你取消了保存位置选择。`
    };
  }
  return {
    title: '导出职工产量到 Excel',
    callout: (
      <>
        按选定<strong>时间段</strong>读取全部入库生产记录，在本机生成 <code>.xlsx</code> 工作簿，
        按<strong>职工、规格、数量、重量</strong>汇总并拆分明细；不受流水列表筛选或分页限制。
      </>
    ),
    sheets: [
      {
        title: '第 1 个工作表',
        description: '「产量汇总」：按职工、规格汇总这段时间的数量与重量，附每位职工小计与全厂总计'
      },
      {
        title: '后续工作表',
        description:
          '按每位职工独立建表，展示该职工在该时间段内的逐笔生产明细（日期、职工、规格、数量、重量）及个人合计'
      }
    ],
    rangeNote: '所选时间段内全部入库生产记录；无记录时生成含提示的空汇总表',
    busyNote: (range) => `正在读取 ${formatRangeLabel(range)} 的职工生产记录并生成工作簿…`,
    emptyTitle: '所选时间段没有生产记录',
    savedTitle: (range) => `已保存 ${formatRangeLabel(range)} 的产量统计`,
    canceledMessage: (outcome) =>
      outcome.rowCount === 0
        ? '已生成空汇总表；你取消了保存位置选择。'
        : `已生成 ${outcome.workerCount} 名职工、${outcome.rowCount} 条记录；你取消了保存位置选择。`
  };
}

export function MovementExportDialog({
  open,
  api,
  saveExport,
  mode = 'movements',
  canExport = true,
  onClose,
  onRequireLogin
}: MovementExportDialogProps) {
  const fromId = useId();
  const toId = useId();
  const hintId = useId();
  const copy = exportCopy(mode);
  const [from, setFrom] = useState(() => monthRange(shanghaiDateISO()).from);
  const [to, setTo] = useState(() => shanghaiDateISO());
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [error, setError] = useState<ExportError | null>(null);
  const [outcome, setOutcome] = useState<ExportOutcome | null>(null);
  /** 供异步回调读取最新导出权限，避免拿到过期闭包后仍继续保存 */
  const canExportRef = useRef(canExport);
  canExportRef.current = canExport;
  /** 导出代次：关闭弹窗 / 收回权限 / 卸载时自增，用于丢弃仍在途的导出与保存 */
  const exportGenRef = useRef(0);

  useEffect(() => {
    // 权限被收回或弹窗关闭后，之前发起的导出 / 保存一律作废，不得再落盘或更新状态
    if (!canExport || !open) {
      exportGenRef.current += 1;
    }
  }, [canExport, open]);

  useEffect(() => {
    return () => {
      // 组件卸载同样作废在途请求，避免卸载后调用 saveExport 或 setState
      exportGenRef.current += 1;
    };
  }, []);

  useEffect(() => {
    if (!open) {
      return;
    }
    const today = shanghaiDateISO();
    const initial = monthRange(today);
    setFrom(initial.from);
    setTo(initial.to);
    busyRef.current = false;
    setBusy(false);
    setError(null);
    setOutcome(null);
  }, [open]);

  const datesValid = isOccurredOn(from) && isOccurredOn(to);
  const rangeInvalid = !datesValid || from > to;

  const applyPreset = (preset: 'today' | 'last7' | 'thisMonth' | 'lastMonth') => {
    const today = shanghaiDateISO();
    let next: MovementExportRange;
    if (preset === 'today') {
      next = { from: today, to: today };
    } else if (preset === 'last7') {
      next = { from: shiftDateISO(today, -6), to: today };
    } else if (preset === 'thisMonth') {
      next = monthRange(today, 0);
    } else {
      next = monthRange(today, -1);
    }
    setFrom(next.from);
    setTo(next.to);
    setError(null);
    setOutcome(null);
  };

  const attemptSave = async (
    exported: MovementExcelExport,
    range: MovementExportRange,
    gen: number,
    previousFileName?: string
  ): Promise<void> => {
    if (!canExportRef.current || exportGenRef.current !== gen) {
      return;
    }
    const workerCount = exported.workerCount ?? 0;
    try {
      const saved = await saveExport({
        fileName: exported.fileName,
        base64: exported.base64,
        // 职工产量表仅管理角色可保存：主进程会在弹出另存对话框前后各校验一次
        ...(mode === 'workers' ? { requireManager: true } : {})
      });
      // 保存期间权限被收回 / 弹窗已关闭：不得写回任何状态，也不得继续重试
      if (!canExportRef.current || exportGenRef.current !== gen) {
        return;
      }
      if (saved.saved) {
        setOutcome({
          status: 'saved',
          range,
          rowCount: exported.rowCount,
          workerCount,
          fileName: saved.fileName ?? exported.fileName,
          ...(saved.filePath ? { filePath: saved.filePath } : {}),
          ...(saved.renamed ? { renamed: true } : {}),
          exported
        });
        return;
      }
      if (saved.canceled) {
        setOutcome({
          status: 'canceled',
          range,
          rowCount: exported.rowCount,
          workerCount,
          exported,
          ...(previousFileName ? { previousFileName } : {})
        });
        return;
      }
      setError({
        title: '保存失败',
        message: saved.message ?? '写入文件失败，请重试。',
        actions: [
          {
            label: '重试保存',
            tone: 'primary',
            onClick: () => void retrySave(exported, range, previousFileName)
          }
        ]
      });
    } catch {
      if (!canExportRef.current || exportGenRef.current !== gen) {
        return;
      }
      setError({
        title: '保存失败',
        message: '无法打开保存位置或写入文件，请重试。',
        actions: [
          {
            label: '重试保存',
            tone: 'primary',
            onClick: () => void retrySave(exported, range, previousFileName)
          }
        ]
      });
    }
  };

  const retrySave = async (
    exported: MovementExcelExport,
    range: MovementExportRange,
    previousFileName?: string
  ): Promise<void> => {
    if (!canExportRef.current || busyRef.current || busy) {
      return;
    }
    const gen = exportGenRef.current;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    setOutcome(null);
    try {
      await attemptSave(exported, range, gen, previousFileName);
    } finally {
      // 已被更新的导出 / 关闭动作取代时不要清掉新一轮的 busy 状态
      if (exportGenRef.current === gen) {
        busyRef.current = false;
        setBusy(false);
      }
    }
  };

  const runExport = async (): Promise<void> => {
    // 权限可能在弹窗打开后被收回：即便拿到的是过期回调，也必须在发起导出的第一时间拦住
    if (!canExportRef.current || busyRef.current || busy || rangeInvalid) {
      return;
    }
    const gen = exportGenRef.current;
    const range: MovementExportRange = { from, to };
    busyRef.current = true;
    setBusy(true);
    setError(null);
    setOutcome(null);
    try {
      const exported =
        mode === 'workers'
          ? await api.exportWorkerProductionExcel(range)
          : await api.exportMovementDetailsExcel(range);
      // 生成期间弹窗已关闭或权限被收回：不得再弹出保存对话框 / 写盘
      if (!canExportRef.current || exportGenRef.current !== gen) {
        return;
      }
      await attemptSave(exported, range, gen);
    } catch (rawError) {
      if (!canExportRef.current || exportGenRef.current !== gen) {
        return;
      }
      const err = asApiError(rawError);
      setError({
        title: errorTitle(err.code),
        message: err.message,
        actions:
          err.code === 'UNAUTHORIZED'
            ? [{ label: '重新登录', tone: 'primary', onClick: onRequireLogin }]
            : [{ label: '重试', onClick: () => void runExport() }]
      });
    } finally {
      // 已被更新的导出 / 关闭动作取代时不要清掉新一轮的 busy 状态
      if (exportGenRef.current === gen) {
        busyRef.current = false;
        setBusy(false);
      }
    }
  };

  return (
    <Modal
      open={open}
      title={copy.title}
      headIcon="doc"
      width="760px"
      dismissible={!busy}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" disabled={busy} onClick={onClose}>
            取消
          </button>
          <button
            type="button"
            className="btn btn--primary"
            disabled={busy || rangeInvalid}
            onClick={() => void runExport()}
          >
            {busy ? '生成中…' : '生成并保存…'}
          </button>
        </>
      }
    >
      <div className="export-preview">
        <div className="export-callout">
          <Icon name="info" size={16} />
          <div>{copy.callout}</div>
        </div>

        <div className="field">
          <span className="field__label">
            统计时间段 <span className="req">*</span>
          </span>
          <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
            <input
              id={fromId}
              className="input"
              type="date"
              aria-label="开始日期"
              aria-describedby={hintId}
              value={from}
              disabled={busy}
              onChange={(event) => {
                setFrom(event.target.value);
                setError(null);
                setOutcome(null);
              }}
              style={{ flex: '1 1 160px' }}
            />
            <span style={{ color: 'var(--ink-3)' }}>至</span>
            <input
              id={toId}
              className="input"
              type="date"
              aria-label="结束日期"
              aria-describedby={hintId}
              value={to}
              disabled={busy}
              onChange={(event) => {
                setTo(event.target.value);
                setError(null);
                setOutcome(null);
              }}
              style={{ flex: '1 1 160px' }}
            />
          </div>
          <div style={{ display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
            <button type="button" className="btn btn--sm" disabled={busy} onClick={() => applyPreset('today')}>
              今天
            </button>
            <button type="button" className="btn btn--sm" disabled={busy} onClick={() => applyPreset('last7')}>
              近 7 天
            </button>
            <button type="button" className="btn btn--sm" disabled={busy} onClick={() => applyPreset('thisMonth')}>
              本月
            </button>
            <button type="button" className="btn btn--sm" disabled={busy} onClick={() => applyPreset('lastMonth')}>
              上月
            </button>
          </div>
          {from !== '' && to !== '' && from > to ? (
            <span className="field__err" id={hintId}>
              开始日期不能晚于结束日期。
            </span>
          ) : (
            <span className="field__hint" id={hintId}>
              默认统计本月 1 日至今天，可自由调整起止日期或点击快捷时间段。
            </span>
          )}
        </div>

        <section className="export-section">
          <h3 className="export-section__title">工作簿结构</h3>
          <dl className="modal__details export-kv">
            {copy.sheets.map((sheet) => (
              <Fragment key={sheet.title}>
                <dt>{sheet.title}</dt>
                <dd>{sheet.description}</dd>
              </Fragment>
            ))}
            <dt>数据范围</dt>
            <dd>{copy.rangeNote}</dd>
            <dt>保存方式</dt>
            <dd>本机生成新的 .xlsx 文件，不覆盖已有文件</dd>
          </dl>
        </section>

        {busy ? (
          <p className="export-subnote" role="status">
            {copy.busyNote({ from, to })}
          </p>
        ) : null}

        {error ? (
          <Banner
            tone="danger"
            title={error.title}
            message={error.message}
            actions={error.actions}
            dismissible
            onClose={() => setError(null)}
          />
        ) : null}

        {outcome?.status === 'saved' ? (
          <Banner
            tone="success"
            title={
              outcome.rowCount === 0 ? copy.emptyTitle : copy.savedTitle(outcome.range)
            }
            message={savedMessage(mode, outcome)}
            actions={[
              {
                label: '另存为新文件',
                onClick: () => void retrySave(outcome.exported, outcome.range, outcome.fileName)
              }
            ]}
          />
        ) : null}

        {outcome?.status === 'canceled' ? (
          <Banner
            tone="warn"
            title={outcome.previousFileName ? '已生成，本次未另存' : '已生成，但未保存'}
            message={
              outcome.previousFileName
                ? `上一份文件仍在：${outcome.previousFileName}；本次没有选择新的保存位置。`
                : copy.canceledMessage(outcome)
            }
            actions={[
              {
                label: '重新选择保存位置',
                tone: 'primary',
                onClick: () => void retrySave(outcome.exported, outcome.range, outcome.previousFileName)
              }
            ]}
          />
        ) : null}
      </div>
    </Modal>
  );
}
