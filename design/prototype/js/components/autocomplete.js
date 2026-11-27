/**
 * autocomplete —— 物料编码自动补全
 * 职责：按关键字给出「编码 + 规格」候选，选中后回传完整物料，由调用方带出名称。
 * 入参：{
 *   inputEl: HTMLInputElement,
 *   getCandidates: (keyword: string) => Array<{ code, specification, name }>,
 *   onPick: (item: { code, specification, name }) => void,
 *   minChars?: number,          // 默认 1
 *   emptyText?: string,
 *   onOpenChange?: (open: boolean) => void
 * }
 * 返回：{ open(keyword?), close(), destroy() }
 */
window.Proto = window.Proto || {};
(function (P) {
  'use strict';
  const h = P.dom.h;

  P.components = P.components || {};

  P.components.autocomplete = function (options) {
    const opts = options || {};
    const input = opts.inputEl;
    const minChars = opts.minChars === undefined ? 1 : opts.minChars;

    const wrapper = h('div', { class: 'ac' });
    input.parentNode.insertBefore(wrapper, input);
    wrapper.appendChild(input);

    const menu = h('div', { class: 'ac__menu', role: 'listbox' });
    wrapper.appendChild(menu);

    let candidates = [];
    let activeIndex = -1;
    let isOpen = false;

    function setOpen(next) {
      if (isOpen === next) return;
      isOpen = next;
      menu.classList.toggle('is-open', next);
      if (typeof opts.onOpenChange === 'function') opts.onOpenChange(next);
    }

    function pick(item) {
      input.value = item.code;
      if (typeof opts.onPick === 'function') opts.onPick(item);
      close();
    }

    function render() {
      P.dom.clear(menu);

      if (!candidates.length) {
        menu.appendChild(h('div', { class: 'ac__empty' }, opts.emptyText || '没有匹配的物料，可直接填写新编码'));
        return;
      }

      candidates.forEach(function (item, index) {
        const btn = h('button', {
          class: 'ac__item' + (index === activeIndex ? ' is-active' : ''),
          type: 'button',
          role: 'option',
          onMousedown: function (ev) { ev.preventDefault(); },
          onClick: function () { pick(item); }
        }, [
          h('span', { class: 'ac__code' }, item.code),
          h('span', { class: 'ac__spec' }, item.specification),
          h('span', { class: 'ac__name' }, item.name)
        ]);
        menu.appendChild(btn);
      });
    }

    function open(keyword) {
      const key = String(keyword === undefined ? input.value : keyword).trim();
      if (key.length < minChars) {
        close();
        return;
      }
      candidates = (opts.getCandidates ? opts.getCandidates(key) : []) || [];
      activeIndex = -1;
      render();
      setOpen(true);
    }

    function close() {
      candidates = [];
      activeIndex = -1;
      P.dom.clear(menu);
      setOpen(false);
    }

    function onInput() {
      open(input.value);
    }

    function onFocus() {
      if (input.value.trim()) open(input.value);
    }

    function onKeydown(ev) {
      if (!isOpen) {
        if (ev.key === 'ArrowDown') open(input.value);
        return;
      }
      if (ev.key === 'ArrowDown') {
        ev.preventDefault();
        activeIndex = Math.min(candidates.length - 1, activeIndex + 1);
        render();
      } else if (ev.key === 'ArrowUp') {
        ev.preventDefault();
        activeIndex = Math.max(0, activeIndex - 1);
        render();
      } else if (ev.key === 'Enter') {
        if (activeIndex >= 0 && candidates[activeIndex]) {
          ev.preventDefault();
          pick(candidates[activeIndex]);
        }
      } else if (ev.key === 'Escape') {
        ev.stopPropagation();
        close();
      }
    }

    function onDocDown(ev) {
      if (!wrapper.contains(ev.target)) close();
    }

    input.addEventListener('input', onInput);
    input.addEventListener('focus', onFocus);
    input.addEventListener('keydown', onKeydown);
    document.addEventListener('mousedown', onDocDown);

    return {
      open: open,
      close: close,
      destroy: function () {
        input.removeEventListener('input', onInput);
        input.removeEventListener('focus', onFocus);
        input.removeEventListener('keydown', onKeydown);
        document.removeEventListener('mousedown', onDocDown);
      }
    };
  };
})(window.Proto);