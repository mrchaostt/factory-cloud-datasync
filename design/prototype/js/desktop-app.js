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
  const movers = { keyword: '', direction: '', workerId: '', from: '', to: '', page: 1, pageSize: 10, total: 0 };
  const stocks = { keyword: '', from: '', to: '', page: 1, pageSize: 6, total: 0 };
  const workerState = { keyword: '', includeInactive: false, selectedId: null, from: '', to: '', listPage: 1, listPageSize: 6, pageSize: 6 };
  const accountState = { keyword: '', page: 1, pageSize: 6 };
  const syncState = { filter: 'all', page: 1, pageSize: 6, syncing: false };
  const settingsState = { saving: false };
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

  function updateSyncPill() {
    if (!refs.syncPillSlot) return;
    const flags = store.getDemo();
    const snap = store.listSyncJournal();
    const counts = snap.counts || { pending: 0, failed: 0, synced: 0 };
    const offline = !!flags.offline;

    let cls = 'sync-pill sync-pill--online';
    let label = '已联网';
    let badge = null;

    if (syncState.syncing) {
      cls = 'sync-pill sync-pill--pending';
      label = '同步中…';
      if (counts.pending > 0) badge = String(counts.pending);
    } else if (counts.failed > 0) {
      cls = 'sync-pill sync-pill--failed';
      label = offline ? '离线 · 有失败项' : '同步失败';
      badge = String(counts.failed);
    } else if (offline) {
      cls = 'sync-pill sync-pill--offline';
      label = '离线模式';
      if (counts.pending > 0) badge = counts.pending + ' 待同步';
    } else if (counts.pending > 0) {
      cls = 'sync-pill sync-pill--pending';
      label = '待同步';
      badge = String(counts.pending);
    }

    const btn = h('button', {
      class: cls,
      type: 'button',
      title: '查看本地同步账本与网络状态',
      onClick: function () { goto('sync'); }
    }, [
      h('span', { class: 'sync-pill__dot' }),
      h('span', { class: 'sync-pill__text' }, label),
      badge ? h('span', { class: 'sync-pill__count' }, badge) : null
    ]);

    dom.clear(refs.syncPillSlot).appendChild(btn);

    if (refs.syncNavBadge) {
      const totalAttention = counts.pending + counts.failed;
      if (totalAttention > 0) {
        refs.syncNavBadge.textContent = String(totalAttention);
        refs.syncNavBadge.style.display = 'inline-flex';
        refs.syncNavBadge.style.background = counts.failed > 0 ? 'var(--danger-soft)' : 'var(--warn-soft)';
        refs.syncNavBadge.style.color = counts.failed > 0 ? 'var(--danger)' : 'var(--warn)';
      } else {
        refs.syncNavBadge.textContent = '';
        refs.syncNavBadge.style.display = 'none';
      }
    }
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
      if (err.code === 'NETWORK_ERROR') {
        actions.push({
          label: '新增入库（离线）',
          tone: 'primary',
          onClick: function () { openForm({ mode: 'create', direction: 'in' }); }
        });
        actions.push({
          label: '新增出库（离线）',
          onClick: function () { openForm({ mode: 'create', direction: 'out' }); }
        });
        actions.push({
          label: '本地同步账本',
          onClick: function () { goto('sync'); }
        });
      }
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
        value: P.dec.formatInt(err.details.quantityBalance) + ' 件 / ' + err.details.weightBalance + ' 吨'
      });
      details.push({
        label: '预计结存',
        value: P.dec.formatInt(err.details.attemptedQuantityBalance) + ' 件 / ' + err.details.attemptedWeightBalance + ' 吨'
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

  /* 职工 / 账号 / 职工产量导出这些入口只对老板开放：走查链接直接预填 admin，避免被回退 */
  function isAdminBootPage() {
    if (boot.page === 'workers' || boot.page === 'accounts') return true;
    return boot.open === 'export-workers';
  }

  function renderLogin(notice) {
    renderTicket += 1;
    app.page = 'login';
    dom.clear(winBody);

    const errorSlot = h('div', { class: 'login-error' });
    const busy = { value: false };

    const username = h('input', {
      class: 'input',
      type: 'text',
      value: isAdminBootPage() ? 'admin' : 'logger',
      autocomplete: 'username',
      'aria-label': '用户名'
    });
    const password = h('input', {
      class: 'input', type: 'password', value: '123456', autocomplete: 'current-password', 'aria-label': '密码'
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

    const offlineEnterBtn = h('button', {
      class: 'btn btn--ghost btn--block',
      type: 'button',
      style: { marginTop: '8px' },
      onClick: function () {
        dom.clear(errorSlot);
        try {
          const res = store.enterOfflineCachedSession();
          app.user = res.user;
          afterLogin();
          toast('已用本地加密会话离线进入，入库/出库将保存到本地账本', 'info');
        } catch (err) {
          errorSlot.appendChild(C.banner({
            tone: 'danger',
            title: '无法离线进入',
            message: err.message
          }));
        }
      }
    }, [icon('wifiOff', 14), '离线进入（模拟已登录缓存）']);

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
      offlineEnterBtn,
      errorSlot,
      notice ? C.banner({ tone: 'warn', title: '请重新登录', message: notice }) : null
    ]);

    const view = h('div', { class: 'login' }, [
      h('div', { class: 'login-brand' }, [
        h('div', { class: 'login-brand__top' }, [
          h('div', { class: 'login-brand__mark' }, [
            h('img', { src: 'assets/brand-mark.png', alt: '工厂物料', class: 'login-brand__logo' })
          ]),
          h('div', { class: 'login-brand__suite' }, 'FACTORY MATERIAL · DESKTOP')
        ]),
        h('div', { class: 'login-brand__mid' }, [
          h('h1', { class: 'login-brand__title' }, ['工厂物料', h('br'), '入出库管理']),
          h('p', { class: 'login-brand__desc' }, '录入员登录后可录入、查询出入库流水；老板登录后可查询流水与结存，并维护职工与录入员账号。云端与本地预写账本并行维护，断网也能照常录入。'),
          h('div', { class: 'login-points' }, [
            h('div', { class: 'login-point' }, [icon('check', 14), '断网可继续录入入库/出库，联网后自动按「先入后出」同步']),
            h('div', { class: 'login-point' }, [icon('check', 14), '出库前显示当前结存，超量由服务端拒绝并明确提示']),
            h('div', { class: 'login-point' }, [icon('check', 14), '常用物料芯片可自定义显隐与排序，全厂云端同步'])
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
            h('code', null, 'logger'),
            ' / ',
            h('code', null, 'admin'),
            '，密码 ',
            h('code', null, '123456'),
            h('br'),
            h('span', null, '录入员账号（logger）可录入与查询流水；老板账号（admin）另外可见「职工」「账号」并登录手机端。')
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

    const target = boot.open === 'export-workers'
      ? 'workers'
      : (boot.open ? 'movements'
        : (boot.page && boot.page !== 'login' ? boot.page : 'home'));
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
          worker: { id: 'w-01', name: '张伟' },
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
          destination: '华东金属有限公司',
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
      return;
    }
    if (open === 'export') { openExportPreview(); return; }
    if (open === 'export-workers') { openWorkerExportPreview(); return; }
  }

  /* ================= 应用外壳 ================= */

  function renderApp() {
    dom.clear(winBody);

    const user = app.user || { displayName: '—', role: 'logger' };
    const navDefs = [
      { key: 'home', label: '首页', icon: 'home' },
      { key: 'movements', label: '流水', icon: 'list' },
      { key: 'stock', label: '结存', icon: 'box' },
      { key: 'sync', label: '同步', icon: 'refresh' },
      { key: 'settings', label: '设置', icon: 'settings' }
    ];
    /* 职工与账号仅老板可见：录入员登录时不渲染入口，也不能通过地址栏直接进入 */
    if (user.role === 'admin') {
      navDefs.splice(3, 0, { key: 'workers', label: '职工', icon: 'user' });
      navDefs.push({ key: 'accounts', label: '账号', icon: 'lock' });
    }
    const navButtons = {};
    let syncNavBadge = null;

    const nav = h('nav', { class: 'side-nav' }, navDefs.map(function (def) {
      const children = [icon(def.icon, 16), def.label];
      if (def.key === 'sync') {
        syncNavBadge = h('span', {
          class: 'tag',
          style: {
            display: 'none',
            marginLeft: 'auto',
            padding: '1px 7px',
            fontSize: '12px',
            lineHeight: '1.3'
          }
        });
        children.push(syncNavBadge);
      }
      const btn = h('button', {
        class: 'nav-item',
        type: 'button',
        onClick: function () { goto(def.key); }
      }, children);
      navButtons[def.key] = btn;
      return btn;
    }));

    const side = h('aside', { class: 'app-side' }, [
      h('div', { class: 'side-brand' }, [
        h('div', { class: 'side-brand__mark' }, [
          h('img', { src: 'assets/brand-mark.png', alt: '工厂物料', class: 'side-brand__logo' })
        ]),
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
            h('div', { class: 'side-user__role' }, (user.role === 'admin' ? '老板' : '录入员') + ' · ' + user.role)
          ])
        ]),
        h('button', {
          class: 'side-logout',
          type: 'button',
          onClick: openChangePasswordModal
        }, '修改密码'),
        h('button', {
          class: 'side-logout',
          type: 'button',
          onClick: function () {
            store.logout();
            app.user = null;
            renderLogin();
          }
        }, '退出登录')
      ])
    ]);

    const titleEl = h('h1', { class: 'page-title' }, '首页');
    const subEl = h('p', { class: 'page-sub' }, '');
    const syncPillSlot = h('div', null);
    const stampSlot = h('div', null);
    const bannerSlot = h('div', { class: 'page-banner' });
    const viewEl = h('div', { class: 'app-content__view' });

    const contentEl = h('div', { class: 'app-content' }, [bannerSlot, viewEl]);
    const main = h('div', { class: 'app-main' }, [
      h('header', { class: 'app-topbar' }, [
        h('div', null, [titleEl, subEl]),
        h('div', { class: 'topbar-right' }, [
          syncPillSlot,
          h('span', { class: 'topbar-divider' }),
          stampSlot,
          h('span', { class: 'topbar-divider' }),
          h('span', { class: 'chip' }, [icon('user', 13), user.displayName])
        ])
      ]),
      contentEl
    ]);

    winBody.appendChild(h('div', { class: 'app-shell' }, [side, main]));

    refs = {
      navButtons: navButtons,
      syncNavBadge: syncNavBadge,
      titleEl: titleEl,
      subEl: subEl,
      syncPillSlot: syncPillSlot,
      stampSlot: stampSlot,
      bannerSlot: bannerSlot,
      contentEl: contentEl,
      viewEl: viewEl
    };
    updateStamp();
    updateSyncPill();
  }

  /* 职工 / 账号仅老板可访问：录入员直接点开地址或角色切换时统一回退首页 */
  function isAdminOnly(page) {
    return page === 'workers' || page === 'accounts';
  }

  function goto(page) {
    if (isAdminOnly(page) && (!app.user || app.user.role !== 'admin')) {
      page = 'home';
    }
    app.page = page;
    listShells.movements = null;
    listShells.stock = null;
    if (refs.contentEl) {
      refs.contentEl.classList.toggle(
        'is-fixed-layout',
        page === 'movements' || page === 'stock' || page === 'workers' || page === 'accounts' || page === 'sync'
      );
    }
    Object.keys(refs.navButtons || {}).forEach(function (key) {
      refs.navButtons[key].classList.toggle('is-active', key === page);
    });
    if (page === 'home') renderHome();
    else if (page === 'movements') renderMovements();
    else if (page === 'stock') renderStock();
    else if (page === 'workers') renderWorkers();
    else if (page === 'sync') renderSync();
    else if (page === 'settings') renderSettings();
    else if (page === 'accounts') renderAccounts();
  }

  function refreshCurrent() {
    if (!app.user) return;
    if (isAdminOnly(app.page) && app.user.role !== 'admin') {
      app.page = 'home';
      listShells.movements = null;
      listShells.stock = null;
      Object.keys(refs.navButtons || {}).forEach(function (key) {
        refs.navButtons[key].classList.toggle('is-active', key === 'home');
      });
    }
    updateSyncPill();
    if (app.page === 'home') renderHome();
    else if (app.page === 'movements') renderMovements();
    else if (app.page === 'stock') renderStock();
    else if (app.page === 'workers') renderWorkers();
    else if (app.page === 'sync') renderSync();
    else if (app.page === 'settings') renderSettings();
    else if (app.page === 'accounts') renderAccounts();
  }

  /* ================= 首页 ================= */

  async function renderHome() {
    const ticket = ++renderTicket;
    chrome('首页', '今日入库 / 出库汇总 · 按北京时间统计');
    dom.clear(refs.viewEl).appendChild(loadingNode());
    updateStamp();

    let stats;
    try {
      stats = await store.statsToday();
    } catch (err) {
      if (ticket !== renderTicket) return;
      if (err.code === 'NETWORK_ERROR') {
        const offlineView = h('div', { class: 'home' }, [
          h('div', { class: 'home-head' }, [
            h('div', null, [
              h('div', { class: 'home-date' }, dom.dateFullCN(new Date())),
              h('p', { class: 'home-note' }, '当前处于离线模式，可直接点击右侧「新增入库 / 新增出库」暂存到本地账本，联网后自动同步。')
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
          C.banner({
            tone: 'warn',
            title: '当前离线 · 云端今日统计暂不可用',
            message: '录入的入库与出库记录会写入本地 sync-journal.json，待网络恢复后自动按「先入后出」顺序同步至云端。',
            actions: [
              { label: '查看本地同步账本', tone: 'primary', onClick: function () { goto('sync'); } },
              { label: '重试连接', onClick: refreshCurrent }
            ]
          })
        ]);
        dom.clear(refs.viewEl).appendChild(offlineView);
        updateStamp({ error: true });
        updateSyncPill();
        return;
      }
      renderLoadError(err);
      return;
    }
    if (ticket !== renderTicket || app.page !== 'home') return;

    const view = h('div', { class: 'home' }, [
      h('div', { class: 'home-head' }, [
        h('div', null, [
          h('div', { class: 'home-date' }, dom.dateFullCN(new Date())),
          h('p', { class: 'home-note' }, '数量单位固定为件，重量单位固定为吨；合计由服务端按 numeric 汇总，客户端不做浮点计算。')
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
        '数据以云端为准；本机同步维护本地预写账本（sync-journal.json）与主数据缓存（master-cache.json），断网也可继续录入入库/出库，联网后自动按「先入后出」同步。'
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
    const bodySlot = h('div', { class: 'card--split__body' });
    const pagerSlot = h('div', { class: 'card--split__pager' });

    const search = C.searchBar({
      keyword: movers.keyword,
      direction: movers.direction,
      workerId: movers.workerId,
      from: movers.from,
      to: movers.to,
      placeholder: '搜索物料 / 职工 / 去向',
      fields: ['keyword', 'direction', 'worker', 'from', 'to'],
      workers: store.allWorkers(true),
      onSubmit: function (values) {
        Object.assign(movers, values, { page: 1 });
        loadMovementsPage();
      },
      onReset: function () {
        Object.assign(movers, { keyword: '', direction: '', workerId: '', from: '', to: '', page: 1 });
        loadMovementsPage();
      }
    });

    const actions = h('div', { class: 'page-actions' }, [
      hintEl,
      h('span', { class: 'page-actions__spacer' }),
      h('button', {
        class: 'btn',
        type: 'button',
        'aria-haspopup': 'dialog',
        title: '按时间段导出全部入库 / 出库明细（预览模拟，不读写文件）',
        onClick: openExportPreview
      }, [icon('doc', 14), '导出流水表'])
    ]);

    listShells.movements = {
      hintEl: hintEl,
      bodySlot: bodySlot,
      pagerSlot: pagerSlot,
      actions: actions,
      card: h('div', { class: 'card card--split' }, [search, bodySlot, pagerSlot])
    };
    return listShells.movements;
  }

  async function renderMovements() {
    chrome('流水', '查询全厂出入库流水（只读）');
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
        showActions: false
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

  /* ---------- 导出预览（纯演示，不读写文件）：流水表 / 职工产量两种模式 ---------- */

  const EXPORT_TARGET = {
    fileName: '简易出入库表-{date}.xlsx',
    sheet: '明细表',
    sheetIndex: 5,
    sheetCount: 10,
    headerRow: 2,
    firstDataRow: 3,
    structure: '与原表同构：10 张工作表（明细表 / 出入库汇总 / 查询 / 主页 / 说明 / 商品名称等）',
    fileNote: '单日文件名只含该日期；多日文件名写成「开始_至_结束」；若目标位置已有同名文件，会另取新名称而不是覆盖。'
  };

  const EXPORT_FIELDS = [
    { col: 'A', header: '日期', content: '记录的入库 / 出库日期', note: '按明细表现有日期列写入', status: 'write' },
    { col: 'C', header: '商品名称', content: '物料名称', note: '原样写入，不改已有名称', status: 'write' },
    { col: 'E', header: '入库', content: '入库数量', note: '仅入库行；出库行留空', status: 'write' },
    { col: 'F', header: '出库', content: '出库数量', note: '仅出库行；入库行留空', status: 'write' },
    { col: 'H', header: '入库重量', content: '入库重量', note: '仅入库行；出库行留空', status: 'write' },
    { col: 'I', header: '出库重量', content: '出库重量', note: '仅出库行；入库行留空', status: 'write' },
    { col: 'B / D / G', header: '编号 / 单价 / 备注', content: '不写入', note: '保持原结构，本轮不生成这些值', status: 'off' },
    {
      col: '—',
      header: '职工姓名 / 创建人',
      content: '不写入',
      note: '职工信息只用于筛选与云端产量统计',
      status: 'off'
    },
    { col: '—', header: '出库去向', content: '不写入', note: '现有明细表没有对应列', status: 'off' }
  ];

  const EXPORT_GUARANTEES = [
    '只导出所选时间段的全部有效入库 / 出库，不受流水列表的关键字、方向、职工、日期筛选或分页影响。',
    '不写入职工姓名或创建人姓名；职工信息只用于筛选和云端产量统计。',
    '生成新的 .xlsx（文件名含时间段），不修改、不覆盖「简易出入库表(1).xlsx」原模板或任何已有文件。',
    '出库去向、编号与单价不写入，保持原表明细列结构。',
    '原型不联网、不读取或不写入 Excel、不下载文件；正式导出按本预览的时间段与结构生成。'
  ];

  const WORKER_EXPORT_TARGET = {
    fileName: '职工产量统计-{date}.xlsx',
    sheet: '产量汇总',
    sheetIndex: 1,
    sheetCount: 2,
    headerRow: 1,
    firstDataRow: 2,
    structure: '第 1 张「产量汇总」（职工 | 规格 | 数量(件) | 重量(吨)，含个人小计与全厂总计）；第 2..N 张按每位职工独立建表（日期 | 职工 | 规格 | 数量(件) | 重量(吨)，含个人合计）',
    fileNote: '单日文件名只含该日期；多日文件名写成「开始_至_结束」；职工人数决定工作表数量，保存时另取新名而不覆盖。'
  };

  const WORKER_EXPORT_FIELDS = [
    { col: '产量汇总', header: '职工 | 规格 | 数量(件) | 重量(吨)', content: '按职工与规格汇总', note: '每人一段，末行是个人小计', status: 'write' },
    { col: '产量汇总', header: '个人小计', content: '该职工的数量 / 重量合计', note: '不会把不同职工合并成一行', status: 'write' },
    { col: '产量汇总', header: '全厂总计', content: '全部职工合计', note: '固定写在汇总表最后一行', status: 'write' },
    { col: '工作表 2..N', header: '日期 | 职工 | 规格 | 数量(件) | 重量(吨)', content: '该职工的逐笔入库明细', note: '每位职工一张表，按日期升序', status: 'write' },
    { col: '工作表 2..N', header: '个人合计', content: '该职工明细合计', note: '与汇总表中的个人小计一致', status: 'write' },
    { col: '—', header: '出库记录', content: '不写入', note: '产量只统计入库，出库不计入', status: 'off' },
    { col: '—', header: '已删除流水', content: '不写入', note: '软删除记录不参与统计', status: 'off' },
    { col: '—', header: '出库去向 / 编号 / 单价', content: '不写入', note: '产量表不包含这些业务字段', status: 'off' }
  ];

  const WORKER_EXPORT_GUARANTEES = [
    '只统计所选时间段内的入库生产记录，不含出库；不受流水列表筛选或分页影响。',
    '按职工拆分工作表，人数随所选时间段内实际有产量的职工数量变化。',
    '生成新的 .xlsx（文件名含时间段），不修改、不覆盖任何已有文件。',
    '职工改名或离厂不会回写历史产量表；姓名按写入时的快照展示。',
    '原型不联网、不读取或不写入 Excel、不下载文件；正式导出按本预览的时间段与结构生成。'
  ];

  function exportSamples(items) {
    const picked = [];
    const firstIn = items.filter(function (item) { return item.direction === 'in'; })[0];
    const firstOut = items.filter(function (item) { return item.direction === 'out'; })[0];
    if (firstIn) picked.push(firstIn);
    if (firstOut) picked.push(firstOut);
    items.forEach(function (item) {
      if (picked.length < 3 && picked.indexOf(item) < 0) picked.push(item);
    });
    return picked.map(function (item) {
      return {
        occurredOn: item.occurredOn,
        materialName: item.materialName,
        direction: item.direction,
        quantity: item.quantity,
        weightKg: item.weightKg
      };
    });
  }

  /* 通用导出预览：mode 决定标题、目标工作簿与取数口径，其余交互完全一致 */
  function openExportDialog(config) {
    const mode = config.mode === 'workers' ? 'workers' : 'movements';
    const isWorkers = mode === 'workers';
    const initial = dom.rangePresetISO('month', dom.dateISOShanghai());
    let preview = null;
    let range = { from: initial.from, to: initial.to };
    let loadTicket = 0;

    function load(next) {
      const myTicket = ++loadTicket;
      range = { from: next.from, to: next.to };
      if (preview) {
        preview.update({ range: range, total: null, workerCount: null, loading: true, error: '', samples: [], workerRows: [] });
      }
      const task = isWorkers
        ? store.workerProductionSummary({ from: range.from, to: range.to }).then(function (data) {
          if (myTicket !== loadTicket) return;
          if (!preview) return;
          preview.update({
            range: range,
            total: data.recordCount,
            workerCount: data.workerCount,
            loading: false,
            error: '',
            workerRows: data.items.map(function (item) {
              return {
                workerName: item.workerName,
                specs: item.specs.map(function (spec) {
                  return {
                    materialName: spec.materialName,
                    quantity: spec.quantity,
                    weightKg: spec.weightKg,
                    recordCount: spec.recordCount
                  };
                })
              };
            })
          });
        })
        : store.listMovements({ from: range.from, to: range.to, page: 1, pageSize: 20 }).then(function (data) {
          if (myTicket !== loadTicket) return;
          if (!preview) return;
          preview.update({
            range: range,
            total: data.total,
            loading: false,
            error: '',
            samples: exportSamples(data.items)
          });
        });

      task.catch(function (err) {
        if (myTicket !== loadTicket) return;
        let message = err.message || '无法读取该时间段的记录，请重试。';
        if (err.code === 'NETWORK_ERROR') message = '网络不可用，无法统计该时间段的记录。';
        if (err.code === 'UNAUTHORIZED') message = '登录已过期，请关闭预览后重新登录。';
        if (preview) {
          preview.update({ range: range, total: null, workerCount: null, loading: false, error: message, samples: [], workerRows: [] });
        }
      });
    }

    const handle = C.modal.open(overlay, {
      title: isWorkers ? '导出职工产量到 Excel' : '导出流水表到 Excel',
      headIcon: 'doc',
      body: function (host) {
        preview = C.exportPreview({
          mode: mode,
          range: range,
          total: null,
          workerCount: null,
          loading: true,
          target: isWorkers ? WORKER_EXPORT_TARGET : EXPORT_TARGET,
          fields: isWorkers ? WORKER_EXPORT_FIELDS : EXPORT_FIELDS,
          guarantees: isWorkers ? WORKER_EXPORT_GUARANTEES : EXPORT_GUARANTEES,
          samples: [],
          workerRows: [],
          onRangeChange: function (next) {
            if (!dom.isValidDateISO(next.from) || !dom.isValidDateISO(next.to)) return;
            load(next);
          }
        });
        host.appendChild(preview.el);
        load(range);
      },
      actions: [
        { label: '关闭', tone: 'ghost', onClick: function (close) { close(); } },
        {
          label: '模拟导出（演示）',
          tone: 'primary',
          onClick: function () { if (preview) preview.simulate(); }
        }
      ],
      onClose: function () { loadTicket += 1; }
    });
    handle.el.classList.add('modal--export');
    return handle;
  }

  function openExportPreview() {
    if (app.page !== 'movements') return;
    openExportDialog({ mode: 'movements' });
  }

  function openWorkerExportPreview() {
    if (app.page !== 'workers') return;
    openExportDialog({ mode: 'workers' });
  }

  /* ================= 结存 ================= */

  function stocksShell() {
    if (listShells.stock) return listShells.stock;

    const bodySlot = h('div', { class: 'card--split__body' });
    const pagerSlot = h('div', { class: 'card--split__pager' });

    const search = C.searchBar({
      keyword: stocks.keyword,
      from: stocks.from,
      to: stocks.to,
      fields: ['keyword', 'from', 'to'],
      onSubmit: function (values) {
        stocks.keyword = values.keyword;
        stocks.from = values.from || '';
        stocks.to = values.to || '';
        stocks.page = 1;
        loadStockPage();
      },
      onReset: function () {
        stocks.keyword = '';
        stocks.from = '';
        stocks.to = '';
        stocks.page = 1;
        loadStockPage();
      }
    });

    listShells.stock = {
      bodySlot: bodySlot,
      pagerSlot: pagerSlot,
      card: h('div', { class: 'card card--split' }, [search, bodySlot, pagerSlot])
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
      const filtered = !!(stocks.keyword || stocks.from || stocks.to);
      shell.bodySlot.appendChild(C.emptyState({
        title: filtered ? '没有匹配的物料结存' : '暂无结存数据',
        description: filtered
          ? '试试更换关键字或调整日期区间。'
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
          searchWorkers: store.searchWorkers,
          activeWorkers: function () { return store.allWorkers(false); },
          offline: !!store.getDemo().offline,
          onCreateWorker: async function (name) {
            const created = await store.createWorker({ name: name });
            toast('已新建职工「' + created.name + '」(' + created.id + ')');
            return created;
          },
          resolveBalance: function (name) {
            /* 编辑态要扣掉本条流水，否则会拿「含本条」的结存当可出库量 */
            return store.balanceFor(name, mode === 'edit' && record ? record.id : null);
          },
          onSubmit: function (payload) {
            if (mode === 'edit') return store.updateMovement(record.id, payload);
            if (payload.batch) return store.createMovementsBatch(payload);
            return store.createMovement(payload);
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
            updateSyncPill();
            if (result.intent === 'save') {
              handle.close();
              toast(mode === 'edit'
                ? '修改已保存，结存已更新'
                : (result.payload.direction === 'in' ? '入库已保存' : '出库已保存'));
              setBanner(null);
              refreshCurrent();
            } else {
              if (result.offlineQueued) {
                toast('已保存到本地账本，联网后自动同步（可继续录入）', 'info');
              } else {
                toast('已保存，可继续录入', 'success');
              }
              setBanner(null);
              if (!store.getDemo().offline || app.page === 'sync') {
                refreshCurrent();
              }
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

  /* 新建物料确认：logger / admin 均可；名称唯一；确认后写入物料主数据并加入候选。
     用 rejected promise 表示「无权限」，由表单在表单内展示；取消返回 null（表单据此停止保存）。 */
  function confirmNewMaterial(name) {
    if (!app.user || (app.user.role !== 'logger' && app.user.role !== 'admin')) {
      const err = new Error('仅录入员或老板账号可新建物料。');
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
        { label: isIn ? '入库数量' : '出库数量', value: P.dec.formatInt(record.quantity) + ' 件' },
        { label: isIn ? '入库重量' : '出库重量', value: record.weightKg + ' 吨' },
        { label: '创建人', value: record.createdByName },
        { label: '删除后结存', value: P.dec.formatInt(after.quantity) + ' 件 / ' + after.weightKg + ' 吨' }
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

  /* ================= 职工管理与入库产量统计 ================= */

  function shortDateTime(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    if (isNaN(d.getTime())) return String(iso).slice(0, 16);
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    const hh = String(d.getHours()).padStart(2, '0');
    const mi = String(d.getMinutes()).padStart(2, '0');
    return mm + '-' + dd + ' ' + hh + ':' + mi;
  }

  async function renderWorkers() {
    const ticket = ++renderTicket;
    chrome('职工', '职工主数据维护 · 按人查看成品规格产量，便于核算工资');
    dom.clear(refs.viewEl).appendChild(loadingNode());
    updateStamp();

    let workers;
    try {
      workers = await store.listWorkers({
        keyword: workerState.keyword,
        includeInactive: workerState.includeInactive
      });
    } catch (err) {
      if (ticket !== renderTicket) return;
      renderLoadError(err);
      return;
    }
    if (ticket !== renderTicket || app.page !== 'workers') return;

    if (workerState.selectedId && !workers.some(function (w) { return w.id === workerState.selectedId; })) {
      workerState.selectedId = null;
    }

    const inactiveCb = h('input', {
      type: 'checkbox',
      checked: workerState.includeInactive,
      'aria-label': '显示已离厂',
      onChange: function (ev) {
        workerState.includeInactive = ev.target.checked;
        workerState.listPage = 1;
        renderWorkers();
      }
    });

    const pageActions = h('div', { class: 'page-actions' }, [
      h('label', { class: 'check-inline' }, [inactiveCb, '显示已离厂']),
      h('span', { class: 'page-actions__hint' }, '共 ' + workers.length + ' 名职工 · 每页 ' + workerState.listPageSize + ' 名'),
      h('span', { class: 'page-actions__spacer' }),
      h('button', {
        class: 'btn',
        type: 'button',
        'aria-haspopup': 'dialog',
        title: '按时间段导出职工产量统计（预览模拟，不读写文件）',
        onClick: openWorkerExportPreview
      }, [icon('doc', 14), '导出职工产量']),
      h('button', {
        class: 'btn btn--primary',
        type: 'button',
        onClick: openCreateWorkerModal
      }, [icon('plus', 14), '新增职工'])
    ]);

    const search = C.searchBar({
      keyword: workerState.keyword,
      fields: ['keyword'],
      placeholder: '搜索职工姓名 / 编号 / 电话',
      onSubmit: function (values) {
        workerState.keyword = values.keyword;
        workerState.listPage = 1;
        renderWorkers();
      },
      onReset: function () {
        workerState.keyword = '';
        workerState.listPage = 1;
        renderWorkers();
      }
    });

    const totalPages = Math.max(1, Math.ceil(workers.length / workerState.listPageSize));
    if (workerState.listPage > totalPages) workerState.listPage = totalPages;

    const bodySlot = h('div', { class: 'card--split__body' });
    const pagerSlot = h('div', { class: 'card--split__pager' });

    function renderWorkersSlice() {
      dom.clear(bodySlot);
      dom.clear(pagerSlot);
      if (!workers.length) {
        bodySlot.appendChild(C.emptyState({
          title: workerState.keyword ? '没有匹配的职工' : '暂无在厂职工',
          description: workerState.keyword
            ? '试试更换关键字，或勾选「显示已离厂」查看历史职工。'
            : '新增职工后即可在录入单据时按姓名选择。'
        }));
        return;
      }
      const start = (workerState.listPage - 1) * workerState.listPageSize;
      const pageWorkers = workers.slice(start, start + workerState.listPageSize);
      bodySlot.appendChild(h('div', { class: 'table-wrap' }, h('table', { class: 'table' }, [
        h('thead', null, h('tr', null, [
          h('th', null, '姓名'),
          h('th', null, '电话号码'),
          h('th', null, '进厂时间'),
          h('th', null, '状态'),
          h('th', null, '创建时间'),
          h('th', { class: 'num' }, '操作')
        ])),
        h('tbody', null, pageWorkers.map(function (w) {
          return h('tr', {
            class: 'worker-row',
            onClick: function () { openWorkerProductionModal(w); }
          }, [
            h('td', null, h('div', { class: 'table__person' }, [
              h('span', { class: 'avatar-xs' }, String(w.name).slice(0, 1)),
              h('span', { class: 'col-name', title: w.name }, w.name),
              h('span', { class: 'worker-row__id' }, '#' + w.id)
            ])),
            h('td', { class: 'col-muted' }, w.phone || '—'),
            h('td', { class: 'col-muted' }, w.joinedOn || '—'),
            h('td', null, h('span', { class: 'tag ' + (w.active ? 'tag--in' : 'tag--muted') }, w.active ? '在厂' : '已离厂')),
            h('td', { class: 'col-muted' }, shortDateTime(w.createdAt)),
            h('td', null, h('div', { class: 'table__actions' }, [
              h('button', {
                class: 'btn btn--sm btn--primary',
                type: 'button',
                onClick: function (ev) { ev.stopPropagation(); openWorkerProductionModal(w); }
              }, '查看产量'),
              h('button', {
                class: 'btn btn--sm',
                type: 'button',
                onClick: function (ev) { ev.stopPropagation(); openRenameWorkerModal(w); }
              }, '编辑'),
              h('button', {
                class: 'btn btn--sm' + (w.active ? ' btn--ghost' : ''),
                type: 'button',
                onClick: function (ev) { ev.stopPropagation(); toggleWorkerActive(w); }
              }, w.active ? '标记离厂' : '恢复在厂')
            ]))
          ]);
        }))
      ])));
      pagerSlot.appendChild(C.pagination({
        page: workerState.listPage,
        pageSize: workerState.listPageSize,
        total: workers.length,
        onChange: function (nextPage) {
          workerState.listPage = nextPage;
          renderWorkersSlice();
        }
      }));
    }

    renderWorkersSlice();

    const listCard = h('div', { class: 'card card--split' }, [search, bodySlot, pagerSlot]);

    dom.clear(refs.viewEl);
    refs.viewEl.appendChild(pageActions);
    refs.viewEl.appendChild(listCard);
    updateStamp();
  }

  function openWorkerProductionModal(worker) {
    let modalClosed = false;
    let modalTicket = 0;

    C.modal.open(overlay, {
      title: worker.name + ' · #' + worker.id + ' · ' + (worker.active ? '在厂' : '已离厂') + ' — 入库产量',
      width: '820px',
      formMode: true,
      headIcon: 'users',
      onClose: function () { modalClosed = true; },
      body: function (host) {
        const bodyWrap = h('div', { class: 'worker-detail' });
        host.appendChild(bodyWrap);
        loadWorkerDetail(bodyWrap, worker.id, function () { return !modalClosed; }, function () { return ++modalTicket; }, function () { return modalTicket; });
      }
    });
  }

  async function loadWorkerDetail(host, workerId, isAlive, nextTicket, currentTicket) {
    const reqTicket = nextTicket();
    dom.clear(host).appendChild(loadingNode('正在按规格汇总产量…'));
    let data;
    try {
      data = await store.getWorkerProduction(workerId, { from: workerState.from, to: workerState.to });
    } catch (err) {
      if (!isAlive() || reqTicket !== currentTicket()) return;
      dom.clear(host).appendChild(C.banner({ tone: 'danger', title: '加载产量失败', message: err.message }));
      return;
    }
    if (!isAlive() || reqTicket !== currentTicket()) return;

    const fromInput = h('input', {
      class: 'input', type: 'date', value: workerState.from, 'aria-label': '产量开始日期',
      onChange: function (ev) { workerState.from = ev.target.value; }
    });
    const toInput = h('input', {
      class: 'input', type: 'date', value: workerState.to, 'aria-label': '产量结束日期',
      onChange: function (ev) { workerState.to = ev.target.value; }
    });

    const rangeHint = workerState.from && workerState.to
      ? (workerState.from + ' ~ ' + workerState.to)
      : workerState.from
        ? (workerState.from + ' 起')
        : workerState.to
          ? ('截至 ' + workerState.to)
          : '全部日期';

    const summaryTable = data.summary.length
      ? h('div', { class: 'table-wrap' }, h('table', { class: 'table' }, [
        h('thead', null, h('tr', null, [
          h('th', null, '成品规格（物料）'),
          h('th', { class: 'num' }, '笔数'),
          h('th', { class: 'num' }, '入库数量（件）'),
          h('th', { class: 'num' }, '入库重量（吨）')
        ])),
        h('tbody', null, data.summary.map(function (row) {
          return h('tr', null, [
            h('td', { class: 'col-name', title: row.materialName }, row.materialName),
            h('td', { class: 'num' }, String(row.recordCount)),
            h('td', { class: 'num' }, P.dec.formatInt(row.inQuantity)),
            h('td', { class: 'num' }, row.inWeightKg)
          ]);
        }))
      ]))
      : C.emptyState({
        title: '该职工在此区间没有入库产量记录',
        description: '可调整日期区间，或点击「清空筛选」查看全部历史。'
      });

    let detailPage = 1;
    const detailPageSize = workerState.pageSize;
    const detailTableSlot = h('div', null);
    const detailPagerSlot = h('div', null);

    function renderDetailMovements() {
      dom.clear(detailTableSlot);
      dom.clear(detailPagerSlot);
      if (!data.items.length) {
        detailTableSlot.appendChild(C.emptyState({ title: '没有对应的流水明细' }));
        return;
      }
      const totalPages = Math.max(1, Math.ceil(data.items.length / detailPageSize));
      if (detailPage > totalPages) detailPage = totalPages;
      const start = (detailPage - 1) * detailPageSize;
      const pageItems = data.items.slice(start, start + detailPageSize);
      detailTableSlot.appendChild(C.movementTable({ items: pageItems, showActions: false }));
      detailPagerSlot.appendChild(C.pagination({
        page: detailPage,
        pageSize: detailPageSize,
        total: data.items.length,
        onChange: function (nextPage) {
          detailPage = nextPage;
          renderDetailMovements();
        }
      }));
    }

    renderDetailMovements();

    dom.clear(host);
    host.appendChild(h('div', { class: 'card__hint', style: { marginBottom: '12px' } },
      '电话号码：' + (data.worker.phone || '—') + ' · 进厂时间：' + (data.worker.joinedOn || '—') + ' · 入库产量统计（仅记录入库产量，不含出库）'));

    host.appendChild(h('div', { class: 'worker-filters' }, [
      h('div', { class: 'field' }, [h('label', { class: 'field__label' }, '开始日期'), fromInput]),
      h('div', { class: 'field' }, [h('label', { class: 'field__label' }, '结束日期'), toInput]),
      h('div', { class: 'worker-filters__actions' }, [
        h('button', {
          class: 'btn', type: 'button',
          onClick: function () {
            workerState.from = '';
            workerState.to = '';
            loadWorkerDetail(host, workerId, isAlive, nextTicket, currentTicket);
          }
        }, '清空筛选'),
        h('button', {
          class: 'btn btn--primary', type: 'button',
          onClick: function () { loadWorkerDetail(host, workerId, isAlive, nextTicket, currentTicket); }
        }, '查询')
      ])
    ]));

    host.appendChild(h('div', { class: 'worker-detail__section' }, [
      h('div', { class: 'worker-detail__title' }, [
        '成品规格产量汇总',
        h('span', { class: 'card__hint' }, rangeHint + ' · 仅入库 · ' + data.summary.length + ' 种规格')
      ]),
      summaryTable
    ]));

    host.appendChild(h('div', { class: 'worker-detail__section' }, [
      h('div', { class: 'worker-detail__title' }, [
        '流水明细',
        h('span', { class: 'card__hint' }, '共 ' + data.items.length + ' 条 · 每页 ' + detailPageSize + ' 条')
      ]),
      detailTableSlot,
      detailPagerSlot
    ]));
  }

  function openCreateWorkerModal() {
    const nameInput = h('input', { class: 'input', type: 'text', placeholder: '输入职工姓名（允许重名，按编号区分）' });
    const phoneInput = h('input', { class: 'input', type: 'tel', placeholder: '选填，例如：13800138001' });
    const joinedOnInput = h('input', { class: 'input', type: 'date', value: dom.dateISO(new Date()) });
    const errSlot = h('div', null);
    C.modal.open(overlay, {
      title: '新增职工',
      width: '440px',
      body: h('div', { class: 'form' }, [
        errSlot,
        h('div', { class: 'field' }, [
          h('label', { class: 'field__label' }, [h('span', { class: 'req' }, '*'), '职工姓名']),
          nameInput
        ]),
        h('div', { class: 'field' }, [
          h('label', { class: 'field__label' }, '电话号码（选填）'),
          phoneInput
        ]),
        h('div', { class: 'field' }, [
          h('label', { class: 'field__label' }, '进厂时间'),
          joinedOnInput
        ])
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
              workerState.selectedId = created.id;
              close();
              toast('已新增职工「' + created.name + '」(' + created.id + ')');
              renderWorkers();
            } catch (err) {
              errSlot.appendChild(C.banner({ tone: 'danger', title: '保存失败', message: err.message }));
            }
          }
        }
      ]
    });
  }

  function openRenameWorkerModal(worker) {
    const nameInput = h('input', { class: 'input', type: 'text', value: worker.name });
    const phoneInput = h('input', { class: 'input', type: 'tel', value: worker.phone || '', placeholder: '选填，例如：13800138001' });
    const joinedOnInput = h('input', { class: 'input', type: 'date', value: worker.joinedOn || '' });
    const errSlot = h('div', null);
    C.modal.open(overlay, {
      title: '编辑职工 (#' + worker.id + ')',
      width: '440px',
      body: h('div', { class: 'form' }, [
        errSlot,
        h('div', { class: 'field' }, [
          h('label', { class: 'field__label' }, [h('span', { class: 'req' }, '*'), '职工姓名']),
          nameInput
        ]),
        h('div', { class: 'field' }, [
          h('label', { class: 'field__label' }, '电话号码（选填）'),
          phoneInput
        ]),
        h('div', { class: 'field' }, [
          h('label', { class: 'field__label' }, '进厂时间'),
          joinedOnInput
        ])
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
              renderWorkers();
            } catch (err) {
              errSlot.appendChild(C.banner({ tone: 'danger', title: '保存失败', message: err.message }));
            }
          }
        }
      ]
    });
  }

  async function toggleWorkerActive(worker) {
    try {
      if (worker.active) {
        await store.deleteWorker(worker.id);
        toast('已将「' + worker.name + '」标记为离厂（历史流水不受影响）');
      } else {
        await store.updateWorker(worker.id, { active: true });
        toast('已恢复「' + worker.name + '」为在厂');
      }
      renderWorkers();
    } catch (err) {
      handleWriteFailure(err);
    }
  }

  /* ================= 老板账号管理（仅 admin） ================= */

  async function renderAccounts() {
    const ticket = ++renderTicket;
    chrome('账号', '账号列表 / 新增录入员 / 启停 / 重置密码 / 删除（仅老板可见）');
    dom.clear(refs.viewEl).appendChild(loadingNode());
    updateStamp();

    let list;
    try {
      list = await store.listUsers();
    } catch (err) {
      if (ticket !== renderTicket) return;
      renderLoadError(err);
      return;
    }
    if (ticket !== renderTicket || app.page !== 'accounts') return;

    const kw = accountState.keyword.trim().toLowerCase();
    const filteredList = kw
      ? list.filter(function (u) {
        return String(u.username || '').toLowerCase().includes(kw) ||
          String(u.displayName || '').toLowerCase().includes(kw);
      })
      : list;

    const actions = h('div', { class: 'page-actions' }, [
      h('span', { class: 'page-actions__hint' }, '共 ' + filteredList.length + ' 个账号 · 每页 ' + accountState.pageSize + ' 个（老板账号全局唯一，仅可新增/管理录入员）'),
      h('span', { class: 'page-actions__spacer' }),
      h('button', {
        class: 'btn btn--primary',
        type: 'button',
        onClick: openCreateUserModal
      }, [icon('plus', 14), '新增录入员'])
    ]);

    const search = C.searchBar({
      keyword: accountState.keyword,
      fields: ['keyword'],
      placeholder: '搜索用户名或显示名',
      onSubmit: function (values) {
        accountState.keyword = values.keyword;
        accountState.page = 1;
        renderAccounts();
      },
      onReset: function () {
        accountState.keyword = '';
        accountState.page = 1;
        renderAccounts();
      }
    });

    const totalPages = Math.max(1, Math.ceil(filteredList.length / accountState.pageSize));
    if (accountState.page > totalPages) accountState.page = totalPages;

    const bodySlot = h('div', { class: 'card--split__body' });
    const pagerSlot = h('div', { class: 'card--split__pager' });

    function renderAccountsSlice() {
      dom.clear(bodySlot);
      dom.clear(pagerSlot);
      if (!filteredList.length) {
        bodySlot.appendChild(C.emptyState({
          title: kw ? '没有匹配的账号' : '暂无账号',
          description: kw ? '试试更换关键字或点击重置。' : '点击右上角新增录入员账号。'
        }));
        return;
      }
      const start = (accountState.page - 1) * accountState.pageSize;
      const pageUsers = filteredList.slice(start, start + accountState.pageSize);
      bodySlot.appendChild(h('div', { class: 'table-wrap' }, h('table', { class: 'table' }, [
        h('thead', null, h('tr', null, [
          h('th', null, '用户名'),
          h('th', null, '显示名'),
          h('th', null, '角色'),
          h('th', null, '状态'),
          h('th', null, '创建时间'),
          h('th', { class: 'num' }, '操作')
        ])),
        h('tbody', null, pageUsers.map(function (u) {
          const isAdmin = u.role === 'admin';
          const rowActions = [
            h('button', {
              class: 'btn btn--sm',
              type: 'button',
              onClick: function () { openResetPasswordModal(u); }
            }, '重置密码')
          ];
          if (!isAdmin) {
            rowActions.push(h('button', {
              class: 'btn btn--sm' + (u.enabled ? ' btn--ghost' : ''),
              type: 'button',
              onClick: async function () {
                try {
                  await store.updateUser(u.id, { enabled: !u.enabled });
                  toast('已' + (u.enabled ? '停用' : '启用') + '账号「' + u.username + '」');
                  renderAccounts();
                } catch (err) {
                  setBanner({ tone: 'warn', title: '无法修改状态', message: err.message });
                }
              }
            }, u.enabled ? '停用' : '启用'));
            rowActions.push(h('button', {
              class: 'btn btn--sm btn--ghost',
              type: 'button',
              style: { color: 'var(--danger)' },
              onClick: function () { confirmDeleteUser(u); }
            }, '删除账号'));
          }
          return h('tr', null, [
            h('td', { class: 'col-name' }, u.username),
            h('td', null, u.displayName),
            h('td', null, h('span', { class: 'tag ' + (isAdmin ? 'tag--brand' : 'tag--muted') }, isAdmin ? '老板 admin' : '录入员 logger')),
            h('td', null, h('span', { class: 'tag ' + (u.enabled ? 'tag--in' : 'tag--muted') }, u.enabled ? '启用' : '停用')),
            h('td', { class: 'col-muted' }, shortDateTime(u.createdAt)),
            h('td', null, h('div', { class: 'table__actions' }, rowActions))
          ]);
        }))
      ])));
      pagerSlot.appendChild(C.pagination({
        page: accountState.page,
        pageSize: accountState.pageSize,
        total: filteredList.length,
        onChange: function (nextPage) {
          accountState.page = nextPage;
          renderAccountsSlice();
        }
      }));
    }

    renderAccountsSlice();

    dom.clear(refs.viewEl);
    refs.viewEl.appendChild(actions);
    refs.viewEl.appendChild(h('div', { class: 'card card--split' }, [search, bodySlot, pagerSlot]));
    updateStamp();
  }

  function confirmDeleteUser(targetUser) {
    C.modal.open(overlay, {
      title: '删除录入员账号「' + targetUser.username + '」？',
      tone: 'danger',
      message: '删除后该账号无法再登录，用户名将被释放可重新创建；该账号的历史流水创建人记录会完整保留。',
      details: [
        { label: '用户名', value: targetUser.username },
        { label: '显示名', value: targetUser.displayName },
        { label: '角色', value: '录入员 logger' }
      ],
      actions: [
        { label: '取消', tone: 'ghost' },
        {
          label: '确认删除',
          tone: 'danger',
          onClick: async function (close) {
            try {
              await store.deleteUser(targetUser.id);
              close();
              toast('已删除账号「' + targetUser.username + '」');
              renderAccounts();
            } catch (err) {
              close();
              setBanner({ tone: 'danger', title: '删除失败', message: err.message });
            }
          }
        }
      ]
    });
  }

  function openCreateUserModal() {
    const usernameInput = h('input', { class: 'input', type: 'text', placeholder: '例如：logger03' });
    const displayInput = h('input', { class: 'input', type: 'text', placeholder: '例如：孙师傅' });
    const pwdInput = h('input', { class: 'input', type: 'password', placeholder: '至少 6 位' });
    const errSlot = h('div', null);

    C.modal.open(overlay, {
      title: '新增录入员账号',
      width: '460px',
      body: h('div', { class: 'form' }, [
        errSlot,
        h('div', { class: 'field' }, [h('label', { class: 'field__label' }, [h('span', { class: 'req' }, '*'), '用户名']), usernameInput]),
        h('div', { class: 'field' }, [h('label', { class: 'field__label' }, [h('span', { class: 'req' }, '*'), '显示名']), displayInput]),
        h('div', { class: 'field' }, [h('label', { class: 'field__label' }, [h('span', { class: 'req' }, '*'), '初始密码（≥6位）']), pwdInput]),
        h('div', { class: 'card__hint' }, '角色固定为：录入员（logger），老板账号全局唯一不可新增。')
      ]),
      actions: [
        { label: '取消', tone: 'ghost' },
        {
          label: '确认新增',
          tone: 'primary',
          onClick: async function (close) {
            dom.clear(errSlot);
            try {
              const created = await store.createUser({
                username: usernameInput.value,
                displayName: displayInput.value,
                role: 'logger',
                password: pwdInput.value
              });
              close();
              toast('已新增录入员账号「' + created.username + '」');
              renderAccounts();
            } catch (err) {
              errSlot.appendChild(C.banner({ tone: 'danger', title: '保存失败', message: err.message }));
            }
          }
        }
      ]
    });
  }

  function openResetPasswordModal(targetUser) {
    const pwdInput = h('input', { class: 'input', type: 'password', placeholder: '输入新密码（至少 6 位）' });
    const errSlot = h('div', null);
    C.modal.open(overlay, {
      title: '重置密码：' + targetUser.username,
      width: '440px',
      body: h('div', { class: 'form' }, [
        errSlot,
        h('div', { class: 'field' }, [h('label', { class: 'field__label' }, '新密码（≥6位）'), pwdInput])
      ]),
      actions: [
        { label: '取消', tone: 'ghost' },
        {
          label: '确认重置',
          tone: 'primary',
          onClick: async function (close) {
            dom.clear(errSlot);
            try {
              await store.resetUserPassword(targetUser.id, pwdInput.value);
              close();
              toast('已重置「' + targetUser.username + '」的密码');
            } catch (err) {
              errSlot.appendChild(C.banner({ tone: 'danger', title: '重置失败', message: err.message }));
            }
          }
        }
      ]
    });
  }

  /* ================= 修改自己密码 ================= */

  function openChangePasswordModal() {
    const curInput = h('input', { class: 'input', type: 'password', placeholder: '输入当前密码' });
    const newInput = h('input', { class: 'input', type: 'password', placeholder: '输入新密码（至少 6 位）' });
    const cfmInput = h('input', { class: 'input', type: 'password', placeholder: '再次输入新密码' });
    const errSlot = h('div', null);

    C.modal.open(overlay, {
      title: '修改密码',
      width: '440px',
      body: h('div', { class: 'form' }, [
        errSlot,
        h('div', { class: 'field' }, [h('label', { class: 'field__label' }, '当前密码'), curInput]),
        h('div', { class: 'field' }, [h('label', { class: 'field__label' }, '新密码（≥6位）'), newInput]),
        h('div', { class: 'field' }, [h('label', { class: 'field__label' }, '确认新密码'), cfmInput])
      ]),
      actions: [
        { label: '取消', tone: 'ghost' },
        {
          label: '确认修改',
          tone: 'primary',
          onClick: async function (close) {
            dom.clear(errSlot);
            if (newInput.value !== cfmInput.value) {
              errSlot.appendChild(C.banner({ tone: 'warn', title: '输入不一致', message: '两次输入的新密码不一致。' }));
              return;
            }
            try {
              await store.changePassword(curInput.value, newInput.value);
              close();
              app.user = null;
              renderLogin('密码已修改，请使用新密码重新登录。');
            } catch (err) {
              errSlot.appendChild(C.banner({ tone: 'danger', title: '修改失败', message: err.message }));
            }
          }
        }
      ]
    });
  }

  /* ================= 本地同步 ================= */

  async function runAutoSync(isManual) {
    if (syncState.syncing) return;
    if (store.getDemo().offline) {
      if (isManual) toast('当前处于离线模式，联网后将自动同步', 'warn');
      return;
    }
    syncState.syncing = true;
    updateSyncPill();
    if (app.page === 'sync') renderSync();
    try {
      const res = await store.syncPending();
      syncState.syncing = false;
      updateSyncPill();
      if (res.syncedCount > 0 && res.failedCount === 0) {
        toast('已按「先入后出」同步 ' + res.syncedCount + ' 条本地记录到云端', 'success');
      } else if (res.failedCount > 0) {
        toast('同步完成：成功 ' + res.syncedCount + ' 条，失败 ' + res.failedCount + ' 条，请在同步页处理失败项', 'warn');
      } else if (isManual) {
        toast('暂无待同步记录，本地与云端已一致', 'info');
      }
      refreshCurrent();
    } catch (err) {
      syncState.syncing = false;
      updateSyncPill();
      setBanner({ tone: 'danger', title: '同步失败', message: err.message });
      if (app.page === 'sync') renderSync();
    }
  }

  function setOfflineMode(nextOffline) {
    const wasOffline = !!store.getDemo().offline;
    store.setDemo('offline', !!nextOffline);
    renderDemoPanel();
    updateSyncPill();
    if (!app.user) return;
    if (wasOffline && !nextOffline) {
      const counts = store.listSyncJournal().counts;
      if (counts.pending > 0) {
        toast('网络已恢复，正在按「先入后出」自动同步 ' + counts.pending + ' 条记录…', 'info');
        runAutoSync(false);
        return;
      }
      toast('网络已恢复', 'success');
      refreshCurrent();
      return;
    }
    if (!wasOffline && nextOffline) {
      toast('已切换为离线模式：入库/出库将暂存到本地账本', 'warn');
    }
    refreshCurrent();
  }

  function renderSync() {
    renderTicket += 1;
    chrome('本地同步', '本地预写账本（sync-journal.json）与主数据缓存（master-cache.json），联网后先入库后出库自动同步');
    const flags = store.getDemo();
    const snap = store.listSyncJournal();
    const panel = C.syncPanel({
      online: !flags.offline,
      lastMasterCacheAt: snap.lastMasterCacheAt,
      entries: snap.entries,
      counts: snap.counts,
      syncing: syncState.syncing,
      filter: syncState.filter,
      page: syncState.page,
      pageSize: syncState.pageSize,
      onFilterChange: function (nextFilter) {
        syncState.filter = nextFilter;
        syncState.page = 1;
      },
      onPageChange: function (nextPage) {
        syncState.page = nextPage;
      },
      onSyncNow: function () { runAutoSync(true); },
      onRetryItem: async function (clientRequestId) {
        if (syncState.syncing) return;
        if (store.getDemo().offline) {
          toast('当前处于离线模式，请先恢复联网后再重试', 'warn');
          return;
        }
        syncState.syncing = true;
        updateSyncPill();
        renderSync();
        try {
          const res = await store.retrySyncItem(clientRequestId);
          syncState.syncing = false;
          updateSyncPill();
          if (res.failedCount > 0) {
            toast('重试完成，仍有 ' + res.failedCount + ' 条失败，请核对原因', 'warn');
          } else {
            toast('重试成功，记录已同步至云端', 'success');
          }
          renderSync();
        } catch (err) {
          syncState.syncing = false;
          updateSyncPill();
          setBanner({ tone: 'danger', title: '重试失败', message: err.message });
          renderSync();
        }
      },
      onDeleteItem: function (clientRequestId) {
        try {
          store.deleteSyncItem(clientRequestId);
          toast('已从本地待同步账本移除该记录', 'info');
          updateSyncPill();
          renderSync();
        } catch (err) {
          setBanner({ tone: 'warn', title: '无法删除', message: err.message });
        }
      },
      onToggleOffline: function (nextOffline) {
        setOfflineMode(nextOffline);
      },
      dataDir: 'C:\\Users\\Administrator\\AppData\\Roaming\\FactoryMaterial',
      onOpenDataDir: function () {
        toast('演示环境：正式客户端会在资源管理器中打开本地数据目录', 'info');
      }
    });
    dom.clear(refs.viewEl).appendChild(panel);
    updateStamp();
    updateSyncPill();
  }

  /* ================= 常用物料设置 ================= */

  async function renderSettings() {
    const ticket = ++renderTicket;
    chrome('常用物料设置', '维护全厂入库 / 出库常用物料芯片显隐与顺序，并支持新增规格（不支持改名）');
    const flags = store.getDemo();
    let cfg;
    try {
      cfg = store.getQuickConfig();
    } catch (err) {
      if (ticket !== renderTicket) return;
      renderLoadError(err);
      return;
    }
    if (ticket !== renderTicket || app.page !== 'settings') return;

    const panel = C.settingsPanel({
      quickIn: cfg.in || [],
      quickOut: cfg.out || [],
      allMaterials: store.allMaterials(),
      offline: !!flags.offline,
      saving: settingsState.saving,
      onSaveQuick: async function (direction, names) {
        settingsState.saving = true;
        try {
          await store.saveQuickConfig(direction, names);
          settingsState.saving = false;
          toast('已保存' + (direction === 'in' ? '入库' : '出库') + '常用物料配置，录入弹窗已同步生效', 'success');
          renderSettings();
        } catch (err) {
          settingsState.saving = false;
          setBanner({ tone: 'danger', title: '保存配置失败', message: err.message });
          renderSettings();
        }
      },
      onCreateMaterial: async function (name, opts) {
        settingsState.saving = true;
        try {
          const created = await store.createMaterial(name, opts);
          settingsState.saving = false;
          toast('已新增规格「' + created + '」', 'success');
          renderSettings();
        } catch (err) {
          settingsState.saving = false;
          setBanner({ tone: 'danger', title: '新增规格失败', message: err.message });
          renderSettings();
        }
      }
    });

    dom.clear(refs.viewEl).appendChild(panel);
    updateStamp();
    updateSyncPill();
  }

  /* ================= 演示开关 ================= */

  function renderDemoPanel() {
    const flags = store.getDemo();
    dom.clear(demoSlot);
    demoSlot.appendChild(C.demoPanel({
      switches: [
        { key: 'empty', label: '空数据（列表 / 统计 / 结存）', checked: flags.empty },
        { key: 'offline', label: '断网（离线录入 / 恢复自动同步）', checked: flags.offline },
        { key: 'tokenExpired', label: '登录过期（401）', checked: flags.tokenExpired },
        { key: 'timeout', label: '保存超时（一次性）', checked: flags.timeout }
      ],
      onToggle: function (key, value) {
        if (key === 'offline') {
          setOfflineMode(value);
          return;
        }
        store.setDemo(key, value);
        if (app.user) refreshCurrent();
      },
      onReset: function () {
        store.reset();
        history.replaceState(null, '', location.pathname);
        location.reload();
      },
      hint: '离线同步演示：勾选「断网」后录入入库/出库 → 到「同步」页查看本地账本 → 取消「断网」观察先入后出自动同步。'
    }));
  }

  /* ================= 启动 ================= */

  renderLogin();
  renderDemoPanel();
})(window.Proto);