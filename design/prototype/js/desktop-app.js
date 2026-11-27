/**
 * desktop-app —— Windows 桌面端页面组装
 * 职责：登录 / 首页 / 流水 / 结存四个视图的路由与组装，串起 store 与组件。
 *       页面自身不写取数逻辑，全部经 store；组件不直接访问 store。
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

  const winBody = document.getElementById('app');
  const overlay = document.getElementById('overlay');
  const overlay2 = document.getElementById('overlay2');
  const toastLayer = document.getElementById('toasts');
  const demoSlot = document.getElementById('demo-slot');

  const app = { user: null, page: 'login', resume: null };
  const movers = { keyword: '', direction: '', from: '', to: '', page: 1, pageSize: 6, total: 0 };
  const stocks = { keyword: '', page: 1, pageSize: 6, total: 0 };
  const boot = {
    page: params.get('page') || 'login',
    open: params.get('open') || '',
    demo: params.get('demo') || ''
  };

  let renderTicket = 0;
  let refs = {};
  /* 列表页壳：翻页/筛选只重绘列表体与分页器，不重建筛选条 */
  const listShells = { movements: null, stock: null };
  let demoBootApplied = false;

  /* ================= 公共小件 ================= */

  function toast(message, tone) {
    C.toast(toastLayer, { message: message, tone: tone || 'success' });
  }

  function loadingNode(text) {
    return h('div', { class: 'loading' }, [h('span', { class: 'spinner' }), text || '加载中…']);
  }

  function chrome(title, sub) {
    if (refs.titleEl) refs.titleEl.textContent = title;
    if (refs.subEl) refs.subEl.textContent = sub || '';
  }

  function updateStamp(extra) {
    if (!refs.stampSlot) return;
    const opts = extra || {};
    dom.clear(refs.stampSlot).appendChild(C.refreshStamp({
      at: store.getLastUpdatedAt(),
      refreshing: !!opts.refreshing,
      error: !!opts.error,
      label: '数据时间',
      onRefresh: refreshCurrent
    }));
  }

  function setBanner(options) {
    if (!refs.bannerSlot) return;
    dom.clear(refs.bannerSlot);
    if (!options) return;
    refs.bannerSlot.appendChild(C.banner(Object.assign({
      dismissible: true,
      onClose: function () { dom.clear(refs.bannerSlot); }
    }, options)));
  }

  function renderLoadError(err) {
    listShells.movements = null;
    listShells.stock = null;
    const actions = [];
    if (err.code === 'UNAUTHORIZED') {
      actions.push({
        label: '重新登录',
        tone: 'primary',
        onClick: function () {
          store.logout();
          app.user = null;
          renderLogin('登录已过期，请重新登录。');
        }
      });
    } else {
      actions.push({ label: '重试', onClick: refreshCurrent });
    }
    dom.clear(refs.viewEl).appendChild(C.banner({
      tone: 'danger',
      title: err.code === 'NETWORK_ERROR' ? '加载失败：网络不可用'
        : err.code === 'UNAUTHORIZED' ? '登录已过期' : '加载失败',
      message: err.message,
      actions: actions
    }));
    updateStamp({ error: true });
  }

  function handleWriteFailure(err) {
    const actions = [];
    const details = [];

    if (err.code === 'UNAUTHORIZED') {
      actions.push({
        label: '重新登录',
        tone: 'primary',
        onClick: function () {
          store.logout();
          app.user = null;
          renderLogin('登录已过期，请重新登录。');
        }
      });
    }
    if (err.code === 'NETWORK_ERROR') {
      actions.push({ label: '重试', onClick: refreshCurrent });
    }
    if (err.code === 'INSUFFICIENT_STOCK' && err.details) {
      details.push({
        label: '物料',
        value: err.details.materialName
      });
      details.push({
        label: '可用结存',
        value: err.details.quantityBalance + ' 件 / ' + err.details.weightBalance + ' 千克'
      });
      details.push({
        label: '预计结存',
        value: err.details.attemptedQuantityBalance + ' 件 / ' + err.details.attemptedWeightBalance + ' 千克'
      });
    }

    setBanner({
      tone: 'danger',
      title: err.code === 'INSUFFICIENT_STOCK' ? '结存不足，操作已回滚'
        : err.code === 'UNAUTHORIZED' ? '登录已过期，操作未执行'
          : err.code === 'NETWORK_ERROR' ? '网络不可用，操作未提交'
            : err.code === 'TIMEOUT' ? '请求超时，结果未知'
              : '操作失败',
      message: err.message,
      details: details,
      actions: actions
    });
    updateStamp({ error: true });
  }

  /* ================= 登录 ================= */

  function renderLogin(notice) {
    renderTicket += 1;
    app.page = 'login';
    dom.clear(winBody);

    const errorSlot = h('div', { class: 'login-error' });
    const busy = { value: false };

    const username = h('input', {
      class: 'input', type: 'text', value: 'editor01', autocomplete: 'username', 'aria-label': '用户名'
    });
    const password = h('input', {
      class: 'input', type: 'password', value: 'demo1234', autocomplete: 'current-password', 'aria-label': '密码'
    });
    const submit = h('button', {
      class: 'btn btn--primary btn--block login-box__submit', type: 'submit'
    }, '登录');

    async function doLogin(ev) {
      if (ev) ev.preventDefault();
      if (busy.value) return;
      busy.value = true;
      submit.disabled = true;
      submit.textContent = '登录中…';
      dom.clear(errorSlot);
      try {
        const res = await store.login(username.value, password.value);
        app.user = res.user;
        busy.value = false;
        afterLogin();
      } catch (err) {
        busy.value = false;
        submit.disabled = false;
        submit.textContent = '登录';
        errorSlot.appendChild(C.banner({
          tone: 'danger',
          title: '登录失败',
          message: err.code === 'NETWORK_ERROR' ? '网络不可用，无法登录。请检查网络后重试。' : err.message
        }));
      }
    }

    const form = h('form', { class: 'login-box__form', onSubmit: doLogin }, [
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
    ]);

    const view = h('div', { class: 'login' }, [
      h('div', { class: 'login-brand' }, [
        h('div', { class: 'login-brand__top' }, [
          h('div', { class: 'login-brand__mark' }, '入出库'),
          h('div', { class: 'login-brand__suite' }, 'FACTORY MATERIAL · DESKTOP')
        ]),
        h('div', { class: 'login-brand__mid' }, [
          h('h1', { class: 'login-brand__title' }, ['工厂物料', h('br'), '入出库管理']),
          h('p', { class: 'login-brand__desc' }, '录入员登录后新增、查询、修改、删除全厂出入库流水。数据以云端为唯一来源，同一工厂共用。'),
          h('div', { class: 'login-points' }, [
            h('div', { class: 'login-point' }, [icon('check', 14), '断网不保存，也不生成待发记录']),
            h('div', { class: 'login-point' }, [icon('check', 14), '出库前显示当前结存，超量由服务端拒绝']),
            h('div', { class: 'login-point' }, [icon('check', 14), '每条流水保留创建人与最后修改人'])
          ])
        ]),
        h('div', { class: 'login-brand__foot' }, [icon('info', 13), '原型演示环境 · 内置演示数据 · 非真实业务系统'])
      ]),
      h('div', { class: 'login-form' }, [
        h('div', { class: 'login-box' }, [
          h('div', { class: 'login-box__title' }, '登录'),
          h('p', { class: 'login-box__sub' }, '使用预建账号登录，不提供注册与找回密码。'),
          form,
          h('div', { class: 'login-demo' }, [
            '演示账号：',
            h('code', null, 'editor01'),
            ' / ',
            h('code', null, 'viewer01'),
            '，密码 ',
            h('code', null, 'demo1234'),
            h('br'),
            h('span', null, '桌面端使用录入员账号；查看员账号用于手机端。')
          ])
        ])
      ])
    ]);

    winBody.appendChild(view);
  }

  function afterLogin() {
    renderApp();
    applyBootDemo();
    renderDemoPanel();

    if (app.resume) {
      const resume = app.resume;
      app.resume = null;
      goto('movements');
      setTimeout(function () {
        openForm(resume);
        toast('已恢复上次填报内容，请核对后重新保存', 'info');
      }, 80);
      return;
    }

    const target = boot.open ? 'movements'
      : (boot.page && boot.page !== 'login' ? boot.page : 'home');
    goto(target);

    if (boot.open || boot.demo === 'newcode' || boot.demo === 'insufficient') {
      const intent = { open: boot.open, demo: boot.demo };
      boot.open = '';
      boot.demo = '';
      setTimeout(function () { runOpenIntent(intent); }, 120);
    }
  }

  function applyBootDemo() {
    if (demoBootApplied) return;
    demoBootApplied = true;
    const map = { empty: 'empty', offline: 'offline', '401': 'tokenExpired', timeout: 'timeout' };
    if (boot.demo && map[boot.demo]) store.setDemo(map[boot.demo], true);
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

  function runOpenIntent(intent) {
    const open = intent.open || '';

    /* demo 预填优先：index.html 的「预填超量出库 / 预填新物料」会同时带 open=create-* */
    if (intent.demo === 'newcode') {
      openForm({
        mode: 'create',
        direction: 'in',
        draft: {
          occurredOn: dom.dateISO(new Date()),
          materialName: '镀锌钢丝4.0',
          quantity: '20.000',
          weightKg: '60.000'
        }
      });
      return;
    }
    if (intent.demo === 'insufficient') {
      openForm({
        mode: 'create',
        direction: 'out',
        draft: {
          occurredOn: dom.dateISO(new Date()),
          materialName: '钢丝2.0',
          quantity: '10.000',
          weightKg: '0.500'
        }
      });
      return;
    }

    if (open === 'create-in') { openForm({ mode: 'create', direction: 'in' }); return; }
    if (open === 'create-out') { openForm({ mode: 'create', direction: 'out' }); return; }
    if (open.indexOf('edit:') === 0) {
      const record = store.movementById(open.slice(5));
      if (record) openForm({ mode: 'edit', record: record });
      return;
    }
    if (open.indexOf('delete:') === 0) {
      const record = store.movementById(open.slice(7));
      if (record) confirmDelete(record);
    }
  }

  /* ================= 应用外壳 ================= */

  function renderApp() {
    dom.clear(winBody);

    const navDefs = [
      { key: 'home', label: '首页', icon: 'home' },
      { key: 'movements', label: '流水', icon: 'list' },
      { key: 'stock', label: '结存', icon: 'box' }
    ];
    const navButtons = {};

    const nav = h('nav', { class: 'side-nav' }, navDefs.map(function (def) {
      const btn = h('button', {
        class: 'nav-item',
        type: 'button',
        onClick: function () { goto(def.key); }
      }, [icon(def.icon, 16), def.label]);
      navButtons[def.key] = btn;
      return btn;
    }));

    const user = app.user || { displayName: '—', role: 'editor' };
    const side = h('aside', { class: 'app-side' }, [
      h('div', { class: 'side-brand' }, [
        h('div', { class: 'side-brand__mark' }, '入出库'),
        h('div', null, [
          h('div', { class: 'side-brand__title' }, '工厂物料'),
          h('div', { class: 'side-brand__sub' }, '入出库管理')
        ])
      ]),
      nav,
      h('div', { class: 'side-foot' }, [
        h('div', { class: 'side-user' }, [
          h('span', { class: 'avatar' }, String(user.displayName).slice(0, 1)),
          h('div', null, [
            h('div', { class: 'side-user__name' }, user.displayName),
            h('div', { class: 'side-user__role' }, (user.role === 'editor' ? '录入员' : '查看员') + ' · ' + user.role)
          ])
        ]),
        h('button', {
          class: 'side-logout',
          type: 'button',
          onClick: function () {
            store.logout();
            app.user = null;
            renderLogin();
          }
        }, '退出登录'),
        h('div', { class: 'side-note' }, '演示数据 · 非真实业务数据')
      ])
    ]);

    const titleEl = h('h1', { class: 'page-title' }, '首页');
    const subEl = h('p', { class: 'page-sub' }, '');
    const stampSlot = h('div', null);
    const bannerSlot = h('div', { class: 'page-banner' });
    const viewEl = h('div', { class: 'app-content__view' });

    const main = h('div', { class: 'app-main' }, [
      h('header', { class: 'app-topbar' }, [
        h('div', null, [titleEl, subEl]),
        h('div', { class: 'topbar-right' }, [
          stampSlot,
          h('span', { class: 'topbar-divider' }),
          h('span', { class: 'chip' }, [icon('user', 13), user.displayName])
        ])
      ]),
      h('div', { class: 'app-content' }, [bannerSlot, viewEl])
    ]);

    winBody.appendChild(h('div', { class: 'app-shell' }, [side, main]));

    refs = {
      navButtons: navButtons,
      titleEl: titleEl,
      subEl: subEl,
      stampSlot: stampSlot,
      bannerSlot: bannerSlot,
      viewEl: viewEl
    };
    updateStamp();
  }

  function goto(page) {
    app.page = page;
    listShells.movements = null;
    listShells.stock = null;
    Object.keys(refs.navButtons || {}).forEach(function (key) {
      refs.navButtons[key].classList.toggle('is-active', key === page);
    });
    if (page === 'home') renderHome();
    else if (page === 'movements') renderMovements();
    else if (page === 'stock') renderStock();
  }

  function refreshCurrent() {
    if (!app.user) return;
    if (app.page === 'home') renderHome();
    else if (app.page === 'movements') renderMovements();
    else if (app.page === 'stock') renderStock();
  }

  /* ================= 首页 ================= */

  async function renderHome() {
    const ticket = ++renderTicket;
    chrome('首页', '今日入库 / 出库汇总 · 按 Asia/Shanghai 日期统计');
    dom.clear(refs.viewEl).appendChild(loadingNode());
    updateStamp();

    let stats;
    try {
      stats = await store.statsToday();
    } catch (err) {
      if (ticket !== renderTicket) return;
      renderLoadError(err);
      return;
    }
    if (ticket !== renderTicket || app.page !== 'home') return;

    const view = h('div', { class: 'home' }, [
      h('div', { class: 'home-head' }, [
        h('div', null, [
          h('div', { class: 'home-date' }, dom.dateFullCN(new Date())),
          h('p', { class: 'home-note' }, '数量单位固定为件，重量单位固定为千克；合计由服务端按 numeric 汇总，客户端不做浮点计算。')
        ]),
        h('div', { class: 'home-actions' }, [
          h('button', {
            class: 'btn btn--in',
            type: 'button',
            onClick: function () { openForm({ mode: 'create', direction: 'in' }); }
          }, [icon('plus', 14), '新增入库']),
          h('button', {
            class: 'btn btn--out',
            type: 'button',
            onClick: function () { openForm({ mode: 'create', direction: 'out' }); }
          }, [icon('plus', 14), '新增出库'])
        ])
      ]),
      h('div', { class: 'stat-grid' }, [
        C.statCard({
          direction: 'in',
          recordCount: stats.in.recordCount,
          quantity: stats.in.quantity,
          weightKg: stats.in.weightKg
        }),
        C.statCard({
          direction: 'out',
          recordCount: stats.out.recordCount,
          quantity: stats.out.quantity,
          weightKg: stats.out.weightKg
        })
      ]),
      h('div', { class: 'home-foot' }, [
        icon('info', 14),
        '数据来自云端：打开页面、切换页面或点「刷新」都会重新请求；断网时不保存，也不做离线缓存。'
      ])
    ]);

    dom.clear(refs.viewEl).appendChild(view);
    updateStamp();
  }

  /* ================= 流水 ================= */

  /* 页面壳只搭一次：翻页/筛选走 loadMovementsPage，筛选条不重建、不丢输入 */
  function movementsShell() {
    if (listShells.movements) return listShells.movements;

    const hintEl = h('span', { class: 'page-actions__hint' }, '');
    const bodySlot = h('div', null);
    const pagerSlot = h('div', null);

    const search = C.searchBar({
      keyword: movers.keyword,
      direction: movers.direction,
      from: movers.from,
      to: movers.to,
      onSubmit: function (values) {
        Object.assign(movers, values, { page: 1 });
        loadMovementsPage();
      },
      onReset: function () {
        Object.assign(movers, { keyword: '', direction: '', from: '', to: '', page: 1 });
        loadMovementsPage();
      }
    });

    const actions = h('div', { class: 'page-actions' }, [
      hintEl,
      h('span', { class: 'page-actions__spacer' }),
      h('button', {
        class: 'btn btn--in', type: 'button',
        onClick: function () { openForm({ mode: 'create', direction: 'in' }); }
      }, [icon('plus', 14), '新增入库']),
      h('button', {
        class: 'btn btn--out', type: 'button',
        onClick: function () { openForm({ mode: 'create', direction: 'out' }); }
      }, [icon('plus', 14), '新增出库'])
    ]);

    listShells.movements = {
      hintEl: hintEl,
      bodySlot: bodySlot,
      pagerSlot: pagerSlot,
      actions: actions,
      card: h('div', { class: 'card' }, [search, bodySlot, pagerSlot])
    };
    return listShells.movements;
  }

  async function renderMovements() {
    chrome('流水', '新增 / 查询 / 修改 / 删除全厂出入库流水');
    updateStamp();
    if (!listShells.movements) {
      const shell = movementsShell();
      dom.clear(refs.viewEl);
      refs.viewEl.appendChild(shell.actions);
      refs.viewEl.appendChild(shell.card);
    }
    await loadMovementsPage();
  }

  /* 按页取数：只请求并渲染当页（page/pageSize 交给 store，等价 GET /movements） */
  async function loadMovementsPage() {
    const shell = listShells.movements;
    if (!shell) return;
    const ticket = ++renderTicket;
    dom.clear(shell.bodySlot).appendChild(loadingNode());

    let data;
    try {
      data = await store.listMovements(movers);
    } catch (err) {
      if (ticket !== renderTicket) return;
      renderLoadError(err);
      return;
    }
    if (ticket !== renderTicket || app.page !== 'movements') return;

    movers.total = data.total;
    movers.page = data.page;
    shell.hintEl.textContent = '共 ' + data.total + ' 条流水 · 每页 ' + data.pageSize + ' 条';

    dom.clear(shell.bodySlot);
    if (!data.items.length) {
      const filtered = !!(movers.keyword || movers.direction || movers.from || movers.to);
      shell.bodySlot.appendChild(C.emptyState({
        title: filtered ? '没有符合条件的流水' : '暂无流水记录',
        description: filtered
          ? '试试更换关键字，或清空方向与日期筛选。'
          : '新增入库或出库后，记录会按日期倒序显示在这里。'
      }));
    } else {
      shell.bodySlot.appendChild(C.movementTable({
        items: data.items,
        onEdit: function (id) {
          const record = store.movementById(id);
          if (!record) {
            setBanner({ tone: 'danger', title: '记录不存在', message: '该记录可能已被删除，请刷新流水后重试。' });
            return;
          }
          openForm({ mode: 'edit', record: record });
        },
        onDelete: function (id) {
          const record = store.movementById(id);
          if (!record) {
            setBanner({ tone: 'danger', title: '记录不存在', message: '该记录可能已被删除，请刷新流水后重试。' });
            return;
          }
          confirmDelete(record);
        }
      }));
    }

    dom.clear(shell.pagerSlot);
    if (data.total > 0) {
      shell.pagerSlot.appendChild(C.pagination({
        page: data.page,
        pageSize: data.pageSize,
        total: data.total,
        onChange: function (page) { movers.page = page; loadMovementsPage(); }
      }));
    }
    updateStamp();
  }

  /* ================= 结存 ================= */

  function stocksShell() {
    if (listShells.stock) return listShells.stock;

    const bodySlot = h('div', null);
    const pagerSlot = h('div', null);

    const search = C.searchBar({
      keyword: stocks.keyword,
      fields: ['keyword'],
      onSubmit: function (values) {
        stocks.keyword = values.keyword;
        stocks.page = 1;
        loadStockPage();
      },
      onReset: function () {
        stocks.keyword = '';
        stocks.page = 1;
        loadStockPage();
      }
    });

    listShells.stock = {
      bodySlot: bodySlot,
      pagerSlot: pagerSlot,
      card: h('div', { class: 'card' }, [search, bodySlot, pagerSlot])
    };
    return listShells.stock;
  }

  async function renderStock() {
    chrome('结存', '按物料名称汇总累计入库 / 累计出库 / 当前结存');
    updateStamp();
    if (!listShells.stock) {
      dom.clear(refs.viewEl).appendChild(stocksShell().card);
    }
    await loadStockPage();
  }

  /* 按页取数：结存与流水同一套 page/pageSize 契约与翻页控件 */
  async function loadStockPage() {
    const shell = listShells.stock;
    if (!shell) return;
    const ticket = ++renderTicket;
    dom.clear(shell.bodySlot).appendChild(loadingNode());

    let data;
    try {
      data = await store.listStock(stocks);
    } catch (err) {
      if (ticket !== renderTicket) return;
      renderLoadError(err);
      return;
    }
    if (ticket !== renderTicket || app.page !== 'stock') return;

    stocks.total = data.total;
    stocks.page = data.page;

    dom.clear(shell.bodySlot);
    if (!data.items.length) {
      shell.bodySlot.appendChild(C.emptyState({
        title: stocks.keyword ? '没有匹配的物料结存' : '暂无结存数据',
        description: stocks.keyword
          ? '试试更换关键字，或清空搜索条件。'
          : '录入入库流水后，这里按物料名称显示累计入库、累计出库与当前结存。'
      }));
    } else {
      shell.bodySlot.appendChild(C.stockTable({ variant: 'desktop', items: data.items }));
    }

    dom.clear(shell.pagerSlot);
    if (data.total > 0) {
      shell.pagerSlot.appendChild(C.pagination({
        page: data.page,
        pageSize: data.pageSize,
        total: data.total,
        onChange: function (page) { stocks.page = page; loadStockPage(); }
      }));
    }
    updateStamp();
  }

  /* ================= 表单 ================= */

  function openForm(config) {
    const mode = config.mode || 'create';
    const record = config.record || null;
    const direction = config.direction || (record && record.direction) || 'in';
    const draft = config.draft || null;
    const label = direction === 'in' ? '入库' : '出库';

    let formApi = null;
    let handle = null;

    handle = C.modal.open(overlay, {
      title: mode === 'edit' ? '编辑流水' : '新增' + label,
      width: '780px',
      formMode: true,
      headIcon: mode === 'edit' ? 'edit' : (direction === 'in' ? 'arrowIn' : 'arrowOut'),
      body: function (host) {
        formApi = C.movementForm({
          mode: mode,
          direction: direction,
          draft: draft,
          record: record,
          quickMaterials: store.quickMaterials,
          searchMaterials: store.searchMaterials,
          isKnownMaterial: store.materialExists,
          ensureMaterial: confirmNewMaterial,
          resolveBalance: function (name) {
            /* 编辑态要扣掉本条流水，否则会拿「含本条」的结存当可出库量 */
            return store.balanceFor(name, mode === 'edit' && record ? record.id : null);
          },
          onSubmit: function (payload) {
            return mode === 'edit'
              ? store.updateMovement(record.id, payload)
              : store.createMovement(payload);
          },
          onError: function (err) {
            if (err.code === 'UNAUTHORIZED') {
              return {
                actions: [{
                  label: '重新登录',
                  tone: 'primary',
                  onClick: function () {
                    app.resume = {
                      mode: mode,
                      direction: direction,
                      record: record,
                      draft: formApi.getValue()
                    };
                    handle.close();
                    store.logout();
                    app.user = null;
                    renderLogin('登录已过期，请重新登录。登录后会回到刚才的表单。');
                  }
                }]
              };
            }
            if (err.code === 'TIMEOUT') {
              return {
                actions: [{
                  label: '核对流水',
                  tone: 'primary',
                  onClick: function () {
                    handle.close();
                    goto('movements');
                    setBanner({
                      tone: 'warn',
                      title: '上次保存结果未知',
                      message: '已刷新流水。请先核对该记录是否已存在，确认未保存后再重新录入。'
                    });
                  }
                }]
              };
            }
            return null;
          },
          onSaved: function (result) {
            if (result.intent === 'save') {
              handle.close();
              toast(mode === 'edit'
                ? '修改已保存，结存已更新'
                : (result.payload.direction === 'in' ? '入库已保存' : '出库已保存'));
              setBanner(null);
              refreshCurrent();
            } else {
              toast('已保存，可继续录入', 'success');
              setBanner(null);
              refreshCurrent();
            }
          },
          onCancel: function () { handle.close(); }
        });

        host.appendChild(formApi.el);
        setTimeout(function () { formApi.focusMaterial(); }, 30);
      }
    });

    return handle;
  }

  /* 新建物料确认：仅 editor；名称唯一；确认后写入物料主数据并加入候选。
     用 rejected promise 表示「无权限」，由表单在表单内展示；取消返回 null（表单据此停止保存）。 */
  function confirmNewMaterial(name) {
    if (!app.user || app.user.role !== 'editor') {
      const err = new Error('查看员账号不能新建物料。');
      err.code = 'FORBIDDEN';
      return Promise.reject(err);
    }
    return new Promise(function (resolve) {
      let settled = false;
      let pending = false;
      function finish(value) {
        if (settled) return;
        settled = true;
        resolve(value);
      }

      C.modal.open(overlay2, {
        title: '新建物料「' + name + '」？',
        tone: 'warn',
        message: '物料主数据里还没有这个名称。确认后按此名称新建物料，之后可直接在候选里选择。',
        details: [
          { label: '物料名称', value: name }
        ],
        note: '物料名称就是结存分组键，名称唯一；请与工厂 Excel「商品名称」保持一致。新建物料初始结存为 0。',
        actions: [
          {
            label: '返回修改',
            onClick: function (close) { finish(null); close(); }
          },
          {
            label: '确认新建',
            tone: 'primary',
            onClick: function (close) {
              pending = true;
              store.createMaterial(name).then(function (created) {
                pending = false;
                finish(created);
                close();
                toast('已新建物料「' + created + '」');
              }).catch(function (err) {
                pending = false;
                close();
                finish(null);
                handleWriteFailure(err);
              });
            }
          }
        ],
        onClose: function () { if (!pending) finish(null); }
      });
    });
  }

  function confirmDelete(record) {
    const after = store.balanceFor(record.materialName, record.id);
    const isIn = record.direction === 'in';

    C.modal.open(overlay, {
      title: '删除这条流水？',
      tone: 'danger',
      message: '删除后该记录不再计入结存，界面无法恢复。',
      details: [
        { label: '物料', value: record.materialName },
        { label: '日期', value: record.occurredOn },
        { label: isIn ? '入库数量' : '出库数量', value: record.quantity + ' 件' },
        { label: isIn ? '入库重量' : '出库重量', value: record.weightKg + ' 千克' },
        { label: '创建人', value: record.createdByName },
        { label: '删除后结存', value: after.quantity + ' 件 / ' + after.weightKg + ' 千克' }
      ],
      note: '若删除会导致任一结存为负，服务端会整体回滚并提示。',
      actions: [
        { label: '取消', tone: 'ghost' },
        {
          label: '确认删除',
          tone: 'danger',
          onClick: function (close) {
            close();
            doDelete(record);
          }
        }
      ]
    });
  }

  async function doDelete(record) {
    try {
      await store.deleteMovement(record.id);
      toast('已删除「' + record.materialName + '」这条流水');
      setBanner(null);
      refreshCurrent();
    } catch (err) {
      handleWriteFailure(err);
      refreshCurrent();
    }
  }

  /* ================= 演示开关 ================= */

  function renderDemoPanel() {
    const flags = store.getDemo();
    dom.clear(demoSlot);
    demoSlot.appendChild(C.demoPanel({
      switches: [
        { key: 'empty', label: '空数据（列表 / 统计 / 结存）', checked: flags.empty },
        { key: 'offline', label: '断网（读与写都失败）', checked: flags.offline },
        { key: 'tokenExpired', label: '登录过期（401）', checked: flags.tokenExpired },
        { key: 'timeout', label: '保存超时（一次性）', checked: flags.timeout }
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
      hint: '401 演示：打开「登录过期」后在表单点保存 → 提示中重新登录 → 回到表单且内容保留。'
    }));
  }

  /* ================= 启动 ================= */

  renderLogin();
  renderDemoPanel();
})(window.Proto);