import { useEffect, useState } from 'react';
import {
  WORKER_NAME_MAX_LENGTH,
  WORKER_PHONE_MAX_LENGTH,
  validateWorkerName,
  validateWorkerPhone,
  type Worker,
  type WorkerProductionResult
} from '@factory-cloud-datasnyc/shared';
import type { ExportSaveInput, ExportSaveResult } from '../../electron/bridge';
import { useApi } from '../lib/api-context';
import { getDesktopBridge } from '../lib/bridge';
import { asApiError } from '../lib/errors';
import { dateISO, formatQuantity, shortDateTime } from '../lib/format';
import { Banner } from '../components/Banner';
import { EmptyState, Loading } from '../components/EmptyState';
import { Icon } from '../components/Icon';
import { Modal } from '../components/Modal';
import { MovementExportDialog } from '../components/MovementExportDialog';
import { MovementTable } from '../components/MovementTable';
import { Pagination } from '../components/Pagination';
import { SearchBar } from '../components/SearchBar';
import { useToast } from '../components/Toast';
import type { PageDataProps } from './page-props';

export interface WorkersPageProps extends PageDataProps {
  actorLabel(id: string): string;
  /**
   * 「导出职工产量表」仅对老板（boss）与管理员（admin）开放。
   * 仅有 workers:manage 的录入员可以维护职工，但不能导出全厂职工产量。
   */
  canExportWorkerProduction?: boolean;
  /** 职工主数据写操作成功后回调，外层可据此刷新离线主数据缓存 */
  onWorkersChanged?: () => void;
  /** 测试注入：默认真实 preload 桥；浏览器预览走标准下载 */
  saveExport?(input: ExportSaveInput): Promise<ExportSaveResult>;
}

interface AppliedRange {
  from: string;
  to: string;
}

interface WorkerDialog {
  mode: 'create' | 'edit';
  workerId?: string;
  name: string;
  phone: string;
}

interface ListErrorState {
  title: string;
  message: string;
  unauthorized: boolean;
}

/** 职工名单与产量明细每页条数：与原型三段式布局保持一致 */
const WORKER_LIST_PAGE_SIZE = 6;
const WORKER_DETAIL_PAGE_SIZE = 6;

function monthStartISO(): string {
  const now = new Date();
  return dateISO(new Date(now.getFullYear(), now.getMonth(), 1));
}

function initialRange(): AppliedRange {
  return { from: monthStartISO(), to: dateISO(new Date()) };
}

function describeError(rawError: unknown): ListErrorState {
  const err = asApiError(rawError);
  return {
    title:
      err.code === 'UNAUTHORIZED'
        ? '登录已过期'
        : err.code === 'NETWORK_ERROR'
          ? '加载失败：网络不可用'
          : '加载失败',
    message: err.message,
    unauthorized: err.code === 'UNAUTHORIZED'
  };
}

export function WorkersPage({
  version,
  refreshNonce,
  onLoaded,
  onFetchState,
  onRequireLogin,
  actorLabel,
  canExportWorkerProduction = true,
  onWorkersChanged,
  saveExport
}: WorkersPageProps) {
  const api = useApi();
  const toast = useToast();
  const saveExportFile = saveExport ?? ((input) => getDesktopBridge().saveExport(input));
  const [exportOpen, setExportOpen] = useState(false);

  const [workers, setWorkers] = useState<Worker[] | null>(null);
  const [keyword, setKeyword] = useState('');
  const [includeInactive, setIncludeInactive] = useState(false);
  const [listPage, setListPage] = useState(1);
  const [reload, setReload] = useState(0);
  const [listError, setListError] = useState<ListErrorState | null>(null);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<WorkerProductionResult | null>(null);
  const [detailPage, setDetailPage] = useState(1);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<ListErrorState | null>(null);
  const [rangeFrom, setRangeFrom] = useState(() => monthStartISO());
  const [rangeTo, setRangeTo] = useState(() => dateISO(new Date()));
  const [applied, setApplied] = useState<AppliedRange>(() => initialRange());
  const [rangeError, setRangeError] = useState<string | null>(null);

  const [dialog, setDialog] = useState<WorkerDialog | null>(null);
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [inactiveTarget, setInactiveTarget] = useState<Worker | null>(null);
  const [actingId, setActingId] = useState<string | null>(null);

  useEffect(() => {
    // 权限被收回（例如老板把管理员降级为录入员）时立即关闭导出弹窗，
    // 避免残留的打开状态在无权限账号下继续渲染导出界面。
    if (!canExportWorkerProduction && exportOpen) {
      setExportOpen(false);
    }
  }, [canExportWorkerProduction, exportOpen]);

  useEffect(() => {
    let active = true;
    setListError(null);
    onFetchState('loading');
    api
      .listWorkers({
        keyword: keyword.trim() || undefined,
        includeInactive
      })
      .then((list) => {
        if (!active) return;
        setWorkers(list);
        onLoaded(new Date());
        onFetchState('ok');
      })
      .catch((rawError) => {
        if (!active) return;
        setListError(describeError(rawError));
        onFetchState('error');
      });
    return () => {
      active = false;
    };
  }, [api, version, refreshNonce, keyword, includeInactive, reload, onLoaded, onFetchState]);

  const selectedWorker = workers?.find((worker) => worker.id === selectedId) ?? null;
  const selectedWorkerId = selectedWorker?.id ?? null;

  const selectWorker = (workerId: string | null) => {
    setSelectedId(workerId);
    setDetailPage(1);
    setRangeError(null);
    setRangeFrom(applied.from);
    setRangeTo(applied.to);
  };

  // 名单每页条数与筛选结果联动：总数变少时回落到有效页
  const listTotal = workers?.length ?? 0;
  const listTotalPages = Math.max(1, Math.ceil(listTotal / WORKER_LIST_PAGE_SIZE));
  const safeListPage = Math.min(listPage, listTotalPages);
  useEffect(() => {
    if (listPage !== safeListPage) {
      setListPage(safeListPage);
    }
  }, [listPage, safeListPage]);
  const pageWorkers = (workers ?? []).slice(
    (safeListPage - 1) * WORKER_LIST_PAGE_SIZE,
    safeListPage * WORKER_LIST_PAGE_SIZE
  );

  // 产量明细弹窗内流水分页：切换职工或改日期区间后回落到有效页
  const detailTotal = detail?.movements.length ?? 0;
  const detailTotalPages = Math.max(1, Math.ceil(detailTotal / WORKER_DETAIL_PAGE_SIZE));
  const safeDetailPage = Math.min(detailPage, detailTotalPages);
  useEffect(() => {
    if (detailPage !== safeDetailPage) {
      setDetailPage(safeDetailPage);
    }
  }, [detailPage, safeDetailPage]);
  const detailMovements = (detail?.movements ?? []).slice(
    (safeDetailPage - 1) * WORKER_DETAIL_PAGE_SIZE,
    safeDetailPage * WORKER_DETAIL_PAGE_SIZE
  );

  useEffect(() => {
    if (!selectedWorkerId) {
      setDetail(null);
      setDetailError(null);
      setDetailLoading(false);
      return;
    }
    let active = true;
    setDetail(null);
    setDetailError(null);
    setDetailLoading(true);
    onFetchState('loading');
    api
      .getWorkerProduction(selectedWorkerId, {
        from: applied.from || undefined,
        to: applied.to || undefined
      })
      .then((result) => {
        if (!active) return;
        setDetail(result);
        setDetailLoading(false);
        onLoaded(new Date());
        onFetchState('ok');
      })
      .catch((rawError) => {
        if (!active) return;
        setDetailLoading(false);
        setDetailError(describeError(rawError));
        onFetchState('error');
      });
    return () => {
      active = false;
    };
  }, [api, selectedWorkerId, applied, version, refreshNonce, onLoaded, onFetchState]);

  const handleWriteError = (rawError: unknown) => {
    const err = asApiError(rawError);
    if (err.code === 'UNAUTHORIZED') {
      onRequireLogin();
      return;
    }
    toast.show(err.message, 'danger');
  };

  const openCreate = () => {
    setDialogError(null);
    setDialog({ mode: 'create', name: '', phone: '' });
  };

  const openEdit = (worker: Worker) => {
    setDialogError(null);
    setDialog({
      mode: 'edit',
      workerId: worker.id,
      name: worker.name,
      phone: worker.phone ?? ''
    });
  };

  const closeDialog = () => {
    if (saving) {
      return;
    }
    setDialog(null);
    setDialogError(null);
  };

  const saveWorker = async () => {
    if (!dialog || saving) {
      return;
    }
    const name = dialog.name.trim();
    const phone = dialog.phone.trim();
    const nameMessage = validateWorkerName(name);
    if (nameMessage) {
      setDialogError(nameMessage);
      return;
    }
    const phoneMessage = validateWorkerPhone(phone);
    if (phoneMessage) {
      setDialogError(phoneMessage);
      return;
    }
    setSaving(true);
    setDialogError(null);
    try {
      if (dialog.mode === 'create') {
        const created = await api.createWorker({ name, phone: phone || null });
        toast.show(`已新增职工「${created.name}」`, 'success');
      } else if (dialog.workerId) {
        const updated = await api.updateWorker(dialog.workerId, { name, phone: phone || null });
        toast.show(`已保存「${updated.name}」的资料`, 'success');
      }
      setSaving(false);
      setDialog(null);
      setReload((value) => value + 1);
      onWorkersChanged?.();
    } catch (rawError) {
      setSaving(false);
      const err = asApiError(rawError);
      if (err.code === 'UNAUTHORIZED') {
        setDialog(null);
        onRequireLogin();
        return;
      }
      setDialogError(err.message);
    }
  };

  const markInactive = async () => {
    if (!inactiveTarget || actingId) {
      return;
    }
    setActingId(inactiveTarget.id);
    try {
      await api.deleteWorker(inactiveTarget.id);
      toast.show(`已将「${inactiveTarget.name}」标记为离厂`, 'success');
      if (selectedId === inactiveTarget.id) {
        selectWorker(null);
      }
      setInactiveTarget(null);
      setReload((value) => value + 1);
      onWorkersChanged?.();
    } catch (rawError) {
      if (asApiError(rawError).code === 'UNAUTHORIZED') {
        setInactiveTarget(null);
      }
      handleWriteError(rawError);
    } finally {
      setActingId(null);
    }
  };

  const restoreWorker = async (worker: Worker) => {
    if (actingId) {
      return;
    }
    setActingId(worker.id);
    try {
      const updated = await api.updateWorker(worker.id, { active: true });
      toast.show(`已将「${updated.name}」恢复在厂`, 'success');
      setReload((value) => value + 1);
      onWorkersChanged?.();
    } catch (rawError) {
      handleWriteError(rawError);
    } finally {
      setActingId(null);
    }
  };

  const applyRange = () => {
    if (rangeFrom && rangeTo && rangeFrom > rangeTo) {
      setRangeError('开始日期不能晚于结束日期。');
      return;
    }
    setRangeError(null);
    setApplied({
      from: rangeFrom,
      to: rangeTo
    });
  };

  const clearRange = () => {
    setRangeError(null);
    setRangeFrom('');
    setRangeTo('');
    setApplied({ from: '', to: '' });
  };

  const listFiltered = keyword.trim() !== '';

  return (
    <>
      <div className="page-actions">
        <label className="check-inline">
          <input
            type="checkbox"
            checked={includeInactive}
            aria-label="显示已离厂"
            onChange={(event) => {
              setIncludeInactive(event.target.checked);
              setListPage(1);
            }}
          />
          显示已离厂
        </label>
        <span className="page-actions__hint">
          {workers
            ? `共 ${workers.length} 名职工 · 每页 ${WORKER_LIST_PAGE_SIZE} 名`
            : '正在读取职工…'}
        </span>
        <span className="page-actions__spacer" />
        {canExportWorkerProduction ? (
          <button type="button" className="btn" onClick={() => setExportOpen(true)}>
            <Icon name="doc" size={14} />
            导出职工产量
          </button>
        ) : null}
        <button type="button" className="btn btn--primary" onClick={openCreate}>
          <Icon name="plus" size={14} />
          新增职工
        </button>
      </div>

      <div className="card card--split">
        <SearchBar
          fields={['keyword']}
          placeholder="搜索职工姓名或电话"
          onSubmit={(values) => {
            setKeyword(values.keyword);
            setListPage(1);
          }}
          onReset={() => {
            setKeyword('');
            setListPage(1);
          }}
        />

        <div className="card--split__body">
          {listError ? (
          <div style={{ padding: 14 }}>
            <Banner
              tone="danger"
              title={listError.title}
              message={listError.message}
              actions={
                listError.unauthorized
                  ? [{ label: '重新登录', tone: 'primary', onClick: onRequireLogin }]
                  : [{ label: '重试', onClick: () => setReload((value) => value + 1) }]
              }
            />
          </div>
        ) : !workers ? (
          <Loading />
        ) : workers.length === 0 ? (
          <EmptyState
            title={listFiltered ? '没有匹配的职工' : '暂无在厂职工'}
            description={
              listFiltered
                ? '试试更换关键字，或勾选「显示已离厂」查看历史职工。'
                : '新增职工后即可在录入单据时按姓名选择。'
            }
            action={{ label: '新增职工', onClick: openCreate }}
          />
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>姓名</th>
                  <th>电话</th>
                  <th>状态</th>
                  <th>创建时间</th>
                  <th className="num">操作</th>
                </tr>
              </thead>
              <tbody>
                {pageWorkers.map((worker) => (
                  <tr
                    key={worker.id}
                    className={`worker-row${selectedId === worker.id ? ' is-selected' : ''}`}
                    onClick={() => selectWorker(worker.id)}
                  >
                    <td>
                      <div className="table__person">
                        <span className="avatar-xs">{worker.name.slice(0, 1)}</span>
                        <span className="col-name" title={worker.name}>
                          {worker.name}
                        </span>
                        <span className="worker-row__id">#{worker.id.slice(0, 4)}</span>
                      </div>
                    </td>
                    <td className="col-muted">{worker.phone || '—'}</td>
                    <td>
                      <span className={`tag tag--${worker.active ? 'in' : 'muted'}`}>
                        {worker.active ? '在厂' : '已离厂'}
                      </span>
                    </td>
                    <td className="col-muted">{shortDateTime(worker.createdAt)}</td>
                    <td>
                      <div className="table__actions">
                        <button
                          type="button"
                          className="btn btn--sm"
                          aria-label={`查看产量 ${worker.name}`}
                          onClick={(event) => {
                            event.stopPropagation();
                            selectWorker(worker.id);
                          }}
                        >
                          查看产量
                        </button>
                        <button
                          type="button"
                          className="btn btn--sm"
                          aria-label={`编辑 ${worker.name}`}
                          onClick={(event) => {
                            event.stopPropagation();
                            openEdit(worker);
                          }}
                        >
                          编辑
                        </button>
                        {worker.active ? (
                          <button
                            type="button"
                            className="btn btn--sm btn--ghost"
                            aria-label={`标记离厂 ${worker.name}`}
                            disabled={actingId !== null}
                            onClick={(event) => {
                              event.stopPropagation();
                              setInactiveTarget(worker);
                            }}
                          >
                            标记离厂
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="btn btn--sm"
                            aria-label={`恢复在厂 ${worker.name}`}
                            disabled={actingId !== null}
                            onClick={(event) => {
                              event.stopPropagation();
                              void restoreWorker(worker);
                            }}
                          >
                            {actingId === worker.id ? '恢复中…' : '恢复在厂'}
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        </div>

        {workers && workers.length > 0 && !listError ? (
          <div className="card--split__pager">
            <Pagination
              page={safeListPage}
              pageSize={WORKER_LIST_PAGE_SIZE}
              total={workers.length}
              onChange={setListPage}
            />
          </div>
        ) : null}
      </div>

      <Modal
        open={selectedWorker !== null}
        title={
          selectedWorker
            ? `${selectedWorker.name} · #${selectedWorker.id.slice(0, 4)}${
                selectedWorker.phone ? ` · ${selectedWorker.phone}` : ''
              } · ${selectedWorker.active ? '在厂' : '已离厂'} — 入库产量统计`
            : '入库产量统计'
        }
        headIcon="user"
        width="820px"
        formMode
        dismissible
        onClose={() => selectWorker(null)}
      >
        {selectedWorker ? (
          <div className="worker-detail">
            <div className="worker-filters">
              <div className="field">
                <label className="field__label" htmlFor="worker-from">
                  开始日期
                </label>
                <input
                  id="worker-from"
                  className="input"
                  type="date"
                  value={rangeFrom}
                  aria-label="产量开始日期"
                  onChange={(event) => {
                    setRangeFrom(event.target.value);
                    setRangeError(null);
                  }}
                />
              </div>
              <div className="field">
                <label className="field__label" htmlFor="worker-to">
                  结束日期
                </label>
                <input
                  id="worker-to"
                  className="input"
                  type="date"
                  value={rangeTo}
                  aria-label="产量结束日期"
                  onChange={(event) => {
                    setRangeTo(event.target.value);
                    setRangeError(null);
                  }}
                />
              </div>
              <div className="worker-filters__actions">
                <button type="button" className="btn" onClick={clearRange}>
                  清空筛选
                </button>
                <button type="button" className="btn btn--primary" onClick={applyRange}>
                  查询
                </button>
              </div>
            </div>

            {rangeError ? (
              <div style={{ padding: 14 }}>
                <Banner tone="danger" title="查询区间有误" message={rangeError} />
              </div>
            ) : null}

            {detailError ? (
              <div style={{ padding: 14 }}>
                <Banner
                  tone="danger"
                  title={detailError.title}
                  message={detailError.message}
                  actions={
                    detailError.unauthorized
                      ? [{ label: '重新登录', tone: 'primary', onClick: onRequireLogin }]
                      : [
                          {
                            label: '重试',
                            onClick: () => setApplied((current) => ({ ...current }))
                          }
                        ]
                  }
                />
              </div>
            ) : detailLoading ? (
              <Loading text="正在按规格汇总产量…" />
            ) : !detail ? (
              <Loading />
            ) : (
              <>
                <div className="worker-detail__section">
                  <div className="worker-detail__title">
                    成品规格产量汇总
                    <span className="card__hint">
                      {detail.from && detail.to
                        ? `${detail.from} ~ ${detail.to}`
                        : detail.from
                          ? `${detail.from} 起`
                          : detail.to
                            ? `截至 ${detail.to}`
                            : '全部日期'}
                      {' · 仅入库 · '}
                      {detail.items.length} 种规格
                    </span>
                  </div>
                  {detail.items.length === 0 ? (
                    <EmptyState
                      title="该职工在此区间没有入库产量记录"
                      description="可调整日期区间，或点击「清空筛选」查看全部历史。"
                    />
                  ) : (
                    <div className="table-wrap">
                      <table className="table">
                        <thead>
                          <tr>
                            <th>成品规格（物料）</th>
                            <th className="num">笔数</th>
                            <th className="num">入库数量（件）</th>
                            <th className="num">入库重量（吨）</th>
                          </tr>
                        </thead>
                        <tbody>
                          {detail.items.map((item) => (
                            <tr key={item.materialId} data-material-id={item.materialId}>
                              <td className="col-name" title={item.materialName}>
                                {item.materialName}
                              </td>
                              <td className="num">{item.recordCount}</td>
                              <td className="num">{formatQuantity(item.inQty)}</td>
                              <td className="num">{item.inWeight}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>

                <div className="worker-detail__section">
                  <div className="worker-detail__title">
                    流水明细
                    <span className="card__hint">
                      共 {detail.movements.length} 条 · 每页 {WORKER_DETAIL_PAGE_SIZE} 条
                    </span>
                  </div>
                  {detail.movements.length === 0 ? (
                    <EmptyState title="没有对应的流水明细" />
                  ) : (
                    <>
                      <MovementTable items={detailMovements} actorLabel={actorLabel} />
                      <Pagination
                        page={safeDetailPage}
                        pageSize={WORKER_DETAIL_PAGE_SIZE}
                        total={detail.movements.length}
                        onChange={setDetailPage}
                      />
                    </>
                  )}
                </div>
              </>
            )}
          </div>
        ) : null}
      </Modal>

      <Modal
        open={dialog !== null}
        title={dialog?.mode === 'edit' ? '编辑职工' : '新增职工'}
        headIcon="user"
        width="440px"
        formMode
        dismissible={!saving}
        onClose={closeDialog}
        footer={
          <>
            <button type="button" className="btn" disabled={saving} onClick={closeDialog}>
              取消
            </button>
            <button
              type="button"
              className="btn btn--primary"
              disabled={saving}
              onClick={() => void saveWorker()}
            >
              {saving ? '保存中…' : dialog?.mode === 'edit' ? '保存修改' : '确认新增'}
            </button>
          </>
        }
      >
        <form
          className="form"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            void saveWorker();
          }}
        >
          {dialogError ? (
            <div className="form__error">
              <Banner tone="danger" title="保存失败" message={dialogError} />
            </div>
          ) : null}
          <div className="field">
            <label className="field__label" htmlFor="worker-name">
              <span className="req">*</span>职工姓名
            </label>
            <input
              id="worker-name"
              className="input"
              type="text"
              value={dialog?.name ?? ''}
              maxLength={WORKER_NAME_MAX_LENGTH}
              autoComplete="off"
              aria-label="职工姓名"
              placeholder="请输入职工姓名"
              disabled={saving}
              onChange={(event) =>
                setDialog((current) => (current ? { ...current, name: event.target.value } : current))
              }
            />
            <div className="field__hint">
              允许重名；离厂后历史流水仍保留其姓名记录。
            </div>
          </div>
          <div className="field">
            <label className="field__label" htmlFor="worker-phone">
              电话号码
            </label>
            <input
              id="worker-phone"
              className="input"
              type="tel"
              value={dialog?.phone ?? ''}
              maxLength={WORKER_PHONE_MAX_LENGTH}
              autoComplete="off"
              aria-label="电话号码"
              placeholder={`选填，最多 ${WORKER_PHONE_MAX_LENGTH} 位`}
              disabled={saving}
              onChange={(event) =>
                setDialog((current) => (current ? { ...current, phone: event.target.value } : current))
              }
            />
          </div>
        </form>
      </Modal>

      <Modal
        open={inactiveTarget !== null}
        tone="warn"
        title={`把「${inactiveTarget?.name ?? ''}」标记为离厂？`}
        message="标记离厂后，历史流水仍保留其姓名记录。"
        note="离厂职工不会出现在录入单据的默认候选里；如需再次使用，可随时恢复在厂。"
        dismissible={actingId === null}
        onClose={() => setInactiveTarget(null)}
        footer={
          <>
            <button
              type="button"
              className="btn"
              disabled={actingId !== null}
              onClick={() => setInactiveTarget(null)}
            >
              取消
            </button>
            <button
              type="button"
              className="btn btn--danger"
              disabled={actingId !== null}
              onClick={() => void markInactive()}
            >
              {actingId !== null ? '处理中…' : '确认标记离厂'}
            </button>
          </>
        }
      />

      <MovementExportDialog
        mode="workers"
        open={exportOpen}
        api={api}
        saveExport={saveExportFile}
        canExport={canExportWorkerProduction}
        onClose={() => setExportOpen(false)}
        onRequireLogin={onRequireLogin}
      />
    </>
  );
}
