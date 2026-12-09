/**
 * sync-panel —— 本地同步账本面板（桌面端 · 纯展示组件）
 * 职责：展示 sync-journal.json / master-cache.json 的本地状态、待同步/失败/已同步账本，
 *       并把「立即同步 / 重试 / 删除 / 切换离线」交回调用方；组件本身不访问 store。
 * 入参：{
 *   online: boolean,
 *   lastMasterCacheAt: Date|string|null,
 *   entries: Array<SyncJournalEntry>,
 *   counts: { pending: number, failed: number, synced: number },
 *   syncing: boolean,
 *   filter?: 'all'|'pending'|'failed'|'synced',
 *   page?: number,
 *   pageSize?: number,                        // 默认每页 10 条
 *   dataDir?: string|null,                    // 本地离线数据目录（演示路径）
 *   onFilterChange?: (filter: string) => void,
 *   onPageChange?: (page: number) => void,
 *   onOpenDataDir?: () => void,                // 模拟「打开文件夹」
 *   onSyncNow?: () => void,
 *   onRetryItem?: (clientRequestId: string) => void,
 *   onDeleteItem?: (clientRequestId: string) => void,
 *   onToggleOffline?: (next: boolean) => void
 * }
 * 返回：HTMLElement
 */
window.Proto = window.Proto || {};
(function (P) {
  'use strict';

  const h = P.dom.h;
  const icon = P.dom.icon;

  P.components = P.components || {};

  const FILTERS = [
    { key: 'all', label: '全部' },
    { key: 'pending', label: '待同步' },
    { key: 'failed', label: '同步失败' },
    { key: 'synced', label: '已同步留底' }
  ];

  const STATUS = {
    pending: { label: '待同步', cls: 'tag--muted' },
    failed: { label: '同步失败', cls: 'tag--danger' },
    synced: { label: '已同步', cls: 'tag--brand' }
  };

  function normalizeFilter(value) {
    return FILTERS.some(function (item) { return item.key === value; }) ? value : 'all';
  }

  function formatAt(value) {
    if (!value) return '—';
    const date = value instanceof Date ? value : new Date(value);
    if (isNaN(date.getTime())) return String(value);
    return P.dom.dateISO(date) + ' ' + P.dom.clockShort(date);
  }

  function computedCounts(entries) {
    const counts = { pending: 0, failed: 0, synced: 0 };
    (entries || []).forEach(function (entry) {
      if (counts[entry.status] !== undefined) counts[entry.status] += 1;
    });
    return counts;
  }

  function itemLine(item) {
    const quantity = P.dec.formatInt(item.quantity);
    return item.materialName + ' × ' + quantity + ' 件 / ' + item.weightKg + ' 吨';
  }

  function formatItemsCell(items) {
    const firstItem = items[0];
    if (!firstItem) {
      return { summary: '—', title: null };
    }
    const first = itemLine(firstItem);
    if (items.length === 1) {
      return { summary: first, title: first };
    }
    return {
      summary: first + ' 等 ' + items.length + ' 项',
      title: items.map(itemLine).join('\n')
    };
  }

  function formatFailureSummary(entry) {
    const code = entry && entry.errorCode ? String(entry.errorCode).trim() : '';
    const message = entry && entry.errorMessage ? String(entry.errorMessage).trim() : '';
    if (code && message) {
      return code + '：' + message;
    }
    if (message) {
      return message;
    }
    if (code) {
      return code;
    }
    return '同步失败，请稍后重试。';
  }

  P.components.syncPanel = function (options) {
    const opts = options || {};
    const entries = Array.isArray(opts.entries) ? opts.entries : [];
    const counts = opts.counts || computedCounts(entries);
    const online = !!opts.online;
    const syncing = !!opts.syncing;
    const dataDir = opts.dataDir || 'C:\\Users\\Administrator\\AppData\\Roaming\\FactoryMaterial';
    const pageSize = Number(opts.pageSize) > 0 ? Math.floor(Number(opts.pageSize)) : 10;
    let filter = normalizeFilter(opts.filter);
    let page = Number(opts.page) > 0 ? Math.floor(Number(opts.page)) : 1;

    const root = h('div', {
      class: 'sync-panel',
      style: { display: 'flex', flexDirection: 'column', gap: '12px' }
    });

    /* ---------- 顶部状态概览 ---------- */

    const statusDot = h('span', {
      style: {
        width: '8px',
        height: '8px',
        borderRadius: '50%',
        background: online ? 'var(--in)' : 'var(--warn)',
        flex: '0 0 auto'
      }
    });

    const summary = h('div', {
      class: 'sync-summary',
      style: {
        display: 'flex',
        flexDirection: 'column',
        gap: '12px',
        padding: '14px 16px',
        border: '1px solid var(--line)',
        borderRadius: 'var(--radius-lg)',
        background: 'var(--surface)',
        boxShadow: 'var(--shadow-1)'
      }
    }, [
      h('div', {
        style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }
      }, [
        h('span', {
          class: 'sync-status sync-summary__status',
          style: {
            display: 'inline-flex',
            alignItems: 'center',
            gap: '6px',
            fontWeight: '600',
            color: online ? 'var(--in)' : 'var(--warn)'
          }
        }, [statusDot, online ? '在线 · 可连接云端' : '离线 · 使用本地缓存']),
        h('span', { class: 'tag tag--muted' }, 'sync-journal.json 已就绪'),
        h('span', { class: 'tag tag--muted' }, 'master-cache.json 最近缓存 ' + formatAt(opts.lastMasterCacheAt)),
        (typeof opts.onToggleOffline === 'function') ? h('button', {
          class: 'btn btn--sm btn--ghost',
          type: 'button',
          style: { marginLeft: 'auto' },
          onClick: function () { opts.onToggleOffline(online); }
        }, online ? '模拟断网' : '恢复联网') : null
      ]),
      h('div', {
        class: 'sync-counts',
        style: { display: 'flex', gap: '10px', flexWrap: 'wrap' }
      }, [
        countCard('待同步', counts.pending || 0, 'var(--warn)'),
        countCard('同步失败', counts.failed || 0, 'var(--danger)'),
        countCard('已同步', counts.synced || 0, 'var(--in)')
      ]),
      h('div', {
        style: { display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }
      }, [
        h('button', {
          class: 'btn btn--primary',
          type: 'button',
          disabled: syncing || !online || !(counts.pending > 0),
          onClick: function () { if (typeof opts.onSyncNow === 'function') opts.onSyncNow(); }
        }, syncing ? '同步中…' : '立即同步'),
        h('span', {
          class: 'sync-file',
          style: { lineHeight: '1.6', color: 'var(--ink-3)' }
        }, '联网后按「先入库、后出库」顺序自动同步，通过 clientRequestId 幂等防重')
      ]),
      h('div', {
        class: 'sync-datadir',
        style: {
          display: 'flex',
          alignItems: 'center',
          gap: '10px',
          flexWrap: 'wrap',
          paddingTop: '10px',
          borderTop: '1px dashed var(--line)'
        }
      }, [
        h('span', { class: 'sync-datadir__label', style: { color: 'var(--ink-3)' } }, '本地数据目录'),
        h('code', {
          class: 'sync-datadir__path',
          title: dataDir,
          style: {
            flex: '1',
            minWidth: '220px',
            padding: '4px 8px',
            border: '1px solid var(--line)',
            borderRadius: 'var(--radius)',
            background: 'var(--surface-2)',
            color: 'var(--ink-2)',
            fontFamily: 'var(--mono)',
            fontSize: '11.5px',
            overflowWrap: 'anywhere'
          }
        }, dataDir),
        h('button', {
          class: 'btn btn--sm btn--ghost',
          type: 'button',
          title: '模拟在资源管理器中打开本地数据目录（演示）',
          onClick: function () {
            if (typeof opts.onOpenDataDir === 'function') opts.onOpenDataDir();
          }
        }, [icon('doc', 14), '打开文件夹'])
      ])
    ]);

    /* ---------- 筛选分段 ---------- */

    const filterHost = h('div', { class: 'sync-filters' });
    const listHost = h('div', { class: 'sync-list' });

    function setPage(nextPage) {
      const normalized = Math.max(1, Math.floor(Number(nextPage) || 1));
      if (normalized === page) return;
      page = normalized;
      if (typeof opts.onPageChange === 'function') opts.onPageChange(page);
    }

    function renderFilters() {
      P.dom.clear(filterHost);
      const seg = h('div', { class: 'seg' }, FILTERS.map(function (item) {
        return h('button', {
          class: 'seg__btn' + (filter === item.key ? ' is-active' : ''),
          type: 'button',
          dataset: { filter: item.key },
          onClick: function () {
            filter = item.key;
            page = 1;
            if (typeof opts.onFilterChange === 'function') opts.onFilterChange(filter);
            if (typeof opts.onPageChange === 'function') opts.onPageChange(1);
            renderFilters();
            renderList();
          }
        }, item.label);
      }));
      filterHost.appendChild(seg);
    }

    /* ---------- 账本单行表格 + 分页 ---------- */

    function emptyForFilter() {
      const texts = {
        all: {
          title: '暂无本地同步记录',
          description: '离线提交的入库/出库会先写入 sync-journal.json，联网后自动同步。'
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
      const text = texts[filter] || texts.all;
      return P.components.emptyState({ title: text.title, description: text.description, icon: 'doc' });
    }

    function itemActions(entry) {
      if (entry.status === 'failed') {
        return h('div', { class: 'table__actions sync-table__actions' }, [
          h('button', {
            class: 'btn btn--sm btn--primary',
            type: 'button',
            disabled: syncing || !online,
            onClick: function () {
              if (typeof opts.onRetryItem === 'function') opts.onRetryItem(entry.clientRequestId);
            }
          }, syncing ? '同步中…' : '重试'),
          h('button', {
            class: 'btn btn--sm btn--danger',
            type: 'button',
            disabled: syncing,
            onClick: function () {
              if (typeof opts.onDeleteItem === 'function') opts.onDeleteItem(entry.clientRequestId);
            }
          }, '删除')
        ]);
      }
      if (entry.status === 'pending') {
        return h('div', { class: 'table__actions sync-table__actions' }, [
          h('button', {
            class: 'btn btn--sm btn--ghost',
            type: 'button',
            disabled: syncing,
            onClick: function () {
              if (typeof opts.onDeleteItem === 'function') opts.onDeleteItem(entry.clientRequestId);
            }
          }, '删除')
        ]);
      }
      const syncedCount = Array.isArray(entry.syncedIds) ? entry.syncedIds.length : 0;
      const syncedTitle = entry.clientRequestId
        ? ('clientRequestId: ' + entry.clientRequestId)
        : null;
      return h('div', { class: 'table__actions sync-table__actions' }, [
        h('span', {
          class: 'sync-table__synced',
          title: syncedTitle
        }, '已入账 ' + syncedCount + ' 条')
      ]);
    }

    function renderRow(entry) {
      const isIn = entry.direction === 'in';
      const status = STATUS[entry.status] || STATUS.pending;
      const party = isIn ? (entry.workerName || '—') : (entry.destination || '—');
      const items = Array.isArray(entry.items) ? entry.items : [];
      const itemsCell = formatItemsCell(items);
      const fullErr = entry.status === 'failed' ? formatFailureSummary(entry) : '';

      const statusChildren = [
        h('span', { class: 'tag ' + status.cls }, status.label)
      ];
      if (entry.status === 'failed') {
        statusChildren.push(h('span', {
          class: 'sync-table__err',
          role: 'alert',
          title: fullErr
        }, fullErr));
      }

      return h('tr', {
        class: entry.status === 'failed' ? 'sync-table__row--failed' : null,
        dataset: { id: entry.clientRequestId || '' }
      }, [
        h('td', null, h('span', { class: 'tag tag--' + (isIn ? 'in' : 'out') }, isIn ? '入库' : '出库')),
        h('td', null, h('div', { class: 'sync-table__status' }, statusChildren)),
        h('td', { class: 'col-muted sync-table__date' }, entry.occurredOn || '—'),
        h('td', {
          class: 'sync-table__party' + (party === '—' ? ' is-empty' : ''),
          title: (isIn ? '职工：' : '去向：') + party
        }, party),
        h('td', { class: 'sync-table__items', title: itemsCell.title }, itemsCell.summary),
        h('td', { class: 'col-muted sync-table__time' }, formatAt(entry.createdAt)),
        h('td', { class: 'sync-table__ops' }, itemActions(entry))
      ]);
    }

    function renderList() {
      P.dom.clear(listHost);
      const list = filter === 'all'
        ? entries
        : entries.filter(function (entry) { return entry.status === filter; });
      if (!list.length) {
        setPage(1);
        listHost.appendChild(h('div', { class: 'card' }, emptyForFilter()));
        return;
      }

      const totalPages = Math.max(1, Math.ceil(list.length / pageSize));
      if (page > totalPages) {
        setPage(totalPages);
      } else if (page < 1) {
        setPage(1);
      }

      const start = (page - 1) * pageSize;
      const pageItems = list.slice(start, start + pageSize);

      const table = h('table', { class: 'table sync-table' }, [
        h('thead', null, h('tr', null, [
          h('th', null, '方向'),
          h('th', null, '状态'),
          h('th', null, '业务日期'),
          h('th', null, '职工 / 去向'),
          h('th', null, '物料明细'),
          h('th', null, '记录时间'),
          h('th', { class: 'num' }, '操作')
        ])),
        h('tbody', null, pageItems.map(renderRow))
      ]);

      const card = h('div', { class: 'card card--split' }, [
        h('div', { class: 'card--split__body' }, h('div', { class: 'table-wrap' }, table)),
        h('div', { class: 'card--split__pager' }, P.components.pagination({
          page: page,
          pageSize: pageSize,
          total: list.length,
          onChange: function (nextPage) {
            setPage(nextPage);
            renderList();
          }
        }))
      ]);

      listHost.appendChild(card);
    }

    renderFilters();
    renderList();

    root.appendChild(summary);
    root.appendChild(filterHost);
    root.appendChild(listHost);
    return root;
  };

  function countCard(label, value, color) {
    return h('div', {
      class: 'sync-count',
      style: {
        display: 'flex',
        flexDirection: 'column',
        gap: '2px',
        minWidth: '88px',
        padding: '8px 11px',
        borderRadius: 'var(--radius)',
        background: 'var(--surface-2)',
        border: '1px solid var(--line)'
      }
    }, [
      h('span', { class: 'sync-stat__label', style: { color: 'var(--ink-3)' } }, label),
      h('span', {
        class: 'sync-stat__num',
        style: {
          fontWeight: '600',
          color: color,
          fontVariantNumeric: 'tabular-nums',
          lineHeight: '1.2'
        }
      }, String(value))
    ]);
  }
})(window.Proto);
