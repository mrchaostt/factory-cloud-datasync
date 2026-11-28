/**
 * movement-table —— 桌面端流水表格
 * 职责：渲染流水行（按物料名称，含创建人）并提供编辑/删除入口；不做筛选与分页。
 * 入参：{
 *   items: Array<Movement>,   // 见 js/core/store.js 返回结构
 *   onEdit?: (id: string) => void,
 *   onDelete?: (id: string) => void,
 *   showActions?: boolean     // 默认 true
 * }
 * 返回：HTMLElement（items 为空时由调用方改用 emptyState）
 */
window.Proto = window.Proto || {};
(function (P) {
  'use strict';
  const h = P.dom.h;
  const icon = P.dom.icon;

  P.components = P.components || {};

  function initial(name) {
    return String(name || '?').slice(0, 1);
  }

  P.components.movementTable = function (options) {
    const opts = options || {};
    const items = opts.items || [];
    const showActions = opts.showActions !== false;

    const head = h('thead', null, h('tr', null, [
      h('th', null, '日期'),
      h('th', null, '方向'),
      h('th', null, '物料名称'),
      h('th', null, '工人 / 去向'),
      h('th', { class: 'num' }, '数量（件）'),
      h('th', { class: 'num' }, '重量（吨）'),
      h('th', null, '创建人'),
      showActions ? h('th', { class: 'num' }, '操作') : null
    ]));

    const body = h('tbody', null, items.map(function (item) {
      const isIn = item.direction === 'in';
      const party = isIn ? (item.workerName || '—') : (item.destination || '—');
      return h('tr', { dataset: { id: item.id } }, [
        h('td', { class: 'col-muted' }, item.occurredOn),
        h('td', null, h('span', { class: 'tag tag--' + (isIn ? 'in' : 'out') }, [
          h('span', { class: 'ic' }, icon(isIn ? 'arrowIn' : 'arrowOut', 12)),
          isIn ? '入库' : '出库'
        ])),
        h('td', { class: 'col-name', title: item.materialName }, item.materialName),
        h('td', { class: 'col-party', title: party }, party),
        h('td', { class: 'num' }, P.dec.formatInt(item.quantity)),
        h('td', { class: 'num' }, item.weightKg),
        h('td', null, h('div', { class: 'table__person' }, [
          h('span', { class: 'avatar-xs' }, initial(item.createdByName)),
          h('span', null, item.createdByName)
        ])),
        showActions ? h('td', null, h('div', { class: 'table__actions' }, [
          h('button', {
            class: 'icon-btn',
            type: 'button',
            title: '编辑',
            'aria-label': '编辑 ' + item.materialName,
            onClick: function () { if (opts.onEdit) opts.onEdit(item.id); }
          }, icon('edit', 15)),
          h('button', {
            class: 'icon-btn icon-btn--danger',
            type: 'button',
            title: '删除',
            'aria-label': '删除 ' + item.materialName,
            onClick: function () { if (opts.onDelete) opts.onDelete(item.id); }
          }, icon('trash', 15))
        ])) : null
      ]);
    }));

    return h('div', { class: 'table-wrap' }, h('table', { class: 'table' }, [head, body]));
  };
})(window.Proto);