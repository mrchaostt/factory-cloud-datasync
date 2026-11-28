/**
 * stat-card —— 统计卡（今日入库 / 今日出库）
 * 职责：展示 recordCount、总数量（件）、总重量（吨），不参与任何计算。
 * 入参：{
 *   direction: 'in'|'out',
 *   variant?: 'desktop'|'mobile',
 *   recordCount: number,
 *   quantity: string,        // 十进制字符串 "513.000"
 *   weightKg: string,        // 十进制字符串 "1762.500"
 *   badge?: string,          // 右上角补充文案，如 "今日"
 *   foot?: string,
 *   emptyHint?: string       // 记录数为 0 时的说明
 * }
 * 返回：HTMLElement
 */
window.Proto = window.Proto || {};
(function (P) {
  'use strict';
  const h = P.dom.h;
  const icon = P.dom.icon;
  const formatInt = P.dec.formatInt;

  P.components = P.components || {};

  P.components.statCard = function (options) {
    const opts = options || {};
    const dir = opts.direction === 'out' ? 'out' : 'in';
    const label = dir === 'in' ? '入库' : '出库';
    const empty = Number(opts.recordCount || 0) === 0;
    const emptyHint = opts.emptyHint || '今日暂无' + label + '记录';

    if (opts.variant === 'mobile') {
      return h('div', { class: 'm-stat m-stat--' + dir }, [
        h('div', { class: 'm-stat__head' }, [
          h('span', { class: 'ic' }, icon(dir === 'in' ? 'arrowIn' : 'arrowOut')),
          '今日' + label,
          h('span', { class: 'm-stat__count' }, (opts.recordCount || 0) + ' 条记录')
        ]),
        h('div', { class: 'm-stat__grid' }, [
          h('div', null, [
            h('div', { class: 'm-stat__label' }, '总数量'),
            h('div', { class: 'm-stat__value num' }, [formatInt(opts.quantity || '0'), h('span', { class: 'm-stat__unit' }, '件')])
          ]),
          h('div', null, [
            h('div', { class: 'm-stat__label' }, '总重量'),
            h('div', { class: 'm-stat__value num' }, [(opts.weightKg || '0.000'), h('span', { class: 'm-stat__unit' }, '吨')])
          ])
        ]),
        empty ? h('div', { class: 'm-home__foot', style: { marginTop: '10px', background: 'transparent', border: '0', padding: '0' } },
          [h('span', { class: 'ic' }, icon('info')), emptyHint]) : null
      ]);
    }

    return h('div', { class: 'stat-card stat-card--' + dir }, [
      h('div', { class: 'stat-card__head' }, [
        h('span', { class: 'tag tag--' + dir }, [h('span', { class: 'ic' }, icon(dir === 'in' ? 'arrowIn' : 'arrowOut')), label]),
        h('span', { class: 'stat-card__title' }, '今日' + label),
        h('span', { class: 'stat-card__badge' }, opts.badge || '当日')
      ]),
      h('div', { class: 'stat-card__grid' }, [
        h('div', { class: 'stat-card__item' }, [
          h('div', { class: 'stat-card__label' }, '记录数'),
          h('div', { class: 'stat-card__value num' }, [String(opts.recordCount || 0)])
        ]),
        h('div', { class: 'stat-card__item' }, [
          h('div', { class: 'stat-card__label' }, '总数量'),
          h('div', { class: 'stat-card__value num' }, [formatInt(opts.quantity || '0'), h('span', { class: 'stat-card__unit' }, '件')])
        ]),
        h('div', { class: 'stat-card__item' }, [
          h('div', { class: 'stat-card__label' }, '总重量'),
          h('div', { class: 'stat-card__value num' }, [opts.weightKg || '0.000', h('span', { class: 'stat-card__unit' }, '吨')])
        ])
      ]),
      h('div', { class: 'stat-card__foot' }, empty ? emptyHint : (opts.foot || '数量单位：件 · 重量单位：吨'))
    ]);
  };
})(window.Proto);