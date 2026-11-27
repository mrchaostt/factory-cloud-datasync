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

  const movements = { keyword: '', direction: '', page: 1, pageSize: 5, total: 0, items: [] };
  const stocks = { keyword: '', page: 1, pageSize: 5, total: 0, items: [] };

  const bootPage = params.get('page') || 'login';
  const bootDemo = params.get('demo') || '';

  let ticket = 0;
  let refs = {};
  let demoBootApplied = false;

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
      class: 'input', type: 'text', value: 'viewer01', autocomplete: 'username', 'aria-label': '用户名'
    });
    const password = h('input', {
      class: 'input', type: 'password', value: 'demo1234', autocomplete: 'current-password', 'aria-label': '密码'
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

    const view = h('div', { class: 'm-login' }, [
      h('div', { class: 'm-login__brand' }, [
        h('div', { class: 'm-login__mark' }, '入出库'),
        h('div', null, [
          h('div', { class: 'm-login__suite' }, 'FACTORY MATERIAL · ANDROID'),
          h('div', { style: { fontSize: '12px', color: 'var(--ink-2)', fontWeight: '600' } }, '工厂物料入出库管理')
        ])
      ]),
      h('h1', { class: 'm-login__title' }, '查看员登录'),
      h('p', { class: 'm-login__desc' }, '登录后查看今日统计、流水和物料结存。手机端只读，不提供新增、编辑、删除。'),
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
      h('div', { class: 'm-login__hint' }, [
        '演示账号：',
        h('code', null, 'viewer01'),
        '，密码 ',
        h('code', null, 'demo1234'),
        h('br'),
        '查看员账号用于手机端；录入员账号只配发到工厂电脑。'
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
    const target = app.returnPage || (bootPage !== 'login' ? bootPage : 'home');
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
      { key: 'stock', label: '结存', icon: 'box' }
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
  }

  function refreshCurrent() {
    if (!app.user) return Promise.resolve();
    if (app.page === 'home') return loadHome();
    if (app.page === 'movements') return loadMovements(false);
    if (app.page === 'stock') return loadStock(false);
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
      keyword: movements.keyword,
      direction: movements.direction,
      onSubmit: function (values) {
        movements.keyword = values.keyword;
        movements.direction = values.direction;
        loadMovements(false);
      }
    }));

    if (app.loading && !movements.items.length) {
      refs.pageEl.appendChild(loadingBlock());
      return;
    }

    if (!movements.items.length) {
      const filtered = !!(movements.keyword || movements.direction);
      refs.pageEl.appendChild(C.emptyState({
        title: filtered ? '没有符合条件的流水' : '暂无流水记录',
        description: filtered ? '试试更换关键字或选择「全部」。' : '电脑端录入入库或出库后，这里会显示最新记录。'
      }));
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
  }

  /* ================= 结存 ================= */

  async function loadStock(append) {
    const myTicket = ++ticket;
    app.page = 'stock';
    setHeader('结存', '按编码 + 规格汇总');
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
      fields: ['keyword'],
      keyword: stocks.keyword,
      placeholder: '搜索编码 / 名称 / 规格',
      onSubmit: function (values) {
        stocks.keyword = values.keyword;
        loadStock(false);
      }
    }));

    if (app.loading && !stocks.items.length) {
      refs.pageEl.appendChild(loadingBlock());
      return;
    }

    if (!stocks.items.length) {
      refs.pageEl.appendChild(C.emptyState({
        title: stocks.keyword ? '没有匹配的物料结存' : '暂无结存数据',
        description: stocks.keyword ? '试试更换关键字。' : '电脑端录入入库流水后，这里按「编码 + 规格」显示结存。'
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