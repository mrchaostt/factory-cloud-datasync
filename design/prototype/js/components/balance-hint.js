/**
 * balance-hint —— 当前结存块（出库录入必显）
 * 职责：展示该「编码 + 规格」的当前结存数量与重量，并提示本次出库是否已超过结存。
 * 入参：{
 *   code: string,
 *   specification: string,
 *   quantity: string,        // 当前结存数量（十进制字符串）
 *   weightKg: string,        // 当前结存重量
 *   exists: boolean,         // 该编码+规格是否已有结存分组
 *   excludingSelf?: boolean, // 编辑态：传入的结存已扣除被编辑的这条流水
 *   compare?: { quantity: string, weightKg: string }   // 本次出库，用于即时提示
 * }
 * 返回：HTMLElement
 */
window.Proto = window.Proto || {};
(function (P) {
  'use strict';
  const h = P.dom.h;
  const icon = P.dom.icon;
  const dec = P.dec;

  P.components = P.components || {};

  P.components.balanceHint = function (options) {
    const opts = options || {};
    const quantity = opts.quantity || '0.000';
    const weightKg = opts.weightKg || '0.000';
    const excludingSelf = !!opts.excludingSelf;
    const isZero = dec.parse(quantity) === 0n && dec.parse(weightKg) === 0n;

    let exceeds = false;
    if (opts.compare) {
      const q = dec.parse(opts.compare.quantity);
      const w = dec.parse(opts.compare.weightKg);
      if (q !== null && q > (dec.parse(quantity) || 0n)) exceeds = true;
      if (w !== null && w > (dec.parse(weightKg) || 0n)) exceeds = true;
    }

    const tone = isZero ? ' balance--zero' : exceeds ? ' balance--low' : '';

    let note = excludingSelf
      ? '编辑中：这里的结存已扣除本条流水，是本次最多可出库的数量与重量。'
      : '出库数量与重量都不能超过当前结存。';
    if (isZero) {
      note = excludingSelf ? '扣除本条后该物料结存为 0，本次无法出库。' : '该物料当前结存为 0，无法出库。';
    } else if (exceeds) {
      note = '本次出库已超过' + (excludingSelf ? '可出库量' : '当前结存') + '，保存会被服务端拒绝。';
    }

    return h('div', { class: 'balance' + tone }, [
      h('div', { class: 'balance__head' }, [
        icon('box', 13),
        '当前结存',
        excludingSelf ? h('span', { class: 'tag tag--muted' }, '不含本条') : null,
        h('span', { class: 'balance__key' }, opts.code + ' / ' + opts.specification)
      ]),
      h('div', { class: 'balance__grid' }, [
        h('div', null, [
          h('div', { class: 'balance__label' }, '数量结存'),
          h('div', { class: 'balance__value' }, [quantity, ' 件'])
        ]),
        h('div', null, [
          h('div', { class: 'balance__label' }, '重量结存'),
          h('div', { class: 'balance__value' }, [weightKg, ' 千克'])
        ])
      ]),
      h('div', { class: 'balance__note' }, note)
    ]);
  };
})(window.Proto);