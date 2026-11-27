/**
 * material-selector —— 物料搜索选择器（单一字段）
 * 职责：以物料名称搜索候选、上下键移动、回车确认；空关键字时展示常用置顶（不分组）；
 *       无精确匹配时给出「新建物料『X』」入口。只渲染与抛事件，不访问 store、不发请求。
 * 入参：{
 *   value?: string,                        // 已选物料名称（编辑态 / 草稿回填）
 *   placeholder?: string,
 *   pinned?: string[] | (() => string[]),  // 默认候选（当前方向常用，顺序即展示顺序）；空关键字时展示
 *   getMatches?: (keyword: string) => string[],   // 关键字非空时的候选，调用方已按匹配度排序
 *   onPick?: (name: string) => void,
 *   onCreate?: (keyword: string) => void,  // 点「新建物料『X』」；确认与落库由调用方负责
 *   onInput?: (keyword: string) => void,
 *   hintText?: string,                     // 空关键字（常用候选）时的底部提示
 *   emptyText?: string
 * }
 * 返回：{ el, inputEl, focus(), open(keyword?), close(), getValue(), setValue(name) }
 */
window.Proto = window.Proto || {};
(function (P) {
  'use strict';
  const h = P.dom.h;
  const icon = P.dom.icon;

  P.components = P.components || {};

  let uid = 0;

  P.components.materialSelector = function (options) {
    const opts = options || {};
    const listId = 'ms-list-' + (++uid);

    const input = h('input', {
      class: 'input ms__input',
      type: 'text',
      value: opts.value || '',
      placeholder: opts.placeholder || '输入或选择物料名称',
      autocomplete: 'off',
      role: 'combobox',
      'aria-autocomplete': 'list',
      'aria-expanded': 'false',
      'aria-controls': listId,
      'aria-label': '物料名称'
    });

    const menu = h('div', { class: 'ms__menu', id: listId, role: 'listbox' });
    const wrapper = h('div', { class: 'ms' }, [input, menu]);

    let entries = [];
    let activeIndex = -1;
    let isOpen = false;
    let currentKey = '';

    function keyword() {
      return String(input.value || '').trim();
    }

    function setOpen(next) {
      if (isOpen === next) return;
      isOpen = next;
      menu.classList.toggle('is-open', next);
      input.setAttribute('aria-expanded', String(next));
    }

    function setActive(index) {
      activeIndex = index;
      Array.prototype.forEach.call(menu.querySelectorAll('.ms__item'), function (node, i) {
        const active = i === index;
        node.classList.toggle('is-active', active);
        node.setAttribute('aria-selected', String(active));
        if (active) node.scrollIntoView({ block: 'nearest' });
      });
    }

    function pick(name) {
      input.value = name;
      close();
      if (typeof opts.onPick === 'function') opts.onPick(name);
    }

    function activate(entry) {
      if (!entry) return;
      if (entry.type === 'create') {
        const kw = entry.keyword;
        close();
        if (typeof opts.onCreate === 'function') opts.onCreate(kw);
        return;
      }
      pick(entry.name);
    }

    function itemNode(entry) {
      if (entry.type === 'create') {
        return h('button', {
          class: 'ms__item ms__create',
          type: 'button',
          role: 'option',
          'aria-selected': 'false',
          onMousedown: function (ev) { ev.preventDefault(); },
          onClick: function () { activate(entry); }
        }, [
          icon('plus', 13),
          h('span', null, ['新建物料「', entry.keyword, '」'])
        ]);
      }
      return h('button', {
        class: 'ms__item',
        type: 'button',
        role: 'option',
        'aria-selected': 'false',
        dataset: { name: entry.name },
        onMousedown: function (ev) { ev.preventDefault(); },
        onClick: function () { activate(entry); }
      }, h('span', { class: 'ms__name' }, entry.name));
    }

    function render() {
      P.dom.clear(menu);
      entries.forEach(function (entry) {
        menu.appendChild(itemNode(entry));
      });
      if (!entries.length) {
        menu.appendChild(h('div', { class: 'ms__empty' },
          opts.emptyText || '没有匹配的物料，可直接新建'));
      }
      menu.appendChild(h('div', { class: 'ms__hint' },
        currentKey ? '↑↓ 选择 · 回车确认 · Esc 关闭' : (opts.hintText || '常用物料 · 输入名称可搜索全部')));
      setActive(activeIndex);
    }

    function open(nextKeyword) {
      const key = nextKeyword === undefined ? keyword() : String(nextKeyword || '').trim();
      const pinned = (typeof opts.pinned === 'function' ? opts.pinned() : (opts.pinned || []))
        .filter(function (name) { return !!name; });
      const matches = key && typeof opts.getMatches === 'function' ? (opts.getMatches(key) || []) : [];

      currentKey = key;
      entries = [];
      if (!key) {
        pinned.forEach(function (name) { entries.push({ type: 'name', name: name }); });
      } else {
        const lowered = key.toLowerCase();
        const exact = matches.some(function (name) { return name.toLowerCase() === lowered; });
        matches.forEach(function (name) { entries.push({ type: 'name', name: name }); });
        if (!exact) entries.push({ type: 'create', keyword: key });
      }

      activeIndex = -1;
      render();
      setOpen(true);
    }

    function close() {
      entries = [];
      currentKey = '';
      activeIndex = -1;
      P.dom.clear(menu);
      setOpen(false);
    }

    function onInput() {
      if (typeof opts.onInput === 'function') opts.onInput(keyword());
      open();
    }

    /* 空框获焦直接列常用置顶；已有值时等用户点击或上下键再展开，避免挡住下方字段 */
    function onFocus() {
      if (!keyword()) open();
    }

    function onClick() {
      if (!isOpen) open();
    }

    function onKeydown(ev) {
      if (ev.key === 'ArrowDown') {
        ev.preventDefault();
        if (!isOpen) open();
        else if (entries.length) setActive(Math.min(entries.length - 1, activeIndex + 1));
        return;
      }
      if (ev.key === 'ArrowUp') {
        ev.preventDefault();
        if (!isOpen) open();
        else if (entries.length) setActive(Math.max(0, activeIndex - 1));
        return;
      }
      if (ev.key === 'Enter') {
        if (!isOpen) return;
        const entry = entries[activeIndex >= 0 ? activeIndex : 0];
        if (!entry) return;
        ev.preventDefault();
        activate(entry);
        return;
      }
      if (ev.key === 'Escape' || ev.key === 'Tab') {
        if (isOpen) {
          if (ev.key === 'Escape') ev.stopPropagation();
          close();
        }
      }
    }

    function onDocDown(ev) {
      /* 表单关闭后 wrapper 已从文档移除：顺手摘掉监听，避免反复开表单累积 */
      if (!wrapper.isConnected) {
        document.removeEventListener('mousedown', onDocDown);
        return;
      }
      if (!wrapper.contains(ev.target)) close();
    }

    input.addEventListener('input', onInput);
    input.addEventListener('focus', onFocus);
    input.addEventListener('click', onClick);
    input.addEventListener('keydown', onKeydown);
    document.addEventListener('mousedown', onDocDown);

    return {
      el: wrapper,
      inputEl: input,
      focus: function () { input.focus(); },
      open: open,
      close: close,
      getValue: function () { return keyword(); },
      setValue: function (name) {
        input.value = String(name || '');
        close();
      }
    };
  };
})(window.Proto);