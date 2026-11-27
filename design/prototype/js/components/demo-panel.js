/**
 * demo-panel —— 原型演示开关（非产品功能）
 * 职责：在走查时一键切换空数据 / 断网 / 登录过期 / 超时等状态，并重置演示数据。
 * 入参：{
 *   switches: Array<{ key: string, label: string, checked: boolean }>,
 *   onToggle: (key: string, checked: boolean) => void,
 *   onReset?: () => void,
 *   hint?: string
 * }
 * 返回：HTMLElement（由页面挂到 body，位置 fixed）
 */
window.Proto = window.Proto || {};
(function (P) {
  'use strict';
  const h = P.dom.h;
  const icon = P.dom.icon;

  P.components = P.components || {};

  P.components.demoPanel = function (options) {
    const opts = options || {};
    const body = h('div', { class: 'demo-panel__body' }, (opts.switches || []).map(function (item) {
      return h('label', { class: 'demo-switch' }, [
        h('input', {
          type: 'checkbox',
          checked: !!item.checked,
          onChange: function (ev) { if (opts.onToggle) opts.onToggle(item.key, ev.target.checked); }
        }),
        h('span', null, item.label)
      ]);
    }).concat([
      opts.onReset ? h('button', {
        class: 'demo-panel__reset',
        type: 'button',
        onClick: function () { if (opts.onReset) opts.onReset(); }
      }, '重置演示数据') : null,
      opts.hint ? h('div', { class: 'demo-panel__hint' }, opts.hint) : null
    ]));

    const panel = h('div', { class: 'demo-panel' }, [
      h('div', { class: 'demo-panel__head' }, [
        h('span', { class: 'demo-panel__title' }, '演示开关'),
        h('span', { class: 'demo-panel__badge' }, '非产品功能'),
        h('button', {
          class: 'demo-panel__toggle',
          type: 'button',
          'aria-label': '收起或展开演示开关',
          onClick: function () {
            panel.classList.toggle('is-collapsed');
            P.dom.clear(collapseBtn).appendChild(icon(panel.classList.contains('is-collapsed') ? 'chevronLeft' : 'close', 13));
          }
        }, icon('close', 13))
      ]),
      body
    ]);

    const collapseBtn = panel.querySelector('.demo-panel__toggle');
    return panel;
  };
})(window.Proto);