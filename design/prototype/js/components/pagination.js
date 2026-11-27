/**
 * pagination —— 桌面端分页器
 * 职责：显示总数/页码并回传目标页；不负责取数。
 * 入参：{ page: number, pageSize: number, total: number, onChange: (page: number) => void }
 * 返回：HTMLElement
 */
window.Proto = window.Proto || {};
(function (P) {
  'use strict';
  const h = P.dom.h;

  P.components = P.components || {};

  function pageWindow(current, totalPages) {
    const pages = [];
    const from = Math.max(1, current - 2);
    const to = Math.min(totalPages, from + 4);
    for (let i = from; i <= to; i += 1) pages.push(i);
    return pages;
  }

  P.components.pagination = function (options) {
    const opts = options || {};
    const page = Number(opts.page) || 1;
    const pageSize = Number(opts.pageSize) || 20;
    const total = Number(opts.total) || 0;
    const totalPages = Math.max(1, Math.ceil(total / pageSize));

    function go(next) {
      if (next < 1 || next > totalPages || next === page) return;
      if (typeof opts.onChange === 'function') opts.onChange(next);
    }

    const numbers = pageWindow(page, totalPages).map(function (n) {
      return h('button', {
        class: 'pager__btn' + (n === page ? ' is-active' : ''),
        type: 'button',
        'aria-current': n === page ? 'page' : null,
        onClick: function () { go(n); }
      }, String(n));
    });

    return h('div', { class: 'pager' }, [
      h('span', { class: 'pager__info' }, '共 ' + total + ' 条 · 每页 ' + pageSize + ' 条'),
      h('span', { class: 'pager__spacer' }),
      h('span', { class: 'pager__info' }, '第 ' + page + ' / ' + totalPages + ' 页'),
      h('div', { class: 'pager__btns' }, [
        h('button', {
          class: 'pager__btn',
          type: 'button',
          'aria-label': '上一页',
          disabled: page <= 1,
          onClick: function () { go(page - 1); }
        }, '上一页'),
        numbers,
        h('button', {
          class: 'pager__btn',
          type: 'button',
          'aria-label': '下一页',
          disabled: page >= totalPages,
          onClick: function () { go(page + 1); }
        }, '下一页')
      ])
    ]);
  };
})(window.Proto);