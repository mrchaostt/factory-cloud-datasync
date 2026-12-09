import { useEffect, useMemo, useState } from 'react';
import { EmptyState } from '../components/EmptyState';
import { Icon } from '../components/Icon';
import { Pagination } from '../components/Pagination';
import { dateISO, formatQuantity } from '../lib/format';

export const SYNC_PAGE_SIZE = 20;

/** 本地账本单条记录：结构与 sync-journal.json 保持一致，页面只做展示 */
export interface SyncPageEntry {
  clientRequestId: string;
  createdAt: string;
  updatedAt: string;
  status: 'pending' | 'synced' | 'failed';
  direction: 'in' | 'out';
  occurredOn: string;
  workerId: string | null;
  workerName: string | null;
  destination: string | null;
  items: Array<{ materialId: string; materialName: string; quantity: string; weightKg: string }>;
  errorCode: string | null;
  errorMessage: string | null;
  syncedIds: string[];
}

export interface SyncPageProps {
  online: boolean;
  lastMasterCacheAt: string | null;
  entries: SyncPageEntry[];
  syncing: boolean;
  onSyncNow: () => void | Promise<void>;
  onRetryItem: (clientRequestId: string) => void | Promise<void>;
  onDeleteItem: (clientRequestId: string) => void | Promise<void>;
  onCreateIn?: () => void;
  onCreateOut?: () => void;
  /** 本地离线数据目录绝对路径；浏览器/内存模式下为 null */
  dataDir?: string | null;
  /** 请求桌面端打开本地数据目录；缺失时按钮不可用 */
  onOpenDataDir?: () => void | Promise<void>;
}

type SyncFilter = 'all' | 'pending' | 'failed' | 'synced';

const FILTERS: Array<{ key: SyncFilter; label: string }> = [
  { key: 'all', label: '全部' },
  { key: 'pending', label: '待同步' },
  { key: 'failed', label: '同步失败' },
  { key: 'synced', label: '已同步留底' }
];

const STATUS_META: Record<SyncPageEntry['status'], { label: string; cls: string }> = {
  pending: { label: '待同步', cls: 'tag--muted' },
  failed: { label: '同步失败', cls: 'tag--danger' },
  synced: { label: '已同步', cls: 'tag--brand' }
};

const EMPTY_TEXT: Record<SyncFilter, { title: string; description: string }> = {
  all: {
    title: '暂无本地同步记录',
    description: '离线提交的入库 / 出库会先写入 sync-journal.json，联网后自动同步。'
  },
  pending: {
    title: '没有待同步记录',
    description: '当前账本里的记录都已推送完成。'
  },
  failed: {
    title: '没有同步失败记录',
    description: '失败记录会保留原因，可逐条重试或删除。'
  },
  synced: {
    title: '还没有已同步留底',
    description: '成功推送的记录会保留在这里，便于对账。'
  }
};

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

function formatAt(value: string | null): string {
  if (!value) {
    return '—';
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return value;
  }
  return `${dateISO(date)} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

function formatItemLine(item: SyncPageEntry['items'][number]): string {
  return `${item.materialName} × ${formatQuantity(item.quantity)} 件 / ${item.weightKg} 吨`;
}

function formatItemsCell(items: SyncPageEntry['items']): { summary: string; title?: string } {
  const firstItem = items[0];
  if (!firstItem) {
    return { summary: '—' };
  }
  const first = formatItemLine(firstItem);
  if (items.length === 1) {
    return { summary: first, title: first };
  }
  return {
    summary: `${first} 等 ${items.length} 项`,
    title: items.map(formatItemLine).join('\n')
  };
}

function formatFailureSummary(entry: SyncPageEntry): string {
  const code = entry.errorCode?.trim();
  const message = entry.errorMessage?.trim();
  if (code && message) {
    return `${code}：${message}`;
  }
  if (message) {
    return message;
  }
  if (code) {
    return code;
  }
  return '同步失败，请稍后重试。';
}

function countCard(label: string, value: number, tone: SyncPageEntry['status']) {
  return (
    <div className={`sync-stat sync-stat--${tone}`} key={tone}>
      <span className="sync-stat__num">{value}</span>
      <span className="sync-stat__label">{label}</span>
    </div>
  );
}

export function SyncPage({
  online,
  lastMasterCacheAt,
  entries,
  syncing,
  onSyncNow,
  onRetryItem,
  onDeleteItem,
  onCreateIn,
  onCreateOut,
  dataDir,
  onOpenDataDir
}: SyncPageProps) {
  const [filter, setFilter] = useState<SyncFilter>('all');
  const [page, setPage] = useState(1);

  const counts = useMemo(() => {
    const result = { pending: 0, failed: 0, synced: 0 };
    for (const entry of entries) {
      result[entry.status] += 1;
    }
    return result;
  }, [entries]);

  const filtered = useMemo(
    () => (filter === 'all' ? entries : entries.filter((entry) => entry.status === filter)),
    [entries, filter]
  );
  const totalPages = Math.max(1, Math.ceil(filtered.length / SYNC_PAGE_SIZE));
  const safePage = Math.min(page, totalPages);

  useEffect(() => {
    if (page !== safePage) {
      setPage(safePage);
    }
  }, [page, safePage]);

  const pageEntries = useMemo(() => {
    const start = (safePage - 1) * SYNC_PAGE_SIZE;
    return filtered.slice(start, start + SYNC_PAGE_SIZE);
  }, [filtered, safePage]);

  const empty = EMPTY_TEXT[filter];

  return (
    <div className="sync-panel">
      {onCreateIn || onCreateOut ? (
        <div className="page-actions">
          <span className="page-actions__hint">
            离线提交的入库 / 出库先写入本地账本，联网后自动同步；也可以立即补录一条记录。
          </span>
          <span className="page-actions__spacer" />
          {onCreateIn ? (
            <button type="button" className="btn btn--sm btn--in" onClick={onCreateIn}>
              <Icon name="plus" size={14} />
              新增入库
            </button>
          ) : null}
          {onCreateOut ? (
            <button type="button" className="btn btn--sm btn--out" onClick={onCreateOut}>
              <Icon name="plus" size={14} />
              新增出库
            </button>
          ) : null}
        </div>
      ) : null}

      <section
        className={`sync-summary${online ? '' : ' sync-summary--offline'}`}
        aria-label="本地同步状态"
      >
        <div className="sync-summary__left">
          <div className="sync-summary__status">
            <span className="sync-summary__dot" />
            {online ? '在线 · 可连接云端' : '离线 · 使用本地缓存'}
          </div>

          <div className="sync-summary__files">
            <span className="sync-file">
              <Icon name="doc" size={13} />
              sync-journal.json 已就绪
            </span>
            <span className="sync-file">
              <Icon name="doc" size={13} />
              master-cache.json 最近缓存 {formatAt(lastMasterCacheAt)}
            </span>
          </div>
        </div>

        <div className="sync-summary__right">
          <div className="sync-summary__stats">
            {countCard('待同步', counts.pending, 'pending')}
            {countCard('同步失败', counts.failed, 'failed')}
            {countCard('已同步', counts.synced, 'synced')}
          </div>

          <div className="sync-summary__actions">
            <button
              type="button"
              className="btn btn--primary"
              disabled={syncing || !online || counts.pending === 0}
              onClick={() => {
                void onSyncNow();
              }}
            >
              {syncing ? '同步中…' : '立即同步'}
            </button>
          </div>
        </div>

        <div className="sync-datadir">
          <span className="sync-datadir__label">本地数据目录</span>
          <code
            className="sync-datadir__path"
            title={dataDir ?? '仅桌面客户端可显示本地数据目录'}
          >
            {dataDir ?? '仅桌面客户端可用（浏览器预览无本地文件）'}
          </code>
          <button
            type="button"
            className="btn btn--sm btn--ghost sync-datadir__open"
            disabled={!dataDir || !onOpenDataDir}
            title={dataDir ?? '仅桌面客户端支持直接打开本地文件夹'}
            onClick={() => {
              void onOpenDataDir?.();
            }}
          >
            <Icon name="doc" size={14} />
            打开文件夹
          </button>
        </div>
      </section>

      <p className="sync-note">
        联网后按「先入库、后出库」顺序自动同步，通过 clientRequestId 幂等防重；失败项保留原因，可逐条重试或删除。
      </p>

      <div className="sync-tabs">
        {FILTERS.map((item) => {
          const count = item.key === 'all' ? entries.length : counts[item.key];
          return (
            <button
              key={item.key}
              type="button"
              className={`sync-tab${filter === item.key ? ' is-active' : ''}`}
              aria-pressed={filter === item.key}
              onClick={() => {
                setFilter(item.key);
                setPage(1);
              }}
            >
              {item.label}
              <span className="sync-tab__count">{count}</span>
            </button>
          );
        })}
      </div>

      <div className="card card--split">
        <div className="card--split__body">
          {filtered.length === 0 ? (
            <EmptyState title={empty.title} description={empty.description} icon="doc" />
          ) : (
            <div className="table-wrap">
              <table className="table sync-table">
                <thead>
                  <tr>
                    <th>方向</th>
                    <th>状态</th>
                    <th className="sync-table__date">业务日期</th>
                    <th>职工 / 去向</th>
                    <th>物料明细</th>
                    <th className="sync-table__time">记录时间</th>
                    <th className="num">操作</th>
                  </tr>
                </thead>
                <tbody>
                  {pageEntries.map((entry) => {
                    const isIn = entry.direction === 'in';
                    const status = STATUS_META[entry.status];
                    const party = isIn
                      ? entry.workerName?.trim() || '—'
                      : entry.destination?.trim() || '—';
                    const items = Array.isArray(entry.items) ? entry.items : [];
                    const syncedIds = Array.isArray(entry.syncedIds) ? entry.syncedIds : [];
                    const itemsCell = formatItemsCell(items);
                    const fullErr = entry.status === 'failed' ? formatFailureSummary(entry) : '';

                    return (
                      <tr key={entry.clientRequestId}>
                        <td>
                          <span className={`tag tag--${isIn ? 'in' : 'out'}`}>
                            {isIn ? '入库' : '出库'}
                          </span>
                        </td>
                        <td>
                          <div className="sync-table__status">
                            <span className={`tag ${status.cls}`}>{status.label}</span>
                            {entry.status === 'failed' ? (
                              <span
                                className="sync-table__err"
                                role="alert"
                                title={fullErr}
                              >
                                {fullErr}
                              </span>
                            ) : null}
                          </div>
                        </td>
                        <td className="num sync-table__date">{entry.occurredOn || '—'}</td>
                        <td className="sync-table__party" title={party}>
                          {party}
                        </td>
                        <td className="sync-table__items" title={itemsCell.title}>
                          {itemsCell.summary}
                        </td>
                        <td className="num sync-table__time">{formatAt(entry.createdAt)}</td>
                        <td className="sync-table__actions-cell">
                          {entry.status === 'failed' ? (
                            <div className="sync-table__actions">
                              <button
                                type="button"
                                className="btn btn--sm btn--primary"
                                disabled={syncing || !online}
                                onClick={() => {
                                  void onRetryItem(entry.clientRequestId);
                                }}
                              >
                                {syncing ? '同步中…' : '重试'}
                              </button>
                              <button
                                type="button"
                                className="btn btn--sm btn--danger"
                                disabled={syncing}
                                onClick={() => {
                                  void onDeleteItem(entry.clientRequestId);
                                }}
                              >
                                删除
                              </button>
                            </div>
                          ) : entry.status === 'pending' ? (
                            <div className="sync-table__actions">
                              <button
                                type="button"
                                className="btn btn--sm btn--ghost"
                                disabled={syncing}
                                onClick={() => {
                                  void onDeleteItem(entry.clientRequestId);
                                }}
                              >
                                删除
                              </button>
                            </div>
                          ) : (
                            <div className="sync-table__actions">
                              <span
                                className="sync-table__synced"
                                title={`clientRequestId: ${entry.clientRequestId}`}
                              >
                                已入账 {syncedIds.length} 条
                              </span>
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {filtered.length > 0 ? (
          <div className="card--split__pager">
            <Pagination
              page={safePage}
              pageSize={SYNC_PAGE_SIZE}
              total={filtered.length}
              onChange={setPage}
            />
          </div>
        ) : null}
      </div>
    </div>
  );
}
