/**
 * export-preview —— 导出到 Excel 的预览内容（桌面端原型）
 * 职责：渲染导出范围、目标工作簿/工作表、字段映射、不写入项与待确认项，
 *       并提供纯本地的「模拟导出」结果；不访问 store、不发请求、不读写文件。
 * 入参：{
 *   scope: { title, total, page, pageSize, filters: Array<{label,value}> },
 *   target: { workbook, sheet, sheetIndex, headerRow, firstDataRow, lastDataRow, dataRows, blankRows, nextRow },
 *   fields: Array<{ col, header, content, note, status: 'write'|'off'|'hold'|'skip' }>,
 *   guarantees?: string[],
 *   pending?: string[],
 *   samples?: Array<{ occurredOn, materialName, direction, quantity, weightKg }>,
 *   onSimulate?: (result: { total, startRow, endRow }) => void
 * }
 * 返回：{ el: HTMLElement, simulate: () => void }
 */
window.Proto = window.Proto || {};
(function (P) {
  'use strict';
  const dom = P.dom;
  const h = dom.h;
  const icon = dom.icon;

  P.components = P.components || {};

  function fmtNumber(value) {
    if (value === null || value === undefined || value === '') return '—';
    const n = Number(value);
    return Number.isFinite(n) ? n.toLocaleString('zh-CN') : String(value);
  }

  function dirLabel(direction) {
    return direction === 'in' ? '入库' : '出库';
  }

  function tag(status) {
    const map = {
      write: { text: '计划写入', cls: 'export-tag--write' },
      hold: { text: '暂不写入', cls: 'export-tag--hold' },
      skip: { text: '不导出', cls: 'export-tag--off' },
      off: { text: '不写入', cls: 'export-tag--off' }
    };
    const item = map[status] || map.off;
    return h('span', { class: 'export-tag ' + item.cls }, item.text);
  }

  P.components.exportPreview = function (options) {
    const opts = options || {};
    const scope = opts.scope || {};
    const target = opts.target || {};
    const fields = Array.isArray(opts.fields) ? opts.fields : [];
    const guarantees = Array.isArray(opts.guarantees) ? opts.guarantees : [];
    const pending = Array.isArray(opts.pending) ? opts.pending : [];
    const samples = Array.isArray(opts.samples) ? opts.samples : [];
    const total = Number(scope.total) || 0;

    const resultSlot = h('div', { class: 'export-result-slot', 'aria-live': 'polite' });
    let simulated = false;

    function simulate() {
      if (simulated) return;
      simulated = true;
      const start = Number(target.nextRow) || 0;
      const end = start && total ? start + total - 1 : 0;
      const content = total
        ? '若按当前预览执行，将向「' + target.workbook + '」的「' + target.sheet + '」追加 ' +
          fmtNumber(total) + ' 条流水' +
          (start ? '，预计占用第 ' + fmtNumber(start) + '–' + fmtNumber(end) + ' 行' : '') + '。'
        : '当前范围没有流水，未生成任何写入动作。';

      dom.clear(resultSlot).appendChild(h('div', { class: 'export-result', role: 'status' }, [
        h('div', { class: 'export-result__title' }, [icon('check', 15), '模拟完成（仅演示）']),
        h('p', { class: 'export-result__msg' }, content),
        h('p', { class: 'export-result__note' },
          '演示未联网，未读取、写入或下载任何 Excel 文件；原工作簿、已有姓名与数据保持不变。')
      ]));

      if (typeof opts.onSimulate === 'function') {
        opts.onSimulate({ total: total, startRow: start, endRow: end });
      }
      setTimeout(function () { resultSlot.scrollIntoView({ block: 'nearest' }); }, 0);
    }

    const filterText = (scope.filters && scope.filters.length)
      ? scope.filters.map(function (f) { return f.label + '：' + f.value; }).join('；')
      : '无（全部流水）';

    const el = h('div', { class: 'export-preview' }, [
      h('div', { class: 'export-callout' }, [
        icon('info', 16),
        h('div', null, [
          h('strong', null, '纯演示预览'),
          '：不联网，不读取或写入 Excel，也不下载文件。正式导出逻辑尚未实现，以下目标与映射仅供确认。'
        ])
      ]),

      h('section', { class: 'export-section' }, [
        h('h3', { class: 'export-section__title' }, '导出范围'),
        h('dl', { class: 'modal__details export-kv' }, [
          h('dt', null, '范围'), h('dd', null, scope.title || ''),
          h('dt', null, '条数'), h('dd', null, '共 ' + fmtNumber(total) + ' 条 · 导出全部结果，不是只导出当前页'),
          h('dt', null, '分页'), h('dd', null,
            '当前第 ' + (scope.page || 1) + ' 页 / 每页 ' + (scope.pageSize || 20) + ' 条；导出不受分页限制'),
          h('dt', null, '已应用筛选'), h('dd', null, filterText),
          h('dt', null, '筛选口径'), h('dd', null, '沿用流水页点「查询」后生效的条件；预览不会修改筛选')
        ]),
        h('p', { class: 'export-subnote' },
          '如需导出全部流水，请先关闭本预览，在流水页点「重置」后再打开。')
      ]),

      h('section', { class: 'export-section' }, [
        h('h3', { class: 'export-section__title' }, '目标工作簿与工作表（按实际结构只读检查）'),
        h('dl', { class: 'modal__details export-kv' }, [
          h('dt', null, '工作簿'),
          h('dd', null, [h('code', null, target.workbook || ''), '（仓库根目录）']),
          h('dt', null, '工作表'),
          h('dd', null, '「' + (target.sheet || '') + '」· 第 ' + (target.sheetIndex || '—') + ' 个工作表'),
          h('dt', null, '现有结构'),
          h('dd', null, '表头第 ' + (target.headerRow || '—') + ' 行；数据第 ' +
            (target.firstDataRow || '—') + '–' + fmtNumber(target.lastDataRow) + ' 行（' +
            fmtNumber(target.dataRows) + ' 条有效数据，另有 ' + fmtNumber(target.blankRows) + ' 行空行）'),
          h('dt', null, '预览写入位置'),
          h('dd', null, '建议从第 ' + fmtNumber(target.nextRow) + ' 行起追加（预览建议，最终策略待确认）'),
          h('dt', null, '原文件'),
          h('dd', null, '建议另存副本；不覆盖原文件、不修改已有行')
        ])
      ]),

      h('section', { class: 'export-section' }, [
        h('h3', { class: 'export-section__title' }, '字段映射（预览建议，待确认）'),
        h('div', { class: 'table-wrap' }, [
          h('table', { class: 'table export-table export-table--fields' }, [
            h('thead', null, [
              h('tr', null, [
                h('th', null, 'Excel 列'),
                h('th', null, '表头'),
                h('th', null, '预览内容'),
                h('th', null, '说明'),
                h('th', null, '状态')
              ])
            ]),
            h('tbody', null, fields.map(function (f) {
              return h('tr', null, [
                h('td', null, h('code', null, f.col)),
                h('td', { class: 'export-table__head' }, f.header),
                h('td', null, f.content),
                h('td', { class: 'export-table__note' }, f.note),
                h('td', null, tag(f.status))
              ]);
            }))
          ])
        ])
      ]),

      h('section', { class: 'export-section' }, [
        h('h3', { class: 'export-section__title' }, '不会改动'),
        h('ul', { class: 'export-list' }, guarantees.map(function (item) {
          return h('li', null, item);
        }))
      ]),

      h('section', { class: 'export-section' }, [
        h('h3', { class: 'export-section__title' }, '尚未决定的映射'),
        h('ul', { class: 'export-list export-list--pending' }, pending.map(function (item) {
          return h('li', null, item);
        }))
      ]),

      h('section', { class: 'export-section' }, [
        h('h3', { class: 'export-section__title' }, '示例（演示数据，不含工人姓名）'),
        samples.length
          ? h('div', { class: 'table-wrap' }, [
            h('table', { class: 'table export-table export-table--samples' }, [
              h('thead', null, [
                h('tr', null, [
                  h('th', null, '日期'),
                  h('th', null, '商品名称'),
                  h('th', null, '方向'),
                  h('th', { class: 'num' }, '数量'),
                  h('th', { class: 'num' }, '重量')
                ])
              ]),
              h('tbody', null, samples.map(function (s) {
                return h('tr', null, [
                  h('td', null, s.occurredOn),
                  h('td', { class: 'col-name' }, s.materialName),
                  h('td', null, h('span', { class: 'export-dir export-dir--' + s.direction }, dirLabel(s.direction))),
                  h('td', { class: 'num' }, s.quantity),
                  h('td', { class: 'num' }, s.weightKg)
                ]);
              }))
            ])
          ])
          : h('p', { class: 'export-subnote' }, '当前范围没有流水，因此没有可展示的示例行。')
      ]),

      resultSlot
    ]);

    return { el: el, simulate: simulate };
  };
})(window.Proto);
