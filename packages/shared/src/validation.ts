import type { Direction, Role } from './dto.js';

/** 十进制字符串：1~15 位整数 + 最多 3 位小数，不带符号 */
export const DECIMAL_PATTERN = /^\d{1,15}(\.\d{1,3})?$/;

export const OCCURRED_ON_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const MATERIAL_NAME_MAX_LENGTH = 100;

export const WORKER_NAME_MAX_LENGTH = 50;

export const WORKER_PHONE_MAX_LENGTH = 30;

export const DESTINATION_MAX_LENGTH = 100;

export const CLIENT_REQUEST_ID_MAX_LENGTH = 128;

export const USERNAME_MAX_LENGTH = 50;

export const DISPLAY_NAME_MAX_LENGTH = 50;

/** 与 scripts/lib/password.mjs 的 PASSWORD_MIN_LENGTH 保持完全一致（当前为 6） */
export const PASSWORD_MIN_LENGTH = 6;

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

export function isRole(value: unknown): value is Role {
  return value === 'admin' || value === 'logger';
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

/** 工人姓名：去首尾空格；写库前必须调用 */
export function normalizeWorkerName(value: string): string {
  return value.trim();
}

/** 工人电话：去首尾空格；空白串按未填写处理 */
export function normalizeWorkerPhone(value: string): string {
  return value.trim();
}

/** 出库去向：去首尾空格；写库前必须调用 */
export function normalizeDestination(value: string): string {
  return value.trim();
}

/** 返回错误文案；合法返回 null。出库去向选填：null/undefined/空白串均视为未填写 */
export function validateDestination(value: unknown): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value !== 'string') {
    return '出库去向必须是字符串。';
  }
  const destination = normalizeDestination(value);
  if (destination.length === 0) {
    return null;
  }
  if (destination.length > DESTINATION_MAX_LENGTH) {
    return `出库去向不能超过 ${DESTINATION_MAX_LENGTH} 个字符。`;
  }
  return null;
}

/** 校验客户端幂等键：选填，非空时限长 128 字符 */
export function validateClientRequestId(value: unknown): string | null {
  if (value === null || value === undefined || value === '') {
    return null;
  }
  if (typeof value !== 'string') {
    return 'clientRequestId 必须是字符串。';
  }
  const trimmed = value.trim();
  if (trimmed.length > CLIENT_REQUEST_ID_MAX_LENGTH) {
    return `clientRequestId 不能超过 ${CLIENT_REQUEST_ID_MAX_LENGTH} 个字符。`;
  }
  return null;
}

/** 返回错误文案；合法返回 null。工人允许重名，只校验为空与长度 */
export function validateWorkerName(value: unknown): string | null {
  if (typeof value !== 'string') {
    return '工人姓名必须是字符串。';
  }
  const name = normalizeWorkerName(value);
  if (name.length === 0) {
    return '工人姓名不能为空。';
  }
  if (name.length > WORKER_NAME_MAX_LENGTH) {
    return `工人姓名不能超过 ${WORKER_NAME_MAX_LENGTH} 个字符。`;
  }
  return null;
}

/** 返回错误文案；合法返回 null。电话选填：null/undefined/空串均视为未填写 */
export function validateWorkerPhone(value: unknown): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value !== 'string') {
    return '工人电话号码必须是字符串。';
  }
  const phone = normalizeWorkerPhone(value);
  if (phone.length === 0) {
    return null;
  }
  if (phone.length > WORKER_PHONE_MAX_LENGTH) {
    return `工人电话号码不能超过 ${WORKER_PHONE_MAX_LENGTH} 个字符。`;
  }
  return null;
}

/** 密码长度校验：与脚本创建账号/重置密码的口径一致，不做 trim */
export function validatePassword(value: unknown): string | null {
  if (typeof value !== 'string') {
    return '密码必须是字符串。';
  }
  if (value.length < PASSWORD_MIN_LENGTH) {
    return `密码至少 ${PASSWORD_MIN_LENGTH} 位。`;
  }
  return null;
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
export function validateMovementInput(
  input: Record<string, unknown>,
  options: { requireWorker?: boolean; requireDestination?: boolean } = {},
): ValidationIssue[] {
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
  const workerId = input.workerId;
  const workerAbsent = workerId === undefined || workerId === null || workerId === '';
  if (workerAbsent) {
    if (options.requireWorker) {
      issues.push({ field: 'workerId', message: '请选择工人。' });
    }
  } else if (!isUuid(workerId)) {
    issues.push({ field: 'workerId', message: '工人必须是有效的工人记录。' });
  }
  const destination = input.destination;
  const destinationAbsent =
    destination === undefined ||
    destination === null ||
    (typeof destination === 'string' && normalizeDestination(destination).length === 0);
  if (destinationAbsent) {
    if (options.requireDestination) {
      issues.push({ field: 'destination', message: '请填写出库去向。' });
    }
  } else {
    const destinationMessage = validateDestination(destination);
    if (destinationMessage) {
      issues.push({ field: 'destination', message: destinationMessage });
    }
  }
  const clientRequestIdMessage = validateClientRequestId(input.clientRequestId);
  if (clientRequestIdMessage) {
    issues.push({ field: 'clientRequestId', message: clientRequestIdMessage });
  }
  return issues;
}

/** 部分更新校验：至少一个业务字段，且出现的字段必须合法 */
export function validateMovementPatch(input: Record<string, unknown>): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const present = [
    'direction',
    'occurredOn',
    'materialId',
    'quantity',
    'weightKg',
    'workerId',
    'destination',
  ].filter((field) => input[field] !== undefined);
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

/** 批量录入多条规格：入库要求 workerId，出库去向选填，items 非空且逐条校验 */
export function validateMovementBatchInput(
  input: Record<string, unknown>,
  options: { requireWorker?: boolean; requireDestination?: boolean } = {},
): ValidationIssue[] {
  const issues: ValidationIssue[] = [];

  if (!isDirection(input.direction)) {
    issues.push({ field: 'direction', message: '方向必须是 in 或 out。' });
  }
  if (!isOccurredOn(input.occurredOn)) {
    issues.push({ field: 'occurredOn', message: '日期必须是 YYYY-MM-DD 的有效日期。' });
  }

  const requireWorker = options.requireWorker ?? input.direction !== 'out';
  const requireDestination = options.requireDestination ?? false;

  const workerId = input.workerId;
  const workerAbsent = workerId === undefined || workerId === null || workerId === '';
  if (workerAbsent) {
    if (requireWorker) {
      issues.push({ field: 'workerId', message: '请选择工人。' });
    }
  } else if (!isUuid(workerId)) {
    issues.push({ field: 'workerId', message: '工人必须是有效的工人记录。' });
  }

  const destination = input.destination;
  const destinationAbsent = destination === undefined || destination === null || destination === '';
  if (destinationAbsent) {
    if (requireDestination) {
      issues.push({ field: 'destination', message: '请填写出库去向。' });
    }
  } else {
    const destinationMessage = validateDestination(destination);
    if (destinationMessage) {
      issues.push({ field: 'destination', message: destinationMessage });
    }
  }

  const clientRequestIdMessage = validateClientRequestId(input.clientRequestId);
  if (clientRequestIdMessage) {
    issues.push({ field: 'clientRequestId', message: clientRequestIdMessage });
  }

  const items = input.items;
  if (!Array.isArray(items) || items.length === 0) {
    issues.push({ field: 'items', message: '至少需要提交一条规格产量。' });
    return issues;
  }

  items.forEach((raw, index) => {
    const item = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {};
    if (!isUuid(item.materialId)) {
      issues.push({ field: `items[${index}].materialId`, message: '物料必须是主数据中的物料。' });
    }
    for (const issue of [
      validateDecimalField(item, 'quantity', `第 ${index + 1} 条数量`),
      validateDecimalField(item, 'weightKg', `第 ${index + 1} 条重量`),
    ]) {
      if (issue) {
        issues.push({ field: `items[${index}].${issue.field}`, message: issue.message });
      }
    }
  });
  return issues;
}