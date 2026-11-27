/**
 * movement-form —— 入库/出库表单（新增与编辑共用）
 * 职责：单条录入，字段只有「物料（搜索选择器）+ 数量 + 重量」；方向联动文案、本地校验、
 *       出库时显示该物料当前结存、提交中禁用、409/断网/401/超时提示且保留已填内容、
 *       保存并继续（保留方向与日期，焦点回物料选择器）、新物料确认、编辑显示修改人。
 * 入参：{
 *   mode: 'create'|'edit',
 *   direction: 'in'|'out',
 *   draft?: { occurredOn, materialName, quantity, weightKg } | null,
 *   record?: Movement | null,                 // 编辑时的原记录（展示创建人/最后修改人）
 *   today?: string,                           // 默认今天的 YYYY-MM-DD
 *   quickMaterials: (direction) => string[],  // 当前方向的常用物料 Top10（chips 与下拉默认候选同源）
 *   searchMaterials: (keyword: string) => string[],   // 按匹配度排好的候选名称
 *   isKnownMaterial: (name: string) => boolean,
 *   ensureMaterial: (name: string) => Promise<string|null>,  // 确认并新建；返回采用的名称，取消返回 null
 *   resolveBalance: (name: string) => ({ exists, quantity, weightKg, name } | null),
 *   onSubmit: (payload) => Promise<void>,     // 抛 ApiError code: VALIDATION_ERROR/409/401/...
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
    FORBIDDEN: '没有新建物料的权限',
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
      resolveBalance: function () { return null; },
      onSubmit: function () { return Promise.resolve(); },
      onSaved: function () {},
      onError: null,
      onCancel: function () {}
    }, options);

    const base = opts.record || {};
    const draft = opts.draft || {};
    const value = {
      direction: draft.direction || opts.direction || base.direction || 'in',
      occurredOn: draft.occurredOn || base.occurredOn || opts.today,
      materialName: draft.materialName || base.materialName || '',
      quantity: draft.quantity || base.quantity || '',
      weightKg: draft.weightKg || base.weightKg || ''
    };

    let submitting = false;
    let dirty = !!value.materialName;

    /* ---------- 顶部错误槽 ---------- */
    const errorSlot = h('div', { class: 'form__error', 'aria-live': 'assertive' });

    /* ---------- 方向 ---------- */
    const segIn = h('button', {
      class: 'seg__btn', type: 'button', dataset: { dir: 'in' }
    }, [icon('arrowIn', 13), '入库']);
    const segOut = h('button', {
      class: 'seg__btn', type: 'button', dataset: { dir: 'out' }
    }, [icon('arrowOut', 13), '出库']);

    function setDirection(next) {
      if (submitting || value.direction === next) return;
      value.direction = next;
      dirty = true;
      sync();
    }
    segIn.addEventListener('click', function () { setDirection('in'); });
    segOut.addEventListener('click', function () { setDirection('out'); });

    /* ---------- 日期 ---------- */
    const dateInput = h('input', {
      class: 'input',
      type: 'date',
      value: value.occurredOn,
      'aria-label': '入出库日期',
      onChange: function (ev) { value.occurredOn = ev.target.value; dirty = true; }
    });

    /* ---------- 数量 / 重量 ---------- */
    const qtyLabel = h('label', { class: 'field__label' }, '入库数量');
    const qtyInput = h('input', {
      class: 'input num',
      type: 'text',
      inputmode: 'decimal',
      value: value.quantity,
      placeholder: '0.000',
      'aria-label': '数量',
      onInput: function (ev) { value.quantity = ev.target.value; dirty = true; syncBalance(); },
      onBlur: function (ev) {
        const normalized = dec.normalize(ev.target.value);
        if (normalized) {
          ev.target.value = normalized;
          value.quantity = normalized;
        }
      }
    });

    const weightLabel = h('label', { class: 'field__label' }, '入库重量');
    const weightInput = h('input', {
      class: 'input num',
      type: 'text',
      inputmode: 'decimal',
      value: value.weightKg,
      placeholder: '0.000',
      'aria-label': '重量',
      onInput: function (ev) { value.weightKg = ev.target.value; dirty = true; syncBalance(); },
      onBlur: function (ev) {
        const normalized = dec.normalize(ev.target.value);
        if (normalized) {
          ev.target.value = normalized;
          value.weightKg = normalized;
        }
      }
    });

    const balanceSlot = h('div', { class: 'form__row--full' });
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
      opts.mode === 'edit' ? '修改后立即影响结存' : '每次只录一条；保存成功后自动刷新流水与结存');

    const foot = h('div', { class: 'form__foot' }, [
      footNote,
      cancelBtn,
      opts.mode === 'create' ? continueBtn : null,
      saveBtn
    ]);

    /* ---------- 当前方向常用物料 chips ---------- */
    const chipsSlot = h('div', { class: 'quick-picks' });

    function chipNodes() {
      return Array.prototype.slice.call(chipsSlot.querySelectorAll('.quick-pick'));
    }

    function markChips() {
      const picked = value.materialName.trim();
      chipNodes().forEach(function (node) {
        const active = node.dataset.name === picked;
        node.classList.toggle('is-active', active);
        node.setAttribute('aria-pressed', String(active));
      });
    }

    function renderChips() {
      P.dom.clear(chipsSlot);
      const list = opts.quickMaterials(value.direction) || [];
      if (!list.length) return;
      chipsSlot.appendChild(h('span', { class: 'quick-picks__label' },
        value.direction === 'in' ? '入库常用' : '出库常用'));
      list.forEach(function (name) {
        chipsSlot.appendChild(h('button', {
          class: 'quick-pick',
          type: 'button',
          'aria-pressed': 'false',
          dataset: { name: name },
          title: '选用 ' + name,
          onClick: function () { applyMaterial(name); }
        }, name));
      });
      markChips();
    }

    /* ---------- 物料选择器 ---------- */
    const selector = P.components.materialSelector({
      value: value.materialName,
      placeholder: '输入名称搜索，或从常用物料中选',
      pinned: function () { return opts.quickMaterials(value.direction); },
      getMatches: function (keyword) { return opts.searchMaterials(keyword); },
      onPick: function (name) {
        value.materialName = name;
        dirty = true;
        syncBalance();
        markChips();
        qtyInput.focus();
      },
      onInput: function (keyword) {
        value.materialName = keyword;
        dirty = true;
        syncBalance();
        markChips();
      },
      onCreate: async function (keyword) {
        const name = await requestMaterial(keyword);
        if (!name) return;
        applyMaterial(name);
      }
    });

    /* 新增与编辑同一条路径：不在主数据里的名称一律先走「新建物料」确认，确认后才允许提交。
       确认被拒（如查看员账号）时把错误显示在表单内，返回 null 中止本次提交。 */
    async function requestMaterial(name) {
      if (opts.isKnownMaterial(name)) return name;
      try {
        return await opts.ensureMaterial(name);
      } catch (err) {
        renderError(err, collect());
        return null;
      }
    }

    function applyMaterial(name) {
      if (submitting) return;
      value.materialName = name;
      selector.setValue(name);
      dirty = true;
      syncBalance();
      markChips();
      qtyInput.focus();
    }

    /* ---------- 结构 ---------- */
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
        h('div', { class: 'field form__row--full' }, [
          h('label', { class: 'field__label' }, [h('span', { class: 'req' }, '*'), '物料']),
          selector.el,
          chipsSlot,
          h('div', { class: 'field__hint' }, '点常用物料直接选中；也可输入名称搜索，没有的名称可新建')
        ]),
        h('div', { class: 'field' }, [
          qtyLabel,
          h('div', { class: 'unit-field' }, [qtyInput, h('span', { class: 'unit-field__suffix' }, '件')]),
          h('div', { class: 'field__hint' }, '最多 3 位小数，必须大于 0')
        ]),
        h('div', { class: 'field' }, [
          weightLabel,
          h('div', { class: 'unit-field' }, [weightInput, h('span', { class: 'unit-field__suffix' }, '千克')]),
          h('div', { class: 'field__hint' }, '最多 3 位小数，必须大于 0')
        ]),
        balanceSlot,
        metaSlot
      ]),
      foot
    ]);

    formEl.addEventListener('submit', function (ev) { ev.preventDefault(); });

    /* ---------- 渲染 ---------- */
    function syncBalance() {
      P.dom.clear(balanceSlot);
      if (value.direction !== 'out') return;

      const name = value.materialName.trim();
      /* 只有选中/输全了主数据里的物料才显示结存：打字过程中不报警 */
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
        compare: { quantity: value.quantity, weightKg: value.weightKg }
      }));
    }

    function syncMeta() {
      P.dom.clear(metaSlot);
      if (opts.mode !== 'edit' || !opts.record) return;
      metaSlot.appendChild(h('div', { class: 'form__meta' }, [
        h('span', null, ['创建人 ', h('b', null, opts.record.createdByName), ' · ', shortTime(opts.record.createdAt)]),
        h('span', null, ['最后修改人 ', h('b', null, opts.record.updatedByName), ' · ', shortTime(opts.record.updatedAt)])
      ]));
    }

    function sync() {
      const isIn = value.direction === 'in';
      segIn.classList.toggle('is-active', isIn);
      segOut.classList.toggle('is-active', !isIn);
      segIn.setAttribute('aria-pressed', String(isIn));
      segOut.setAttribute('aria-pressed', String(!isIn));

      const label = isIn ? '入库' : '出库';
      qtyLabel.textContent = label + '数量';
      weightLabel.textContent = label + '重量';
      qtyInput.setAttribute('aria-label', label + '数量');
      weightInput.setAttribute('aria-label', label + '重量');

      saveBtn.textContent = opts.mode === 'edit' ? '保存修改' : '保存' + label;
      continueBtn.textContent = '保存并继续';

      renderChips();
      syncBalance();
      syncMeta();
    }

    /* ---------- 校验 ---------- */
    const inputRefs = {
      occurredOn: dateInput,
      materialName: selector.inputEl,
      quantity: qtyInput,
      weightKg: weightInput
    };

    function clearInvalid() {
      Object.keys(inputRefs).forEach(function (key) { inputRefs[key].classList.remove('is-invalid'); });
    }

    function validateLocal(payload) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(payload.occurredOn)) return { field: 'occurredOn', message: '请选择入出库日期。' };
      if (!payload.materialName) return { field: 'materialName', message: '请选择或输入物料名称。' };
      if (!dec.isValid(payload.quantity) || !dec.isPositive(payload.quantity)) {
        return { field: 'quantity', message: '数量必须大于 0，且最多 3 位小数。' };
      }
      if (!dec.isValid(payload.weightKg) || !dec.isPositive(payload.weightKg)) {
        return { field: 'weightKg', message: '重量必须大于 0，且最多 3 位小数。' };
      }
      return null;
    }

    function collect() {
      return {
        direction: value.direction,
        occurredOn: value.occurredOn,
        materialName: value.materialName.trim(),
        quantity: String(value.quantity).trim(),
        weightKg: String(value.weightKg).trim()
      };
    }

    /* ---------- 错误渲染 ---------- */
    function stockErrorNode(err) {
      const d = err.details || {};
      const insufficient = d.insufficient || [];
      const qtyBad = insufficient.indexOf('quantity') >= 0;
      const weightBad = insufficient.indexOf('weight') >= 0;
      const title = qtyBad && weightBad ? '数量与重量都不足' : qtyBad ? '数量不足' : '重量不足';
      const ownLabel = value.direction === 'in' ? '本次入库' : '本次出库';
      const name = d.materialName || value.materialName;

      const availQ = d.quantityBalance || '0.000';
      const availW = d.weightBalance || '0.000';
      const changeQ = d.changeQuantity || '0.000';
      const changeW = d.changeWeight || '0.000';

      function gap(change, available) {
        const diff = (dec.parse(change) || 0n) - (dec.parse(available) || 0n);
        return dec.format(diff > 0n ? diff : 0n);
      }

      const rows = [];
      rows.push(h('li', { class: qtyBad ? 'is-bad' : 'is-ok' }, [
        icon(qtyBad ? 'alert' : 'check', 13),
        qtyBad
          ? '数量不足：可用 ' + availQ + ' 件，' + ownLabel + ' ' + changeQ + ' 件，超出 ' + gap(changeQ, availQ) + ' 件'
          : '数量充足：可用 ' + availQ + ' 件，' + ownLabel + ' ' + changeQ + ' 件'
      ]));
      rows.push(h('li', { class: weightBad ? 'is-bad' : 'is-ok' }, [
        icon(weightBad ? 'alert' : 'check', 13),
        weightBad
          ? '重量不足：可用 ' + availW + ' 千克，' + ownLabel + ' ' + changeW + ' 千克，超出 ' + gap(changeW, availW) + ' 千克'
          : '重量充足：可用 ' + availW + ' 千克，' + ownLabel + ' ' + changeW + ' 千克'
      ]));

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
        tone: err.code === 'VALIDATION_ERROR' ? 'warn' : err.code === 'TIMEOUT' ? 'warn' : 'danger',
        title: extra.title || TITLES[err.code] || '保存失败',
        message: extra.message || err.message,
        actions: extra.actions || []
      }));
    }

    /* ---------- 提交 ---------- */
    function setSubmitting(next) {
      submitting = next;
      [saveBtn, continueBtn, cancelBtn, segIn, segOut].forEach(function (btn) {
        if (btn) btn.disabled = next;
      });
      selector.inputEl.disabled = next;
      chipNodes().forEach(function (chip) { chip.disabled = next; });
      formEl.classList.toggle('is-busy', next);
      const label = value.direction === 'in' ? '入库' : '出库';
      saveBtn.textContent = next ? '保存中…' : (opts.mode === 'edit' ? '保存修改' : '保存' + label);
    }

    async function submit(intent) {
      if (submitting) return;
      selector.close();
      clearInvalid();
      const payload = collect();
      const problem = validateLocal(payload);
      if (problem) {
        renderError({
          code: 'VALIDATION_ERROR',
          message: problem.message,
          details: { field: problem.field }
        }, payload);
        const target = inputRefs[problem.field];
        if (target) {
          target.classList.add('is-invalid');
          target.focus();
        }
        return;
      }

      if (!opts.isKnownMaterial(payload.materialName)) {
        const name = await requestMaterial(payload.materialName);
        if (!name) return;
        payload.materialName = name;
        applyMaterial(name);
      }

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
      ['materialName', 'quantity', 'weightKg'].forEach(function (key) {
        value[key] = '';
      });
      selector.setValue('');
      qtyInput.value = '';
      weightInput.value = '';
      P.dom.clear(errorSlot);
      sync();
      focusMaterial();
    }

    /* 焦点回物料框（常用 chips 常驻，不自动摊开下拉，避免挡住数量/重量） */
    function focusMaterial() {
      selector.focus();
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