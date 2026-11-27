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