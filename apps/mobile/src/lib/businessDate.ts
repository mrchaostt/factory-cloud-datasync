/** 上海业务日固定 UTC+8（无夏令时），不依赖设备时区。 */
const SHANGHAI_OFFSET_MS = 8 * 60 * 60 * 1000;

const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

/** 当前上海业务日 YYYY-MM-DD */
export function todayInShanghai(now: Date = new Date()): string {
  const base = Number.isNaN(now.getTime()) ? new Date() : now;
  return new Date(base.getTime() + SHANGHAI_OFFSET_MS).toISOString().slice(0, 10);
}

/** 严格校验 YYYY-MM-DD 且日期真实存在（拒绝 2026-02-30） */
export function isValidBusinessDate(value: string): boolean {
  const match = DATE_PATTERN.exec(value);
  if (!match) {
    return false;
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 1900 || year > 9999) {
    return false;
  }
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

/** 在业务日上前后移动；无效输入回落到上海当天，便于修正手输错误 */
export function shiftBusinessDate(value: string, days: number): string {
  if (!isValidBusinessDate(value)) {
    return todayInShanghai();
  }
  const [year = 0, month = 1, day = 1] = value.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  date.setUTCDate(date.getUTCDate() + days);
  return `${date.getUTCFullYear()}-${pad2(date.getUTCMonth() + 1)}-${pad2(date.getUTCDate())}`;
}
