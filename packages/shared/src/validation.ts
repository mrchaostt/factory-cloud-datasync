import type { Direction } from './dto.js';

/** 十进制字符串：1~15 位整数 + 最多 3 位小数，不带符号 */
export const DECIMAL_PATTERN = /^\d{1,15}(\.\d{1,3})?$/;

export const OCCURRED_ON_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const MATERIAL_NAME_MAX_LENGTH = 100;

export const DEFAULT_PAGE_SIZE = 20;

export const MIN_PAGE_SIZE = 1;

export const MAX_PAGE_SIZE = 100;

export interface ValidationIssue {
  field: string;
  message: string;
}

export interface PageParams {
  page: number;
  pageSize: number;
}

export function isDecimal(value: unknown): value is string {
  return typeof value === 'string' && DECIMAL_PATTERN.test(value);
}

/** 数值 > 0；不用浮点，避免 "0.000"/"0.0000001" 之类的判断误差 */
export function isPositiveDecimal(value: unknown): boolean {
  if (!isDecimal(value)) {
    return false;
  }
  return /[1-9]/.test(value);
}

export function isDirection(value: unknown): value is Direction {
  return value === 'in' || value === 'out';
}

/** 校验 YYYY-MM-DD 且是真实存在的日期（拒绝 2026-02-30） */
export function isOccurredOn(value: unknown): value is string {
  if (typeof value !== 'string' || !OCCURRED_ON_PATTERN.test(value)) {
    return false;
  }
  const [yearText, monthText, dayText] = value.split('-');
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  if (month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
  );
}

export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_PATTERN.test(value);
}

/** 物料名称：去首尾空格；写库前必须调用 */
export function normalizeMaterialName(value: string): string {
  return value.trim();
}

/** 返回错误文案；合法返回 null */
export function validateMaterialName(value: unknown): string | null {
  if (typeof value !== 'string') {
    return '物料名称必须是字符串。';
  }
  const name = normalizeMaterialName(value);
  if (name.length === 0) {
    return '物料名称不能为空。';
  }
  if (name.length > MATERIAL_NAME_MAX_LENGTH) {
    return `物料名称不能超过 ${MATERIAL_NAME_MAX_LENGTH} 个字符。`;
  }
  return null;
}

/** page 默认 1 且只增不减；pageSize 默认 20、超界向上限/下限裁剪 */
export function normalizePageParams(input: { page?: number; pageSize?: number } = {}): PageParams {
  const page = Number.isFinite(input.page) && (input.page as number) >= 1
    ? Math.floor(input.page as number)
    : 1;
  const rawSize = input.pageSize;
  const pageSize = Number.isFinite(rawSize)
    ? Math.min(MAX_PAGE_SIZE, Math.max(MIN_PAGE_SIZE, Math.floor(rawSize as number)))
    : DEFAULT_PAGE_SIZE;
  return { page, pageSize };
}

function validateDecimalField(
  fields: Record<string, unknown>,
  field: string,
  label: string,
): ValidationIssue | null {
  const value = fields[field];
  if (value === undefined || value === null || value === '') {
    return { field, message: `${label}不能为空。` };
  }
  if (!isDecimal(value)) {
    return { field, message: `${label}必须是十进制字符串，最多 3 位小数。` };
  }
  if (!isPositiveDecimal(value)) {
    return { field, message: `${label}必须大于 0。` };
  }
  return null;
}

/** 整条新增的字段校验（服务端必须重新校验，客户端仅用于提前提示） */
export function validateMovementInput(input: Record<string, unknown>): ValidationIssue[] {
  const issues: ValidationIssue[] = [];

  if (!isDirection(input.direction)) {
    issues.push({ field: 'direction', message: '方向必须是 in 或 out。' });
  }
  if (!isOccurredOn(input.occurredOn)) {
    issues.push({ field: 'occurredOn', message: '日期必须是 YYYY-MM-DD 的有效日期。' });
  }
  if (!isUuid(input.materialId)) {
    issues.push({ field: 'materialId', message: '物料必须是主数据中的物料。' });
  }
  for (const issue of [
    validateDecimalField(input, 'quantity', '数量'),
    validateDecimalField(input, 'weightKg', '重量'),
  ]) {
    if (issue) {
      issues.push(issue);
    }
  }
  return issues;
}

/** 部分更新校验：至少一个业务字段，且出现的字段必须合法 */
export function validateMovementPatch(input: Record<string, unknown>): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const present = ['direction', 'occurredOn', 'materialId', 'quantity', 'weightKg'].filter(
    (field) => input[field] !== undefined,
  );
  if (present.length === 0) {
    return [{ field: 'body', message: '至少需要提交一个业务字段。' }];
  }
  for (const issue of validateMovementInput(input)) {
    if (present.includes(issue.field)) {
      issues.push(issue);
    }
  }
  return issues;
}