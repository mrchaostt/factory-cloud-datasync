/**
 * mobile-app —— Android 手机端页面组装
 * 职责：登录 / 首页 / 流水 / 结存四个只读视图，常驻最后刷新时间、下拉刷新、加载更多。
 *       手机端不渲染任何新增、编辑、删除入口，并屏蔽长按菜单。
 */
window.Proto = window.Proto || {};
(function (P) {
  'use strict';

  const dom = P.dom;
  const h = dom.h;
  const icon = dom.icon;
  const C = P.components;
  const store = P.createStore();
  const params = new URLSearchParams(location.search);

  const screen = document.getElementById('screen');
  const bodyEl = document.getElementById('body');
  const overlay = document.getElementById('overlay');
  const toastLayer = document.getElementById('toasts');
  const demoSlot = document.getElementById('demo-slot');
  const statusTime = document.getElementById('status-time');

  const app = {
    user: null,
    page: 'login',
    refreshing: false,
    error: null,
    loading: false,
    returnPage: null
  };

  const movements = { keyword: '', direction: '', from: '', to: '', page: 1, pageSize: 5, total: 0, items: [] };
  const stocks = { keyword: '', from: '', to: '', page: 1, pageSize: 5, total: 0, items: [] };
  const mWorkers = { keyword: '', includeInactive: false, list: [], detailId: null, rangePreset: 'all', detail: null };
  const mUsers = { list: [] };

  const bootPage = params.get('page') || 'login';
  const bootDemo = params.get('demo') || '';
  const bootOpen = params.get('open') || '';

  let ticket = 0;
  let refs = {};
  let demoBootApplied = false;
  let pendingExport = bootOpen === 'export';
  let pendingWorkerExport = bootOpen === 'export-workers';

  /* 手机端无写入口：连浏览器长按菜单也屏蔽 */
  screen.addEventListener('contextmenu', function (ev) { ev.preventDefault(); });

  function tickClock() {
    if (statusTime) statusTime.textContent = dom.clockShort(new Date());
  }
  tickClock();
  setInterval(tickClock, 30000);

  /* ================= 登录 ================= */

  function renderLogin(notice) {
    ticket += 1;
    app.page = 'login';
    dom.clear(bodyEl);

    const errorSlot = h('div', null);
    const busy = { value: false };
    const username = h('input', {
      class: 'input', type: 'text', value: 'admin', autocomplete: 'username', 'aria-label': '用户名'
    });
    const password = h('input', {
      class: 'input', type: 'password', value: '123456', autocomplete: 'current-password', 'aria-label': '密码'
    });
    const submit = h('button', { class: 'btn btn--primary btn--block m-login__submit', type: 'submit' }, '登录');

    async function doLogin(ev) {
      if (ev) ev.preventDefault();
      if (busy.value) return;
      busy.value = true;
      submit.disabled = true;
      submit.textContent = '登录中…';
      dom.clear(errorSlot);
      try {
        const res = await store.login(username.value, password.value, { clientType: 'mobile' });
        app.user = res.user;
        busy.value = false;
        afterLogin();
      } catch (err) {
        busy.value = false;
        submit.disabled = false;
        submit.textContent = '登录';
        errorSlot.appendChild(C.banner({
          tone: 'danger',
          title: err.code === 'FORBIDDEN' ? '无权登录手机端' : '登录失败',
          message: err.code === 'NETWORK_ERROR' ? '网络不可用，无法登录。请检查网络后重试。' : err.message
        }));
      }
    }

    const view = h('div', { class: 'm-login' }, [
      h('div', { class: 'm-login__brand' }, [
        h('div', { class: 'm-login__mark' }, [
          h('img', { src: 'assets/brand-mark.png', alt: '工厂物料', class: 'm-login__logo' })
        ]),
        h('div', null, [
          h('div', { class: 'm-login__suite' }, 'FACTORY MATERIAL · ANDROID'),
          h('div', { style: { fontSize: '12px', color: 'var(--ink-2)', fontWeight: '600' } }, '工厂物料入出库管理')
        ])
      ]),
      h('h1', { class: 'm-login__title' }, '老板登录'),
      h('p', { class: 'm-login__desc' }, '仅限老板账号登录。登录后可查看今日统计、流水和物料结存，并管理职工与后台账号。'),
      h('form', { class: 'm-login__form', onSubmit: doLogin }, [
        h('div', { class: 'field' }, [
          h('label', { class: 'field__label' }, '用户名'),
          username
        ]),
        h('div', { class: 'field' }, [
          h('label', { class: 'field__label' }, '密码'),
          password
        ]),
        submit,
        errorSlot,
        notice ? C.banner({ tone: 'warn', title: '请重新登录', message: notice }) : null
      ]),
      h('div', { class: 'm-login__notice' }, [icon('info', 13), '手机端不缓存数据，断网时显示错误，恢复网络后需重新刷新。'])
    ]);

    bodyEl.appendChild(view);
  }

  function afterLogin() {
    if (!demoBootApplied) {
      applyBootDemo();
      demoBootApplied = true;
    }
    renderDemoPanel();
    renderApp();
    let target = app.returnPage || (bootPage !== 'login' ? bootPage : 'home');
    if (pendingExport) target = 'movements';
    if (pendingWorkerExport) target = 'workers';
    goto(target === 'login' ? 'home' : target);
  }

  function applyBootDemo() {
    const map = { empty: 'empty', offline: 'offline', '401': 'tokenExpired' };
    if (bootDemo && map[bootDemo]) store.setDemo(map[bootDemo], true);
    stripDemoParam();
  }

  /* demo 只作用于首次登录前；从地址栏去掉，避免重新登录后再次置位 */
  function stripDemoParam() {
    try {
      const url = new URL(location.href);
      if (!url.searchParams.has('demo')) return;
      url.searchParams.delete('demo');
      history.replaceState(null, '', url.href);
    } catch (err) {
      /* file:// 或受限环境下忽略 */
    }
  }

  /* ================= 外壳 ================= */

  function renderApp() {
    dom.clear(bodyEl);

    const header = h('header', { class: 'phone-header' }, [
      h('div', { class: 'phone-header__row' }, [
        h('span', { class: 'phone-brand-badge' }, [
          h('img', { src: 'assets/brand-mark.png', alt: '工厂物料', class: 'phone-brand-badge__img' })
        ]),
        h('h1', { class: 'phone-title', id: 'page-title' }, '首页'),
        h('span', { class: 'phone-title__badge' }, '演示数据')
      ]),
      h('p', { class: 'phone-sub', id: 'page-sub' }, ''),
      h('div', { class: 'phone-stampbar' }, [
        h('div', { id: 'stamp-slot' }),
        h('span', { class: 'phone-stampbar__hint' }, '下拉可刷新')
      ])
    ]);

    const scrollEl = h('div', { class: 'phone-scroll' });
    const pageEl = h('div', { class: 'm-page' });
    scrollEl.appendChild(pageEl);

    const tabs = h('nav', { class: 'phone-tabs' }, [
      { key: 'home', label: '首页', icon: 'home' },
      { key: 'movements', label: '流水', icon: 'list' },
      { key: 'stock', label: '结存', icon: 'box' },
      { key: 'workers', label: '职工', icon: 'users' },
      { key: 'manage', label: '管理', icon: 'settings' }
    ].map(function (def) {
      return h('button', {
        class: 'tab',
        type: 'button',
        dataset: { key: def.key },
        onClick: function () { goto(def.key); }
      }, [icon(def.icon, 19), h('span', null, def.label)]);
    }));

    bodyEl.appendChild(header);
    bodyEl.appendChild(scrollEl);
    bodyEl.appendChild(tabs);

    refs = {
      titleEl: header.querySelector('#page-title'),
      subEl: header.querySelector('#page-sub'),
      stampSlot: header.querySelector('#stamp-slot'),
      scrollEl: scrollEl,
      pageEl: pageEl,
      tabs: tabs
    };

    C.pullRefresh({
      scrollEl: scrollEl,
      onRefresh: function () { return refreshCurrent(); }
    });

    updateStamp();
  }

  function goto(page) {
    app.page = page;
    app.error = null;
    Array.prototype.forEach.call(refs.tabs.children, function (btn) {
      btn.classList.toggle('is-active', btn.dataset.key === page);
    });
    refs.scrollEl.scrollTop = 0;
    if (page === 'home') loadHome();
    else if (page === 'movements') loadMovements(false);
    else if (page === 'stock') loadStock(false);
    else if (page === 'workers') { mWorkers.detailId = null; loadWorkers(); }
    else if (page === 'manage') loadManage();
  }

  function refreshCurrent() {
    if (!app.user) return Promise.resolve();
    if (app.page === 'home') return loadHome();
    if (app.page === 'movements') return loadMovements(false);
    if (app.page === 'stock') return loadStock(false);
    if (app.page === 'workers') return mWorkers.detailId ? loadWorkerDetail(mWorkers.detailId) : loadWorkers();
    if (app.page === 'manage') return loadManage();
    return Promise.resolve();
  }

  function updateStamp() {
    if (!refs.stampSlot) return;
    dom.clear(refs.stampSlot).appendChild(C.refreshStamp({
      at: store.getLastUpdatedAt(),
      refreshing: app.refreshing,
      error: !!app.error,
      label: '最后刷新',
      compact: true
    }));
  }

  function setHeader(title, sub) {
    if (refs.titleEl) refs.titleEl.textContent = title;
    if (refs.subEl) refs.subEl.textContent = sub || '';
  }

  /* ================= 公共渲染 ================= */

  function errorBanner() {
    if (!app.error) return null;
    const err = app.error;
    if (err.code === 'UNAUTHORIZED') {
      return C.banner({
        tone: 'danger',
        title: '登录已过期',
        message: '请重新登录后再查看。',
        actions: [{
          label: '重新登录',
          tone: 'primary',
          onClick: function () {
            app.returnPage = app.page;
            store.logout();
            app.user = null;
            renderLogin('登录已过期，请重新登录。');
          }
        }]
      });
    }
    if (err.code === 'NETWORK_ERROR') {
      return C.banner({
        tone: 'danger',
        title: '网络不可用',
        message: '请检查网络后重试；手机端不做离线缓存。',
        actions: [{ label: '重试', onClick: refreshCurrent }]
      });
    }
    return C.banner({
      tone: 'danger',
      title: '加载失败',
      message: err.message,
      actions: [{ label: '重试', onClick: refreshCurrent }]
    });
  }

  function loadingBlock(text) {
    return h('div', { class: 'loading' }, [h('span', { class: 'spinner' }), text || '加载中…']);
  }

  /* ================= 首页 ================= */

  async function loadHome() {
    const myTicket = ++ticket;
    app.page = 'home';
    setHeader('首页', '今日入库与出库汇总');
    app.refreshing = true;
    app.loading = true;
    updateStamp();
    paintHome(null);

    let stats;
    try {
      stats = await store.statsToday();
      app.error = null;
    } catch (err) {
      if (myTicket !== ticket) return;
      app.error = err;
      app.refreshing = false;
      app.loading = false;
      updateStamp();
      paintHome(null);
      return;
    }
    if (myTicket !== ticket) return;
    app.refreshing = false;
    app.loading = false;
    updateStamp();
    paintHome(stats);
  }

  function paintHome(stats) {
    dom.clear(refs.pageEl);
    const banner = errorBanner();
    if (banner) refs.pageEl.appendChild(banner);

    if (!stats) {
      refs.pageEl.appendChild(app.loading ? loadingBlock() : h('div'));
      return;
    }

    refs.pageEl.appendChild(h('div', { class: 'm-home' }, [
      h('div', { class: 'm-home__date' }, [icon('calendar', 13), dom.dateFullCN(new Date())]),
      C.statCard({
        direction: 'in',
        variant: 'mobile',
        recordCount: stats.in.recordCount,
        quantity: stats.in.quantity,
        weightKg: stats.in.weightKg
      }),
      C.statCard({
        direction: 'out',
        variant: 'mobile',
        recordCount: stats.out.recordCount,
        quantity: stats.out.quantity,
        weightKg: stats.out.weightKg
      }),
      h('div', { class: 'm-home__foot' }, [
        icon('info', 13),
        '数据来自云端，打开、回到前台或下拉刷新时重新请求；手机端只读，不提供写入口。'
      ])
    ]));
  }

  /* ================= 流水 ================= */

  async function loadMovements(append) {
    const myTicket = ++ticket;
    app.page = 'movements';
    setHeader('流水', '只读 · 按日期倒序');
    if (!append) {
      movements.page = 1;
      movements.items = [];
    }
    app.refreshing = true;
    app.loading = !append;
    app.error = null;
    updateStamp();
    paintMovements(append);

    let data;
    try {
      data = await store.listMovements({
        keyword: movements.keyword,
        direction: movements.direction,
        from: movements.from,
        to: movements.to,
        page: movements.page,
        pageSize: movements.pageSize
      });
    } catch (err) {
      if (myTicket !== ticket) return;
      app.error = err;
      app.loading = false;
      app.refreshing = false;
      updateStamp();
      paintMovements(append);
      return;
    }
    if (myTicket !== ticket) return;

    movements.total = data.total;
    movements.items = append ? movements.items.concat(data.items) : data.items;
    app.error = null;
    app.loading = false;
    app.refreshing = false;
    updateStamp();
    paintMovements(append);
  }

  function paintMovements() {
    dom.clear(refs.pageEl);

    const banner = errorBanner();
    if (banner) refs.pageEl.appendChild(banner);

    refs.pageEl.appendChild(C.searchBar({
      variant: 'mobile',
      fields: ['keyword', 'direction', 'from', 'to'],
      keyword: movements.keyword,
      direction: movements.direction,
      from: movements.from,
      to: movements.to,
      placeholder: '搜索物料、职工或去向',
      onSubmit: function (values) {
        movements.keyword = values.keyword;
        movements.direction = values.direction;
        movements.from = values.from || '';
        movements.to = values.to || '';
        loadMovements(false);
      },
      onReset: function () {
        movements.keyword = '';
        movements.direction = '';
        movements.from = '';
        movements.to = '';
        loadMovements(false);
      }
    }));

    refs.pageEl.appendChild(exportEntry('movements'));

    if (app.loading && !movements.items.length) {
      refs.pageEl.appendChild(loadingBlock());
      return;
    }

    if (!movements.items.length) {
      const filtered = !!(movements.keyword || movements.direction || movements.from || movements.to);
      refs.pageEl.appendChild(C.emptyState({
        title: filtered ? '没有符合条件的流水' : '暂无流水记录',
        description: filtered ? '试试更换关键字、日期区间或选择「全部」。' : '电脑端录入入库或出库后，这里会显示最新记录。'
      }));
      maybeOpenBootExport();
      return;
    }

    refs.pageEl.appendChild(C.movementList({
      items: movements.items,
      total: movements.total,
      hasMore: movements.items.length < movements.total,
      loadingMore: false,
      onLoadMore: function () {
        movements.page = Math.floor(movements.items.length / movements.pageSize) + 1;
        loadMovements(true);
      }
    }));
    maybeOpenBootExport();
  }

  /* ================= 导出 Excel（时间段 / 仅演示预览）：流水表 与 职工产量 ================= */

  const EXPORT_MODES = {
    movements: {
      entryTitle: '导出流水表 Excel',
      entryText: '默认本月 1 日至今天，可改时间段；导出全部入库与出库明细，不受筛选/分页影响',
      entryNote: '生成新 .xlsx，不覆盖原表 · 不写职工姓名',
      title: '导出流水表到 Excel',
      fileName: function (range) {
        return '简易出入库表-' + (range.from === range.to ? range.from : range.from + '_至_' + range.to) + '.xlsx';
      },
      confirmTitle: '确认导出流水表',
      rangeText: '所选时间段内全部入库与出库流水，不受当前列表筛选影响',
      structureText: '原表 10 张工作表，明细表 9 列：日期 / 编号 / 商品名称 / 单价 / 入库 / 出库 / 备注 / 入库重量 / 出库重量'
    },
    workers: {
      entryTitle: '导出职工产量 Excel',
      entryText: '默认本月 1 日至今天，可改时间段；按职工、规格、数量、重量生成产量统计',
      entryNote: '首表产量汇总 + 每位职工一张明细表 · 仅统计入库',
      title: '导出职工产量到 Excel',
      fileName: function (range) {
        return '职工产量统计-' + (range.from === range.to ? range.from : range.from + '_至_' + range.to) + '.xlsx';
      },
      confirmTitle: '确认导出职工产量',
      rangeText: '所选时间段内全部入库生产记录，不受当前列表筛选影响',
      structureText: 'Sheet 1「产量汇总」：职工 | 规格 | 数量(件) | 重量(吨)（含个人小计与全厂总计）；Sheet 2..N 按每位职工独立建表'
    }
  };

  const EXPORT_PRESETS = [
    { key: 'today', label: '今天' },
    { key: 'last7', label: '近 7 天' },
    { key: 'month', label: '本月' },
    { key: 'lastMonth', label: '上月' }
  ];

  function exportEntry(mode) {
    const copy = EXPORT_MODES[mode];
    return h('div', { class: 'm-export-entry' }, [
      h('button', {
        class: 'm-export-entry__btn',
        type: 'button',
        'aria-label': mode === 'workers' ? '导出职工产量 Excel' : '导出流水表到 Excel',
        onClick: function () { openExportPreview(mode); }
      }, [
        h('span', { class: 'm-export-entry__ic' }, icon('doc', 17)),
        h('span', { class: 'm-export-entry__text' }, [
          h('strong', null, [icon('doc', 13), copy.entryTitle]),
          h('span', null, copy.entryText)
        ]),
        icon('chevronRight', 15)
      ]),
      h('div', { class: 'm-export-entry__note' }, copy.entryNote)
    ]);
  }

  function maybeOpenBootExport() {
    if (!pendingExport || app.page !== 'movements' || app.loading || app.error) return;
    pendingExport = false;
    openExportPreview('movements');
  }

  function exportRangeLabel(range) {
    if (!range.to || range.from === range.to) return range.from;
    return range.from + ' 至 ' + range.to;
  }

  function exportSection(title, children) {
    return h('div', { class: 'm-export-sec' }, [h('div', { class: 'm-export-sec__title' }, title)].concat(children));
  }

  function exportRow(label, value, badge, tone) {
    return h('div', { class: 'm-export-kv' }, [
      h('span', { class: 'm-export-kv__label' }, label),
      h('span', { class: 'm-export-kv__value' }, value),
      badge ? h('span', { class: 'm-export-badge' + (tone ? ' is-' + tone : '') }, badge) : null
    ]);
  }

  function exportMapRow(field, column, status, tone, hint) {
    return h('div', { class: 'm-export-map__row' }, [
      h('div', { class: 'm-export-map__pair' }, [
        h('span', null, field),
        h('span', { class: 'm-export-map__arrow' }, '→'),
        h('span', null, column)
      ]),
      h('span', { class: 'm-export-badge is-' + tone }, status),
      hint ? h('div', { class: 'm-export-map__hint' }, hint) : null
    ]);
  }

  function exportMappingRows(mode) {
    if (mode === 'workers') {
      return [
        exportMapRow('产量汇总', '职工 | 规格 | 数量 | 重量', '写入', 'ok', '每人一段，末行为个人小计'),
        exportMapRow('全厂总计', '汇总表最后一行', '写入', 'ok'),
        exportMapRow('职工明细表', '日期 | 职工 | 规格 | 数量 | 重量', '写入', 'ok', '每位职工一张表，末尾个人合计'),
        exportMapRow('出库记录', '不计入', '不写入', 'muted', '产量只统计入库'),
        exportMapRow('已删除流水', '不计入', '不写入', 'muted')
      ];
    }
    return [
      exportMapRow('日期', '日期', '写入', 'ok'),
      exportMapRow('商品名称', '商品名称', '写入', 'ok'),
      exportMapRow('入库数量', '入库', '写入', 'ok'),
      exportMapRow('出库数量', '出库', '写入', 'ok'),
      exportMapRow('入库重量', '入库重量', '写入', 'ok'),
      exportMapRow('出库重量', '出库重量', '写入', 'ok'),
      exportMapRow('职工姓名 / 创建人', '无对应列', '不写入', 'muted', '职工信息只用于筛选与云端产量统计'),
      exportMapRow('出库去向', '无对应列', '不写入', 'muted', '现有明细表没有对应列'),
      exportMapRow('编号 / 单价 / 备注', 'B / D / G', '不写入', 'muted', '保持原结构，本轮不生成这些值')
    ];
  }

  function exportDateRow(state, onChangeField, disabled) {
    function dateInput(field, label) {
      return h('input', {
        class: 'm-export-date' + (state.invalid && (field === 'from' || field === 'to') ? ' is-invalid' : ''),
        type: 'date',
        value: state.range[field],
        'aria-label': label,
        disabled: disabled,
        onChange: function (ev) {
          const next = ev.target.value;
          if (!dom.isValidDateISO(next)) {
            ev.target.value = state.range[field];
            return;
          }
          onChangeField(field, next);
        }
      });
    }
    return h('div', { class: 'm-export-range' }, [
      h('div', { class: 'm-export-daterow' }, [
        h('span', { class: 'm-export-range__label' }, '开始'),
        dateInput('from', '导出开始日期')
      ]),
      h('div', { class: 'm-export-daterow' }, [
        h('span', { class: 'm-export-range__label' }, '结束'),
        dateInput('to', '导出结束日期')
      ])
    ]);
  }

  function exportPresetRow(state, onPreset, disabled) {
    return h('div', { class: 'm-export-presets' }, EXPORT_PRESETS.map(function (preset) {
      return h('button', {
        class: 'm-export-preset' + (state.preset === preset.key ? ' is-active' : ''),
        type: 'button',
        disabled: disabled,
        'aria-pressed': String(state.preset === preset.key),
        onClick: function () { onPreset(preset.key); }
      }, preset.label);
    }));
  }

  function exportPreviewBody(mode, state, handlers) {
    const copy = EXPORT_MODES[mode];
    const isWorkers = mode === 'workers';
    let countText;
    let countBadge;
    let countTone = 'ok';
    let rangeNote;
    if (state.loading) {
      countText = isWorkers ? '正在汇总职工产量…' : '正在统计时间段流水…';
      countBadge = '读取中';
      countTone = 'muted';
      rangeNote = '正在读取 ' + exportRangeLabel(state.range) + ' 的记录，与列表筛选无关。';
    } else if (state.error) {
      countText = '统计失败';
      countBadge = '未取到';
      countTone = 'pending';
      rangeNote = state.error;
    } else if (state.total === 0) {
      countText = '0 条';
      countBadge = '空表';
      countTone = 'pending';
      rangeNote = isWorkers
        ? '该时间段没有入库生产记录，正式导出会生成含提示的空汇总表。'
        : '该时间段没有流水，正式导出会生成仅含表头的有效 .xlsx。';
    } else {
      countText = '共 ' + state.total + ' 条';
      countBadge = '时间段全部';
      rangeNote = isWorkers
        ? '产量只统计入库记录，不含出库；不受列表筛选或「加载更多」影响。'
        : '导出不受关键字、方向、职工、日期筛选或「加载更多」影响。';
    }

    return h('div', { class: 'm-export' }, [
      h('div', { class: 'm-export-callout' }, [
        icon('info', 14),
        h('div', null, [
          h('strong', null, '演示预览，不执行真实导出'),
          h('div', null, '不联网、不读写真实 Excel、不创建或下载文件；正式导出按所选时间段生成新工作簿。')
        ])
      ]),
      exportSection('统计时间段', [
        exportDateRow(state, handlers.onField, state.loading),
        exportPresetRow(state, handlers.onPreset, state.loading),
        state.invalid
          ? h('p', { class: 'm-export-note m-export-note--err' }, '开始日期不能晚于结束日期')
          : h('p', { class: 'm-export-note' },
            '默认本月 1 日至今天（Asia/Shanghai）；快捷按钮可一键切换今天 / 近 7 天 / 本月 / 上月。')
      ]),
      exportSection('导出范围', isWorkers
        ? [
          exportRow('涉及职工', state.workerCount === null ? '—' : state.workerCount + ' 名'),
          exportRow('入库条数', countText, countBadge, countTone),
          exportRow('统计口径', '仅入库，出库不计入'),
          exportRow('列表筛选', '不参与'),
          h('p', { class: 'm-export-note' }, rangeNote)
        ]
        : [
          exportRow('记录数', countText, countBadge, countTone),
          exportRow('数据范围', '时间段内全部有效入库 / 出库'),
          exportRow('列表筛选', '不参与'),
          exportRow('分页', '不参与，导出时间段全量'),
          h('p', { class: 'm-export-note' }, rangeNote)
        ]),
      exportSection('目标工作簿（生成新文件）', [
        exportRow('新文件名', copy.fileName(state.range), '新建', 'ok'),
        exportRow('工作簿结构', copy.structureText),
        exportRow('原文件', isWorkers ? '不改动、不覆盖' : '简易出入库表(1).xlsx', '不覆盖', 'ok'),
        h('p', { class: 'm-export-note' },
          '保存位置由系统分享/保存面板选择；同名文件会另取新名而不是覆盖。')
      ]),
      exportSection('字段映射', exportMappingRows(mode)),
      isWorkers
        ? h('div', { class: 'm-export-guard' }, [
          icon('shield', 14),
          h('div', null, [
            h('strong', null, '按职工拆分工作表'),
            h('div', null, '职工人数随所选时间段内实际有产量的职工数量变化；改名单不回写历史记录。')
          ])
        ])
        : h('div', { class: 'm-export-warn' }, [
          icon('alert', 14),
          h('div', null, [
            h('strong', null, '不写职工姓名'),
            h('div', null, '任何列都不写入职工姓名或创建人姓名；职工信息只用于筛选和云端产量统计。')
          ])
        ])
    ]);
  }

  function openExportPreview(mode) {
    const kind = mode === 'workers' ? 'workers' : 'movements';
    if (kind === 'movements' && app.page !== 'movements') return;
    if (kind === 'workers' && app.page !== 'workers') return;

    const copy = EXPORT_MODES[kind];
    const initial = dom.rangePresetISO('month', dom.dateISOShanghai());
    const state = {
      range: { from: initial.from, to: initial.to },
      preset: 'month',
      total: null,
      workerCount: null,
      loading: true,
      error: '',
      invalid: false
    };
    let bodyEl = null;
    let loadTicket = 0;

    function paint() {
      if (!bodyEl) return;
      dom.clear(bodyEl).appendChild(exportPreviewBody(kind, state, {
        onField: changeField,
        onPreset: applyPreset
      }));
    }

    function load() {
      const myTicket = ++loadTicket;
      state.loading = true;
      state.total = null;
      state.workerCount = null;
      state.error = '';
      state.invalid = false;
      paint();
      const from = state.range.from;
      const to = state.range.to;
      const task = kind === 'workers'
        ? store.workerProductionSummary({ from: from, to: to }).then(function (data) {
          if (myTicket !== loadTicket) return;
          state.total = data.recordCount;
          state.workerCount = data.workerCount;
          state.loading = false;
          paint();
        })
        : store.listMovements({ from: from, to: to, page: 1, pageSize: 20 }).then(function (data) {
          if (myTicket !== loadTicket) return;
          state.total = data.total;
          state.loading = false;
          paint();
        });
      task.catch(function (err) {
        if (myTicket !== loadTicket) return;
        let message = err.message || '无法读取该时间段的记录，请重试。';
        if (err.code === 'NETWORK_ERROR') message = '网络不可用，无法统计该时间段的记录。';
        if (err.code === 'UNAUTHORIZED') message = '登录已过期，请关闭预览后重新登录。';
        state.loading = false;
        state.error = message;
        paint();
      });
    }

    function checkOrder() {
      state.invalid = state.range.from > state.range.to;
      return !state.invalid;
    }

    function changeField(field, value) {
      if (!dom.isValidDateISO(value)) { paint(); return; }
      state.range[field] = value;
      state.preset = '';
      if (!checkOrder()) {
        state.loading = false;
        state.total = null;
        state.workerCount = null;
        state.error = '';
        paint();
        return;
      }
      load();
    }

    function applyPreset(key) {
      const next = dom.rangePresetISO(key, dom.dateISOShanghai());
      state.range = { from: next.from, to: next.to };
      state.preset = key;
      load();
    }

    C.modal.open(overlay, {
      title: copy.title,
      headIcon: 'doc',
      width: '336px',
      body: function (host) {
        bodyEl = h('div', null);
        host.appendChild(bodyEl);
        paint();
        load();
      },
      actions: [
        { label: '取消', tone: 'ghost', onClick: function (close) { close(); } },
        {
          label: '下一步 · 确认',
          tone: 'primary',
          onClick: function (close) {
            if (state.loading || state.error || state.total === null || state.invalid) return;
            close();
            openExportConfirm(kind, { range: { from: state.range.from, to: state.range.to }, total: state.total, workerCount: state.workerCount });
          }
        }
      ],
      onClose: function () { loadTicket += 1; }
    });
  }

  function openExportConfirm(mode, snapshot) {
    const copy = EXPORT_MODES[mode];
    const fileName = copy.fileName(snapshot.range);
    const isWorkers = mode === 'workers';
    const label = exportRangeLabel(snapshot.range);
    C.modal.open(overlay, {
      title: copy.confirmTitle + '？',
      headIcon: 'doc',
      width: '320px',
      message: '仅演示确认流程：本步骤不会创建、覆盖或下载文件。',
      details: [
        { label: '统计时间段', value: label },
        { label: '导出范围', value: copy.rangeText },
        {
          label: '记录数',
          value: snapshot.total === 0
            ? '0 条（生成空表）'
            : (isWorkers
              ? snapshot.workerCount + ' 名职工 · ' + snapshot.total + ' 条入库记录'
              : '共 ' + snapshot.total + ' 条')
        },
        { label: '新文件', value: fileName },
        { label: '保存方式', value: '系统分享/保存面板选择位置，不覆盖原表' }
      ],
      note: copy.structureText,
      actions: [
        {
          label: '返回预览',
          tone: 'ghost',
          onClick: function (close) {
            close();
            openExportPreview(mode);
          }
        },
        {
          label: '确认导出（演示）',
          tone: 'primary',
          onClick: function (close) {
            close();
            toast(snapshot.total === 0
              ? '演示完成：已模拟生成空表 ' + fileName + '，未写入或下载文件'
              : '演示完成：已模拟生成 ' + fileName + '（' + snapshot.total + ' 条），未写入或下载文件');
          }
        }
      ]
    });
  }

  /* ================= 结存 ================= */

  async function loadStock(append) {
    const myTicket = ++ticket;
    app.page = 'stock';
    setHeader('结存', '按物料名称汇总');
    if (!append) {
      stocks.page = 1;
      stocks.items = [];
    }
    app.refreshing = true;
    app.loading = !append;
    app.error = null;
    updateStamp();
    paintStock();

    let data;
    try {
      data = await store.listStock({
        keyword: stocks.keyword,
        from: stocks.from,
        to: stocks.to,
        page: stocks.page,
        pageSize: stocks.pageSize
      });
    } catch (err) {
      if (myTicket !== ticket) return;
      app.error = err;
      app.loading = false;
      app.refreshing = false;
      updateStamp();
      paintStock();
      return;
    }
    if (myTicket !== ticket) return;

    stocks.total = data.total;
    stocks.items = append ? stocks.items.concat(data.items) : data.items;
    app.error = null;
    app.loading = false;
    app.refreshing = false;
    updateStamp();
    paintStock();
  }

  function paintStock() {
    dom.clear(refs.pageEl);

    const banner = errorBanner();
    if (banner) refs.pageEl.appendChild(banner);

    refs.pageEl.appendChild(C.searchBar({
      variant: 'mobile',
      fields: ['keyword', 'from', 'to'],
      keyword: stocks.keyword,
      from: stocks.from,
      to: stocks.to,
      placeholder: '搜索物料名称',
      onSubmit: function (values) {
        stocks.keyword = values.keyword;
        stocks.from = values.from || '';
        stocks.to = values.to || '';
        loadStock(false);
      },
      onReset: function () {
        stocks.keyword = '';
        stocks.from = '';
        stocks.to = '';
        loadStock(false);
      }
    }));

    if (app.loading && !stocks.items.length) {
      refs.pageEl.appendChild(loadingBlock());
      return;
    }

    if (!stocks.items.length) {
      const filtered = !!(stocks.keyword || stocks.from || stocks.to);
      refs.pageEl.appendChild(C.emptyState({
        title: filtered ? '没有匹配的物料结存' : '暂无结存数据',
        description: filtered ? '试试更换关键字或调整日期区间。' : '电脑端录入入库流水后，这里按物料名称显示结存。'
      }));
      return;
    }

    refs.pageEl.appendChild(C.stockTable({
      variant: 'mobile',
      items: stocks.items,
      total: stocks.total,
      hasMore: stocks.items.length < stocks.total,
      onLoadMore: function () {
        stocks.page = Math.floor(stocks.items.length / stocks.pageSize) + 1;
        loadStock(true);
      }
    }));
  }

  /* ================= 职工（列表 + 入库产量详情） ================= */

  function toast(message, tone) {
    C.toast(toastLayer, { message: message, tone: tone || 'success' });
  }

  function openCallWorkerConfirm(worker) {
    if (!worker || !worker.phone) return;
    C.modal.open(overlay, {
      title: '是否拨打电话？',
      headIcon: 'phone',
      width: '320px',
      message: '确认后将调起 Android 系统拨号界面，由系统确认后呼出。',
      details: [
        { label: '职工', value: worker.name + ' (#' + worker.id + ')' },
        { label: '电话号码', value: worker.phone }
      ],
      note: 'Android 端通过 tel: / Intent.ACTION_DIAL 调起系统拨号盘，无需额外申请通话权限。',
      actions: [
        { label: '取消', tone: 'ghost', onClick: function (close) { close(); } },
        {
          label: '拨打',
          tone: 'primary',
          onClick: function (close) {
            close();
            toast('已调起系统拨号：' + worker.phone);
          }
        }
      ]
    });
  }

  function renderPhoneRow(label, worker) {
    if (!worker || !worker.phone) {
      return h('div', { class: 'm-worker-card__meta-row' }, label + '—');
    }
    return h('div', { class: 'm-worker-card__meta-row' }, [
      h('span', null, label),
      h('button', {
        class: 'm-phone-link',
        type: 'button',
        'aria-label': '拨打 ' + worker.name + ' 电话 ' + worker.phone,
        onClick: function (ev) {
          ev.stopPropagation();
          openCallWorkerConfirm(worker);
        }
      }, [
        icon('phone', 12),
        h('span', null, worker.phone),
        h('span', { class: 'm-phone-link__hint' }, '拨打')
      ])
    ]);
  }

  function rangeForPreset(preset) {
    const now = new Date();
    if (preset === 'month') {
      const start = new Date(now.getFullYear(), now.getMonth(), 1);
      return { from: dom.dateISO(start), to: dom.dateISO(now) };
    }
    if (preset === '30d') {
      const start = new Date(now.getTime() - 29 * 86400000);
      return { from: dom.dateISO(start), to: dom.dateISO(now) };
    }
    return { from: '', to: '' };
  }

  async function loadWorkers() {
    const myTicket = ++ticket;
    app.page = 'workers';
    setHeader('职工', '浏览在厂/离厂职工 · 维护职工与产量');
    app.refreshing = true;
    app.loading = true;
    app.error = null;
    updateStamp();
    paintWorkers();

    let list;
    try {
      list = await store.listWorkers({
        keyword: mWorkers.keyword,
        includeInactive: mWorkers.includeInactive
      });
    } catch (err) {
      if (myTicket !== ticket) return;
      app.error = err;
      app.loading = false;
      app.refreshing = false;
      updateStamp();
      paintWorkers();
      return;
    }
    if (myTicket !== ticket) return;
    mWorkers.list = list;
    app.loading = false;
    app.refreshing = false;
    updateStamp();
    paintWorkers();
  }

  function paintWorkers() {
    dom.clear(refs.pageEl);
    const banner = errorBanner();
    if (banner) refs.pageEl.appendChild(banner);

    const kwInput = h('input', {
      class: 'input',
      type: 'search',
      value: mWorkers.keyword,
      placeholder: '搜索职工姓名 / 编号 / 电话',
      onInput: function (ev) { mWorkers.keyword = ev.target.value; },
      onKeydown: function (ev) { if (ev.key === 'Enter') loadWorkers(); }
    });

    refs.pageEl.appendChild(h('div', { class: 'm-search' }, [
      h('div', { class: 'm-search__row' }, [
        h('div', { class: 'search-input', style: { flex: '1' } }, [icon('search'), kwInput]),
        h('button', { class: 'btn', type: 'button', onClick: loadWorkers }, '查'),
        h('button', { class: 'btn btn--primary', type: 'button', onClick: openMobileCreateWorker }, '+ 新增')
      ]),
      h('div', { class: 'm-seg' }, [
        h('button', {
          class: 'm-seg__btn' + (!mWorkers.includeInactive ? ' is-active' : ''),
          type: 'button',
          onClick: function () { mWorkers.includeInactive = false; loadWorkers(); }
        }, '仅在厂'),
        h('button', {
          class: 'm-seg__btn' + (mWorkers.includeInactive ? ' is-active' : ''),
          type: 'button',
          onClick: function () { mWorkers.includeInactive = true; loadWorkers(); }
        }, '含已离厂')
      ])
    ]));

    /* 职工列表页（非单人详情视图）的产量导出入口 */
    refs.pageEl.appendChild(exportEntry('workers'));

    if (app.loading && !mWorkers.list.length) {
      refs.pageEl.appendChild(loadingBlock());
      return;
    }
    if (!mWorkers.list.length) {
      refs.pageEl.appendChild(C.emptyState({ title: '暂无职工', description: '点击右上角「+ 新增」添加在厂职工。' }));
      maybeOpenBootWorkerExport();
      return;
    }

    mWorkers.list.forEach(function (w) {
      refs.pageEl.appendChild(h('div', { class: 'm-worker-card' }, [
        h('div', { class: 'm-worker-card__top' }, [
          h('div', null, [
            h('strong', null, w.name),
            h('span', { style: { fontSize: '12px', color: 'var(--ink-3)', marginLeft: '6px' } }, '#' + w.id)
          ]),
          h('span', { class: 'tag ' + (w.active ? 'tag--in' : 'tag--muted') }, w.active ? '在厂' : '已离厂')
        ]),
        h('div', { class: 'm-worker-card__meta' }, [
          renderPhoneRow('电话：', w),
          h('div', { class: 'm-worker-card__meta-row' }, '进厂时间：' + (w.joinedOn || '—'))
        ]),
        h('div', { class: 'm-worker-card__actions' }, [
          h('button', {
            class: 'btn btn--primary',
            type: 'button',
            onClick: function () { mWorkers.detailId = w.id; loadWorkerDetail(w.id); }
          }, '查看产量'),
          h('button', {
            class: 'btn btn--ghost',
            type: 'button',
            onClick: function () { openMobileRenameWorker(w); }
          }, '编辑'),
          h('button', {
            class: 'btn btn--ghost',
            type: 'button',
            onClick: async function () {
              try {
                if (w.active) {
                  await store.deleteWorker(w.id);
                  toast('已标记离厂');
                } else {
                  await store.updateWorker(w.id, { active: true });
                  toast('已恢复在厂');
                }
                loadWorkers();
              } catch (err) {
                toast(err.message, 'danger');
              }
            }
          }, w.active ? '离厂' : '恢复')
        ])
      ]));
    });

    maybeOpenBootWorkerExport();
  }

  function maybeOpenBootWorkerExport() {
    if (!pendingWorkerExport || app.page !== 'workers' || app.loading || app.error || mWorkers.detailId) return;
    pendingWorkerExport = false;
    openExportPreview('workers');
  }

  async function loadWorkerDetail(workerId) {
    const myTicket = ++ticket;
    app.page = 'workers';
    mWorkers.detailId = workerId;
    setHeader('职工产量', '入库产量统计（不含出库）');
    app.refreshing = true;
    app.loading = true;
    app.error = null;
    updateStamp();
    paintWorkerDetail();

    const range = rangeForPreset(mWorkers.rangePreset);
    let data;
    try {
      data = await store.getWorkerProduction(workerId, range);
    } catch (err) {
      if (myTicket !== ticket) return;
      app.error = err;
      app.loading = false;
      app.refreshing = false;
      updateStamp();
      paintWorkerDetail();
      return;
    }
    if (myTicket !== ticket) return;
    mWorkers.detail = data;
    app.loading = false;
    app.refreshing = false;
    updateStamp();
    paintWorkerDetail();
  }

  function paintWorkerDetail() {
    dom.clear(refs.pageEl);
    refs.pageEl.appendChild(h('button', {
      class: 'm-back-btn',
      type: 'button',
      onClick: function () { mWorkers.detailId = null; loadWorkers(); }
    }, [icon('chevronLeft', 15), '返回职工列表']));

    const banner = errorBanner();
    if (banner) refs.pageEl.appendChild(banner);

    refs.pageEl.appendChild(h('div', { class: 'm-pills' }, [
      { key: 'month', label: '本月' },
      { key: '30d', label: '近30天' },
      { key: 'all', label: '全部' }
    ].map(function (p) {
      return h('button', {
        class: 'm-pill' + (mWorkers.rangePreset === p.key ? ' is-active' : ''),
        type: 'button',
        onClick: function () {
          mWorkers.rangePreset = p.key;
          loadWorkerDetail(mWorkers.detailId);
        }
      }, p.label);
    })));

    if (app.loading && !mWorkers.detail) {
      refs.pageEl.appendChild(loadingBlock());
      return;
    }
    const d = mWorkers.detail;
    if (!d) return;

    refs.pageEl.appendChild(h('div', { class: 'm-section' }, [
      h('div', { class: 'm-section__title' }, [
        d.worker.name + ' (#' + d.worker.id + ')',
        h('span', { class: 'tag ' + (d.worker.active ? 'tag--in' : 'tag--muted') }, d.worker.active ? '在厂' : '已离厂')
      ]),
      h('div', { class: 'm-worker-card__meta', style: { marginTop: '0', marginBottom: '4px' } }, [
        renderPhoneRow('电话号码：', d.worker),
        h('div', { class: 'm-worker-card__meta-row' }, '进厂时间：' + (d.worker.joinedOn || '—'))
      ]),
      h('div', { style: { fontSize: '12px', color: 'var(--ink-2)' } },
        '入库产量统计（不含出库）：共 ' + d.totals.recordCount + ' 笔 · ' + P.dec.formatInt(d.totals.inQuantity) + ' 件 · ' + d.totals.inWeightKg + ' 吨')
    ]));

    refs.pageEl.appendChild(h('div', { class: 'm-section' }, [
      h('div', { class: 'm-section__title' }, '按成品规格汇总'),
      d.summary.length
        ? h('div', null, d.summary.map(function (s) {
          return h('div', { class: 'm-worker-card', style: { marginBottom: '6px' } }, [
            h('div', { class: 'm-worker-card__top' }, [
              h('strong', null, s.materialName),
              h('span', { style: { fontSize: '12px', color: 'var(--ink-3)' } }, s.recordCount + ' 笔')
            ]),
            h('div', { style: { fontSize: '12px', color: 'var(--ink-2)', marginTop: '4px' } },
              '入库 ' + P.dec.formatInt(s.inQuantity) + ' 件 / ' + s.inWeightKg + ' 吨')
          ]);
        }))
        : C.emptyState({ title: '暂无入库产量', description: '该时间区间内没有该职工的入库记录。' })
    ]));

    refs.pageEl.appendChild(h('div', { class: 'm-section' }, [
      h('div', { class: 'm-section__title' }, '入库明细（' + d.items.length + ' 条）'),
      d.items.length
        ? h('div', null, d.items.map(function (it) {
          return h('div', { style: { fontSize: '12px', padding: '6px 0', borderBottom: '1px solid var(--line)' } }, [
            h('div', { style: { display: 'flex', justifyContent: 'space-between' } }, [
              h('strong', null, it.materialName),
              h('span', { style: { color: 'var(--ink-3)' } }, it.occurredOn)
            ]),
            h('div', { style: { color: 'var(--ink-2)', marginTop: '2px' } }, P.dec.formatInt(it.quantity) + ' 件 · ' + it.weightKg + ' 吨')
          ]);
        }))
        : h('div', { style: { fontSize: '12px', color: 'var(--ink-3)' } }, '无明细')
    ]));
  }

  function openMobileCreateWorker() {
    const nameInput = h('input', { class: 'input', type: 'text', placeholder: '输入职工姓名（允许重名）' });
    const phoneInput = h('input', { class: 'input', type: 'tel', placeholder: '选填，例如：13800138001' });
    const joinedOnInput = h('input', { class: 'input', type: 'date', value: dom.dateISO(new Date()) });
    const errSlot = h('div', null);
    C.modal.open(overlay, {
      title: '新增职工',
      width: '320px',
      body: h('div', { class: 'form' }, [
        errSlot,
        h('div', { class: 'field' }, [h('label', { class: 'field__label' }, '职工姓名'), nameInput]),
        h('div', { class: 'field' }, [h('label', { class: 'field__label' }, '电话号码（选填）'), phoneInput]),
        h('div', { class: 'field' }, [h('label', { class: 'field__label' }, '进厂时间'), joinedOnInput])
      ]),
      actions: [
        { label: '取消', tone: 'ghost', onClick: function (close) { close(); } },
        {
          label: '保存',
          tone: 'primary',
          onClick: async function (close) {
            dom.clear(errSlot);
            try {
              const created = await store.createWorker({
                name: nameInput.value,
                phone: phoneInput.value,
                joinedOn: joinedOnInput.value
              });
              close();
              toast('已新增职工「' + created.name + '」');
              loadWorkers();
            } catch (err) {
              errSlot.appendChild(C.banner({ tone: 'danger', title: '保存失败', message: err.message }));
            }
          }
        }
      ]
    });
  }

  function openMobileRenameWorker(worker) {
    const nameInput = h('input', { class: 'input', type: 'text', value: worker.name });
    const phoneInput = h('input', { class: 'input', type: 'tel', value: worker.phone || '', placeholder: '选填，例如：13800138001' });
    const joinedOnInput = h('input', { class: 'input', type: 'date', value: worker.joinedOn || '' });
    const errSlot = h('div', null);
    C.modal.open(overlay, {
      title: '编辑职工',
      width: '320px',
      body: h('div', { class: 'form' }, [
        errSlot,
        h('div', { class: 'field' }, [h('label', { class: 'field__label' }, '职工姓名'), nameInput]),
        h('div', { class: 'field' }, [h('label', { class: 'field__label' }, '电话号码（选填）'), phoneInput]),
        h('div', { class: 'field' }, [h('label', { class: 'field__label' }, '进厂时间'), joinedOnInput])
      ]),
      actions: [
        { label: '取消', tone: 'ghost', onClick: function (close) { close(); } },
        {
          label: '保存',
          tone: 'primary',
          onClick: async function (close) {
            dom.clear(errSlot);
            try {
              await store.updateWorker(worker.id, {
                name: nameInput.value,
                phone: phoneInput.value,
                joinedOn: joinedOnInput.value
              });
              close();
              toast('职工信息已更新');
              loadWorkers();
            } catch (err) {
              errSlot.appendChild(C.banner({ tone: 'danger', title: '保存失败', message: err.message }));
            }
          }
        }
      ]
    });
  }

  /* ================= 老板管理页（账号 + 改密） ================= */

  async function loadManage() {
    const myTicket = ++ticket;
    app.page = 'manage';
    setHeader('管理', '当前账号 · 密码 · 用户角色');
    app.refreshing = true;
    app.loading = true;
    app.error = null;
    updateStamp();
    paintManage();

    let list;
    try {
      list = await store.listUsers();
    } catch (err) {
      if (myTicket !== ticket) return;
      app.error = err;
      app.loading = false;
      app.refreshing = false;
      updateStamp();
      paintManage();
      return;
    }
    if (myTicket !== ticket) return;
    mUsers.list = list;
    app.loading = false;
    app.refreshing = false;
    updateStamp();
    paintManage();
  }

  function paintManage() {
    dom.clear(refs.pageEl);
    const banner = errorBanner();
    if (banner) refs.pageEl.appendChild(banner);

    const u = app.user || { displayName: '—', username: '—', role: 'admin' };
    refs.pageEl.appendChild(h('div', { class: 'm-section' }, [
      h('div', { class: 'm-section__title' }, '当前账号'),
      h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px' } }, [
        icon('user', 15),
        h('div', { style: { flex: '1', minWidth: '0' } }, [
          h('div', { style: { fontSize: '14.5px', fontWeight: '600', color: 'var(--ink)' } }, u.displayName),
          h('div', { style: { fontSize: '11.5px', color: 'var(--ink-3)' } }, u.role === 'admin' ? '老板 admin' : '录入员 logger')
        ]),
        h('button', {
          class: 'btn btn--sm',
          type: 'button',
          onClick: function () {
            store.logout();
            app.user = null;
            renderLogin();
          }
        }, '退出登录')
      ])
    ]));

    /* 修改我的密码（与 ManageScreen.tsx 内联卡片 1:1 对齐） */
    const curPwd = h('input', { class: 'input', type: 'password', placeholder: '请输入原密码', 'aria-label': '原密码' });
    const newPwd = h('input', { class: 'input', type: 'password', placeholder: '至少 6 位', 'aria-label': '新密码' });
    const cfmPwd = h('input', { class: 'input', type: 'password', placeholder: '再次输入新密码', 'aria-label': '确认新密码' });
    const pwdErr = h('div', null);
    refs.pageEl.appendChild(h('div', { class: 'm-section' }, [
      h('div', { class: 'm-section__title' }, '修改我的密码'),
      h('div', { class: 'm-section__hint' }, '修改成功后需要重新登录，手机端不保留旧密码。'),
      h('div', { class: 'field' }, [h('label', { class: 'field__label' }, '原密码'), curPwd]),
      h('div', { class: 'field' }, [h('label', { class: 'field__label' }, '新密码（至少 6 位）'), newPwd]),
      h('div', { class: 'field' }, [h('label', { class: 'field__label' }, '确认新密码'), cfmPwd]),
      pwdErr,
      h('button', {
        class: 'btn btn--primary btn--block',
        type: 'button',
        onClick: async function () {
          dom.clear(pwdErr);
          if (!curPwd.value) {
            pwdErr.appendChild(C.banner({ tone: 'warn', title: '请输入原密码' }));
            return;
          }
          if (newPwd.value !== cfmPwd.value) {
            pwdErr.appendChild(C.banner({ tone: 'warn', title: '两次输入的新密码不一致' }));
            return;
          }
          try {
            await store.changePassword(curPwd.value, newPwd.value);
            app.user = null;
            renderLogin('密码已修改，请重新登录。');
          } catch (err) {
            pwdErr.appendChild(C.banner({ tone: 'danger', title: '修改失败', message: err.message }));
          }
        }
      }, '保存新密码')
    ]));

    const usersBox = h('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px' } }, [
      h('div', { class: 'm-section__title', style: { padding: '2px 0' } }, [
        '账号管理',
        h('button', { class: 'btn btn--sm btn--primary', type: 'button', onClick: openMobileCreateUser }, [icon('plus', 13), '新增录入员'])
      ])
    ]);

    if (app.loading && !mUsers.list.length) {
      usersBox.appendChild(loadingBlock());
    } else {
      mUsers.list.forEach(function (acc) {
        const isAdmin = acc.role === 'admin';
        const isSelf = acc.id === u.id;
        const cardActions = [
          h('button', {
            class: 'btn btn--sm',
            type: 'button',
            onClick: function () { openMobileResetPassword(acc); }
          }, '重置密码')
        ];
        if (!isAdmin) {
          cardActions.push(h('button', {
            class: 'btn btn--sm',
            type: 'button',
            onClick: async function () {
              try {
                const nextEnabled = !acc.enabled;
                await store.updateUser(acc.id, { enabled: nextEnabled });
                toast(acc.enabled ? '已停用' : '已启用');
                loadManage();
              } catch (err) {
                toast(err.message, 'danger');
              }
            }
          }, acc.enabled ? '停用' : '启用'));
          cardActions.push(h('button', {
            class: 'btn btn--sm btn--ghost',
            type: 'button',
            style: { color: 'var(--danger)' },
            onClick: function () { openMobileDeleteUser(acc); }
          }, '删除账号'));
        }
        usersBox.appendChild(h('div', { class: 'm-worker-card' }, [
          h('div', { class: 'm-worker-card__top' }, [
            h('div', null, [
              h('strong', null, acc.displayName),
              h('span', { style: { fontSize: '12px', color: 'var(--ink-3)', marginLeft: '6px' } }, acc.username)
            ]),
            h('span', { class: 'tag ' + (isAdmin ? 'tag--brand' : 'tag--muted') },
              isAdmin ? '老板 admin' : '录入员 logger')
          ]),
          h('div', { style: { display: 'flex', alignItems: 'center', gap: '7px', marginTop: '6px' } }, [
            h('span', { class: 'tag ' + (acc.enabled ? 'tag--in' : 'tag--danger') }, acc.enabled ? '启用' : '已停用'),
            isSelf ? h('span', { style: { fontSize: '11px', color: 'var(--ink-3)' } }, '当前登录账号') : null
          ]),
          h('div', { class: 'm-worker-card__actions' }, cardActions)
        ]));
      });
    }

    refs.pageEl.appendChild(usersBox);
  }

  function openMobileDeleteUser(acc) {
    C.modal.open(overlay, {
      title: '删除录入员「' + acc.username + '」？',
      tone: 'danger',
      width: '320px',
      message: '删除后该账号无法再登录，用户名将被释放；历史流水创建人保留。',
      actions: [
        { label: '取消', tone: 'ghost' },
        {
          label: '确认删除',
          tone: 'danger',
          onClick: async function (close) {
            try {
              await store.deleteUser(acc.id);
              close();
              toast('已删除账号「' + acc.username + '」');
              loadManage();
            } catch (err) {
              close();
              toast(err.message, 'danger');
            }
          }
        }
      ]
    });
  }

  function openMobileCreateUser() {
    const uname = h('input', { class: 'input', type: 'text', placeholder: '用户名（如 logger03）' });
    const dname = h('input', { class: 'input', type: 'text', placeholder: '显示名' });
    const pwd = h('input', { class: 'input', type: 'password', placeholder: '初始密码（≥6位）' });
    const errSlot = h('div', null);
    C.modal.open(overlay, {
      title: '新增录入员',
      width: '320px',
      body: h('div', { class: 'form' }, [
        errSlot,
        h('div', { class: 'field' }, [h('label', { class: 'field__label' }, '用户名'), uname]),
        h('div', { class: 'field' }, [h('label', { class: 'field__label' }, '显示名'), dname]),
        h('div', { class: 'field' }, [h('label', { class: 'field__label' }, '初始密码（≥6位）'), pwd]),
        h('div', { style: { fontSize: '11.5px', color: 'var(--ink-3)' } }, '角色固定为：录入员（logger）')
      ]),
      actions: [
        { label: '取消', tone: 'ghost' },
        {
          label: '创建',
          tone: 'primary',
          onClick: async function (close) {
            dom.clear(errSlot);
            try {
              await store.createUser({
                username: uname.value,
                displayName: dname.value,
                role: 'logger',
                password: pwd.value
              });
              close();
              toast('录入员账号已创建');
              loadManage();
            } catch (err) {
              errSlot.appendChild(C.banner({ tone: 'danger', title: '创建失败', message: err.message }));
            }
          }
        }
      ]
    });
  }

  function openMobileResetPassword(acc) {
    const pwd = h('input', { class: 'input', type: 'password', placeholder: '新密码（≥6位）' });
    const errSlot = h('div', null);
    C.modal.open(overlay, {
      title: '重置密码：' + acc.username,
      width: '320px',
      body: h('div', { class: 'form' }, [
        errSlot,
        h('div', { class: 'field' }, [h('label', { class: 'field__label' }, '新密码（≥6位）'), pwd])
      ]),
      actions: [
        { label: '取消', tone: 'ghost' },
        {
          label: '重置',
          tone: 'primary',
          onClick: async function (close) {
            dom.clear(errSlot);
            try {
              await store.resetUserPassword(acc.id, pwd.value);
              close();
              toast('密码已重置');
            } catch (err) {
              errSlot.appendChild(C.banner({ tone: 'danger', title: '重置失败', message: err.message }));
            }
          }
        }
      ]
    });
  }

  /* ================= 演示开关 ================= */

  function renderDemoPanel() {
    const flags = store.getDemo();
    dom.clear(demoSlot);
    demoSlot.appendChild(C.demoPanel({
      switches: [
        { key: 'empty', label: '空数据（列表 / 统计 / 结存）', checked: flags.empty },
        { key: 'offline', label: '断网（刷新失败）', checked: flags.offline },
        { key: 'tokenExpired', label: '登录过期（401）', checked: flags.tokenExpired }
      ],
      onToggle: function (key, value) {
        store.setDemo(key, value);
        if (app.user) refreshCurrent();
      },
      onReset: function () {
        store.reset();
        history.replaceState(null, '', location.pathname);
        location.reload();
      },
      hint: '下拉刷新：在手机屏幕内从顶部下拉；刷新中头部会显示「刷新中…」。'
    }));
  }

  /* ================= 启动 ================= */

  renderLogin();
  renderDemoPanel();
})(window.Proto);