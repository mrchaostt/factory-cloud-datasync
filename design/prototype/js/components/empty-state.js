/**
 * empty-state —— 空态（列表 / 统计 / 结存共用）
 * 职责：说明「为什么没有数据」，可选一个动作。
 * 入参：{ title: string, description?: string, icon?: string, actionLabel?: string, onAction?: () => void }
 * 返回：HTMLElement
 */
window.Proto = window.Proto || {};
(function (P) {
  'use strict';
  const h = P.dom.h;
  const icon = P.dom.icon;

  P.components = P.components || {};

  P.components.emptyState = function (options) {
    const opts = options || {};
    return h('div', { class: 'empty' }, [
      h('div', { class: 'empty__icon' }, icon(opts.icon || 'box', 20)),
      h('div', { class: 'empty__title' }, opts.title || '暂无数据'),
      opts.description ? h('div', { class: 'empty__desc' }, opts.description) : null,
      (opts.actionLabel && opts.onAction)
        ? h('div', { class: 'empty__actions' }, h('button', {
          class: 'btn btn--sm',
          type: 'button',
          onClick: opts.onAction
        }, opts.actionLabel))
        : null
    ]);
  };
})(window.Proto);