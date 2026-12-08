import type { AssignableRole, Direction, Permission, Role } from './dto.js';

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
  return value === 'boss' || value === 'admin' || value === 'logger';
}

/** 可分配角色：boss 唯一，不允许经接口创建或变更 */
export function isAssignableRole(value: unknown): value is AssignableRole {
  return value === 'admin' || value === 'logger';
}

/** 全部权限码，顺序即规范归一化顺序 */
export const ALL_PERMISSIONS: readonly Permission[] = ['movements:write', 'workers:manage'];

/** 录入员默认权限：保留三期「可录入流水」行为 */
export const DEFAULT_LOGGER_PERMISSIONS: readonly Permission[] = ['movements:write'];

export function isPermission(value: unknown): value is Permission {
  return value === 'movements:write' || value === 'workers:manage';
}

export function isBossRole(role: string | undefined | null): boolean {
  return role === 'boss';
}

/** 管理角色：老板与管理员拥有全部业务与账号管理权限 */
export function isManagerRole(role: string | undefined | null): boolean {
  return role === 'boss' || role === 'admin';
}

/**
 * 归一化权限数组：过滤非法值、去重，并按 ALL_PERMISSIONS 顺序输出。
 * 非数组一律返回 []（缺失权限视为无权限）。
 */
export function normalizePermissions(value: unknown): Permission[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const granted = new Set<Permission>();
  for (const item of value) {
    if (isPermission(item)) {
      granted.add(item);
    }
  }
  return ALL_PERMISSIONS.filter((permission) => granted.has(permission));
}

/** 返回错误文案；合法返回 null。权限必须是由合法权限码组成的数组 */
export function validatePermissions(value: unknown): string | null {
  if (!Array.isArray(value)) {
    return '权限必须是数组。';
  }
  for (const item of value) {
    if (!isPermission(item)) {
      return '权限只能是 movements:write 或 workers:manage。';
    }
  }
  return null;
}

/** 权限判定：boss / admin 拥有全部权限，logger 按 permissions 逐项判定 */
export function hasPermission(
  user: { role: Role; permissions?: readonly Permission[] } | null | undefined,
  permission: Permission,
): boolean {
  if (!user) {
    return false;
  }
  if (isManagerRole(user.role)) {
    return true;
  }
  return Array.isArray(user.permissions) && user.permissions.includes(permission);
}

/**
 * 账号管理权：不可操作自己，不可操作 boss（无论操作者是谁）。
 * boss 可管理 admin / logger；admin 仅可管理 logger。
 */
export function canManageAccount(
  actor: { id: string; role: Role } | null | undefined,
  target: { id: string; role: Role },
): boolean {
  if (!actor || actor.id === target.id || target.role === 'boss') {
    return false;
  }
  if (actor.role === 'boss') {
    return target.role === 'admin' || target.role === 'logger';
  }
  if (actor.role === 'admin') {
    return target.role === 'logger';
  }
  return false;
}

/**
 * 改名权：管理角色可改自己的展示名；改他人展示名复用账号管理权。
 */
export function canEditDisplayName(
  actor: { id: string; role: Role } | null | undefined,
  target: { id: string; role: Role },
): boolean {
  if (!actor || !isManagerRole(actor.role)) {
    return false;
  }
  if (actor.id === target.id) {
    return true;
  }
  return canManageAccount(actor, target);
}

/**
 * 重置密码权：与改名权同口径——boss 可重置自己/管理员/录入员，
 * admin 可重置自己/录入员；录入员不可重置任何账号。
 */
export function canResetUserPassword(
  actor: { id: string; role: Role } | null | undefined,
  target: { id: string; role: Role },
): boolean {
  if (!actor || !isManagerRole(actor.role)) {
    return false;
  }
  if (actor.id === target.id) {
    return true;
  }
  return canManageAccount(actor, target);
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

/** 职工姓名：去首尾空格；写库前必须调用 */
export function normalizeWorkerName(value: string): string {
  return value.trim();
}

/** 职工电话：去首尾空格；空白串按未填写处理 */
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

/** 返回错误文案；合法返回 null。职工允许重名，只校验为空与长度 */
export function validateWorkerName(value: unknown): string | null {
  if (typeof value !== 'string') {
    return '职工姓名必须是字符串。';
  }
  const name = normalizeWorkerName(value);
  if (name.length === 0) {
    return '职工姓名不能为空。';
  }
  if (name.length > WORKER_NAME_MAX_LENGTH) {
    return `职工姓名不能超过 ${WORKER_NAME_MAX_LENGTH} 个字符。`;
  }
  return null;
}

/** 返回错误文案；合法返回 null。电话选填：null/undefined/空串均视为未填写 */
export function validateWorkerPhone(value: unknown): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value !== 'string') {
    return '职工电话号码必须是字符串。';
  }
  const phone = normalizeWorkerPhone(value);
  if (phone.length === 0) {
    return null;
  }
  if (phone.length > WORKER_PHONE_MAX_LENGTH) {
    return `职工电话号码不能超过 ${WORKER_PHONE_MAX_LENGTH} 个字符。`;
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
      issues.push({ field: 'workerId', message: '请选择职工。' });
    }
  } else if (!isUuid(workerId)) {
    issues.push({ field: 'workerId', message: '职工必须是有效的职工记录。' });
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
      issues.push({ field: 'workerId', message: '请选择职工。' });
    }
  } else if (!isUuid(workerId)) {
    issues.push({ field: 'workerId', message: '职工必须是有效的职工记录。' });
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