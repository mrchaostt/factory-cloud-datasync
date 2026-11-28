/**
 * search-bar —— 搜索筛选条
 * 职责：收集关键字 / 方向 / 日期并回传给调用方，自己不发请求。
 * 入参：{
 *   variant: 'desktop'|'mobile',      // 默认 desktop
 *   keyword?: string,
 *   direction?: ''|'in'|'out',
 *   from?: string,                    // desktop 可用
 *   to?: string,                      // desktop 可用
 *   placeholder?: string,
 *   fields?: Array<'keyword'|'direction'|'from'|'to'>,   // 默认四项全开；结存页只传 ['keyword']
 *   actions?: HTMLElement[],          // desktop：右侧操作区（新增入库/新增出库）
 *   onSubmit: (values: { keyword, direction, from?, to? }) => void,
 *   onReset?: () => void
 * }
 * 返回：HTMLElement
 */
window.Proto = window.Proto || {};
(function (P) {
  'use strict';
  const h = P.dom.h;
  const icon = P.dom.icon;

  P.components = P.components || {};

  P.components.searchBar = function (options) {
    const opts = options || {};
    const fields = opts.fields || ['keyword', 'direction', 'from', 'to'];
    const values = {
      keyword: opts.keyword || '',
      direction: opts.direction || '',
      workerId: opts.workerId || '',
      from: opts.from || '',
      to: opts.to || ''
    };

    function emit() {
      if (typeof opts.onSubmit === 'function') opts.onSubmit(Object.assign({}, values));
    }

    const keywordInput = h('input', {
      class: 'input',
      type: 'search',
      value: values.keyword,
      placeholder: opts.placeholder || '搜索物料名称',
      'aria-label': '搜索关键字',
      onInput: function (ev) { values.keyword = ev.target.value; },
      onKeydown: function (ev) { if (ev.key === 'Enter') emit(); }
    });

    if (opts.variant === 'mobile') {
      const chips = [
        { value: '', label: '全部' },
        { value: 'in', label: '入库' },
        { value: 'out', label: '出库' }
      ].map(function (chip) {
        return h('button', {
          class: 'm-seg__btn' + (values.direction === chip.value ? ' is-active' : ''),
          type: 'button',
          dataset: { dir: chip.value },
          onClick: function (ev) {
            values.direction = chip.value;
            Array.prototype.forEach.call(ev.currentTarget.parentNode.children, function (node) {
              node.classList.toggle('is-active', node === ev.currentTarget);
            });
            emit();
          }
        }, chip.label);
      });

      const showDates = fields.indexOf('from') >= 0 || fields.indexOf('to') >= 0;
      const mFromInput = showDates ? h('input', {
        class: 'input m-search__date',
        type: 'date',
        value: values.from,
        'aria-label': '开始日期',
        onChange: function (ev) { values.from = ev.target.value; }
      }) : null;
      const mToInput = showDates ? h('input', {
        class: 'input m-search__date',
        type: 'date',
        value: values.to,
        'aria-label': '结束日期',
        onChange: function (ev) { values.to = ev.target.value; }
      }) : null;

      return h('div', { class: 'm-search' }, [
        h('div', { class: 'm-search__row' }, [
          h('div', { class: 'search-input', style: { flex: '1' } }, [icon('search'), keywordInput]),
          h('button', { class: 'btn btn--primary', type: 'button', onClick: emit }, '查询'),
          typeof opts.onReset === 'function' ? h('button', {
            class: 'btn',
            type: 'button',
            onClick: function () {
              values.keyword = '';
              values.direction = '';
              values.from = '';
              values.to = '';
              keywordInput.value = '';
              if (mFromInput) mFromInput.value = '';
              if (mToInput) mToInput.value = '';
              opts.onReset();
            }
          }, '重置') : null
        ]),
        showDates ? h('div', { class: 'm-search__dates' }, [
          fields.indexOf('from') >= 0 ? mFromInput : null,
          fields.indexOf('from') >= 0 && fields.indexOf('to') >= 0 ? h('span', { class: 'm-search__sep' }, '至') : null,
          fields.indexOf('to') >= 0 ? mToInput : null
        ]) : null,
        fields.indexOf('direction') >= 0 ? h('div', { class: 'm-seg' }, chips) : null
      ]);
    }

    const dirSelect = h('select', {
      class: 'select',
      'aria-label': '方向筛选',
      onChange: function (ev) { values.direction = ev.target.value; }
    }, [
      h('option', { value: '' }, '全部方向'),
      h('option', { value: 'in', selected: values.direction === 'in' }, '入库'),
      h('option', { value: 'out', selected: values.direction === 'out' }, '出库')
    ]);

    const workersList = Array.isArray(opts.workers) ? opts.workers : [];
    const workerSelect = h('select', {
      class: 'select',
      'aria-label': '工人筛选',
      onChange: function (ev) { values.workerId = ev.target.value; }
    }, [h('option', { value: '' }, '全部工人')].concat(workersList.map(function (w) {
      return h('option', { value: w.id, selected: values.workerId === w.id }, w.name + ' (#' + w.id + ')');
    })));

    const fromInput = h('input', {
      class: 'input',
      type: 'date',
      value: values.from,
      'aria-label': '开始日期',
      onChange: function (ev) { values.from = ev.target.value; }
    });

    const toInput = h('input', {
      class: 'input',
      type: 'date',
      value: values.to,
      'aria-label': '结束日期',
      onChange: function (ev) { values.to = ev.target.value; }
    });

    return h('div', { class: 'searchbar' }, [
      h('div', { class: 'field searchbar__search' }, [
        h('label', { class: 'field__label' }, '关键字'),
        h('div', { class: 'search-input' }, [icon('search'), keywordInput])
      ]),
      fields.indexOf('direction') >= 0 ? h('div', { class: 'field searchbar__dir' }, [
        h('label', { class: 'field__label' }, '方向'),
        dirSelect
      ]) : null,
      fields.indexOf('worker') >= 0 ? h('div', { class: 'field searchbar__dir' }, [
        h('label', { class: 'field__label' }, '工人'),
        workerSelect
      ]) : null,
      fields.indexOf('from') >= 0 ? h('div', { class: 'field searchbar__date' }, [
        h('label', { class: 'field__label' }, '开始日期'),
        fromInput
      ]) : null,
      fields.indexOf('to') >= 0 ? h('div', { class: 'field searchbar__date' }, [
        h('label', { class: 'field__label' }, '结束日期'),
        toInput
      ]) : null,
      h('div', { class: 'searchbar__actions' }, [
        h('button', {
          class: 'btn',
          type: 'button',
          onClick: function () {
            /* 先清内部值、再清控件 DOM（筛选条只在页面壳里搭一次，不重建） */
            values.keyword = '';
            values.direction = '';
            values.workerId = '';
            values.from = '';
            values.to = '';
            keywordInput.value = '';
            dirSelect.value = '';
            workerSelect.value = '';
            fromInput.value = '';
            toInput.value = '';
            if (typeof opts.onReset === 'function') opts.onReset();
          }
        }, '重置'),
        h('button', { class: 'btn btn--primary', type: 'button', onClick: emit }, '查询')
      ]),
      (opts.actions && opts.actions.length)
        ? h('div', { class: 'searchbar__actions', style: { marginLeft: '8px' } }, opts.actions)
        : null
    ]);
  };
})(window.Proto);