/**
 * stock-table —— 结存视图（桌面表格 / 手机卡片）
 * 职责：按「物料编码 + 规格」显示累计入库、累计出库、当前结存（数量与重量）。
 * 入参：{
 *   variant: 'desktop'|'mobile',
 *   items: Array<{
 *     code, specification, name,
 *     inQuantity, inWeightKg, outQuantity, outWeightKg,
 *     quantityBalance, weightBalance      // 均为十进制字符串
 *   }>,
 *   onLoadMore?: () => void,   // mobile
 *   hasMore?: boolean,         // mobile
 *   loadingMore?: boolean,     // mobile
 *   total?: number             // mobile
 * }
 * 返回：HTMLElement（items 为空时由调用方改用 emptyState）
 */
window.Proto = window.Proto || {};
(function (P) {
  'use strict';
  const h = P.dom.h;

  P.components = P.components || {};

  function pair(qty, weight) {
    return h('div', { class: 'cell-pair' }, [
      h('span', { class: 'num' }, qty + ' 件'),
      h('span', { class: 'num sub' }, weight + ' 千克')
    ]);
  }

  function desktopTable(items) {
    const head = h('thead', null, h('tr', null, [
      h('th', null, '物料编码'),
      h('th', null, '名称'),
      h('th', null, '规格'),
      h('th', { class: 'num' }, '累计入库'),
      h('th', { class: 'num' }, '累计出库'),
      h('th', { class: 'num' }, '当前结存')
    ]));
    const body = h('tbody', null, items.map(function (item) {
      return h('tr', null, [
        h('td', { class: 'col-code' }, item.code),
        h('td', { class: 'col-name', title: item.name }, item.name),
        h('td', { class: 'col-muted' }, item.specification),
        h('td', { class: 'num' }, pair(item.inQuantity, item.inWeightKg)),
        h('td', { class: 'num' }, pair(item.outQuantity, item.outWeightKg)),
        h('td', { class: 'num' }, h('div', { class: 'cell-pair cell-pair--strong' }, [
          h('span', { class: 'num' }, item.quantityBalance + ' 件'),
          h('span', { class: 'num sub' }, item.weightBalance + ' 千克')
        ]))
      ]);
    }));
    return h('div', { class: 'table-wrap' }, h('table', { class: 'table' }, [head, body]));
  }

  function mobileCards(opts) {
    const items = opts.items || [];
    const total = Number(opts.total || items.length);
    const cards = items.map(function (item) {
      return h('div', { class: 'm-stock' }, [
        h('div', { class: 'm-stock__head' }, [
          h('span', { class: 'm-card__code' }, item.code),
          h('span', { class: 'm-card__spec' }, item.specification)
        ]),
        h('div', { class: 'm-stock__name' }, item.name),
        h('div', { class: 'm-stock__grid' }, [
          h('span', { class: 'm-stock__row-label' }, '累计入库'),
          h('span', { class: 'm-stock__val m-stock__row--in' }, item.inQuantity + ' 件'),
          h('span', { class: 'm-stock__val' }, item.inWeightKg + ' 千克'),

          h('span', { class: 'm-stock__row-label' }, '累计出库'),
          h('span', { class: 'm-stock__val m-stock__row--out' }, item.outQuantity + ' 件'),
          h('span', { class: 'm-stock__val' }, item.outWeightKg + ' 千克'),

          h('span', { class: 'm-stock__row--bal' }, '当前结存'),
          h('span', { class: 'm-stock__val m-stock__row--bal' }, item.quantityBalance + ' 件'),
          h('span', { class: 'm-stock__val m-stock__row--bal' }, item.weightBalance + ' 千克')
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
        h('div', { class: 'load-more__meta' }, '已显示 ' + items.length + ' / ' + total + ' 组')
      ])
      : h('div', { class: 'load-more' }, h('div', { class: 'load-more__meta' }, total > 0 ? '已显示全部 ' + total + ' 组' : ''));

    return h('div', { class: 'm-list' }, cards.concat([footer]));
  }

  P.components.stockTable = function (options) {
    const opts = options || {};
    return opts.variant === 'mobile' ? mobileCards(opts) : desktopTable(opts.items || []);
  };
})(window.Proto);