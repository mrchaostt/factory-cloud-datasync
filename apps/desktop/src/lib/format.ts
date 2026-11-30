const WEEK = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

export function clock(date: Date = new Date()): string {
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

export function dateISO(date: Date = new Date()): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

const SHANGHAI_DATE = new Intl.DateTimeFormat('en-US', {
  timeZone: 'Asia/Shanghai',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit'
});

/** 云端业务日口径：Asia/Shanghai 的 YYYY-MM-DD，不随本机时区变化 */
export function shanghaiDateISO(date: Date = new Date()): string {
  let year = '';
  let month = '';
  let day = '';
  for (const part of SHANGHAI_DATE.formatToParts(date)) {
    if (part.type === 'year') {
      year = part.value;
    } else if (part.type === 'month') {
      month = part.value;
    } else if (part.type === 'day') {
      day = part.value;
    }
  }
  if (!year || !month || !day) {
    throw new Error('无法解析上海业务日期。');
  }
  return `${year}-${month}-${day}`;
}

export function dateFullCN(date: Date = new Date()): string {
  return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日 ${WEEK[date.getDay()]}`;
}

/** YYYY-MM-DD（服务端 Asia/Shanghai 基准日）→ 2026年11月27日 星期五；非该格式原样返回 */
export function dateFullCNFromISO(iso: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!match) {
    return iso;
  }
  return dateFullCN(new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
}

export function shortDateTime(iso: string | null | undefined): string {
  if (!iso) {
    return '—';
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(
    date.getMinutes()
  )}`;
}

/** 列表里展示操作者：接口只给 id，若是当前登录人则换成姓名 */
export function actorLabel(id: string | null | undefined, currentUserId: string, currentUserName: string): string {
  if (!id) {
    return '—';
  }
  return id === currentUserId ? currentUserName : id;
}

/** 数量展示格式化：纯整数/带 .000 输出整数串；若遇意外非零小数仅去末尾多余 0，不静默截断 */
export function formatQuantity(value: string): string {
  const trimmed = value.trim();
  if (!/^-?\d+(?:\.\d+)?$/.test(trimmed)) {
    return trimmed;
  }
  const negative = trimmed.startsWith('-');
  const unsigned = negative ? trimmed.slice(1) : trimmed;
  const [integerRaw = '0', fractionRaw = ''] = unsigned.split('.');
  const integer = integerRaw.replace(/^0+(?=\d)/, '');
  const fraction = fractionRaw.replace(/0+$/, '');
  const formatted = fraction ? `${integer}.${fraction}` : integer;
  return negative && formatted !== '0' ? `-${formatted}` : formatted;
}