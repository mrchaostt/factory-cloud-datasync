function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

export function formatClock(date: Date): string {
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`;
}

/** ISO 时间 → HH:mm:ss；无效时间返回空串，避免界面出现 NaN:NaN:NaN */
export function formatIsoTime(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? '' : formatClock(date);
}

/** YYYY-MM-DD → MM-DD；非该格式原样返回 */
export function formatShortDate(iso: string): string {
  return /^\d{4}-\d{2}-\d{2}$/.test(iso) ? iso.slice(5) : iso;
}

const WEEKDAYS = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];

export function formatDateFullCN(date: Date): string {
  return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日 ${WEEKDAYS[date.getDay()] ?? ''}`;
}

/** YYYY-MM-DD（服务端北京时间基准日）→ 2026年11月27日 星期五；非该格式原样返回 */
export function formatDateFullCNFromISO(iso: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!match) {
    return iso;
  }
  return formatDateFullCN(new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
}

/** 数量（件）展示：整数去尾零（"120.000" → "120"、"0.000" → "0"），非零小数仅去末尾多余 0 */
export function formatQuantity(value: string): string {
  const trimmed = value.trim();
  if (!/^-?\d+(?:\.\d+)?$/.test(trimmed)) {
    return value;
  }
  if (!trimmed.includes('.')) {
    return trimmed;
  }
  const stripped = trimmed.replace(/\.?0+$/, '');
  return stripped === '-0' ? '0' : stripped;
}
