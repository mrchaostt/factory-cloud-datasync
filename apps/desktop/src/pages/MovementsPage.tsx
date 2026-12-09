import { useEffect, useState } from 'react';
import type { Movement, Paginated, Worker } from '@factory-cloud-datasnyc/shared';
import type { ExportSaveInput, ExportSaveResult } from '../../electron/bridge';
import { useApi } from '../lib/api-context';
import { getDesktopBridge } from '../lib/bridge';
import { PAGE_SIZE } from '../lib/constants';
import { asApiError } from '../lib/errors';
import { Banner } from '../components/Banner';
import { EmptyState, Loading } from '../components/EmptyState';
import { Icon } from '../components/Icon';
import { MovementExportDialog } from '../components/MovementExportDialog';
import { MovementTable } from '../components/MovementTable';
import { Pagination } from '../components/Pagination';
import { SearchBar, type SearchValues } from '../components/SearchBar';
import type { PageDataProps } from './page-props';

export interface MovementsPageProps extends PageDataProps {
  actorLabel(id: string): string;
  /** 是否有流水写权限（movements:write）；false 时保持纯只读视图 */
  canWrite?: boolean;
  /** 编辑流水；未提供时不显示编辑入口 */
  onEdit?(record: Movement): void;
  /** 删除流水；未提供时不显示删除入口 */
  onDelete?(record: Movement): void;
  /** 测试注入：默认真实 preload 桥；浏览器预览走标准下载 */
  saveExport?(input: ExportSaveInput): Promise<ExportSaveResult>;
}

const EMPTY_FILTERS: SearchValues = {
  keyword: '',
  direction: '',
  from: '',
  to: '',
  workerId: ''
};

export function MovementsPage({
  version,
  refreshNonce,
  onLoaded,
  onFetchState,
  onRequireLogin,
  actorLabel,
  canWrite = false,
  onEdit,
  onDelete,
  saveExport
}: MovementsPageProps) {
  const api = useApi();
  const [filters, setFilters] = useState<SearchValues>(EMPTY_FILTERS);
  const [workers, setWorkers] = useState<Worker[]>([]);
  const [page, setPage] = useState(1);
  const [data, setData] = useState<Paginated<Movement> | null>(null);
  const [error, setError] = useState<{ title: string; message: string; unauthorized: boolean } | null>(null);
  const [retry, setRetry] = useState(0);
  const [exportOpen, setExportOpen] = useState(false);
  const saveExportFile = saveExport ?? ((input) => getDesktopBridge().saveExport(input));

  // 职工筛选下拉：包含已离厂职工，便于按历史 workerId 回溯
  useEffect(() => {
    let active = true;
    api
      .listWorkers({ includeInactive: true })
      .then((list) => {
        if (active) {
          setWorkers(list);
        }
      })
      .catch(() => {
        if (active) {
          setWorkers([]);
        }
      });
    return () => {
      active = false;
    };
  }, [api, version, refreshNonce]);

  useEffect(() => {
    let active = true;
    setError(null);
    onFetchState('loading');
    api
      .listMovements({
        keyword: filters.keyword.trim() || undefined,
        direction: filters.direction || undefined,
        from: filters.from || undefined,
        to: filters.to || undefined,
        workerId: filters.workerId || undefined,
        page,
        pageSize: PAGE_SIZE
      })
      .then((result) => {
        if (!active) return;
        const totalPages = Math.max(1, Math.ceil(result.total / result.pageSize));
        if (result.page > totalPages) {
          // 删除最后一页最后一条后回落到有效页，避免停在空页
          setPage(totalPages);
          return;
        }
        setData(result);
        onLoaded(new Date());
        onFetchState('ok');
      })
      .catch((rawError) => {
        if (!active) return;
        const err = asApiError(rawError);
        setError({
          title:
            err.code === 'UNAUTHORIZED'
              ? '登录已过期'
              : err.code === 'NETWORK_ERROR'
                ? '加载失败：网络不可用'
                : '加载失败',
          message: err.message,
          unauthorized: err.code === 'UNAUTHORIZED'
        });
        onFetchState('error');
      });
    return () => {
      active = false;
    };
  }, [api, version, refreshNonce, page, filters, retry, onLoaded, onFetchState]);

  const filtered =
    filters.keyword !== '' ||
    filters.direction !== '' ||
    filters.from !== '' ||
    filters.to !== '' ||
    filters.workerId !== '';

  return (
    <>
      <div className="page-actions">
        <span className="page-actions__hint">
          {data ? `共 ${data.total} 条流水 · 每页 ${data.pageSize} 条` : '正在读取流水…'}
        </span>
        <span className="page-actions__spacer" />
        <button type="button" className="btn btn--sm" onClick={() => setExportOpen(true)}>
          <Icon name="doc" size={14} />
          导出流水表
        </button>
      </div>

      <div className="card card--split">
        <SearchBar
          fields={['keyword', 'worker', 'direction', 'from', 'to']}
          placeholder="搜索物料 / 职工 / 去向"
          workerOptions={workers}
          onSubmit={(values) => {
            setFilters(values);
            setPage(1);
          }}
          onReset={() => {
            setFilters(EMPTY_FILTERS);
            setPage(1);
          }}
        />

        <div className="card--split__body">
          {error ? (
            <div style={{ padding: 14 }}>
              <Banner
                tone="danger"
                title={error.title}
                message={error.message}
                actions={
                  error.unauthorized
                    ? [{ label: '重新登录', tone: 'primary', onClick: onRequireLogin }]
                    : [{ label: '重试', onClick: () => setRetry((value) => value + 1) }]
                }
              />
            </div>
          ) : !data ? (
            <Loading />
          ) : data.items.length === 0 ? (
            <EmptyState
              title={filtered ? '没有符合条件的流水' : '暂无流水记录'}
              description={
                filtered
                  ? '试试更换关键字，或清空方向与日期筛选。'
                  : '新增入库或出库后，记录会按日期倒序显示在这里。'
              }
            />
          ) : (
            <MovementTable
              items={data.items}
              actorLabel={actorLabel}
              showActions={canWrite && Boolean(onEdit || onDelete)}
              onEdit={
                canWrite && onEdit
                  ? (id) => {
                      const record = data.items.find((item) => item.id === id);
                      if (record) onEdit(record);
                    }
                  : undefined
              }
              onDelete={
                canWrite && onDelete
                  ? (id) => {
                      const record = data.items.find((item) => item.id === id);
                      if (record) onDelete(record);
                    }
                  : undefined
              }
            />
          )}
        </div>

        {data && data.total > 0 && !error ? (
          <div className="card--split__pager">
            <Pagination page={data.page} pageSize={data.pageSize} total={data.total} onChange={setPage} />
          </div>
        ) : null}
      </div>

      <MovementExportDialog
        mode="movements"
        open={exportOpen}
        api={api}
        saveExport={saveExportFile}
        onClose={() => setExportOpen(false)}
        onRequireLogin={onRequireLogin}
      />
    </>
  );
}