/**
 * export-preview —— 按业务日期导出 Excel 的预览内容（桌面端原型）
 * 职责：渲染业务日期、当天全部有效入出库的条数样例、新工作簿结构与字段映射，
 *       并提供纯本地的「模拟导出」结果；不访问 store、不发请求、不读写文件。
 *       日期切换只回调 onDateChange，由页面重新取数后调用 update(state) 刷新。
 * 入参：{
 *   date: string,                 // YYYY-MM-DD，默认由页面传入上海当天
 *   total: number|null,           // 当天全部有效流水条数；null 表示未取到
 *   loading?: boolean,
 *   error?: string,
 *   target: { fileName, sheet, sheetIndex, sheetCount, headerRow, firstDataRow },
 *   fields: Array<{ col, header, content, note, status: 'write'|'off' }>,
 *   guarantees?: string[],
 *   samples?: Array<{ occurredOn, materialName, direction, quantity, weightKg }>,
 *   onDateChange?: (date: string) => void
 * }
 * 返回：{ el: HTMLElement, update: (state) => void, simulate: () => void }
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
      write: { text: '写入', cls: 'export-tag--write' },
      off: { text: '不写入', cls: 'export-tag--off' }
    };
    const item = map[status] || map.off;
    return h('span', { class: 'export-tag ' + item.cls }, item.text);
  }

  P.components.exportPreview = function (options) {
    const opts = options || {};
    const target = opts.target || {};
    const fields = Array.isArray(opts.fields) ? opts.fields : [];
    const guarantees = Array.isArray(opts.guarantees) ? opts.guarantees : [];

    const state = {
      date: opts.date || dom.dateISOShanghai(),
      total: opts.total === null || opts.total === undefined ? null : Number(opts.total) || 0,
      loading: !!opts.loading,
      error: opts.error || '',
      samples: Array.isArray(opts.samples) ? opts.samples : []
    };

    function fileName() {
      return String(target.fileName || '').replace('{date}', state.date);
    }

    function simulate() {
      if (state.loading || state.error || state.total === null) return;
      const total = Number(state.total) || 0;
      const start = Number(target.firstDataRow) || 3;
      const content = total
        ? '已模拟生成新工作簿「' + fileName() + '」：将 ' + fmtNumber(total) + ' 条 ' +
          state.date + ' 的入库 / 出库写入「' + target.sheet + '」第 ' + fmtNumber(start) + ' 行起。'
        : '已模拟生成新工作簿「' + fileName() + '」：当天没有流水，只生成同构表头（仅含表头的空表）。';
      dom.clear(resultSlot).appendChild(h('div', { class: 'export-result', role: 'status' }, [
        h('div', { class: 'export-result__title' }, [icon('check', 15), '模拟完成（仅演示）']),
        h('p', { class: 'export-result__msg' }, content),
        h('p', { class: 'export-result__note' },
          '演示未联网，未读取、写入或下载任何 Excel 文件；原表、已有姓名与数据保持不变。')
      ]));
      setTimeout(function () { resultSlot.scrollIntoView({ block: 'nearest' }); }, 0);
    }

    function shift(days) {
      if (typeof opts.onDateChange === 'function') {
        opts.onDateChange(dom.shiftDateISO(state.date, days));
      }
    }

    const dateInput = h('input', {
      class: 'input',
      type: 'date',
      value: state.date,
      'aria-label': '导出业务日期',
      onChange: function (ev) {
        const next = ev.target.value;
        if (!dom.isValidDateISO(next) || next === state.date) return;
        if (typeof opts.onDateChange === 'function') opts.onDateChange(next);
      }
    });

    const fileNameEl = h('span', null, '');
    const countEl = h('span', null, '');
    const noteEl = h('p', { class: 'export-subnote' }, '');
    const sampleSlot = h('div', null);

    const resultSlot = h('div', { class: 'export-result-slot', 'aria-live': 'polite' });

    function paint() {
      dateInput.value = state.date;
      fileNameEl.textContent = fileName();

      if (state.loading) {
        countEl.textContent = '正在统计当天流水…';
        noteEl.textContent = '正在读取 ' + state.date + ' 的全部有效入库 / 出库，与列表筛选无关。';
      } else if (state.error) {
        countEl.textContent = '统计失败';
        noteEl.textContent = state.error;
      } else if (state.total === 0) {
        countEl.textContent = '0 条';
        noteEl.textContent = '当天没有流水。正式导出仍会生成仅含表头的有效 .xlsx。';
      } else {
        countEl.textContent = '共 ' + fmtNumber(state.total) + ' 条';
        noteEl.textContent = '当天全部有效入库 / 出库；不受关键字、方向、工人、日期筛选或分页影响。';
      }

      if (state.loading) {
        dom.clear(sampleSlot).appendChild(h('p', { class: 'export-subnote' }, '正在读取示例行…'));
      } else if (state.error || !state.samples.length) {
        dom.clear(sampleSlot).appendChild(h('p', { class: 'export-subnote' },
          state.error ? '无法读取当天流水，暂不展示示例。' : '当天没有流水，因此没有可展示的示例行。'));
      } else {
        dom.clear(sampleSlot).appendChild(h('div', { class: 'table-wrap' }, [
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
            h('tbody', null, state.samples.map(function (s) {
              return h('tr', null, [
                h('td', null, s.occurredOn),
                h('td', { class: 'col-name' }, s.materialName),
                h('td', null, h('span', { class: 'export-dir export-dir--' + s.direction }, dirLabel(s.direction))),
                h('td', { class: 'num' }, s.quantity),
                h('td', { class: 'num' }, s.weightKg)
              ]);
            }))
          ])
        ]));
      }
    }

    const el = h('div', { class: 'export-preview' }, [
      h('div', { class: 'export-callout' }, [
        icon('info', 16),
        h('div', null, [
          h('strong', null, '纯演示预览'),
          '：不联网，不读取或写入真实 Excel，也不下载文件。正式导出会按所选业务日期生成同结构的新 XLSX。'
        ])
      ]),

      h('section', { class: 'export-section' }, [
        h('h3', { class: 'export-section__title' }, '业务日期'),
        h('div', { class: 'export-date-row' }, [
          h('div', { class: 'field export-date-field' }, [
            h('label', { class: 'field__label' }, '导出哪天'),
            dateInput,
            h('span', { class: 'field__hint' },
              '默认上海业务当天（Asia/Shanghai）；列表筛选器不会影响这里。')
          ]),
          h('div', { class: 'export-date-quick' }, [
            h('button', { class: 'btn btn--sm', type: 'button', onClick: function () { shift(-1); } }, '前一天'),
            h('button', {
              class: 'btn btn--sm', type: 'button',
              onClick: function () {
                if (typeof opts.onDateChange === 'function') opts.onDateChange(dom.dateISOShanghai());
              }
            }, '今天'),
            h('button', { class: 'btn btn--sm', type: 'button', onClick: function () { shift(1); } }, '后一天')
          ])
        ])
      ]),

      h('section', { class: 'export-section' }, [
        h('h3', { class: 'export-section__title' }, '导出范围'),
        h('dl', { class: 'modal__details export-kv' }, [
          h('dt', null, '记录数'), h('dd', null, countEl),
          h('dt', null, '数据范围'), h('dd', null, '所选业务日期的全部有效入库 / 出库'),
          h('dt', null, '列表筛选'), h('dd', null, '不参与：导出与关键字、方向、工人、日期筛选无关'),
          h('dt', null, '分页'), h('dd', null, '不参与：一次导出当天全量，不是只导出当前页')
        ]),
        noteEl
      ]),

      h('section', { class: 'export-section' }, [
        h('h3', { class: 'export-section__title' }, '目标工作簿（生成新文件）'),
        h('dl', { class: 'modal__details export-kv' }, [
          h('dt', null, '文件名'), h('dd', null, [h('code', null, fileNameEl)]),
          h('dt', null, '工作表'),
          h('dd', null, '「' + (target.sheet || '') + '」· 第 ' + (target.sheetIndex || '—') + ' 个工作表，表头第 ' +
            (target.headerRow || '—') + ' 行'),
          h('dt', null, '数据位置'), h('dd', null, '自第 ' + (target.firstDataRow || '—') + ' 行起；每天独立生成，不追加到原表'),
          h('dt', null, '工作簿结构'),
          h('dd', null, '与「简易出入库表(1).xlsx」同构：' + (target.sheetCount || 10) + ' 个工作表'),
          h('dt', null, '原文件'), h('dd', null, '不改动、不覆盖；保存位置由你在保存对话框中选择')
        ]),
        h('p', { class: 'export-subnote' },
          '默认文件名含业务日期；若目标位置已有同名文件，会另取新名称而不是覆盖。')
      ]),

      h('section', { class: 'export-section' }, [
        h('h3', { class: 'export-section__title' }, '字段映射'),
        h('div', { class: 'table-wrap' }, [
          h('table', { class: 'table export-table export-table--fields' }, [
            h('thead', null, [
              h('tr', null, [
                h('th', null, 'Excel 列'),
                h('th', null, '表头'),
                h('th', null, '写入内容'),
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
        h('h3', { class: 'export-section__title' }, '示例（当天演示数据，不含工人姓名）'),
        sampleSlot
      ]),

      resultSlot
    ]);

    paint();

    return {
      el: el,
      update: function (next) {
        const value = next || {};
        if (value.date) state.date = value.date;
        if (value.loading !== undefined) state.loading = !!value.loading;
        if (value.error !== undefined) state.error = value.error || '';
        if (value.total !== undefined) {
          state.total = value.total === null ? null : Number(value.total) || 0;
        }
        if (value.samples !== undefined) state.samples = Array.isArray(value.samples) ? value.samples : [];
        dom.clear(resultSlot);
        paint();
      },
      simulate: simulate
    };
  };
})(window.Proto);
