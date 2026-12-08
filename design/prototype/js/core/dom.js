/**
 * dom —— 原型公共 DOM 工具
 * 职责：元素构造、图标、日期/时间格式化。无业务逻辑。
 */
window.Proto = window.Proto || {};
(function (P) {
  'use strict';

  const ICONS = {
    home: '<path d="M3.5 10.7 12 3.6l8.5 7.1V20a.9.9 0 0 1-.9.9h-4.7v-6.2H9.1v6.2H4.4a.9.9 0 0 1-.9-.9z"/>',
    list: '<path d="M8 6h12M8 12h12M8 18h12"/><circle cx="4" cy="6" r="1"/><circle cx="4" cy="12" r="1"/><circle cx="4" cy="18" r="1"/>',
    box: '<path d="M3.5 7.3 12 3.2l8.5 4.1v9.4L12 20.8l-8.5-4.1z"/><path d="M3.5 7.3 12 11.4l8.5-4.1M12 11.4v9.4"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    arrowIn: '<path d="M12 5v14M6 13l6 6 6-6"/>',
    arrowOut: '<path d="M12 19V5M6 11l6-6 6 6"/>',
    search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m15.4 15.4 4.1 4.1"/>',
    refresh: '<path d="M20.5 12a8.5 8.5 0 1 1-2.6-6.1"/><path d="M20.5 4.2v5.1h-5.1"/>',
    edit: '<path d="M4 20h4.2L20 8.2 15.8 4 4 15.8z"/><path d="M13.8 6.2 17.8 10.2"/>',
    trash: '<path d="M4 7h16M9.5 7V4.2h5V7M6.4 7l1 12.3a1 1 0 0 0 1 .7h7.2a1 1 0 0 0 1-.7L17.6 7"/>',
    alert: '<path d="M12 4.2 21 19.5H3z"/><path d="M12 9.6v4.2M12 16.7v.1"/>',
    info: '<circle cx="12" cy="12" r="8.6"/><path d="M12 11v5.2M12 7.9v.1"/>',
    check: '<path d="m4.5 12.4 4.7 4.7L19.5 6.8"/>',
    close: '<path d="M6 6l12 12M18 6 6 18"/>',
    chevronRight: '<path d="m9.5 5.5 6.5 6.5-6.5 6.5"/>',
    chevronLeft: '<path d="m14.5 5.5-6.5 6.5 6.5 6.5"/>',
    wifiOff: '<path d="M3 3l18 18"/><path d="M8.6 15.2a5 5 0 0 1 6.8 0M5 11.8a10 10 0 0 1 3.3-2.1M19 11.8a10 10 0 0 0-3.3-2.1M2 8.5a14 14 0 0 1 4.2-2.2M22 8.5a14 14 0 0 0-6.1-2.6"/><circle cx="12" cy="18.6" r=".9" fill="currentColor" stroke="none"/>',
    lock: '<rect x="4.5" y="10.5" width="15" height="10" rx="2"/><path d="M8 10.5V7.8a4 4 0 0 1 8 0v2.7"/>',
    clock: '<circle cx="12" cy="12" r="8.6"/><path d="M12 7.4V12l3.2 2"/>',
    user: '<circle cx="12" cy="8.4" r="3.8"/><path d="M4.8 20.2a7.6 7.6 0 0 1 14.4 0"/>',
    calendar: '<rect x="3.6" y="5.4" width="16.8" height="15" rx="2"/><path d="M3.6 10h16.8M8 3.4v3.8M16 3.4v3.8"/>',
    filter: '<path d="M4 5.5h16l-6.2 7.2v6.1l-3.6-1.8v-4.3z"/>',
    more: '<circle cx="6" cy="12" r="1.2" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.2" fill="currentColor" stroke="none"/><circle cx="18" cy="12" r="1.2" fill="currentColor" stroke="none"/>',
    doc: '<path d="M6 3.5h8l4.5 4.5v12.5H6z"/><path d="M14 3.5V8h4.5M9 12h6M9 15.6h6"/>',
    users: '<circle cx="9" cy="8.2" r="3.2"/><path d="M3.4 19.6a5.8 5.8 0 0 1 11.2 0"/><circle cx="16.6" cy="9.2" r="2.5"/><path d="M15.8 14.3a4.6 4.6 0 0 1 4.8 5.3"/>',
    settings: '<circle cx="12" cy="12" r="3.2"/><path d="M19.4 15a1.6 1.6 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.6 1.6 0 0 0-1.8-.3 1.6 1.6 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.6 1.6 0 0 0-1-1.5 1.6 1.6 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.6 1.6 0 0 0 .3-1.8 1.6 1.6 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.6 1.6 0 0 0 1.5-1 1.6 1.6 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.6 1.6 0 0 0 1.8.3h.1a1.6 1.6 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.6 1.6 0 0 0 1 1.5 1.6 1.6 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.6 1.6 0 0 0-.3 1.8v.1a1.6 1.6 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.6 1.6 0 0 0-1.5 1z"/>',
    key: '<circle cx="7.5" cy="15.5" r="4.2"/><path d="m10.8 12.2 8.7-8.7M16.5 6.5l2.5 2.5M14 9l2.2 2.2"/>',
    shield: '<path d="M12 3.2 4.8 6.2v5.4c0 4.6 3.1 8.1 7.2 9.2 4.1-1.1 7.2-4.6 7.2-9.2V6.2z"/><path d="m9 12.2 2.1 2.1 4.1-4.1"/>',
    phone: '<path d="M5.4 4.2h3.4l1.5 3.8-2.1 1.6a11.4 11.4 0 0 0 6.2 6.2l1.6-2.1 3.8 1.5v3.4a1.6 1.6 0 0 1-1.7 1.6A15.4 15.4 0 0 1 3.8 5.9 1.6 1.6 0 0 1 5.4 4.2z"/>'
  };

  function icon(name, size) {
    const span = document.createElement('span');
    span.className = 'ic';
    if (size) {
      span.style.width = size + 'px';
      span.style.height = size + 'px';
    }
    span.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" ' +
      'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + (ICONS[name] || '') + '</svg>';
    return span;
  }

  function append(el, children) {
    if (children === null || children === undefined || children === false) return;
    const list = Array.isArray(children) ? children : [children];
    list.forEach(function (child) {
      if (child === null || child === undefined || child === false) return;
      if (Array.isArray(child)) {
        append(el, child);
        return;
      }
      el.appendChild(child instanceof Node ? child : document.createTextNode(String(child)));
    });
  }

  function h(tag, props, children) {
    const el = document.createElement(tag);
    if (props) {
      Object.keys(props).forEach(function (key) {
        const value = props[key];
        if (value === null || value === undefined || value === false) return;
        if (key === 'class') el.className = value;
        else if (key === 'text') el.textContent = value;
        else if (key === 'html') el.innerHTML = value;
        else if (key === 'dataset') Object.assign(el.dataset, value);
        else if (key === 'style') Object.assign(el.style, value);
        else if (key === 'ref') el.__ref = value;
        else if (key.slice(0, 2) === 'on' && typeof value === 'function') {
          el.addEventListener(key.slice(2).toLowerCase(), value);
        } else if (value === true) el.setAttribute(key, '');
        else el.setAttribute(key, value);
      });
    }
    append(el, children);
    return el;
  }

  function clear(el) {
    while (el.firstChild) el.removeChild(el.firstChild);
    return el;
  }

  function pad(n) {
    return String(n).padStart(2, '0');
  }

  function clock(date) {
    const d = date || new Date();
    return pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
  }

  function clockShort(date) {
    const d = date || new Date();
    return pad(d.getHours()) + ':' + pad(d.getMinutes());
  }

  function dateISO(date) {
    const d = date || new Date();
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }

  function dateCN(iso) {
    const parts = String(iso).split('-');
    return Number(parts[1]) + '月' + Number(parts[2]) + '日';
  }

  /* 业务日期统一按 Asia/Shanghai 计算，不随浏览器本地时区漂移 */
  function dateISOShanghai(date) {
    const d = date || new Date();
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Shanghai',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    }).format(d);
  }

  function isValidDateISO(iso) {
    const text = String(iso || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return false;
    return shiftDateISO(text, 0) === text;
  }

  /* 以 UTC 正午为锚点做纯日期加减，避开夏令时与本地时区 */
  function shiftDateISO(iso, days) {
    const parts = String(iso).split('-');
    const d = new Date(Date.UTC(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]), 12));
    d.setUTCDate(d.getUTCDate() + (Number(days) || 0));
    return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate());
  }

  /* 按月取区间：offset=0 取「本月 1 日至 today」，offset=-1 取上一个自然月整月 */
  function monthRangeISO(todayISO, offset) {
    const parts = String(todayISO || dateISOShanghai()).split('-');
    const start = new Date(Date.UTC(Number(parts[0]), Number(parts[1]) - 1 + (Number(offset) || 0), 1, 12));
    const from = start.getUTCFullYear() + '-' + pad(start.getUTCMonth() + 1) + '-01';
    if (!offset) return { from: from, to: String(todayISO) };
    const end = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 0, 12));
    return {
      from: from,
      to: end.getUTCFullYear() + '-' + pad(end.getUTCMonth() + 1) + '-' + pad(end.getUTCDate())
    };
  }

  /* 导出时间段快捷预设：今天 / 近 7 天 / 本月 / 上月 */
  function rangePresetISO(preset, todayISO) {
    const today = String(todayISO || dateISOShanghai());
    if (preset === 'last7') return { from: shiftDateISO(today, -6), to: today };
    if (preset === 'lastMonth') return monthRangeISO(today, -1);
    if (preset === 'month') return monthRangeISO(today, 0);
    return { from: today, to: today };
  }

  const WEEK = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];

  function dateFullCN(date) {
    const d = date || new Date();
    return d.getFullYear() + '年' + (d.getMonth() + 1) + '月' + d.getDate() + '日 ' + WEEK[d.getDay()];
  }

  function mount(parent, node) {
    clear(parent).appendChild(node);
    return node;
  }

  P.dom = {
    h: h,
    icon: icon,
    append: append,
    clear: clear,
    clock: clock,
    clockShort: clockShort,
    dateISO: dateISO,
    dateISOShanghai: dateISOShanghai,
    isValidDateISO: isValidDateISO,
    shiftDateISO: shiftDateISO,
    monthRangeISO: monthRangeISO,
    rangePresetISO: rangePresetISO,
    dateCN: dateCN,
    dateFullCN: dateFullCN,
    mount: mount
  };
})(window.Proto);