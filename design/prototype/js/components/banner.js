/**
 * banner —— 提示条
 * 职责：统一承载网络错误、401、409、超时等有明确处理动作的提示，可带明细。
 * 入参：{
 *   tone: 'info'|'danger'|'warn'|'success',   // 默认 info
 *   title: string,
 *   message?: string,
 *   details?: Array<{ label: string, value: string }>,
 *   actions?: Array<{ label: string, tone?: 'primary'|'danger'|'ghost', onClick?: (ev) => void }>,
 *   dismissible?: boolean,
 *   onClose?: () => void
 * }
 * 返回：HTMLElement
 */
window.Proto = window.Proto || {};
(function (P) {
  'use strict';
  const h = P.dom.h;
  const icon = P.dom.icon;

  const ICON_BY_TONE = {
    info: 'info',
    danger: 'alert',
    warn: 'alert',
    success: 'check'
  };

  P.components = P.components || {};

  P.components.banner = function (options) {
    const opts = options || {};
    const tone = opts.tone || 'info';

    const actions = (opts.actions || []).map(function (action) {
      const toneClass = action.tone === 'primary' ? 'btn--primary'
        : action.tone === 'danger' ? 'btn--danger'
          : 'btn--ghost';
      return h('button', {
        class: 'btn btn--sm ' + toneClass,
        type: 'button',
        onClick: function (ev) {
          if (typeof action.onClick === 'function') action.onClick(ev);
        }
      }, action.label);
    });

    const details = (opts.details && opts.details.length)
      ? h('dl', { class: 'banner__details' }, opts.details.map(function (item) {
        return [h('dt', null, item.label), h('dd', null, item.value)];
      }))
      : null;

    const el = h('div', { class: 'banner banner--' + tone, role: tone === 'danger' ? 'alert' : 'status' }, [
      h('span', { class: 'banner__icon' }, icon(ICON_BY_TONE[tone] || 'info')),
      h('div', { class: 'banner__body' }, [
        opts.title ? h('div', { class: 'banner__title' }, opts.title) : null,
        opts.message ? h('div', { class: 'banner__msg' }, opts.message) : null,
        details,
        actions.length ? h('div', { class: 'banner__actions' }, actions) : null
      ]),
      opts.dismissible ? h('button', {
        class: 'banner__close',
        type: 'button',
        'aria-label': '关闭提示',
        onClick: function () {
          if (typeof opts.onClose === 'function') opts.onClose();
          el.remove();
        }
      }, icon('close', 14)) : null
    ]);

    return el;
  };
})(window.Proto);