import { DECIMAL_PATTERN } from '@factory-cloud-datasnyc/shared';

const SCALE = 3;

/**
 * 十进制字符串定点运算（BigInt，3 位小数）。
 * 全程不经过浮点：仅用于展示派生值（编辑结存、409 差额），
 * 业务合计一律以服务端 numeric 结果为准。
 */
export function normalizeDecimal(value: string): string | null {
  const trimmed = value.trim();
  if (!DECIMAL_PATTERN.test(trimmed)) {
    return null;
  }
  const [integerRaw = '', fractionRaw = ''] = trimmed.split('.');
  const integer = integerRaw.replace(/^0+(?=\d)/, '');
  const fraction = `${fractionRaw}000`.slice(0, SCALE);
  return `${integer}.${fraction}`;
}

/** 允许负号的定点字符串（服务端「操作后结存」可能为负）；-0.000 归一为 0.000 */
export function normalizeSignedDecimal(value: string): string | null {
  const trimmed = value.trim();
  const negative = trimmed.startsWith('-');
  const normalized = normalizeDecimal(negative ? trimmed.slice(1) : trimmed);
  if (normalized === null) {
    return null;
  }
  return negative && normalized !== '0.000' ? `-${normalized}` : normalized;
}

export function toUnits(value: string): bigint | null {
  const normalized = normalizeSignedDecimal(value);
  if (normalized === null) {
    return null;
  }
  const negative = normalized.startsWith('-');
  const [integer = '0', fraction = '000'] = (negative ? normalized.slice(1) : normalized).split('.');
  const units = BigInt(`${integer}${fraction}`);
  return negative ? -units : units;
}

export function fromUnits(units: bigint): string {
  const negative = units < 0n;
  const padded = (negative ? -units : units).toString().padStart(SCALE + 1, '0');
  const integer = padded.slice(0, padded.length - SCALE);
  const fraction = padded.slice(padded.length - SCALE);
  return `${negative ? '-' : ''}${integer}.${fraction}`;
}

export function addDecimal(left: string, right: string): string | null {
  const a = toUnits(left);
  const b = toUnits(right);
  if (a === null || b === null) {
    return null;
  }
  return fromUnits(a + b);
}

export function subtractDecimal(left: string, right: string): string | null {
  const a = toUnits(left);
  const b = toUnits(right);
  if (a === null || b === null) {
    return null;
  }
  return fromUnits(a - b);
}

/** a<b → -1，a=b → 0，a>b → 1；任一非法返回 null */
export function compareDecimal(left: string, right: string): number | null {
  const a = toUnits(left);
  const b = toUnits(right);
  if (a === null || b === null) {
    return null;
  }
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

/** 差值小于 0 时归零，用于「超出 X 件」文案 */
export function clampGap(value: string | null): string {
  if (value === null) {
    return '0.000';
  }
  const units = toUnits(value);
  return units === null || units < 0n ? '0.000' : fromUnits(units);
}

/** 结存展示值不允许为负（服务端保证不会出现负结存） */
export function clampBalance(value: string | null): string {
  if (value === null) {
    return '0.000';
  }
  const units = toUnits(value);
  return units === null || units < 0n ? '0.000' : fromUnits(units);
}