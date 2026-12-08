/**
 * worker-selector —— 职工搜索选择器（支持重名按编号区分 + 直接新建）
 * 入参：{
 *   value?: { id: string, name: string } | null,
 *   placeholder?: string,
 *   getWorkers: (keyword: string) => Array<{ id, name, active }>,
 *   onPick?: (worker: { id, name } | null) => void,
 *   onCreate?: (name: string) => Promise<{ id, name } | null>,
 *   allowCreate?: boolean                    // 默认 true；false 时不出「新建职工」（如离线模式）
 * }
 * 返回：{ el, inputEl, focus(), close(), getValue(), setValue(worker) }
 */
window.Proto = window.Proto || {};
(function (P) {
  'use strict';
  const h = P.dom.h;
  const icon = P.dom.icon;
  /* 不允许快捷新建时，给用户的原因说明（由调用方沿用离线/权限口径） */
  const NO_CREATE_HINT = '仅可选择在厂职工；新增或改名单请到「职工」页（老板）维护';

  P.components = P.components || {};

  let uid = 0;

  P.components.workerSelector = function (options) {
    const opts = options || {};
    const listId = 'ws-list-' + (++uid);

    let selected = opts.value ? { id: opts.value.id, name: opts.value.name } : null;
    let isOpen = false;
    let entries = [];
    let activeIndex = -1;

    const input = h('input', {
      class: 'input ms__input',
      type: 'text',
      value: selected ? selected.name : '',
      placeholder: opts.placeholder || '点击展开在厂职工，或输入姓名搜索',
      autocomplete: 'off',
      role: 'combobox',
      'aria-autocomplete': 'list',
      'aria-expanded': 'false',
      'aria-controls': listId,
      'aria-label': '职工',
      style: { paddingRight: '58px' }
    });

    const badge = h('span', { class: 'ws__badge', style: { right: '28px' } }, selected ? '#' + selected.id : '');
    const chevron = h('span', {
      class: 'ws__chevron',
      'aria-hidden': 'true',
      style: {
        position: 'absolute',
        right: '10px',
        top: '50%',
        transform: 'translateY(-50%)',
        color: 'var(--ink-3)',
        fontSize: '11px',
        lineHeight: '1',
        pointerEvents: 'none'
      }
    }, '▾');
    const menu = h('div', { class: 'ms__menu', id: listId, role: 'listbox' });
    const wrapper = h('div', { class: 'ms ws' }, [input, badge, chevron, menu]);

    function syncBadge() {
      badge.textContent = selected ? '#' + selected.id : '';
      badge.style.display = selected ? '' : 'none';
    }
    syncBadge();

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

    function pick(worker) {
      selected = worker ? { id: worker.id, name: worker.name } : null;
      input.value = selected ? selected.name : '';
      syncBadge();
      close();
      if (typeof opts.onPick === 'function') opts.onPick(selected);
    }

    async function activate(entry) {
      if (!entry) return;
      if (entry.type === 'create') {
        const kw = entry.keyword;
        close();
        if (typeof opts.onCreate === 'function') {
          const created = await opts.onCreate(kw);
          if (created) pick(created);
        }
        return;
      }
      pick(entry.worker);
    }

    function render() {
      P.dom.clear(menu);
      const nameCounts = {};
      entries.forEach(function (e) {
        if (e.type === 'worker') {
          nameCounts[e.worker.name] = (nameCounts[e.worker.name] || 0) + 1;
        }
      });

      entries.forEach(function (entry) {
        if (entry.type === 'create') {
          menu.appendChild(h('button', {
            class: 'ms__item ms__create',
            type: 'button',
            role: 'option',
            'aria-selected': 'false',
            onMousedown: function (ev) { ev.preventDefault(); },
            onClick: function () { activate(entry); }
          }, [
            icon('plus', 13),
            h('span', null, ['新建职工「', entry.keyword, '」'])
          ]));
          return;
        }
        const dup = nameCounts[entry.worker.name] > 1;
        menu.appendChild(h('button', {
          class: 'ms__item',
          type: 'button',
          role: 'option',
          'aria-selected': 'false',
          dataset: { id: entry.worker.id },
          onMousedown: function (ev) { ev.preventDefault(); },
          onClick: function () { activate(entry); }
        }, [
          h('span', { class: 'ms__name' }, entry.worker.name),
          h('span', { class: 'ws__sub' }, (dup ? '同名区分 · ' : '') + '#' + entry.worker.id)
        ]));
      });

      if (!entries.length) {
        menu.appendChild(h('div', { class: 'ms__empty' },
          opts.allowCreate === false
            ? (opts.offline
              ? '离线模式：暂无本地缓存的在厂职工'
              : '暂无在厂职工，请先到「职工」页新增')
            : '暂无在厂职工，输入姓名可直接新建'));
      }
      menu.appendChild(h('div', { class: 'ms__hint' },
        opts.allowCreate === false
          ? (opts.offline
            ? '离线模式：仅可选择本地缓存的在厂职工'
            : NO_CREATE_HINT)
          : '↑↓ 选择 · 回车确认 · 支持同名职工按编号区分'));
      setActive(activeIndex);
    }

    function open(showAll) {
      const kw = showAll ? '' : String(input.value || '').trim();
      const list = typeof opts.getWorkers === 'function' ? (opts.getWorkers(kw) || []) : [];
      entries = list.map(function (w) { return { type: 'worker', worker: w }; });
      if (kw && opts.allowCreate !== false) {
        entries.push({ type: 'create', keyword: kw });
      }
      activeIndex = -1;
      if (selected) {
        for (let i = 0; i < entries.length; i += 1) {
          if (entries[i].type === 'worker' && entries[i].worker.id === selected.id) {
            activeIndex = i;
            break;
          }
        }
      }
      render();
      setOpen(true);
    }

    function close() {
      entries = [];
      activeIndex = -1;
      P.dom.clear(menu);
      setOpen(false);
    }

    input.addEventListener('input', function () {
      if (selected && input.value.trim() !== selected.name) {
        selected = null;
        syncBadge();
        if (typeof opts.onPick === 'function') opts.onPick(null);
      }
      open();
    });

    input.addEventListener('click', function () {
      if (!isOpen) open(!!selected);
    });

    input.addEventListener('keydown', function (ev) {
      if (ev.key === 'ArrowDown') {
        ev.preventDefault();
        if (!isOpen) open(!!selected);
        else if (entries.length) setActive(Math.min(entries.length - 1, activeIndex + 1));
      } else if (ev.key === 'ArrowUp') {
        ev.preventDefault();
        if (!isOpen) open(!!selected);
        else if (entries.length) setActive(Math.max(0, activeIndex - 1));
      } else if (ev.key === 'Enter') {
        if (!isOpen) return;
        const entry = entries[activeIndex >= 0 ? activeIndex : 0];
        if (!entry) return;
        ev.preventDefault();
        activate(entry);
      } else if (ev.key === 'Escape' || ev.key === 'Tab') {
        if (isOpen) {
          if (ev.key === 'Escape') ev.stopPropagation();
          close();
        }
      }
    });

    function onDocDown(ev) {
      if (!wrapper.isConnected) {
        document.removeEventListener('mousedown', onDocDown);
        return;
      }
      if (!wrapper.contains(ev.target)) close();
    }
    document.addEventListener('mousedown', onDocDown);

    return {
      el: wrapper,
      inputEl: input,
      focus: function () { input.focus(); },
      close: close,
      getValue: function () { return selected ? Object.assign({}, selected) : null; },
      setValue: function (worker) {
        selected = worker ? { id: worker.id, name: worker.name } : null;
        input.value = selected ? selected.name : '';
        syncBadge();
        close();
      }
    };
  };
})(window.Proto);
