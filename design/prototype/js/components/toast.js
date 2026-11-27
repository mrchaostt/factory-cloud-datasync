/**
 * toast —— 轻提示
 * 职责：保存成功、已刷新等无需用户决策的结果反馈，自动消失。
 * 入参：toast(layerEl, { message: string, tone?: 'success'|'danger'|'warn'|'info', duration?: number })
 * 返回：void
 */
window.Proto = window.Proto || {};
(function (P) {
  'use strict';
  const h = P.dom.h;
  const icon = P.dom.icon;

  const ICON_BY_TONE = { success: 'check', danger: 'alert', warn: 'alert', info: 'info' };

  P.components = P.components || {};

  P.components.toast = function (layer, options) {
    const opts = options || {};
    const tone = opts.tone || 'info';
    const el = h('div', { class: 'toast toast--' + tone, role: 'status' }, [
      h('span', { class: 'ic' }, icon(ICON_BY_TONE[tone] || 'info')),
      h('span', null, opts.message || '')
    ]);
    layer.appendChild(el);
    const life = opts.duration || 2800;
    setTimeout(function () {
      el.style.transition = 'opacity .2s';
      el.style.opacity = '0';
      setTimeout(function () { el.remove(); }, 220);
    }, life);
  };
})(window.Proto);