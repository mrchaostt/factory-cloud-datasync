/**
 * refresh-stamp —— 数据时间 / 刷新状态
 * 职责：常驻显示「最后刷新时间」，刷新中给出忙碌状态，桌面与手机头部共用。
 * 入参：{
 *   at: Date|null,           // 最近一次成功读取的时间
 *   refreshing?: boolean,
 *   error?: boolean,         // 最近一次刷新失败
 *   label?: string,          // 默认「最后刷新」
 *   compact?: boolean,       // 手机紧凑样式（不显示刷新技术说明）
 *   onRefresh?: () => void   // 提供时渲染刷新按钮
 * }
 * 返回：HTMLElement
 */
window.Proto = window.Proto || {};
(function (P) {
  'use strict';
  const h = P.dom.h;
  const icon = P.dom.icon;
  const clock = P.dom.clock;

  P.components = P.components || {};

  P.components.refreshStamp = function (options) {
    const opts = options || {};
    const label = opts.label || '最后刷新';
    const at = opts.at instanceof Date ? opts.at : null;

    let text;
    if (opts.refreshing) text = '刷新中…';
    else if (opts.error) text = '刷新失败';
    else if (at) text = label + ' ' + clock(at);
    else text = label + ' —';

    const cls = 'stamp' + (opts.refreshing ? ' stamp--busy' : opts.error ? ' stamp--error' : '');

    return h('span', { class: cls, 'aria-live': 'polite' }, [
      h('span', { class: 'stamp__dot' }),
      h('span', { class: 'stamp__text' }, text),
      (opts.onRefresh && !opts.compact) ? h('button', {
        class: 'stamp__btn',
        type: 'button',
        disabled: !!opts.refreshing,
        onClick: opts.onRefresh
      }, [icon('refresh', 12), '刷新']) : null
    ]);
  };
})(window.Proto);