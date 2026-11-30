import { useEffect, useId, useState } from 'react';
import type { MovementExcelExport } from '@factory-cloud-datasnyc/shared';
import type { ExportSaveInput, ExportSaveResult } from '../../electron/bridge';
import type { DesktopApi } from '../lib/api-context';
import { asApiError } from '../lib/errors';
import { shanghaiDateISO } from '../lib/format';
import { Banner, type BannerAction } from './Banner';
import { Icon } from './Icon';
import { Modal } from './Modal';

export interface MovementExportDialogProps {
  open: boolean;
  api: DesktopApi;
  saveExport(input: ExportSaveInput): Promise<ExportSaveResult>;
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
      occurredOn: string;
      rowCount: number;
      fileName: string;
      filePath?: string;
      renamed?: boolean;
      exported: MovementExcelExport;
    }
  | {
      status: 'canceled';
      occurredOn: string;
      rowCount: number;
      exported: MovementExcelExport;
      /** 此前已有一次成功保存，取消另存时不能显示成“未保存” */
      previousFileName?: string;
    };

const EXPORT_FIELDS: Array<{
  col: string;
  header: string;
  content: string;
  note: string;
  status: 'write' | 'off';
}> = [
  { col: 'A', header: '日期', content: '所选业务日期', note: '按明细表现有日期列写入', status: 'write' },
  { col: 'C', header: '商品名称', content: '物料名称', note: '原样写入，不改已有名称', status: 'write' },
  { col: 'E', header: '入库数量', content: '入库数量', note: '仅入库行；出库行留空', status: 'write' },
  { col: 'F', header: '出库数量', content: '出库数量', note: '仅出库行；入库行留空', status: 'write' },
  { col: 'H', header: '入库重量', content: '入库重量', note: '仅入库行；出库行留空', status: 'write' },
  { col: 'I', header: '出库重量', content: '出库重量', note: '仅出库行；入库行留空', status: 'write' },
  { col: 'B / D / G', header: '编号 / 单价 / 备注', content: '不写入', note: '保持原结构，本轮不生成这些值', status: 'off' },
  {
    col: '—',
    header: '工人姓名 / 创建人',
    content: '不导出',
    note: '工人信息只用于筛选与云端产量统计',
    status: 'off'
  },
  { col: '—', header: '出库去向', content: '不写入', note: '现有明细表没有对应列', status: 'off' }
];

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
    return '业务日期无效';
  }
  return '导出失败';
}

function savedMessage(outcome: Extract<ExportOutcome, { status: 'saved' }>): string {
  const summary =
    outcome.rowCount === 0
      ? `已保存仅含表头的空表：${outcome.fileName}`
      : `文件：${outcome.fileName}${outcome.filePath ? ` · 位置：${outcome.filePath}` : ''}`;
  return outcome.renamed
    ? `目标位置已有同名文件，已自动另存为新文件；旧文件未改动。${summary}`
    : summary;
}

export function MovementExportDialog({
  open,
  api,
  saveExport,
  onClose,
  onRequireLogin
}: MovementExportDialogProps) {
  const dateId = useId();
  const dateHintId = useId();
  const [date, setDate] = useState(() => shanghaiDateISO());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ExportError | null>(null);
  const [outcome, setOutcome] = useState<ExportOutcome | null>(null);

  useEffect(() => {
    if (!open) {
      return;
    }
    setDate(shanghaiDateISO());
    setBusy(false);
    setError(null);
    setOutcome(null);
  }, [open]);

  const attemptSave = async (
    exported: MovementExcelExport,
    occurredOn: string,
    previousFileName?: string
  ): Promise<void> => {
    try {
      const saved = await saveExport({ fileName: exported.fileName, base64: exported.base64 });
      if (saved.saved) {
        setOutcome({
          status: 'saved',
          occurredOn,
          rowCount: exported.rowCount,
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
          occurredOn,
          rowCount: exported.rowCount,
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
            onClick: () => void retrySave(exported, occurredOn, previousFileName)
          }
        ]
      });
    } catch {
      setError({
        title: '保存失败',
        message: '无法打开保存位置或写入文件，请重试。',
        actions: [
          {
            label: '重试保存',
            tone: 'primary',
            onClick: () => void retrySave(exported, occurredOn, previousFileName)
          }
        ]
      });
    }
  };

  const retrySave = async (
    exported: MovementExcelExport,
    occurredOn: string,
    previousFileName?: string
  ): Promise<void> => {
    if (busy) {
      return;
    }
    setBusy(true);
    setError(null);
    setOutcome(null);
    await attemptSave(exported, occurredOn, previousFileName);
    setBusy(false);
  };

  const runExport = async (): Promise<void> => {
    if (busy || date === '') {
      return;
    }
    setBusy(true);
    setError(null);
    setOutcome(null);
    try {
      const exported = await api.exportMovementsExcel(date);
      await attemptSave(exported, date);
    } catch (rawError) {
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
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      title="导出到 Excel"
      headIcon="doc"
      width="820px"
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
            disabled={busy || date === ''}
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
          <div>
            按<strong>业务日期</strong>读取当天全部入库 / 出库，在本机生成新的 <code>.xlsx</code> 工作簿；
            不受流水列表的查询条件、方向筛选或分页限制。
          </div>
        </div>

        <div className="field">
          <label className="field__label" htmlFor={dateId}>
            业务日期 <span className="req">*</span>
          </label>
          <input
            id={dateId}
            className="input"
            type="date"
            value={date}
            aria-describedby={dateHintId}
            disabled={busy}
            onChange={(event) => {
              setDate(event.target.value);
              setError(null);
              setOutcome(null);
            }}
          />
          <span className="field__hint" id={dateHintId}>
            默认上海业务当天，可改为其他日期；列表筛选器不会影响这里。
          </span>
        </div>

        <section className="export-section">
          <h3 className="export-section__title">目标明细表</h3>
          <dl className="modal__details export-kv">
            <dt>工作表</dt>
            <dd>明细表（第 5 个工作表，表头第 2 行）</dd>
            <dt>生成方式</dt>
            <dd>读取所选日期的流水后在本机生成新 .xlsx，保存时由你选择位置；不覆盖原模板或已有文件</dd>
            <dt>数据范围</dt>
            <dd>所选日期全部入库 / 出库；当天无流水时生成仅含表头的空表</dd>
            <dt>工人姓名</dt>
            <dd>不导出；创建人姓名也不写入表格</dd>
          </dl>
          <p className="export-subnote">
            默认文件名会避开已有文件；即使你在保存对话框中选中已有文件，也不会覆盖它，系统会自动改用带序号的新文件名。
          </p>
        </section>

        <section className="export-section">
          <h3 className="export-section__title">写入列</h3>
          <div className="table-wrap">
            <table className="table export-table export-table--fields">
              <thead>
                <tr>
                  <th>Excel 列</th>
                  <th>表头</th>
                  <th>写入内容</th>
                  <th>说明</th>
                  <th>状态</th>
                </tr>
              </thead>
              <tbody>
                {EXPORT_FIELDS.map((field) => (
                  <tr key={`${field.col}-${field.header}`}>
                    <td>
                      <code>{field.col}</code>
                    </td>
                    <td className="export-table__head">{field.header}</td>
                    <td>{field.content}</td>
                    <td className="export-table__note">{field.note}</td>
                    <td>
                      <span className={`export-tag export-tag--${field.status}`}>
                        {field.status === 'write' ? '写入' : '不写入'}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <section className="export-section">
          <h3 className="export-section__title">不会改动</h3>
          <ul className="export-list">
            <li>不导出工人姓名、创建人姓名；工人信息只用于筛选和云端产量统计。</li>
            <li>不修改、不覆盖「简易出入库表(1).xlsx」原模板或已有工作簿。</li>
            <li>只读取所选业务日期的流水，不改变流水列表、结存或任何原始记录。</li>
          </ul>
        </section>

        {busy ? (
          <p className="export-subnote" role="status">
            正在读取 {date} 的流水并在本机生成工作簿…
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
              outcome.rowCount === 0
                ? '所选日期没有流水'
                : `已保存 ${outcome.occurredOn} 的 ${outcome.rowCount} 条流水`
            }
            message={savedMessage(outcome)}
            actions={[
              {
                label: '另存为新文件',
                onClick: () => void retrySave(outcome.exported, outcome.occurredOn, outcome.fileName)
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
                : outcome.rowCount === 0
                  ? '已生成仅含表头的空表；你取消了保存位置选择。'
                  : `已生成 ${outcome.rowCount} 条流水；你取消了保存位置选择。`
            }
            actions={[
              {
                label: '重新选择保存位置',
                tone: 'primary',
                onClick: () => void retrySave(outcome.exported, outcome.occurredOn, outcome.previousFileName)
              }
            ]}
          />
        ) : null}
      </div>
    </Modal>
  );
}
