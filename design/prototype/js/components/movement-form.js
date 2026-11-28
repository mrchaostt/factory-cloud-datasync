/**
 * movement-form —— 入库/出库表单（新增与编辑共用，支持入库选工人、出库填去向、新增多规格动态增行）
 * 入参：{
 *   mode: 'create'|'edit',
 *   direction: 'in'|'out',
 *   draft?: { direction?, occurredOn?, worker?, destination?, materialName?, quantity?, weightKg?, items? } | null,
 *   record?: Movement | null,
 *   today?: string,
 *   quickMaterials: (direction) => string[],
 *   searchMaterials: (keyword: string) => string[],
 *   isKnownMaterial: (name: string) => boolean,
 *   ensureMaterial: (name: string) => Promise<string|null>,
 *   searchWorkers: (keyword: string) => Array<{ id, name, active }>,
 *   onCreateWorker: (name: string) => Promise<{ id, name } | null>,
 *   resolveBalance: (name: string) => ({ exists, quantity, weightKg, name } | null),
 *   onSubmit: (payload) => Promise<void>,      // 单条：{ ... }；多条：{ batch: true, direction, occurredOn, workerId, destination, items }
 *   onError?: (err, payload) => ({ title?, message?, actions?: Array<{label,tone,onClick}> } | null),
 *   onSaved: ({ intent: 'save'|'continue', payload }) => void,
 *   onCancel: () => void
 * }
 * 返回：{ el, focusMaterial(), getValue(), isDirty() }
 */
window.Proto = window.Proto || {};
(function (P) {
  'use strict';
  const h = P.dom.h;
  const icon = P.dom.icon;
  const dec = P.dec;

  P.components = P.components || {};

  const TITLES = {
    NETWORK_ERROR: '网络不可用，记录未保存',
    UNAUTHORIZED: '登录已过期',
    TIMEOUT: '请求超时，结果未知',
    VALIDATION_ERROR: '请检查填写内容',
    FORBIDDEN: '没有操作权限',
    NOT_FOUND: '记录不存在或已删除',
    INTERNAL_ERROR: '服务异常，记录未保存'
  };

  function shortTime(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    const hh = String(d.getHours()).padStart(2, '0');
    const mi = String(d.getMinutes()).padStart(2, '0');
    return mm + '-' + dd + ' ' + hh + ':' + mi;
  }

  P.components.movementForm = function (options) {
    const opts = Object.assign({
      mode: 'create',
      direction: 'in',
      draft: null,
      record: null,
      today: P.dom.dateISO(new Date()),
      quickMaterials: function () { return []; },
      searchMaterials: function () { return []; },
      isKnownMaterial: function () { return true; },
      ensureMaterial: function (name) { return Promise.resolve(name); },
      searchWorkers: function () { return []; },
      onCreateWorker: function () { return Promise.resolve(null); },
      resolveBalance: function () { return null; },
      onSubmit: function () { return Promise.resolve(); },
      onSaved: function () {},
      onError: null,
      onCancel: function () {}
    }, options);

    const base = opts.record || {};
    const draft = opts.draft || {};
    const initialWorker = draft.worker
      ? { id: draft.worker.id, name: draft.worker.name }
      : (base.workerId ? { id: base.workerId, name: base.workerName || '' } : null);

    const initialItems = Array.isArray(draft.items) && draft.items.length
      ? draft.items.map(function (it) {
        return {
          materialName: it.materialName || '',
          quantity: it.quantity || '',
          weightKg: it.weightKg || ''
        };
      })
      : [{
        materialName: draft.materialName || base.materialName || '',
        quantity: draft.quantity || base.quantity || '',
        weightKg: draft.weightKg || base.weightKg || ''
      }];

    const state = {
      direction: draft.direction || opts.direction || base.direction || 'in',
      occurredOn: draft.occurredOn || base.occurredOn || opts.today,
      worker: initialWorker,
      destination: draft.destination != null ? String(draft.destination) : (base.destination || '')
    };

    let submitting = false;
    let dirty = !!(initialItems[0].materialName || state.worker || state.destination);
    let activeRowIndex = 0;
    let rowCtrls = [];

    const errorSlot = h('div', { class: 'form__error', 'aria-live': 'assertive' });

    /* ---------- 方向 ---------- */
    const segIn = h('button', {
      class: 'seg__btn', type: 'button', dataset: { dir: 'in' }
    }, [icon('arrowIn', 13), '入库']);
    const segOut = h('button', {
      class: 'seg__btn', type: 'button', dataset: { dir: 'out' }
    }, [icon('arrowOut', 13), '出库']);

    function setDirection(next) {
      if (submitting || state.direction === next) return;
      state.direction = next;
      dirty = true;
      P.dom.clear(errorSlot);
      clearInvalid();
      sync();
    }
    segIn.addEventListener('click', function () { setDirection('in'); });
    segOut.addEventListener('click', function () { setDirection('out'); });

    /* ---------- 日期 ---------- */
    const dateInput = h('input', {
      class: 'input',
      type: 'date',
      value: state.occurredOn,
      'aria-label': '入出库日期',
      onChange: function (ev) { state.occurredOn = ev.target.value; dirty = true; }
    });

    /* ---------- 工人（仅入库） ---------- */
    const workerSelector = P.components.workerSelector({
      value: state.worker,
      getWorkers: function (kw) { return opts.searchWorkers(kw); },
      onPick: function (w) {
        state.worker = w;
        dirty = true;
      },
      onCreate: async function (name) {
        try {
          return await opts.onCreateWorker(name);
        } catch (err) {
          renderError(err, collect());
          return null;
        }
      }
    });

    const workerField = h('div', { class: 'field form__row--full' }, [
      h('label', { class: 'field__label' }, [h('span', { class: 'req' }, '*'), '工人']),
      workerSelector.el,
      h('div', { class: 'field__hint' }, '入库必填；支持同名工人按编号区分，或输入新姓名直接新建')
    ]);

    /* ---------- 出库去向（仅出库） ---------- */
    const destInput = h('input', {
      class: 'input',
      type: 'text',
      value: state.destination,
      maxlength: '100',
      placeholder: '例如：XX公司 / 张三',
      'aria-label': '出库去向',
      onInput: function (ev) { state.destination = ev.target.value; dirty = true; }
    });

    const destField = h('div', { class: 'field form__row--full' }, [
      h('label', { class: 'field__label' }, [h('span', { class: 'req' }, '*'), '出库去向']),
      destInput,
      h('div', { class: 'field__hint' }, '出库必填（1~100 字），填写收货单位或领料人')
    ]);

    /* ---------- 常用物料 chips（点选填到当前聚焦行） ---------- */
    const chipsSlot = h('div', { class: 'quick-picks' });

    function chipNodes() {
      return Array.prototype.slice.call(chipsSlot.querySelectorAll('.quick-pick'));
    }

    function markChips() {
      const currentRow = rowCtrls[activeRowIndex] || rowCtrls[0];
      const picked = currentRow ? currentRow.data.materialName.trim() : '';
      chipNodes().forEach(function (node) {
        const active = node.dataset.name === picked;
        node.classList.toggle('is-active', active);
        node.setAttribute('aria-pressed', String(active));
      });
    }

    function renderChips() {
      P.dom.clear(chipsSlot);
      const list = opts.quickMaterials(state.direction) || [];
      if (!list.length) return;
      chipsSlot.appendChild(h('span', { class: 'quick-picks__label' },
        state.direction === 'in' ? '入库常用' : '出库常用'));
      list.forEach(function (name) {
        chipsSlot.appendChild(h('button', {
          class: 'quick-pick',
          type: 'button',
          'aria-pressed': 'false',
          dataset: { name: name },
          title: '选用 ' + name,
          onClick: function () {
            if (submitting) return;
            const ctrl = rowCtrls[activeRowIndex] || rowCtrls[0];
            if (ctrl) ctrl.applyMaterial(name);
          }
        }, name));
      });
      markChips();
    }

    /* ---------- 规格明细行 ---------- */
    const rowsContainer = h('div', { class: 'lines' });
    const addLineBtn = h('button', {
      class: 'btn btn--ghost mf-add-btn',
      type: 'button',
      onClick: function () {
        if (submitting) return;
        addRow({ materialName: '', quantity: '', weightKg: '' }, true);
      }
    }, [icon('plus', 13), '添加一条规格']);

    async function requestMaterial(name) {
      if (opts.isKnownMaterial(name)) return name;
      try {
        return await opts.ensureMaterial(name);
      } catch (err) {
        renderError(err, collect());
        return null;
      }
    }

    function buildRowCtrl(itemData, index) {
      const data = {
        materialName: itemData.materialName || '',
        quantity: itemData.quantity || '',
        weightKg: itemData.weightKg || ''
      };

      const qtyInput = h('input', {
        class: 'input num',
        type: 'text',
        inputmode: 'decimal',
        value: data.quantity,
        placeholder: '0.000',
        'aria-label': '数量',
        onFocus: function () { activeRowIndex = rowCtrls.indexOf(ctrl); markChips(); },
        onInput: function (ev) { data.quantity = ev.target.value; dirty = true; syncRowBalance(); },
        onBlur: function (ev) {
          const normalized = dec.normalize(ev.target.value);
          if (normalized) {
            ev.target.value = normalized;
            data.quantity = normalized;
          }
        }
      });

      const weightInput = h('input', {
        class: 'input num',
        type: 'text',
        inputmode: 'decimal',
        value: data.weightKg,
        placeholder: '0.000',
        'aria-label': '重量',
        onFocus: function () { activeRowIndex = rowCtrls.indexOf(ctrl); markChips(); },
        onInput: function (ev) { data.weightKg = ev.target.value; dirty = true; syncRowBalance(); },
        onBlur: function (ev) {
          const normalized = dec.normalize(ev.target.value);
          if (normalized) {
            ev.target.value = normalized;
            data.weightKg = normalized;
          }
        }
      });

      const selector = P.components.materialSelector({
        value: data.materialName,
        placeholder: '输入名称搜索，或从常用物料中选',
        pinned: function () { return opts.quickMaterials(state.direction); },
        getMatches: function (keyword) { return opts.searchMaterials(keyword); },
        onPick: function (name) {
          data.materialName = name;
          dirty = true;
          syncRowBalance();
          markChips();
          qtyInput.focus();
        },
        onInput: function (keyword) {
          data.materialName = keyword;
          dirty = true;
          syncRowBalance();
          markChips();
        },
        onCreate: async function (keyword) {
          const name = await requestMaterial(keyword);
          if (!name) return;
          ctrl.applyMaterial(name);
        }
      });

      selector.inputEl.addEventListener('focus', function () {
        activeRowIndex = rowCtrls.indexOf(ctrl);
        markChips();
      });

      const balanceSlot = h('div', { class: 'line-card__balance' });
      const idxLabel = h('span', { class: 'line-card__index' }, '规格 #' + (index + 1));
      const qtyLabel = h('label', { class: 'field__label' }, '数量');
      const weightLabel = h('label', { class: 'field__label' }, '重量');
      const removeBtn = h('button', {
        class: 'icon-btn icon-btn--danger',
        type: 'button',
        title: '删除这一行',
        'aria-label': '删除这一行',
        onClick: function () {
          if (submitting || rowCtrls.length <= 1) return;
          const pos = rowCtrls.indexOf(ctrl);
          if (pos >= 0) {
            rowCtrls.splice(pos, 1);
            ctrl.el.remove();
            if (activeRowIndex >= rowCtrls.length) activeRowIndex = rowCtrls.length - 1;
            refreshRowHeaders();
            markChips();
          }
        }
      }, icon('trash', 14));

      const lineHead = h('div', { class: 'line-card__head' }, [idxLabel, removeBtn]);
      const el = h('div', { class: 'line-card' }, [
        lineHead,
        h('div', { class: 'line-card__grid' }, [
          h('div', { class: 'field' }, [
            h('label', { class: 'field__label' }, [h('span', { class: 'req' }, '*'), '物料']),
            selector.el
          ]),
          h('div', { class: 'field' }, [
            qtyLabel,
            h('div', { class: 'unit-field' }, [qtyInput, h('span', { class: 'unit-field__suffix' }, '件')])
          ]),
          h('div', { class: 'field' }, [
            weightLabel,
            h('div', { class: 'unit-field' }, [weightInput, h('span', { class: 'unit-field__suffix' }, '千克')])
          ])
        ]),
        balanceSlot
      ]);

      function syncRowBalance() {
        P.dom.clear(balanceSlot);
        if (state.direction !== 'out') return;
        const name = data.materialName.trim();
        if (!name || !opts.isKnownMaterial(name)) {
          balanceSlot.appendChild(h('div', { class: 'field__hint' }, '选择物料后，这里显示该物料当前结存。'));
          return;
        }
        const balance = opts.resolveBalance(name);
        if (!balance) return;
        balanceSlot.appendChild(P.components.balanceHint({
          name: name,
          quantity: balance.quantity,
          weightKg: balance.weightKg,
          exists: balance.exists,
          excludingSelf: opts.mode === 'edit',
          compare: { quantity: data.quantity, weightKg: data.weightKg }
        }));
      }

      const ctrl = {
        el: el,
        data: data,
        selector: selector,
        qtyInput: qtyInput,
        weightInput: weightInput,
        idxLabel: idxLabel,
        qtyLabel: qtyLabel,
        weightLabel: weightLabel,
        removeBtn: removeBtn,
        lineHead: lineHead,
        syncBalance: syncRowBalance,
        applyMaterial: function (name) {
          data.materialName = name;
          selector.setValue(name);
          dirty = true;
          syncRowBalance();
          markChips();
          qtyInput.focus();
        },
        setDisabled: function (dis) {
          selector.inputEl.disabled = dis;
          qtyInput.disabled = dis;
          weightInput.disabled = dis;
          removeBtn.disabled = dis;
        },
        clearInvalid: function () {
          selector.inputEl.classList.remove('is-invalid');
          qtyInput.classList.remove('is-invalid');
          weightInput.classList.remove('is-invalid');
        }
      };
      return ctrl;
    }

    function refreshRowHeaders() {
      const label = state.direction === 'in' ? '入库' : '出库';
      const showHeader = opts.mode === 'create' && rowCtrls.length > 1;
      rowCtrls.forEach(function (ctrl, i) {
        ctrl.idxLabel.textContent = '规格 #' + (i + 1);
        ctrl.qtyLabel.textContent = label + '数量';
        ctrl.weightLabel.textContent = label + '重量';
        ctrl.qtyInput.setAttribute('aria-label', label + '数量');
        ctrl.weightInput.setAttribute('aria-label', label + '重量');
        ctrl.lineHead.style.display = showHeader ? '' : 'none';
        ctrl.removeBtn.style.display = rowCtrls.length > 1 ? '' : 'none';
      });
    }

    function addRow(itemData, shouldFocus) {
      const ctrl = buildRowCtrl(itemData, rowCtrls.length);
      rowCtrls.push(ctrl);
      rowsContainer.appendChild(ctrl.el);
      refreshRowHeaders();
      ctrl.syncBalance();
      if (shouldFocus) {
        activeRowIndex = rowCtrls.length - 1;
        ctrl.selector.focus();
        markChips();
      }
    }

    initialItems.forEach(function (it) { addRow(it, false); });

    const metaSlot = h('div', { class: 'form__row--full' });

    /* ---------- 底部 ---------- */
    const cancelBtn = h('button', {
      class: 'btn btn--ghost', type: 'button', onClick: function () { opts.onCancel(); }
    }, '取消');

    const continueBtn = h('button', {
      class: 'btn', type: 'button', onClick: function () { submit('continue'); }
    }, '保存并继续');

    const saveBtn = h('button', {
      class: 'btn btn--primary', type: 'button', onClick: function () { submit('save'); }
    }, '保存');

    const footNote = h('div', { class: 'form__foot-note' },
      opts.mode === 'edit' ? '修改后立即影响结存与工人产量' : '支持单条或多条规格一次提交；保存成功后自动刷新');

    const foot = h('div', { class: 'form__foot' }, [
      footNote,
      cancelBtn,
      opts.mode === 'create' ? continueBtn : null,
      saveBtn
    ]);

    const formEl = h('form', { class: 'form', novalidate: true }, [
      errorSlot,
      h('div', { class: 'form__grid' }, [
        h('div', { class: 'field' }, [
          h('label', { class: 'field__label' }, [h('span', { class: 'req' }, '*'), '方向']),
          h('div', { class: 'seg' }, [segIn, segOut])
        ]),
        h('div', { class: 'field' }, [
          h('label', { class: 'field__label' }, [h('span', { class: 'req' }, '*'), '入出库日期']),
          dateInput,
          h('div', { class: 'field__hint' }, '默认当天，可修改')
        ]),
        workerField,
        destField,
        h('div', { class: 'field form__row--full' }, [
          chipsSlot,
          rowsContainer,
          opts.mode === 'create' ? h('div', { class: 'mf-add-row' }, addLineBtn) : null
        ]),
        metaSlot
      ]),
      foot
    ]);

    formEl.addEventListener('submit', function (ev) { ev.preventDefault(); });

    function syncMeta() {
      P.dom.clear(metaSlot);
      if (opts.mode !== 'edit' || !opts.record) return;
      metaSlot.appendChild(h('div', { class: 'form__meta' }, [
        h('span', null, ['创建人 ', h('b', null, opts.record.createdByName), ' · ', shortTime(opts.record.createdAt)]),
        h('span', null, ['最后修改人 ', h('b', null, opts.record.updatedByName), ' · ', shortTime(opts.record.updatedAt)])
      ]));
    }

    function sync() {
      const isIn = state.direction === 'in';
      segIn.classList.toggle('is-active', isIn);
      segOut.classList.toggle('is-active', !isIn);
      segIn.setAttribute('aria-pressed', String(isIn));
      segOut.setAttribute('aria-pressed', String(!isIn));

      workerField.style.display = isIn ? '' : 'none';
      destField.style.display = isIn ? 'none' : '';

      const label = isIn ? '入库' : '出库';
      saveBtn.textContent = opts.mode === 'edit' ? '保存修改' : '保存' + label;
      continueBtn.textContent = '保存并继续';

      refreshRowHeaders();
      renderChips();
      rowCtrls.forEach(function (ctrl) { ctrl.syncBalance(); });
      syncMeta();
    }

    function clearInvalid() {
      dateInput.classList.remove('is-invalid');
      workerSelector.inputEl.classList.remove('is-invalid');
      destInput.classList.remove('is-invalid');
      rowCtrls.forEach(function (ctrl) { ctrl.clearInvalid(); });
    }

    function collect() {
      const items = rowCtrls.map(function (ctrl) {
        return {
          materialName: ctrl.data.materialName.trim(),
          quantity: String(ctrl.data.quantity).trim(),
          weightKg: String(ctrl.data.weightKg).trim()
        };
      });
      const first = items[0] || { materialName: '', quantity: '', weightKg: '' };
      return {
        batch: opts.mode === 'create' && items.length > 1,
        direction: state.direction,
        occurredOn: state.occurredOn,
        worker: state.worker ? Object.assign({}, state.worker) : null,
        workerId: state.direction === 'in' && state.worker ? state.worker.id : null,
        destination: state.direction === 'out' ? String(state.destination || '').trim() : null,
        materialName: first.materialName,
        quantity: first.quantity,
        weightKg: first.weightKg,
        items: items
      };
    }

    function validateLocal(payload) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(payload.occurredOn)) {
        return { el: dateInput, message: '请选择入出库日期。' };
      }
      if (payload.direction === 'in' && !payload.workerId) {
        return { el: workerSelector.inputEl, message: '入库必须选择工人。' };
      }
      if (payload.direction === 'out') {
        const d = String(payload.destination || '').trim();
        if (!d || d.length > 100) {
          return { el: destInput, message: '出库必须填写出库去向（1~100 字）。' };
        }
      }
      for (let i = 0; i < payload.items.length; i += 1) {
        const it = payload.items[i];
        const ctrl = rowCtrls[i];
        const prefix = payload.items.length > 1 ? '第 ' + (i + 1) + ' 行：' : '';
        if (!it.materialName) return { el: ctrl.selector.inputEl, message: prefix + '请选择或输入物料名称。' };
        if (!dec.isValid(it.quantity) || !dec.isPositive(it.quantity)) {
          return { el: ctrl.qtyInput, message: prefix + '数量必须大于 0，且最多 3 位小数。' };
        }
        if (!dec.isValid(it.weightKg) || !dec.isPositive(it.weightKg)) {
          return { el: ctrl.weightInput, message: prefix + '重量必须大于 0，且最多 3 位小数。' };
        }
      }
      return null;
    }

    function stockErrorNode(err) {
      const d = err.details || {};
      const insufficient = d.insufficient || [];
      const qtyBad = insufficient.indexOf('quantity') >= 0;
      const weightBad = insufficient.indexOf('weight') >= 0;
      const title = qtyBad && weightBad ? '数量与重量都不足' : qtyBad ? '数量不足' : '重量不足';
      const ownLabel = state.direction === 'in' ? '本次入库' : '本次出库';
      const name = d.materialName || '';

      const availQ = d.quantityBalance || '0.000';
      const availW = d.weightBalance || '0.000';
      const changeQ = d.changeQuantity || '0.000';
      const changeW = d.changeWeight || '0.000';

      function gap(change, available) {
        const diff = (dec.parse(change) || 0n) - (dec.parse(available) || 0n);
        return dec.format(diff > 0n ? diff : 0n);
      }

      const rows = [
        h('li', { class: qtyBad ? 'is-bad' : 'is-ok' }, [
          icon(qtyBad ? 'alert' : 'check', 13),
          qtyBad
            ? '数量不足：可用 ' + availQ + ' 件，' + ownLabel + ' ' + changeQ + ' 件，超出 ' + gap(changeQ, availQ) + ' 件'
            : '数量充足：可用 ' + availQ + ' 件，' + ownLabel + ' ' + changeQ + ' 件'
        ]),
        h('li', { class: weightBad ? 'is-bad' : 'is-ok' }, [
          icon(weightBad ? 'alert' : 'check', 13),
          weightBad
            ? '重量不足：可用 ' + availW + ' 千克，' + ownLabel + ' ' + changeW + ' 千克，超出 ' + gap(changeW, availW) + ' 千克'
            : '重量充足：可用 ' + availW + ' 千克，' + ownLabel + ' ' + changeW + ' 千克'
        ])
      ];

      return h('div', { class: 'banner banner--danger', role: 'alert' }, [
        h('span', { class: 'banner__icon' }, icon('alert')),
        h('div', { class: 'banner__body' }, [
          h('div', { class: 'banner__title' }, '「' + name + '」' + title + '，保存已取消'),
          h('div', { class: 'stock-error__balance' }, [
            h('span', null, ['可用结存 ', h('b', null, availQ + ' 件'), ' / ', h('b', null, availW + ' 千克')]),
            h('span', null, [ownLabel + ' ', h('b', null, changeQ + ' 件'), ' / ', h('b', null, changeW + ' 千克')])
          ]),
          h('ul', { class: 'stock-error__list' }, rows),
          h('div', { class: 'banner__msg', style: { marginTop: '8px' } }, '已保留填写内容，调整后可直接重试。')
        ])
      ]);
    }

    function renderError(err, payload) {
      P.dom.clear(errorSlot);
      const extra = (typeof opts.onError === 'function' ? opts.onError(err, payload) : null) || {};
      if (err.code === 'INSUFFICIENT_STOCK') {
        errorSlot.appendChild(stockErrorNode(err));
        return;
      }
      errorSlot.appendChild(P.components.banner({
        tone: err.code === 'VALIDATION_ERROR' || err.code === 'TIMEOUT' ? 'warn' : 'danger',
        title: extra.title || TITLES[err.code] || '保存失败',
        message: extra.message || err.message,
        actions: extra.actions || []
      }));
    }

    function setSubmitting(next) {
      submitting = next;
      [saveBtn, continueBtn, cancelBtn, segIn, segOut, addLineBtn].forEach(function (btn) {
        if (btn) btn.disabled = next;
      });
      workerSelector.inputEl.disabled = next;
      destInput.disabled = next;
      dateInput.disabled = next;
      rowCtrls.forEach(function (ctrl) { ctrl.setDisabled(next); });
      chipNodes().forEach(function (chip) { chip.disabled = next; });
      formEl.classList.toggle('is-busy', next);
      const label = state.direction === 'in' ? '入库' : '出库';
      saveBtn.textContent = next ? '保存中…' : (opts.mode === 'edit' ? '保存修改' : '保存' + label);
    }

    async function submit(intent) {
      if (submitting) return;
      workerSelector.close();
      rowCtrls.forEach(function (ctrl) { ctrl.selector.close(); });
      clearInvalid();

      const payload = collect();
      const problem = validateLocal(payload);
      if (problem) {
        renderError({ code: 'VALIDATION_ERROR', message: problem.message }, payload);
        if (problem.el) {
          problem.el.classList.add('is-invalid');
          problem.el.focus();
        }
        return;
      }

      for (let i = 0; i < payload.items.length; i += 1) {
        const mat = payload.items[i].materialName;
        if (!opts.isKnownMaterial(mat)) {
          const created = await requestMaterial(mat);
          if (!created) return;
          payload.items[i].materialName = created;
          rowCtrls[i].applyMaterial(created);
        }
      }
      payload.materialName = payload.items[0].materialName;

      setSubmitting(true);
      P.dom.clear(errorSlot);
      try {
        await opts.onSubmit(payload);
        setSubmitting(false);
        opts.onSaved({ intent: intent, payload: payload });
        if (intent === 'continue') resetForContinue();
      } catch (err) {
        setSubmitting(false);
        renderError(err, payload);
      }
    }

    function resetForContinue() {
      P.dom.clear(rowsContainer);
      rowCtrls = [];
      activeRowIndex = 0;
      addRow({ materialName: '', quantity: '', weightKg: '' }, false);
      P.dom.clear(errorSlot);
      sync();
      focusMaterial();
    }

    function focusMaterial() {
      if (rowCtrls[0]) rowCtrls[0].selector.focus();
    }

    sync();

    return {
      el: formEl,
      focusMaterial: focusMaterial,
      getValue: function () { return collect(); },
      isDirty: function () { return dirty; }
    };
  };
})(window.Proto);
