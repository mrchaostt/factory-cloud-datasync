/**
 * settings-panel —— 常用物料配置（桌面端 · 纯展示组件）
 * 职责：新增规格、按方向调整常用区顺序/显示隐藏；组件本身不访问 store，
 *       所有变更通过 onSaveQuick / onCreateMaterial 交回调用方。
 * 入参：{
 *   quickIn: string[],
 *   quickOut: string[],
 *   allMaterials: string[],
 *   offline: boolean,
 *   saving: boolean,
 *   onSaveQuick?: (direction: 'in'|'out', names: string[]) => void,
 *   onCreateMaterial?: (name: string, opts: { addToIn: boolean, addToOut: boolean }) => void
 * }
 * 返回：HTMLElement
 */
window.Proto = window.Proto || {};
(function (P) {
  'use strict';

  const h = P.dom.h;
  const icon = P.dom.icon;

  P.components = P.components || {};

  const DIRS = [
    { key: 'in', label: '入库常用', tone: 'in' },
    { key: 'out', label: '出库常用', tone: 'out' }
  ];

  /* 全部规格库客户端分页：每页 10 条，与桌面端设置页一致 */
  const LIBRARY_PAGE_SIZE = 10;

  P.components.settingsPanel = function (options) {
    const opts = options || {};
    const offline = !!opts.offline;
    const saving = !!opts.saving;
    const lists = {
      in: Array.isArray(opts.quickIn) ? opts.quickIn.slice() : [],
      out: Array.isArray(opts.quickOut) ? opts.quickOut.slice() : []
    };
    let activeDir = 'in';
    let keyword = '';
    let libraryPage = 1;

    const root = h('div', {
      class: 'settings-panel',
      style: { display: 'flex', flexDirection: 'column', gap: '12px' }
    });

    /* ---------- 顶部说明条 ---------- */

    if (P.components.banner) {
      root.appendChild(P.components.banner({
        tone: 'info',
        title: '常用物料配置存放在云端（全厂同步），并自动缓存到本地供离线使用',
        message: '老板与录入员均可调整。为保证历史流水与结存对账一致，仅支持新增规格与显示/隐藏/排序，不支持修改已有规格名称。'
      }));
    }

    /* ---------- 新增规格 ---------- */

    const nameInput = h('input', {
      class: 'input',
      type: 'text',
      maxlength: '30',
      placeholder: '如：钢丝2.35',
      'aria-label': '新规格名称',
      disabled: offline
    });

    let addToIn = true;
    let addToOut = false;
    const inCheck = h('input', {
      type: 'checkbox',
      checked: true,
      onChange: function (ev) { addToIn = ev.target.checked; }
    });
    const outCheck = h('input', {
      type: 'checkbox',
      onChange: function (ev) { addToOut = ev.target.checked; }
    });

    function submitMaterial() {
      if (offline) return;
      const name = String(nameInput.value || '').trim();
      if (!name) {
        nameInput.classList.add('is-invalid');
        nameInput.focus();
        return;
      }
      nameInput.classList.remove('is-invalid');
      if (typeof opts.onCreateMaterial === 'function') {
        opts.onCreateMaterial(name, { addToIn: addToIn, addToOut: addToOut });
      }
      nameInput.value = '';
    }

    nameInput.addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter') submitMaterial();
    });

    const createCard = sectionCard('新增规格', '只支持新增；已有规格名称不可修改', [
      h('div', {
        style: { display: 'flex', alignItems: 'flex-end', gap: '10px', flexWrap: 'wrap' }
      }, [
        h('div', { class: 'field', style: { flex: '1', minWidth: '220px' } }, [
          h('label', { class: 'field__label' }, '规格名称'),
          nameInput
        ]),
        h('label', { class: 'check-inline' }, [inCheck, '加入入库常用']),
        h('label', { class: 'check-inline' }, [outCheck, '加入出库常用']),
        h('button', {
          class: 'btn btn--primary',
          type: 'button',
          disabled: offline,
          onClick: submitMaterial
        }, '新增规格')
      ]),
      offline ? h('div', {
        style: {
          display: 'flex',
          alignItems: 'center',
          gap: '6px',
          marginTop: '10px',
          fontSize: '13.5px',
          color: 'var(--warn)'
        }
      }, [icon('wifiOff', 13), '当前离线：恢复联网后才能新增规格。']) : null
    ]);

    /* ---------- 常用物料管理 ---------- */

    const tabsHost = h('div', { class: 'seg' });
    const quickHost = h('div', {
      class: 'settings-quick',
      style: { display: 'flex', flexDirection: 'column', gap: '6px' }
    });
    const libraryHost = h('div', {
      class: 'settings-library',
      style: { display: 'flex', flexDirection: 'column', gap: '6px' }
    });
    const libraryPagerHost = h('div', { class: 'settings-library__pager' });
    const libraryCount = h('span', {
      class: 'settings-col__count',
      style: { color: 'var(--ink-3)' }
    });
    const quickCount = h('span', {
      class: 'settings-quick__count settings-col__count',
      style: { color: 'var(--ink-3)' }
    });
    const saveHint = h('span', {
      class: 'settings-col__count',
      style: { color: 'var(--ink-3)' }
    }, saving ? '保存中…' : '变更后即时保存');

    const searchInput = h('input', {
      class: 'input',
      type: 'search',
      placeholder: '搜索规格',
      'aria-label': '搜索全部规格',
      onInput: function (ev) {
        keyword = String(ev.target.value || '');
        libraryPage = 1;
        renderLibrary();
      }
    });

    const manageCard = sectionCard('常用物料', '常用区顺序即桌面录入页展示顺序', [
      h('div', {
        style: { display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }
      }, [
        tabsHost,
        h('div', {
          style: { marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: '8px' }
        }, [
          saveHint,
          h('button', {
            class: 'btn btn--sm',
            type: 'button',
            disabled: saving,
            onClick: function () { emitSave(lists[activeDir].slice()); }
          }, saving ? '保存中…' : '保存')
        ])
      ]),
      h('div', {
        style: {
          marginTop: '12px',
          paddingTop: '12px',
          borderTop: '1px dashed var(--line)',
          display: 'flex',
          flexDirection: 'column',
          gap: '8px'
        }
      }, [
        h('div', {
          style: { display: 'flex', alignItems: 'baseline', gap: '6px' }
        }, [
          h('div', { class: 'settings-col__head', style: { fontWeight: '600', color: 'var(--ink-2)' } }, '已显示在常用区'),
          quickCount
        ]),
        quickHost
      ]),
      h('div', {
        style: {
          marginTop: '14px',
          paddingTop: '12px',
          borderTop: '1px dashed var(--line)',
          display: 'flex',
          flexDirection: 'column',
          gap: '8px'
        }
      }, [
        h('div', {
          style: { display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }
        }, [
          h('div', { class: 'settings-col__head', style: { fontWeight: '600', color: 'var(--ink-2)' } }, '全部规格库'),
          libraryCount,
          h('div', {
            class: 'search-input',
            style: { width: '220px', marginLeft: 'auto' }
          }, [icon('search', 13), searchInput])
        ]),
        libraryHost,
        libraryPagerHost
      ])
    ]);

    root.appendChild(createCard);
    root.appendChild(manageCard);

    /* ---------- 渲染 ---------- */

    function materialPool() {
      const pool = [];
      const seen = {};
      function push(name) {
        const value = String(name || '').trim();
        if (!value) return;
        const key = value.toLowerCase();
        if (seen[key]) return;
        seen[key] = true;
        pool.push(value);
      }
      (Array.isArray(opts.allMaterials) ? opts.allMaterials : []).forEach(push);
      lists.in.forEach(push);
      lists.out.forEach(push);
      return pool;
    }

    function emitSave(names) {
      if (typeof opts.onSaveQuick === 'function') opts.onSaveQuick(activeDir, names.slice());
    }

    function apply(next) {
      lists[activeDir] = next.slice();
      renderTabs();
      renderQuick();
      renderLibrary();
      emitSave(lists[activeDir]);
    }

    function renderTabs() {
      P.dom.clear(tabsHost);
      DIRS.forEach(function (dir) {
        tabsHost.appendChild(h('button', {
          class: 'seg__btn settings-tab' + (activeDir === dir.key ? ' is-active' : ''),
          type: 'button',
          dataset: { dir: dir.key },
          onClick: function () {
            if (activeDir === dir.key) return;
            activeDir = dir.key;
            libraryPage = 1;
            renderTabs();
            renderQuick();
            renderLibrary();
          }
        }, dir.label + '（' + lists[dir.key].length + '）'));
      });
    }

    function quickRow(name, index, total) {
      return h('div', {
        class: 'quick-row',
        dataset: { name: name },
        style: {
          display: 'flex',
          alignItems: 'center',
          gap: '8px',
          padding: '8px 10px',
          border: '1px solid var(--line)',
          borderRadius: 'var(--radius)',
          background: 'var(--surface-2)'
        }
      }, [
        h('span', {
          class: 'quick-row__idx',
          style: {
            width: '22px',
            flex: '0 0 auto',
            color: 'var(--ink-4)',
            fontVariantNumeric: 'tabular-nums'
          }
        }, String(index + 1)),
        h('span', {
          class: 'quick-row__name',
          style: { flex: '1', minWidth: '0', color: 'var(--ink)' }
        }, name),
        h('button', {
          class: 'icon-btn',
          type: 'button',
          title: '上移',
          'aria-label': '上移 ' + name,
          disabled: index === 0,
          onClick: function () { move(index, -1); }
        }, '↑'),
        h('button', {
          class: 'icon-btn',
          type: 'button',
          title: '下移',
          'aria-label': '下移 ' + name,
          disabled: index === total - 1,
          onClick: function () { move(index, 1); }
        }, '↓'),
        h('button', {
          class: 'btn btn--sm btn--ghost',
          type: 'button',
          onClick: function () {
            const next = lists[activeDir].slice();
            next.splice(index, 1);
            apply(next);
          }
        }, '隐藏')
      ]);
    }

    function move(index, delta) {
      const next = lists[activeDir].slice();
      const to = index + delta;
      if (to < 0 || to >= next.length) return;
      const tmp = next[index];
      next[index] = next[to];
      next[to] = tmp;
      apply(next);
    }

    function renderQuick() {
      const names = lists[activeDir];
      quickCount.textContent = '（' + names.length + '）';
      P.dom.clear(quickHost);
      if (!names.length) {
        quickHost.appendChild(P.components.emptyState({
          title: '常用区暂无规格',
          description: '从下方「全部规格库」点击「显示」加入常用区。'
        }));
        return;
      }
      names.forEach(function (name, index) {
        quickHost.appendChild(quickRow(name, index, names.length));
      });
    }

    function libraryRow(name) {
      const shown = lists[activeDir].indexOf(name) >= 0;
      return h('div', {
        class: 'quick-row quick-row--library',
        dataset: { name: name },
        style: {
          display: 'flex',
          alignItems: 'center',
          gap: '8px',
          padding: '7px 10px',
          border: '1px solid var(--line)',
          borderRadius: 'var(--radius)',
          background: 'var(--surface)'
        }
      }, [
        h('span', {
          class: 'quick-row__name',
          style: {
            flex: '1',
            minWidth: '0',
            color: 'var(--ink)',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap'
          },
          title: name
        }, name),
        h('span', { class: 'tag ' + (shown ? 'tag--in' : 'tag--muted') }, shown ? '已显示' : '未显示'),
        h('button', {
          class: 'btn btn--sm' + (shown ? ' btn--ghost' : ' btn--primary'),
          type: 'button',
          onClick: function () {
            const next = shown
              ? lists[activeDir].filter(function (item) { return item !== name; })
              : lists[activeDir].concat([name]);
            apply(next);
          }
        }, shown ? '隐藏' : '显示')
      ]);
    }

    function renderLibrary() {
      const key = String(keyword || '').trim().toLowerCase();
      const names = materialPool().filter(function (name) {
        return !key || name.toLowerCase().indexOf(key) >= 0;
      });
      const totalPages = Math.max(1, Math.ceil(names.length / LIBRARY_PAGE_SIZE));
      libraryPage = Math.min(Math.max(1, libraryPage), totalPages);
      libraryCount.textContent = names.length + ' / ' + materialPool().length;

      P.dom.clear(libraryHost);
      P.dom.clear(libraryPagerHost);
      if (!names.length) {
        libraryHost.appendChild(P.components.emptyState({
          title: key ? '没有匹配的规格' : '暂无规格',
          description: key ? '换个关键词试试，或清空搜索查看全部规格。' : '可先在上方新增规格。'
        }));
        return;
      }
      const start = (libraryPage - 1) * LIBRARY_PAGE_SIZE;
      names.slice(start, start + LIBRARY_PAGE_SIZE).forEach(function (name) {
        libraryHost.appendChild(libraryRow(name));
      });
      if (names.length > LIBRARY_PAGE_SIZE && P.components.pagination) {
        libraryPagerHost.appendChild(P.components.pagination({
          page: libraryPage,
          pageSize: LIBRARY_PAGE_SIZE,
          total: names.length,
          onChange: function (next) {
            libraryPage = next;
            renderLibrary();
          }
        }));
      }
    }

    renderTabs();
    renderQuick();
    renderLibrary();
    return root;
  };

  function sectionCard(title, hint, children) {
    return h('section', { class: 'card' }, [
      h('div', { class: 'card__head' }, [
        h('div', { class: 'card__title' }, title),
        hint ? h('div', { class: 'card__hint' }, hint) : null
      ]),
      h('div', {
        style: { padding: '12px 14px 14px', display: 'flex', flexDirection: 'column' }
      }, children)
    ]);
  }
})(window.Proto);
