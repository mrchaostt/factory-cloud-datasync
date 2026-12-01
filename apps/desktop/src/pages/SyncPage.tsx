import { useMemo, useState } from 'react';
import { EmptyState } from '../components/EmptyState';
import { Icon } from '../components/Icon';
import { dateISO, formatQuantity } from '../lib/format';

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
  onCreateOut
}: SyncPageProps) {
  const [filter, setFilter] = useState<SyncFilter>('all');

  const counts = useMemo(() => {
    const result = { pending: 0, failed: 0, synced: 0 };
    for (const entry of entries) {
      result[entry.status] += 1;
    }
    return result;
  }, [entries]);

  const filtered = filter === 'all' ? entries : entries.filter((entry) => entry.status === filter);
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
              onClick={() => setFilter(item.key)}
            >
              {item.label}
              <span className="sync-tab__count">{count}</span>
            </button>
          );
        })}
      </div>

      <div className="sync-list">
        {filtered.length === 0 ? (
          <EmptyState title={empty.title} description={empty.description} icon="doc" />
        ) : (
          filtered.map((entry) => {
            const isIn = entry.direction === 'in';
            const status = STATUS_META[entry.status];
            const party = isIn ? entry.workerName ?? '—' : entry.destination ?? '—';
            const partyLabel = `${isIn ? '工人' : '去向'}：${party}`;
            const items = Array.isArray(entry.items) ? entry.items : [];
            const syncedIds = Array.isArray(entry.syncedIds) ? entry.syncedIds : [];
            return (
              <article className="sync-item" key={entry.clientRequestId}>
                <header className="sync-item__head">
                  <span className={`tag tag--${isIn ? 'in' : 'out'}`}>{isIn ? '入库' : '出库'}</span>
                  <span className={`tag ${status.cls}`}>{status.label}</span>
                  <span className="sync-item__meta">{entry.occurredOn || '—'}</span>
                  <span className="sync-item__meta-label" title={partyLabel}>
                    {partyLabel}
                  </span>
                  <span className="sync-item__time">记录 {formatAt(entry.createdAt)}</span>
                </header>

                <div className="sync-item__body">
                  <ul className="sync-item__lines">
                    {items.map((item, index) => (
                      <li className="sync-item__line" key={`${item.materialId}-${index}`}>
                        <span>{item.materialName}</span>
                        <span className="num">
                          × {formatQuantity(item.quantity)} 件 / {item.weightKg} 吨
                        </span>
                      </li>
                    ))}
                  </ul>

                  {entry.status === 'synced' && syncedIds.length > 0 ? (
                    <div className="sync-item__time">
                      已入账 {syncedIds.length} 条流水 · clientRequestId {entry.clientRequestId}
                    </div>
                  ) : null}

                  {entry.status === 'failed' ? (
                    <div className="sync-item__error" role="alert">
                      <Icon name="alert" size={14} />
                      <span className="sync-item__error-code">{entry.errorCode || '同步失败'}</span>
                      <span>{entry.errorMessage || '同步失败，请稍后重试。'}</span>
                    </div>
                  ) : null}
                </div>

                {entry.status === 'failed' ? (
                  <div className="sync-item__actions">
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
                  <div className="sync-item__actions">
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
                ) : null}
              </article>
            );
          })
        )}
      </div>
    </div>
  );
}
