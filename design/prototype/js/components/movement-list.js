/**
 * movement-list —— 手机端流水列表（只读）
 * 职责：卡片式展示流水（按物料名称，含创建人），提供「加载更多」；不含任何写入口。
 * 入参：{
 *   items: Array<Movement>,
 *   total?: number,
 *   hasMore?: boolean,
 *   loadingMore?: boolean,
 *   onLoadMore?: () => void
 * }
 * 返回：HTMLElement（items 为空时由调用方改用 emptyState）
 */
window.Proto = window.Proto || {};
(function (P) {
  'use strict';
  const h = P.dom.h;
  const icon = P.dom.icon;
  const clockShort = P.dom.clockShort;

  P.components = P.components || {};

  P.components.movementList = function (options) {
    const opts = options || {};
    const items = opts.items || [];
    const total = Number(opts.total || items.length);

    const cards = items.map(function (item) {
      const isIn = item.direction === 'in';
      return h('div', { class: 'm-card m-card--' + (isIn ? 'in' : 'out') }, [
        h('div', { class: 'm-card__top' }, [
          h('span', { class: 'tag tag--' + (isIn ? 'in' : 'out') }, [
            h('span', { class: 'ic' }, icon(isIn ? 'arrowIn' : 'arrowOut', 12)),
            isIn ? '入库' : '出库'
          ]),
          h('span', { class: 'm-card__name' }, item.materialName),
          h('span', { class: 'm-card__date' }, item.occurredOn.slice(5))
        ]),
        h('div', { class: 'm-card__party' }, [
          icon(isIn ? 'users' : 'info', 12),
          isIn
            ? ('工人：' + (item.workerName || '—'))
            : ('去向：' + (item.destination || '—'))
        ]),
        h('div', { class: 'm-card__nums' }, [
          h('div', null, [
            h('div', { class: 'm-card__num-label' }, (isIn ? '入库' : '出库') + '数量'),
            h('div', { class: 'm-card__num-value' }, [P.dec.formatInt(item.quantity), ' 件'])
          ]),
          h('div', null, [
            h('div', { class: 'm-card__num-label' }, (isIn ? '入库' : '出库') + '重量'),
            h('div', { class: 'm-card__num-value' }, [item.weightKg, ' 吨'])
          ])
        ]),
        h('div', { class: 'm-card__foot' }, [
          icon('user', 12),
          '创建人 ' + item.createdByName,
          h('span', { class: 'm-card__hint' }, clockShort(new Date(item.createdAt)))
        ])
      ]);
    });

    const footer = opts.hasMore
      ? h('div', { class: 'load-more' }, [
        h('button', {
          class: 'btn btn--block',
          type: 'button',
          disabled: !!opts.loadingMore,
          onClick: function () { if (opts.onLoadMore) opts.onLoadMore(); }
        }, opts.loadingMore ? '加载中…' : '加载更多'),
        h('div', { class: 'load-more__meta' }, '已显示 ' + items.length + ' / ' + total + ' 条')
      ])
      : h('div', { class: 'load-more' }, [
        h('div', { class: 'load-more__meta' }, total > 0 ? '已显示全部 ' + total + ' 条' : '')
      ]);

    return h('div', { class: 'm-list' }, cards.concat([footer]));
  };
})(window.Proto);