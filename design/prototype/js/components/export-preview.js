/**
 * export-preview —— 按时间段导出 Excel 的预览内容（桌面端原型）
 * 职责：渲染导出模式（流水表 / 职工产量）、起止日期与快捷预设、统计条数、工作簿结构与字段映射，
 *       并提供纯本地的「模拟导出」结果；不访问 store、不发请求、不读写文件。
 *       日期只回调 onRangeChange，由页面重新取数后调用 update(state) 刷新。
 * 入参：{
 *   mode?: 'movements'|'workers',   // 默认 movements
 *   range: { from: string, to: string },  // YYYY-MM-DD
 *   total: number|null,             // 时间段内记录条数；null 表示未取到
 *   workerCount?: number|null,      // 职工产量模式：涉及职工人数
 *   loading?: boolean,
 *   error?: string,
 *   target: { fileName, sheet, sheetIndex, sheetCount, headerRow, firstDataRow },
 *   fields: Array<{ col, header, content, note, status: 'write'|'off' }>,
 *   guarantees?: string[],
 *   samples?: Array<{ occurredOn, materialName, direction, quantity, weightKg }>,
 *   workerRows?: Array<{ workerName, specs: Array<{ materialName, quantity, weightKg, recordCount }> }>,
 *   onRangeChange?: (range: { from: string, to: string }) => void
 * }
 * 返回：{ el: HTMLElement, update: (state) => void, simulate: () => void, getRange: () => range, isRangeInvalid: () => boolean }
 */
window.Proto = window.Proto || {};
(function (P) {
  'use strict';
  const dom = P.dom;
  const h = dom.h;
  const icon = dom.icon;

  P.components = P.components || {};

  const PRESETS = [
    { key: 'today', label: '今天' },
    { key: 'last7', label: '近 7 天' },
    { key: 'month', label: '本月' },
    { key: 'lastMonth', label: '上月' }
  ];

  const RANGE_ERROR = '开始日期不能晚于结束日期';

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

  /* 单日只写一个日期，跨日写成「开始 至 结束」，与正式导出文件名一致 */
  function fileNameFor(template, range) {
    const raw = String(template || '');
    const from = range.from || '';
    const to = range.to || from;
    return raw
      .replace('{from}', from)
      .replace('{to}', to)
      .replace('{date}', from === to ? from : from + '_至_' + to);
  }

  function rangeLabel(range) {
    if (!range.from && !range.to) return '—';
    if (!range.to || range.from === range.to) return range.from;
    return range.from + ' 至 ' + range.to;
  }

  P.components.exportPreview = function (options) {
    const opts = options || {};
    const mode = opts.mode === 'workers' ? 'workers' : 'movements';
    const target = opts.target || {};
    const fields = Array.isArray(opts.fields) ? opts.fields : [];
    const guarantees = Array.isArray(opts.guarantees) ? opts.guarantees : [];
    const initial = opts.range || {};
    const today = dom.dateISOShanghai();

    const state = {
      range: {
        from: initial.from || dom.rangePresetISO('month', today).from,
        to: initial.to || today
      },
      total: opts.total === null || opts.total === undefined ? null : Number(opts.total) || 0,
      workerCount: opts.workerCount === null || opts.workerCount === undefined ? null : Number(opts.workerCount) || 0,
      loading: !!opts.loading,
      error: opts.error || '',
      samples: Array.isArray(opts.samples) ? opts.samples : [],
      workerRows: Array.isArray(opts.workerRows) ? opts.workerRows : []
    };

    let activePreset = 'month';

    function rangeInvalid() {
      return !!state.range.from && !!state.range.to && state.range.from > state.range.to;
    }

    function emitRange(next) {
      if (typeof opts.onRangeChange === 'function') opts.onRangeChange({ from: next.from, to: next.to });
    }

    function applyPreset(key) {
      if (state.loading) return;
      const next = dom.rangePresetISO(key, dom.dateISOShanghai());
      activePreset = key;
      state.range = { from: next.from, to: next.to };
      paint();
      emitRange(state.range);
    }

    function simulate() {
      if (state.loading || state.error || state.total === null || rangeInvalid()) return;
      const total = Number(state.total) || 0;
      const name = fileNameFor(target.fileName, state.range);
      const label = rangeLabel(state.range);
      let content;
      if (mode === 'workers') {
        const workers = Number(state.workerCount) || 0;
        content = total
          ? '已模拟生成「' + name + '」：' + label + ' 共 ' + fmtNumber(workers) + ' 名职工、' +
            fmtNumber(total) + ' 条入库记录，写入「' + (target.sheet || '产量汇总') + '」并按职工拆分个人明细表。'
          : '已模拟生成「' + name + '」：' + label + ' 没有入库生产记录，只生成含提示的空「产量汇总」表。';
      } else {
        content = total
          ? '已模拟生成「' + name + '」：将 ' + label + ' 的 ' + fmtNumber(total) +
            ' 条入库 / 出库明细写入「' + (target.sheet || '明细表') + '」第 ' + fmtNumber(target.firstDataRow) + ' 行起。'
          : '已模拟生成「' + name + '」：' + label + ' 没有流水，只生成同构表头（仅含表头的空表）。';
      }
      dom.clear(resultSlot).appendChild(h('div', { class: 'export-result', role: 'status' }, [
        h('div', { class: 'export-result__title' }, [icon('check', 15), '模拟完成（仅演示）']),
        h('p', { class: 'export-result__msg' }, content),
        h('p', { class: 'export-result__note' },
          '演示未联网，未读取、写入或下载任何 Excel 文件；原表、已有姓名与数据保持不变。')
      ]));
      setTimeout(function () { resultSlot.scrollIntoView({ block: 'nearest' }); }, 0);
    }

    const fromInput = h('input', {
      class: 'input', type: 'date', value: state.range.from, 'aria-label': '导出开始日期',
      onChange: function (ev) {
        const next = ev.target.value;
        if (!dom.isValidDateISO(next)) { ev.target.value = state.range.from; return; }
        activePreset = '';
        state.range.from = next;
        paint();
        emitRange(state.range);
      }
    });

    const toInput = h('input', {
      class: 'input', type: 'date', value: state.range.to, 'aria-label': '导出结束日期',
      onChange: function (ev) {
        const next = ev.target.value;
        if (!dom.isValidDateISO(next)) { ev.target.value = state.range.to; return; }
        activePreset = '';
        state.range.to = next;
        paint();
        emitRange(state.range);
      }
    });

    const presetHost = h('div', { class: 'export-date-quick' });
    const fileNameEl = h('span', null, '');
    const countEl = h('span', null, '');
    const workerCountEl = h('span', null, '');
    const noteEl = h('p', { class: 'export-subnote' }, '');
    const rangeErrEl = h('p', { class: 'export-range-err', role: 'alert' });
    const sampleSlot = h('div', null);
    const workerSummarySlot = h('div', null);
    const resultSlot = h('div', { class: 'export-result-slot', 'aria-live': 'polite' });

    function renderPresets() {
      dom.clear(presetHost);
      PRESETS.forEach(function (preset) {
        presetHost.appendChild(h('button', {
          class: 'btn btn--sm' + (activePreset === preset.key ? ' is-active' : ''),
          type: 'button',
          'aria-pressed': String(activePreset === preset.key),
          disabled: state.loading,
          onClick: function () { applyPreset(preset.key); }
        }, preset.label));
      });
    }

    function renderSamples() {
      dom.clear(sampleSlot);
      if (mode === 'workers') {
        if (state.loading) {
          sampleSlot.appendChild(h('p', { class: 'export-subnote' }, '正在汇总职工产量…'));
          return;
        }
        if (state.error) {
          sampleSlot.appendChild(h('p', { class: 'export-subnote' }, '无法读取该时间段的生产记录，暂不展示汇总。'));
          return;
        }
        if (!state.workerRows.length) {
          sampleSlot.appendChild(h('p', { class: 'export-subnote' }, '该时间段没有入库生产记录，因此没有可展示的汇总。'));
          return;
        }
        sampleSlot.appendChild(h('div', { class: 'table-wrap' }, [
          h('table', { class: 'table export-table export-table--samples' }, [
            h('thead', null, [
              h('tr', null, [
                h('th', null, '职工'),
                h('th', null, '规格'),
                h('th', { class: 'num' }, '数量(件)'),
                h('th', { class: 'num' }, '重量(吨)')
              ])
            ]),
            h('tbody', null, state.workerRows.slice(0, 6).map(function (row) {
              const specs = Array.isArray(row.specs) ? row.specs : [];
              if (!specs.length) {
                return h('tr', null, [
                  h('td', { class: 'col-name' }, row.workerName),
                  h('td', null, '—'), h('td', { class: 'num' }, '—'), h('td', { class: 'num' }, '—')
                ]);
              }
              return specs.map(function (spec, index) {
                return h('tr', null, [
                  h('td', { class: 'col-name' }, index === 0 ? row.workerName : ''),
                  h('td', null, spec.materialName),
                  h('td', { class: 'num' }, P.dec.formatInt(spec.quantity)),
                  h('td', { class: 'num' }, spec.weightKg)
                ]);
              });
            }).reduce(function (list, item) { return list.concat(item); }, []))
          ])
        ]));
        if (state.workerRows.length > 6) {
          sampleSlot.appendChild(h('p', { class: 'export-subnote' },
            '仅展示前 6 名职工，正式导出会为每位职工建立独立明细表。'));
        }
        return;
      }

      if (state.loading) {
        sampleSlot.appendChild(h('p', { class: 'export-subnote' }, '正在读取示例行…'));
      } else if (state.error || !state.samples.length) {
        sampleSlot.appendChild(h('p', { class: 'export-subnote' },
          state.error ? '无法读取该时间段流水，暂不展示示例。' : '该时间段没有流水，因此没有可展示的示例行。'));
      } else {
        sampleSlot.appendChild(h('div', { class: 'table-wrap' }, [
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

    function paint() {
      fromInput.value = state.range.from;
      toInput.value = state.range.to;
      fromInput.classList.toggle('is-invalid', rangeInvalid());
      toInput.classList.toggle('is-invalid', rangeInvalid());
      renderPresets();

      fileNameEl.textContent = fileNameFor(target.fileName, state.range);

      const invalid = rangeInvalid();
      rangeErrEl.textContent = invalid ? RANGE_ERROR : '';
      rangeErrEl.style.display = invalid ? '' : 'none';

      if (state.loading) {
        countEl.textContent = mode === 'workers' ? '正在汇总职工产量…' : '正在统计时间段流水…';
        workerCountEl.textContent = '统计中…';
        noteEl.textContent = invalid
          ? RANGE_ERROR
          : '正在读取 ' + rangeLabel(state.range) + ' 的全部有效记录，与列表筛选无关。';
      } else if (state.error) {
        countEl.textContent = '统计失败';
        workerCountEl.textContent = '—';
        noteEl.textContent = state.error;
      } else if (state.total === 0) {
        countEl.textContent = '0 条';
        workerCountEl.textContent = mode === 'workers' ? '0 名' : '—';
        noteEl.textContent = mode === 'workers'
          ? '该时间段没有入库生产记录。正式导出仍会生成含提示的空汇总表。'
          : '该时间段没有流水。正式导出仍会生成仅含表头的有效 .xlsx。';
      } else {
        countEl.textContent = '共 ' + fmtNumber(state.total) + ' 条';
        workerCountEl.textContent = mode === 'workers' ? (fmtNumber(state.workerCount) + ' 名') : '—';
        noteEl.textContent = mode === 'workers'
          ? '所选时间段内全部入库生产记录；不含出库，不受关键字或分页影响。'
          : '所选时间段内全部有效入库 / 出库；不受关键字、方向、职工、日期筛选或分页影响。';
      }

      renderSamples();
    }

    const rangeSection = h('section', { class: 'export-section' }, [
      h('h3', { class: 'export-section__title' }, '统计时间段'),
      h('div', { class: 'export-date-row' }, [
        h('div', { class: 'field export-date-field' }, [
          h('label', { class: 'field__label' }, '开始日期'),
          fromInput
        ]),
        h('div', { class: 'field export-date-field' }, [
          h('label', { class: 'field__label' }, '结束日期'),
          toInput
        ])
      ]),
      presetHost,
      rangeErrEl,
      h('p', { class: 'export-subnote' },
        '默认本月 1 日至今天（Asia/Shanghai）；快捷按钮可一键切换「今天 / 近 7 天 / 本月 / 上月」。')
    ]);

    const scopeSection = mode === 'workers'
      ? h('section', { class: 'export-section' }, [
        h('h3', { class: 'export-section__title' }, '导出范围'),
        h('dl', { class: 'modal__details export-kv' }, [
          h('dt', null, '涉及职工'), h('dd', null, workerCountEl),
          h('dt', null, '入库条数'), h('dd', null, countEl),
          h('dt', null, '统计口径'), h('dd', null, '仅统计入库生产记录，出库不计入产量'),
          h('dt', null, '列表筛选'), h('dd', null, '不参与：导出与关键字、方向、分页无关')
        ]),
        noteEl
      ])
      : h('section', { class: 'export-section' }, [
        h('h3', { class: 'export-section__title' }, '导出范围'),
        h('dl', { class: 'modal__details export-kv' }, [
          h('dt', null, '记录数'), h('dd', null, countEl),
          h('dt', null, '数据范围'), h('dd', null, '所选时间段内全部有效入库 / 出库'),
          h('dt', null, '列表筛选'), h('dd', null, '不参与：导出与关键字、方向、职工、日期筛选无关'),
          h('dt', null, '分页'), h('dd', null, '不参与：一次导出时间段全量，不是只导出当前页')
        ]),
        noteEl
      ]);

    const el = h('div', { class: 'export-preview' }, [
      h('div', { class: 'export-callout' }, [
        icon('info', 16),
        h('div', null, [
          h('strong', null, '纯演示预览'),
          '：不联网，不读取或写入真实 Excel，也不下载文件。正式导出会按所选时间段生成同结构的新 XLSX。'
        ])
      ]),

      rangeSection,
      scopeSection,

      h('section', { class: 'export-section' }, [
        h('h3', { class: 'export-section__title' }, '目标工作簿（生成新文件）'),
        h('dl', { class: 'modal__details export-kv' }, [
          h('dt', null, '文件名'), h('dd', null, [h('code', null, fileNameEl)]),
          h('dt', null, '工作表'),
          h('dd', null, '「' + (target.sheet || '') + '」· 第 ' + (target.sheetIndex || '—') + ' 个工作表，表头第 ' +
            (target.headerRow || '—') + ' 行'),
          h('dt', null, '数据位置'), h('dd', null, '自第 ' + (target.firstDataRow || '—') + ' 行起；每次独立生成，不追加到原表'),
          h('dt', null, '工作簿结构'), h('dd', null, target.structure || ('共 ' + (target.sheetCount || 10) + ' 个工作表')),
          h('dt', null, '原文件'), h('dd', null, '不改动、不覆盖；保存位置由你在保存对话框中选择')
        ]),
        h('p', { class: 'export-subnote' }, target.fileNote ||
          '单日文件名只含该日期；多日文件名写成「开始_至_结束」；若目标位置已有同名文件，会另取新名称而不是覆盖。')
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
        h('h3', { class: 'export-section__title' },
          mode === 'workers' ? '示例（时间段内职工产量汇总）' : '示例（时间段内演示数据，不含职工姓名）'),
        sampleSlot
      ]),

      workerSummarySlot,
      resultSlot
    ]);

    paint();

    return {
      el: el,
      update: function (next) {
        const value = next || {};
        if (value.range) {
          state.range = {
            from: value.range.from || state.range.from,
            to: value.range.to || state.range.to
          };
        }
        if (value.loading !== undefined) state.loading = !!value.loading;
        if (value.error !== undefined) state.error = value.error || '';
        if (value.total !== undefined) {
          state.total = value.total === null ? null : Number(value.total) || 0;
        }
        if (value.workerCount !== undefined) {
          state.workerCount = value.workerCount === null ? null : Number(value.workerCount) || 0;
        }
        if (value.samples !== undefined) state.samples = Array.isArray(value.samples) ? value.samples : [];
        if (value.workerRows !== undefined) {
          state.workerRows = Array.isArray(value.workerRows) ? value.workerRows : [];
        }
        dom.clear(resultSlot);
        paint();
      },
      simulate: simulate,
      getRange: function () { return { from: state.range.from, to: state.range.to }; },
      isRangeInvalid: rangeInvalid
    };
  };
})(window.Proto);
