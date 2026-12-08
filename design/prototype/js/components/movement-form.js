/**
 * movement-form —— 入库/出库表单（新增与编辑共用，支持入库选职工、出库填去向、新增多规格动态增行）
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
 *   activeWorkers?: () => Array<{ id, name, phone?, active }>,  // 在厂职工快捷标签；默认回退 searchWorkers('')
 *   onCreateWorker: (name: string) => Promise<{ id, name } | null>,
 *   resolveBalance: (name: string) => ({ exists, quantity, weightKg, name } | null),
 *   offline?: boolean,                          // 离线模式：仅可选缓存职工/物料，保存写入本地账本
 *   onSubmit: (payload) => Promise<void>,      // 单条：{ ... }；多条：{ batch: true, direction, occurredOn, workerId, destination, items }
 *   onError?: (err, payload) => ({ title?, message?, actions?: Array<{label,tone,onClick}> } | null),
 *   onSaved: ({ intent: 'save'|'continue', payload, offlineQueued? }) => void,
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

  const POS_INT = /^[1-9]\d{0,14}$/;

  function initialQty(raw) {
    if (raw === null || raw === undefined || raw === '') return '';
    return dec.formatInt(raw);
  }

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
      activeWorkers: null,
      onCreateWorker: function () { return Promise.resolve(null); },
      resolveBalance: function () { return null; },
      offline: false,
      onSubmit: function () { return Promise.resolve(); },
      onSaved: function () {},
      onError: null,
      onCancel: function () {}
    }, options);

    if (typeof opts.activeWorkers !== 'function') {
      opts.activeWorkers = function () { return opts.searchWorkers(''); };
    }

    const base = opts.record || {};
    const draft = opts.draft || {};
    const initialWorker = draft.worker
      ? { id: draft.worker.id, name: draft.worker.name }
      : (base.workerId ? { id: base.workerId, name: base.workerName || '' } : null);

    let initialItems;
    if (Array.isArray(draft.items) && draft.items.length) {
      initialItems = draft.items.map(function (it) {
        return {
          materialName: it.materialName || '',
          quantity: initialQty(it.quantity),
          weightKg: it.weightKg || ''
        };
      });
    } else {
      initialItems = [{
        materialName: draft.materialName || base.materialName || '',
        quantity: initialQty(draft.quantity || base.quantity),
        weightKg: draft.weightKg || base.weightKg || ''
      }];
    }
    if (opts.mode === 'create' && initialItems.length < 2) {
      while (initialItems.length < 2) {
        initialItems.push({ materialName: '', quantity: '', weightKg: '' });
      }
    }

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

    function showWarn(message) {
      P.dom.clear(errorSlot);
      errorSlot.appendChild(P.components.banner({ tone: 'warn', message: message }));
    }

    const offlineBanner = opts.offline ? P.components.banner({
      tone: 'warn',
      title: '离线模式',
      message: '当前处于离线模式：保存后将写入本地账本（sync-journal.json），联网后自动按「先入库、后出库」同步；离线仅可选缓存的职工与物料。'
    }) : null;

    /* ---------- 日期 ---------- */
    const dateLabelText = state.direction === 'in' ? '入库日期' : '出库日期';
    const dateInput = h('input', {
      class: 'input',
      type: 'date',
      value: state.occurredOn,
      'aria-label': dateLabelText,
      onChange: function (ev) { state.occurredOn = ev.target.value; dirty = true; }
    });

    /* ---------- 职工（仅入库） ---------- */
    /* 职工只允许选择在厂人员：录入表单不再提供快捷新建（新增入口收口到老板的「职工」页） */
    const workerSelector = P.components.workerSelector({
      value: state.worker,
      getWorkers: function (kw) { return opts.searchWorkers(kw); },
      allowCreate: false,
      offline: !!opts.offline,
      onPick: function (w) {
        state.worker = w;
        dirty = true;
        markWorkerPicks();
      },
      onCreate: async function (name) {
        try {
          return await opts.onCreateWorker(name);
        } catch (err) {
          renderError(err, collect().payload);
          return null;
        }
      }
    });

    const workerPicks = h('div', { class: 'quick-picks worker-picks' });

    function markWorkerPicks() {
      const id = state.worker ? state.worker.id : null;
      Array.prototype.forEach.call(workerPicks.querySelectorAll('.worker-pick'), function (node) {
        const active = !!id && node.dataset.id === id;
        node.classList.toggle('is-active', active);
        node.setAttribute('aria-pressed', String(active));
      });
    }

    function renderWorkerPicks() {
      P.dom.clear(workerPicks);
      if (state.direction !== 'in') return;
      const list = (typeof opts.activeWorkers === 'function' ? opts.activeWorkers() : []) || [];
      const active = list.filter(function (w) { return w && w.active !== false; });
      if (!active.length) return;
      const nameCounts = {};
      active.forEach(function (w) {
        nameCounts[w.name] = (nameCounts[w.name] || 0) + 1;
      });
      workerPicks.appendChild(h('span', { class: 'quick-picks__label' }, '在厂职工'));
      active.forEach(function (w) {
        const label = nameCounts[w.name] > 1 ? w.name + ' #' + w.id : w.name;
        workerPicks.appendChild(h('button', {
          class: 'quick-pick worker-pick',
          type: 'button',
          'aria-pressed': 'false',
          dataset: { id: w.id },
          title: '选用 ' + w.name + ' #' + w.id,
          onClick: function () {
            if (submitting) return;
            state.worker = { id: w.id, name: w.name };
            workerSelector.setValue(state.worker);
            dirty = true;
            markWorkerPicks();
          }
        }, label));
      });
      markWorkerPicks();
    }

    const workerField = h('div', { class: 'field form__row--full' }, [
      h('label', { class: 'field__label' }, [h('span', { class: 'req' }, '*'), '职工']),
      workerSelector.el,
      workerPicks
    ]);

    /* ---------- 出库去向（仅出库） ---------- */
    const destInput = h('input', {
      class: 'input',
      type: 'text',
      value: state.destination,
      maxlength: '100',
      placeholder: '选填，例如：XX公司 / 张三',
      'aria-label': '出库去向',
      onInput: function (ev) { state.destination = ev.target.value; dirty = true; }
    });

    const destField = h('div', { class: 'field form__row--full' }, [
      h('label', { class: 'field__label' }, '出库去向（选填）'),
      destInput,
      h('div', { class: 'field__hint' }, '选填：可留空，或填写本次出库的客户、公司或领料人（最多 100 字）。')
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
    const rowsContainer = h('div', { class: 'lines lines__list' });
    const addLineBtn = h('button', {
      class: 'btn btn--ghost mf-add-btn lines__add-bottom',
      type: 'button',
      style: { width: '100%', marginTop: '8px' },
      onClick: function () {
        if (submitting) return;
        addRow({ materialName: '', quantity: '', weightKg: '' }, true);
      }
    }, [icon('plus', 15), '添加一条规格']);

    async function requestMaterial(name) {
      if (opts.isKnownMaterial(name)) return name;
      try {
        return await opts.ensureMaterial(name);
      } catch (err) {
        renderError(err, collect().payload);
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
        inputmode: 'numeric',
        value: data.quantity,
        placeholder: '0',
        'aria-label': '数量',
        onFocus: function () { activeRowIndex = rowCtrls.indexOf(ctrl); markChips(); },
        onInput: function (ev) { data.quantity = ev.target.value; dirty = true; syncRowBalance(); }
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
          if (opts.offline) {
            showWarn('离线模式不支持新建物料，请选择本地缓存中的规格');
            return;
          }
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
            h('div', { class: 'unit-field' }, [qtyInput, h('span', { class: 'unit-field__suffix' }, '件')]),
            h('div', { class: 'field__hint' }, '正整数')
          ]),
          h('div', { class: 'field' }, [
            weightLabel,
            h('div', { class: 'unit-field' }, [weightInput, h('span', { class: 'unit-field__suffix' }, '吨')])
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
    const closeBtn = opts.mode === 'create' ? h('button', {
      class: 'btn btn--ghost',
      type: 'button',
      onClick: function () {
        if (submitting) return;
        opts.onCancel();
      }
    }, '关闭') : null;

    function saveLabel() {
      return opts.offline ? '保存到本地' : '保存';
    }

    const saveBtn = h('button', {
      class: 'btn btn--primary', type: 'button', onClick: function () { submit(); }
    }, saveLabel());

    const footNote = h('div', { class: 'form__foot-note' },
      opts.mode === 'edit'
        ? '修改后立即影响结存与职工产量'
        : '保存后不关闭弹窗，可连续录入下一单；点关闭返回主界面');

    const foot = h('div', { class: 'form__foot' }, [
      footNote,
      closeBtn,
      saveBtn
    ]);

    const formEl = h('form', { class: 'form', novalidate: true }, [
      offlineBanner,
      errorSlot,
      h('div', { class: 'form__grid' }, [
        h('div', { class: 'field form__row--full' }, [
          h('label', { class: 'field__label' }, [h('span', { class: 'req' }, '*'), dateLabelText]),
          dateInput,
          h('div', { class: 'field__hint' }, '默认当天，可修改')
        ]),
        workerField,
        destField,
        h('div', { class: 'field form__row--full' }, [
          chipsSlot,
          rowsContainer,
          opts.mode === 'create' ? addLineBtn : null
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
      workerField.style.display = isIn ? '' : 'none';
      destField.style.display = isIn ? 'none' : '';
      saveBtn.textContent = saveLabel();

      refreshRowHeaders();
      renderChips();
      renderWorkerPicks();
      rowCtrls.forEach(function (ctrl) { ctrl.syncBalance(); });
      syncMeta();
    }

    function clearInvalid() {
      dateInput.classList.remove('is-invalid');
      workerSelector.inputEl.classList.remove('is-invalid');
      destInput.classList.remove('is-invalid');
      rowCtrls.forEach(function (ctrl) { ctrl.clearInvalid(); });
    }

    function isBlankItem(it) {
      return !it.materialName && !it.quantity && !it.weightKg;
    }

    function collect() {
      const allEntries = rowCtrls.map(function (ctrl, rowIndex) {
        return {
          ctrl: ctrl,
          rowIndex: rowIndex,
          item: {
            materialName: ctrl.data.materialName.trim(),
            quantity: String(ctrl.data.quantity).trim(),
            weightKg: String(ctrl.data.weightKg).trim()
          }
        };
      });
      const activeEntries = opts.mode === 'create'
        ? allEntries.filter(function (entry) { return !isBlankItem(entry.item); })
        : allEntries;
      const items = activeEntries.map(function (entry) { return entry.item; });
      const first = items[0] || { materialName: '', quantity: '', weightKg: '' };
      const payload = {
        batch: opts.mode === 'create' && items.length > 1,
        direction: state.direction,
        occurredOn: state.occurredOn,
        worker: state.worker ? Object.assign({}, state.worker) : null,
        workerId: state.direction === 'in' && state.worker ? state.worker.id : null,
        destination: state.direction === 'out' ? (String(state.destination || '').trim() || null) : null,
        materialName: first.materialName,
        quantity: first.quantity,
        weightKg: first.weightKg,
        items: items
      };
      return { payload: payload, activeEntries: activeEntries };
    }

    function validateLocal(payload, activeEntries) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(payload.occurredOn)) {
        return { el: dateInput, message: '请选择' + dateLabelText + '。' };
      }
      if (payload.direction === 'in' && !payload.workerId) {
        return { el: workerSelector.inputEl, message: '入库必须选择职工。' };
      }
      if (payload.direction === 'out') {
        const d = String(payload.destination || '').trim();
        if (d.length > 100) {
          return { el: destInput, message: '出库去向最多 100 字，可留空。' };
        }
      }
      if (!activeEntries.length) {
        return { el: rowCtrls[0] ? rowCtrls[0].selector.inputEl : null, message: '请至少填写一条规格明细。' };
      }
      for (let i = 0; i < activeEntries.length; i += 1) {
        const entry = activeEntries[i];
        const it = entry.item;
        const ctrl = entry.ctrl;
        const prefix = rowCtrls.length > 1 ? '规格 #' + (entry.rowIndex + 1) + '：' : '';
        if (!it.materialName) return { el: ctrl.selector.inputEl, message: prefix + '请选择或输入物料名称。' };
        if (!POS_INT.test(it.quantity)) {
          return { el: ctrl.qtyInput, message: prefix + '数量必须为正整数。' };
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

      const availQ = dec.formatInt(d.quantityBalance || '0');
      const availW = d.weightBalance || '0.000';
      const changeQ = dec.formatInt(d.changeQuantity || '0');
      const changeW = d.changeWeight || '0.000';

      function gap(change, available) {
        const diff = (dec.parse(change) || 0n) - (dec.parse(available) || 0n);
        return dec.format(diff > 0n ? diff : 0n);
      }

      function gapInt(change, available) {
        return dec.formatInt(gap(change, available));
      }

      const rows = [
        h('li', { class: qtyBad ? 'is-bad' : 'is-ok' }, [
          icon(qtyBad ? 'alert' : 'check', 13),
          qtyBad
            ? '数量不足：可用 ' + availQ + ' 件，' + ownLabel + ' ' + changeQ + ' 件，超出 ' + gapInt(d.changeQuantity || '0', d.quantityBalance || '0') + ' 件'
            : '数量充足：可用 ' + availQ + ' 件，' + ownLabel + ' ' + changeQ + ' 件'
        ]),
        h('li', { class: weightBad ? 'is-bad' : 'is-ok' }, [
          icon(weightBad ? 'alert' : 'check', 13),
          weightBad
            ? '重量不足：可用 ' + availW + ' 吨，' + ownLabel + ' ' + changeW + ' 吨，超出 ' + gap(changeW, availW) + ' 吨'
            : '重量充足：可用 ' + availW + ' 吨，' + ownLabel + ' ' + changeW + ' 吨'
        ])
      ];

      return h('div', { class: 'banner banner--danger', role: 'alert' }, [
        h('span', { class: 'banner__icon' }, icon('alert')),
        h('div', { class: 'banner__body' }, [
          h('div', { class: 'banner__title' }, '「' + name + '」' + title + '，保存已取消'),
          h('div', { class: 'stock-error__balance' }, [
            h('span', null, ['可用结存 ', h('b', null, availQ + ' 件'), ' / ', h('b', null, availW + ' 吨')]),
            h('span', null, [ownLabel + ' ', h('b', null, changeQ + ' 件'), ' / ', h('b', null, changeW + ' 吨')])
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
      [saveBtn, addLineBtn, closeBtn].forEach(function (btn) {
        if (btn) btn.disabled = next;
      });
      workerSelector.inputEl.disabled = next;
      destInput.disabled = next;
      dateInput.disabled = next;
      rowCtrls.forEach(function (ctrl) { ctrl.setDisabled(next); });
      chipNodes().forEach(function (chip) { chip.disabled = next; });
      Array.prototype.forEach.call(workerPicks.querySelectorAll('.worker-pick'), function (pick) {
        pick.disabled = next;
      });
      formEl.classList.toggle('is-busy', next);
      saveBtn.textContent = next ? (opts.offline ? '写入本地…' : '保存中…') : saveLabel();
    }

    function resetForNext() {
      state.worker = null;
      workerSelector.setValue(null);
      markWorkerPicks();

      state.destination = '';
      destInput.value = '';

      rowCtrls.forEach(function (ctrl) { ctrl.el.remove(); });
      rowCtrls = [];
      activeRowIndex = 0;
      addRow({ materialName: '', quantity: '', weightKg: '' }, false);
      addRow({ materialName: '', quantity: '', weightKg: '' }, false);

      P.dom.clear(errorSlot);
      clearInvalid();
      dirty = false;
      renderChips();
      if (state.direction === 'in') {
        workerSelector.focus();
      } else if (rowCtrls[0]) {
        rowCtrls[0].selector.focus();
      }
    }

    async function submit() {
      if (submitting) return;
      workerSelector.close();
      rowCtrls.forEach(function (ctrl) { ctrl.selector.close(); });
      clearInvalid();

      const collected = collect();
      const payload = collected.payload;
      const activeEntries = collected.activeEntries;
      const problem = validateLocal(payload, activeEntries);
      if (problem) {
        renderError({ code: 'VALIDATION_ERROR', message: problem.message }, payload);
        if (problem.el) {
          problem.el.classList.add('is-invalid');
          problem.el.focus();
        }
        return;
      }

      for (let i = 0; i < activeEntries.length; i += 1) {
        const mat = payload.items[i].materialName;
        if (!opts.isKnownMaterial(mat)) {
          if (opts.offline) {
            showWarn('离线模式不支持新建物料，请选择本地缓存中的规格');
            const el = activeEntries[i].ctrl.selector.inputEl;
            el.classList.add('is-invalid');
            el.focus();
            return;
          }
          const created = await requestMaterial(mat);
          if (!created) return;
          payload.items[i].materialName = created;
          activeEntries[i].ctrl.applyMaterial(created);
        }
      }
      payload.materialName = payload.items[0].materialName;

      setSubmitting(true);
      P.dom.clear(errorSlot);
      try {
        const result = await opts.onSubmit(payload);
        setSubmitting(false);
        if (opts.mode === 'create') {
          resetForNext();
          opts.onSaved({
            intent: 'continue',
            payload: payload,
            offlineQueued: !!(result && result.offlineQueued)
          });
        } else {
          opts.onSaved({ intent: 'save', payload: payload });
        }
      } catch (err) {
        setSubmitting(false);
        renderError(err, payload);
      }
    }

    function focusMaterial() {
      if (rowCtrls[0]) rowCtrls[0].selector.focus();
    }

    sync();

    return {
      el: formEl,
      focusMaterial: focusMaterial,
      getValue: function () { return collect().payload; },
      isDirty: function () { return dirty; }
    };
  };
})(window.Proto);
