/**
 * modal —— 模态弹窗
 * 职责：二次确认、新物料确认、承载入出库表单；带遮罩、Esc 关闭与焦点落位。
 *       支持多层（表单之上再弹确认框），Esc 只关闭最上层。
 * 入参（open 的第二个参数）：{
 *   title: string,
 *   message?: string,
 *   details?: Array<{ label: string, value: string }>,
 *   note?: string,
 *   body?: HTMLElement | ((host: HTMLElement) => void),   // 自定义内容（表单）
 *   actions?: Array<{ label: string, tone?: 'primary'|'danger'|'ghost', onClick?: (close: () => void) => void }>,
 *   tone?: 'neutral'|'danger'|'warn',
 *   width?: string,            // 如 '760px'
 *   dismissible?: boolean,     // 默认 true：点遮罩 / Esc / 关闭按钮可关
 *   formMode?: boolean,        // true 时使用表单样式（无默认底部）
 *   headIcon?: string,
 *   onClose?: () => void
 * }
 * 返回：{ close: () => void, el: HTMLElement }
 */
window.Proto = window.Proto || {};
(function (P) {
  'use strict';
  const h = P.dom.h;
  const icon = P.dom.icon;

  P.components = P.components || {};

  const stack = [];

  function onKey(ev) {
    if (ev.key !== 'Escape') return;
    const top = stack[stack.length - 1];
    if (top && top.dismissible) top.close();
  }

  function open(layer, options) {
    const opts = options || {};
    const dismissible = opts.dismissible !== false;
    P.dom.clear(layer);
    layer.classList.add('is-open');

    let closed = false;
    let entry = null;

    function close() {
      if (closed) return;
      closed = true;
      layer.classList.remove('is-open');
      P.dom.clear(layer);
      const index = stack.indexOf(entry);
      if (index >= 0) stack.splice(index, 1);
      if (!stack.length) document.removeEventListener('keydown', onKey);
      if (typeof opts.onClose === 'function') opts.onClose();
    }

    const headIconName = opts.headIcon || (opts.tone === 'danger' ? 'alert' : opts.tone === 'warn' ? 'alert' : 'info');

    const head = h('div', { class: 'modal__head' }, [
      h('span', { class: 'modal__head-icon' }, icon(headIconName, 18)),
      h('div', { class: 'modal__title' }, opts.title || ''),
      dismissible ? h('button', {
        class: 'modal__close',
        type: 'button',
        'aria-label': '关闭',
        onClick: close
      }, icon('close', 15)) : null
    ]);

    const bodyParts = [];
    if (opts.message) bodyParts.push(h('p', { class: 'modal__msg' }, opts.message));
    if (opts.details && opts.details.length) {
      bodyParts.push(h('dl', { class: 'modal__details' }, opts.details.map(function (item) {
        return [h('dt', null, item.label), h('dd', null, item.value)];
      })));
    }
    if (opts.note) bodyParts.push(h('p', { class: 'modal__note' }, opts.note));

    const body = h('div', { class: 'modal__body' }, bodyParts);
    if (opts.body) {
      if (typeof opts.body === 'function') opts.body(body);
      else body.appendChild(opts.body);
    }

    const foot = (opts.actions && opts.actions.length)
      ? h('div', { class: 'modal__foot' }, opts.actions.map(function (action) {
        const toneClass = action.tone === 'primary' ? 'btn--primary'
          : action.tone === 'danger' ? 'btn--danger'
            : action.tone === 'ghost' ? 'btn--ghost' : '';
        return h('button', {
          class: 'btn ' + toneClass,
          type: 'button',
          onClick: function () {
            if (typeof action.onClick === 'function') action.onClick(close);
          }
        }, action.label);
      }))
      : null;

    const modal = h('div', {
      class: 'modal' + (opts.tone === 'danger' ? ' modal--danger' : opts.tone === 'warn' ? ' modal--warn' : '') +
        (opts.formMode ? ' modal--form' : ''),
      role: 'dialog',
      'aria-modal': 'true',
      style: opts.width ? { '--modal-width': opts.width } : null
    }, [head, body, foot]);

    const scrim = h('div', {
      class: 'overlay__scrim',
      onClick: function () { if (dismissible) close(); }
    });

    layer.appendChild(scrim);
    layer.appendChild(modal);

    entry = { close: close, dismissible: dismissible };
    stack.push(entry);
    if (stack.length === 1) document.addEventListener('keydown', onKey);

    const focusTarget = modal.querySelector('input, select, .btn--primary, .btn');
    if (focusTarget) {
      setTimeout(function () { focusTarget.focus(); }, 0);
    }

    return { close: close, el: modal };
  }

  P.components.modal = {
    open: open,
    closeAll: function () {
      stack.slice().reverse().forEach(function (entry) { entry.close(); });
    }
  };
})(window.Proto);