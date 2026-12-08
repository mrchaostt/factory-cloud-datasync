/**
 * CloudBase HTTP 云函数 material-api。
 *
 * 只使用 Node.js 原生 http 路由，监听 0.0.0.0:9000（可用 PORT/HOST 覆盖，便于本地集成测试）。
 * 契约与字段校验口径对齐 packages/shared（DTO、validation、ERROR_CODES）；
 * 云函数部署包必须独立可运行，因此校验逻辑在此按同一口径实现，不在运行时依赖 monorepo 包。
 */
import { createHmac, randomBytes, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto';
import { createServer as createHttpServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

import { createDefaultStore } from './db/index.js';
import { mapSqlError } from './db/execute-pgsql.js';

const scrypt = promisify(scryptCallback);

const DEFAULT_PORT = 9000;
const DEFAULT_HOST = '0.0.0.0';

const JWT_SECRET = (process.env.JWT_SECRET ?? '').trim();
const TOKEN_TTL_SECONDS = 30 * 24 * 60 * 60;

const DEFAULT_PAGE_SIZE = 20;
const MIN_PAGE_SIZE = 1;
const MAX_PAGE_SIZE = 100;
const MAX_BODY_BYTES = 64 * 1024;

const DECIMAL_PATTERN = /^\d{1,15}(\.\d{1,3})?$/;
const OCCURRED_ON_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MATERIAL_NAME_MAX_LENGTH = 100;
const WORKER_NAME_MAX_LENGTH = 50;
const WORKER_PHONE_MAX_LENGTH = 30;
const DESTINATION_MAX_LENGTH = 100;
const CLIENT_REQUEST_ID_MAX_LENGTH = 128;
const USERNAME_MAX_LENGTH = 50;
const DISPLAY_NAME_MAX_LENGTH = 50;
const PASSWORD_MIN_LENGTH = 6;
/** 按工人一次录入多条规格产量：与前端表单口径一致，超出上限整单拒绝 */
const MAX_BATCH_ITEMS = 50;

/**
 * 细粒度权限码（顺序即归一化输出顺序），与 packages/shared/src/validation.ts 保持一致。
 * boss / admin 视为拥有全部业务权限，logger 按 permissions 逐项判定。
 */
const ALL_PERMISSIONS = ['movements:write', 'workers:manage'];
/** 新建 logger 省略 permissions 时的默认值（保留三期「可录入流水」行为） */
const DEFAULT_LOGGER_PERMISSIONS = ['movements:write'];
/** 可经接口分配的角色：boss 唯一，不能创建或变更 */
const ASSIGNABLE_ROLES = ['admin', 'logger'];

/** 手机端登录/访问被拒的统一提示（与 apps/mobile/src/lib/roleAccess.ts 对齐） */
const MOBILE_ROLE_DENIED_MESSAGE = '手机端仅限老板或管理员账号（boss / admin）登录。';
const MOBILE_ACCESS_DENIED_MESSAGE = '手机端仅限老板或管理员账号（boss / admin）访问。';
/** 手机端流水/物料严格只读：写接口统一 403，不再区分是否具备权限码。 */
const MOBILE_MOVEMENT_WRITE_DENIED_MESSAGE = '手机端仅支持查看，不能修改流水。';
const MOBILE_MATERIAL_WRITE_DENIED_MESSAGE = '手机端仅支持查看，不能新增物料。';
const MOBILE_QUICK_CONFIG_DENIED_MESSAGE = '手机端仅支持查看，不能修改常用物料配置。';

class RequestError extends Error {
  constructor(code, status, message, details = {}) {
    super(message);
    this.name = 'RequestError';
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

// ---------------------------------------------------------------------------
// 数据访问：统一走 CloudBase 网关 ExecutePGSql（见 db/execute-pgsql.js）
// 这里不再持有连接池，也没有任何库口令；所有读写都是 store 的语义化方法。
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// 字段校验（与 packages/shared/src/validation.ts 同一口径）
// ---------------------------------------------------------------------------

function isDecimal(value) {
  return typeof value === 'string' && DECIMAL_PATTERN.test(value);
}

function isPositiveDecimal(value) {
  return isDecimal(value) && /[1-9]/.test(value);
}

function isDirection(value) {
  return value === 'in' || value === 'out';
}

function isOccurredOn(value) {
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

function isUuid(value) {
  return typeof value === 'string' && UUID_PATTERN.test(value);
}

/**
 * 工人是否必填的单一来源：入库关联工人并双写 worker_productions，出库不关联工人。
 */
function isWorkerRequiredForDirection(direction) {
  return direction === 'in';
}

/**
 * 出库去向是否必填的单一来源：当前出库必填，后续若需放宽改这一行即可。
 */
function isDestinationRequiredForDirection(_direction) {
  return false;
}

function normalizeDestination(value) {
  if (typeof value !== 'string') {
    return null;
  }
  const destination = value.trim();
  return destination.length === 0 ? null : destination;
}

function validateDestination(value) {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value !== 'string') {
    return '出库去向必须是字符串。';
  }
  const destination = value.trim();
  if (destination.length === 0) {
    return null;
  }
  if (destination.length > DESTINATION_MAX_LENGTH) {
    return `出库去向不能超过 ${DESTINATION_MAX_LENGTH} 个字符。`;
  }
  return null;
}

function normalizeClientRequestId(value) {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

function validateClientRequestId(value) {
  if (value === null || value === undefined || value === '') {
    return null;
  }
  if (typeof value !== 'string') {
    return 'clientRequestId 必须是字符串。';
  }
  if (value.trim().length > CLIENT_REQUEST_ID_MAX_LENGTH) {
    return `clientRequestId 不能超过 ${CLIENT_REQUEST_ID_MAX_LENGTH} 个字符。`;
  }
  return null;
}

function validateMaterialName(value) {
  if (typeof value !== 'string') {
    return '物料名称必须是字符串。';
  }
  const name = value.trim();
  if (name.length === 0) {
    return '物料名称不能为空。';
  }
  if (name.length > MATERIAL_NAME_MAX_LENGTH) {
    return `物料名称不能超过 ${MATERIAL_NAME_MAX_LENGTH} 个字符。`;
  }
  return null;
}

function validateWorkerName(value) {
  if (typeof value !== 'string') {
    return '职工姓名必须是字符串。';
  }
  const name = value.trim();
  if (name.length === 0) {
    return '职工姓名不能为空。';
  }
  if (name.length > WORKER_NAME_MAX_LENGTH) {
    return `职工姓名不能超过 ${WORKER_NAME_MAX_LENGTH} 个字符。`;
  }
  return null;
}

/** 职工电话选填：null/undefined/空串均视为未填写；非空去首尾空格后 1~30 字符 */
function validateWorkerPhone(value) {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value !== 'string') {
    return '职工电话号码必须是字符串。';
  }
  const phone = value.trim();
  if (phone.length === 0) {
    return null;
  }
  if (phone.length > WORKER_PHONE_MAX_LENGTH) {
    return `职工电话号码不能超过 ${WORKER_PHONE_MAX_LENGTH} 个字符。`;
  }
  return null;
}

/** 电话写库口径：空白串归一为 null，非空去首尾空格 */
function normalizeWorkerPhone(value) {
  if (typeof value !== 'string') {
    return null;
  }
  const phone = value.trim();
  return phone.length === 0 ? null : phone;
}

function validateUsername(value) {
  if (typeof value !== 'string') {
    return '用户名必须是字符串。';
  }
  const username = value.trim();
  if (username.length === 0) {
    return '用户名不能为空。';
  }
  if (username.length > USERNAME_MAX_LENGTH) {
    return `用户名不能超过 ${USERNAME_MAX_LENGTH} 个字符。`;
  }
  return null;
}

function validateDisplayName(value) {
  if (typeof value !== 'string') {
    return '显示名称必须是字符串。';
  }
  const displayName = value.trim();
  if (displayName.length === 0) {
    return '显示名称不能为空。';
  }
  if (displayName.length > DISPLAY_NAME_MAX_LENGTH) {
    return `显示名称不能超过 ${DISPLAY_NAME_MAX_LENGTH} 个字符。`;
  }
  return null;
}

/** 与 packages/shared/src/validation.ts 的 validatePassword 完全一致：不 trim */
function validatePassword(value) {
  if (typeof value !== 'string') {
    return '密码必须是字符串。';
  }
  if (value.length < PASSWORD_MIN_LENGTH) {
    return `密码至少 ${PASSWORD_MIN_LENGTH} 位。`;
  }
  return null;
}

function validateDecimalField(fields, field, label) {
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

function validateMovementInput(input, { requireWorker = false, requireDestination = false } = {}) {
  const issues = [];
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
    if (requireWorker) {
      issues.push({ field: 'workerId', message: '请选择职工。' });
    }
  } else if (!isUuid(workerId)) {
    issues.push({ field: 'workerId', message: '职工必须是有效的职工记录。' });
  }
  const destination = input.destination;
  const destinationAbsent =
    destination === undefined ||
    destination === null ||
    (typeof destination === 'string' && destination.trim() === '');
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
  return issues;
}

function validateMovementPatch(input) {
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
  return validateMovementInput(input).filter((issue) => present.includes(issue.field));
}

function validateMovementBatchInput(input, { requireWorker = false, requireDestination = false } = {}) {
  const issues = [];
  if (!isDirection(input.direction)) {
    issues.push({ field: 'direction', message: '方向必须是 in 或 out。' });
  }
  if (!isOccurredOn(input.occurredOn)) {
    issues.push({ field: 'occurredOn', message: '日期必须是 YYYY-MM-DD 的有效日期。' });
  }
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
  const destinationAbsent =
    destination === undefined ||
    destination === null ||
    (typeof destination === 'string' && destination.trim() === '');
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
  if (items.length > MAX_BATCH_ITEMS) {
    issues.push({ field: 'items', message: `一次最多提交 ${MAX_BATCH_ITEMS} 条规格产量。` });
  }

  items.forEach((raw, index) => {
    const item = typeof raw === 'object' && raw !== null ? raw : {};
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

function validateWorkerPatch(input) {
  const present = ['name', 'phone', 'active'].filter((field) => input[field] !== undefined);
  if (present.length === 0) {
    return [{ field: 'body', message: '至少需要提交一个字段。' }];
  }
  const issues = [];
  if (input.name !== undefined) {
    const message = validateWorkerName(input.name);
    if (message) {
      issues.push({ field: 'name', message });
    }
  }
  if (input.phone !== undefined) {
    const message = validateWorkerPhone(input.phone);
    if (message) {
      issues.push({ field: 'phone', message });
    }
  }
  if (input.active !== undefined && typeof input.active !== 'boolean') {
    issues.push({ field: 'active', message: '启用状态必须是布尔值。' });
  }
  return issues;
}

function isPermission(value) {
  return value === 'movements:write' || value === 'workers:manage';
}

function isManagerRole(role) {
  return role === 'boss' || role === 'admin';
}

/**
 * 权限数组校验：必须是由合法权限码组成的数组（允许空数组）。
 * 返回错误文案；合法返回 null。
 */
function validatePermissions(value) {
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

/**
 * 归一化权限：过滤非法值、去重并按 ALL_PERMISSIONS 顺序输出。
 * ExecutePGSql 的 jsonb 列可能以字符串回传，因此先解析字符串再归一。
 */
function normalizePermissions(raw) {
  let value = raw;
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(value)) {
    return [];
  }
  const granted = new Set(value.filter(isPermission));
  return ALL_PERMISSIONS.filter((permission) => granted.has(permission));
}

/** boss / admin 拥有全部权限；logger 按 permissions 逐项判定 */
function hasPermission(user, permission) {
  if (!user) {
    return false;
  }
  if (isManagerRole(user.role)) {
    return true;
  }
  return Array.isArray(user.permissions) && user.permissions.includes(permission);
}

/**
 * 按角色决定落库权限：manager 恒为 []，logger 使用归一化后的值
 * （省略时按调用方传入的默认值回填）。调用方需保证权限合法性。
 */
function permissionsForRole(role, permissions, fallback) {
  if (isManagerRole(role)) {
    return [];
  }
  if (permissions === undefined) {
    return [...fallback];
  }
  return normalizePermissions(permissions);
}

function validateCreateUserInput(input) {
  const issues = [];
  for (const [field, validator] of [
    ['username', validateUsername],
    ['displayName', validateDisplayName],
  ]) {
    const message = validator(input[field]);
    if (message) {
      issues.push({ field, message });
    }
  }
  // 老板账号唯一：新建只支持 admin / logger，省略时默认 logger。
  const role = input.role === undefined ? 'logger' : input.role;
  if (role === 'boss') {
    issues.push({ field: 'role', message: '老板账号唯一，不能新增。' });
  } else if (!ASSIGNABLE_ROLES.includes(role)) {
    issues.push({ field: 'role', message: '角色只能是 admin 或 logger。' });
  }
  if (input.permissions !== undefined) {
    const permissionsMessage = validatePermissions(input.permissions);
    if (permissionsMessage) {
      issues.push({ field: 'permissions', message: permissionsMessage });
    }
  }
  const passwordMessage = validatePassword(input.password);
  if (passwordMessage) {
    issues.push({ field: 'password', message: passwordMessage });
  }
  return issues;
}

function validateUserPatch(input) {
  const present = ['displayName', 'role', 'permissions', 'enabled'].filter(
    (field) => input[field] !== undefined,
  );
  if (present.length === 0) {
    return [{ field: 'body', message: '至少需要提交一个字段。' }];
  }
  const issues = [];
  if (input.displayName !== undefined) {
    const message = validateDisplayName(input.displayName);
    if (message) {
      issues.push({ field: 'displayName', message });
    }
  }
  if (input.role !== undefined) {
    if (input.role === 'boss') {
      issues.push({ field: 'role', message: '老板账号唯一，不能变更为老板。' });
    } else if (!ASSIGNABLE_ROLES.includes(input.role)) {
      issues.push({ field: 'role', message: '角色只能是 admin 或 logger。' });
    }
  }
  if (input.permissions !== undefined) {
    const message = validatePermissions(input.permissions);
    if (message) {
      issues.push({ field: 'permissions', message });
    }
  }
  if (input.enabled !== undefined && typeof input.enabled !== 'boolean') {
    issues.push({ field: 'enabled', message: '启用状态必须是布尔值。' });
  }
  return issues;
}

function validationError(message, details = {}) {
  return new RequestError('VALIDATION_ERROR', 400, message, details);
}

function unauthorized(message = '登录已失效，请重新登录。') {
  return new RequestError('UNAUTHORIZED', 401, message);
}

function notFound(message = '流水不存在或已删除。') {
  return new RequestError('NOT_FOUND', 404, message);
}

function forbidden(message) {
  return new RequestError('FORBIDDEN', 403, message);
}

function throwValidationIssues(issues) {
  throw validationError(issues[0].message, { field: issues[0].field, issues });
}

// ---------------------------------------------------------------------------
// 密码校验：复用 scripts/lib/password.mjs 的哈希格式
// scrypt$<N>$<r>$<p>$<salt base64>$<derivedKey base64>，参数从哈希读取
// ---------------------------------------------------------------------------

async function verifyPassword(password, storedHash) {
  const parts = String(storedHash).split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') {
    return false;
  }
  const [, costText, blockSizeText, parallelizationText, saltText, hashText] = parts;
  const cost = Number(costText);
  const blockSize = Number(blockSizeText);
  const parallelization = Number(parallelizationText);
  if (![cost, blockSize, parallelization].every((value) => Number.isInteger(value) && value > 0)) {
    return false;
  }
  const salt = Buffer.from(saltText ?? '', 'base64');
  const expected = Buffer.from(hashText ?? '', 'base64');
  if (salt.length === 0 || expected.length === 0) {
    return false;
  }
  let derived;
  try {
    derived = await scrypt(password, salt, expected.length, {
      N: cost,
      r: blockSize,
      p: parallelization,
    });
  } catch {
    return false;
  }
  return derived.length === expected.length && timingSafeEqual(derived, expected);
}

/**
 * 生成与 scripts/lib/password.mjs 完全一致的哈希：
 * scrypt$16384$8$1$<salt base64>$<derivedKey base64>
 */
async function hashPassword(password) {
  const salt = randomBytes(16);
  const derived = await scrypt(password, salt, 64, { N: 16384, r: 8, p: 1 });
  return ['scrypt', 16384, 8, 1, salt.toString('base64'), derived.toString('base64')].join('$');
}

/**
 * password_updated_at 统一转毫秒。平台可能回传字符串、Date 或秒级浮点，全部兜住。
 * 无法解析时按「没有改密基线」，避免把正常账号误踢。
 */
function passwordUpdatedAtMs(value) {
  if (value === null || value === undefined) {
    return null;
  }
  let ms;
  if (value instanceof Date) {
    ms = value.getTime();
  } else if (typeof value === 'number') {
    ms = value >= 1e12 ? value : value * 1000;
  } else {
    ms = Date.parse(String(value));
  }
  return Number.isFinite(ms) ? ms : null;
}

/** 毫秒级 iat 优先，旧 Token 回退到秒级 iat；改密/改角色后旧会话立即失效。 */
function assertTokenNotStale(payload, user) {
  const updatedMs = passwordUpdatedAtMs(user.password_updated_at);
  if (updatedMs === null) {
    return;
  }
  if (typeof payload.iatMs === 'number') {
    if (payload.iatMs < updatedMs) {
      throw unauthorized();
    }
    return;
  }
  if (typeof payload.iat === 'number' && payload.iat < Math.floor(updatedMs / 1000)) {
    throw unauthorized();
  }
}

function normalizeClientType(value) {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

function requestClientType(req, body = {}) {
  const fromBody = normalizeClientType(body.client);
  const header = req.headers['x-client-type'];
  const fromHeader = normalizeClientType(Array.isArray(header) ? header[0] : header);
  // 任一口径声明 mobile 都按手机端收紧，避免两个来源不一致时绕过限制
  if (fromBody === 'mobile' || fromHeader === 'mobile') {
    return 'mobile';
  }
  return fromBody || fromHeader;
}

function assertMobileRole(clientType, user, message) {
  if (clientType === 'mobile' && user.role !== 'boss' && user.role !== 'admin') {
    throw forbidden(message);
  }
}

/**
 * 手机端一律只读：桌面端 JWT 显式携带 body.client='mobile' 或 X-Client-Type: mobile
 * 同样按手机端收紧，避免只靠请求头绕过。服务端在全部写入口调用。
 */
function assertNotMobileWrite(clientType, message = MOBILE_MOVEMENT_WRITE_DENIED_MESSAGE) {
  if (clientType === 'mobile') {
    throw forbidden(message);
  }
}

// ---------------------------------------------------------------------------
// JWT（HS256，30 天；不做 refresh token）
// ---------------------------------------------------------------------------

function base64UrlJson(value) {
  return Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');
}

function signToken(userId, issuedAtMs = Date.now(), extra = {}) {
  const nowMs = issuedAtMs;
  const now = Math.floor(nowMs / 1000);
  const payload = { sub: userId, iat: now, iatMs: nowMs, exp: now + TOKEN_TTL_SECONDS };
  // tv：签发时的 users.token_version，改密/停用/删除后自增，旧 token 立即失效；
  // client：签发端类型，手机端签发的 token 即使后续请求不带 X-Client-Type 也保持只读。
  if (extra.tv !== undefined && extra.tv !== null) {
    payload.tv = extra.tv;
  }
  if (typeof extra.client === 'string' && extra.client !== '') {
    payload.client = extra.client;
  }
  const encoded = [base64UrlJson({ alg: 'HS256', typ: 'JWT' }), base64UrlJson(payload)].join('.');
  const signature = createHmac('sha256', JWT_SECRET).update(encoded).digest('base64url');
  return `${encoded}.${signature}`;
}

function verifyToken(token) {
  if (typeof token !== 'string' || JWT_SECRET === '') {
    return null;
  }
  const parts = token.split('.');
  if (parts.length !== 3) {
    return null;
  }
  const [headerPart, payloadPart, signaturePart] = parts;
  let header;
  try {
    header = JSON.parse(Buffer.from(headerPart, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  if (!header || header.alg !== 'HS256') {
    return null;
  }
  const expected = createHmac('sha256', JWT_SECRET).update(`${headerPart}.${payloadPart}`).digest();
  const actual = Buffer.from(signaturePart, 'base64url');
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
    return null;
  }
  let payload;
  try {
    payload = JSON.parse(Buffer.from(payloadPart, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  if (!payload || typeof payload !== 'object' || !isUuid(payload.sub)) {
    return null;
  }
  if (typeof payload.exp !== 'number' || payload.exp <= Math.floor(Date.now() / 1000)) {
    return null;
  }
  return payload;
}

// ---------------------------------------------------------------------------
// HTTP 基础设施
// ---------------------------------------------------------------------------

function sendJson(res, status, payload) {
  if (res.writableEnded) {
    return;
  }
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
  });
  res.end(body);
}

function sendData(res, status, data) {
  sendJson(res, status, { data });
}

function respondError(res, error) {
  if (res.writableEnded || res.headersSent) {
    res.end();
    return;
  }
  if (error instanceof RequestError) {
    sendJson(res, error.status, {
      error: { code: error.code, message: error.message, details: error.details ?? {} },
    });
    return;
  }
  const mapped = mapSqlError(error);
  if (mapped) {
    if (mapped.status >= 500) {
      // 只留排障必要字段：不落 SQL、不落连接信息、不落凭据
      console.error('[material-api] 数据库调用失败：', {
        platformCode: error.platformCode,
        sqlstate: error.sqlstate,
        requestId: error.requestId,
        message: error.message,
      });
    }
    sendJson(res, mapped.status, {
      error: { code: mapped.code, message: mapped.message, details: mapped.details },
    });
    return;
  }
  // 500 只在服务端留痕，响应不泄露 SQL、连接串或堆栈
  console.error(
    '[material-api] 未处理异常：',
    error instanceof Error ? (error.stack ?? error.message) : String(error),
  );
  sendJson(res, 500, {
    error: { code: 'INTERNAL_ERROR', message: '服务器内部错误，请稍后重试。', details: {} },
  });
}

async function readJsonBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) {
      throw validationError('请求体超过允许大小。');
    }
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString('utf8').trim();
  if (text === '') {
    return {};
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw validationError('请求体必须是合法 JSON。');
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw validationError('请求体必须是 JSON 对象。');
  }
  return parsed;
}

async function authenticate(req, store, body = {}) {
  const header = req.headers.authorization;
  if (typeof header !== 'string' || !/^Bearer\s+/i.test(header)) {
    throw unauthorized('请先登录。');
  }
  const payload = verifyToken(header.replace(/^Bearer\s+/i, '').trim());
  if (!payload) {
    throw unauthorized();
  }
  // 每个受保护请求都回库校验用户仍存在且启用，并从数据库读取角色与权限
  const user = await store.findActiveUser(payload.sub);
  if (!user || user.enabled !== true) {
    throw unauthorized();
  }
  assertTokenNotStale(payload, user);
  // token_version 单调自增：改密/停用/删除后旧 token 即使在同一毫秒签发也立即失效。
  const tokenVersion = Number(user.token_version);
  if (
    typeof payload.tv !== 'number' ||
    !Number.isSafeInteger(payload.tv) ||
    payload.tv !== tokenVersion
  ) {
    throw unauthorized();
  }
  const declaredClientType = requestClientType(req, body);
  // 手机端签发的 token 永久按手机端处理，后续请求不带请求头也无法提权。
  const effectiveClientType =
    payload.client === 'mobile' || declaredClientType === 'mobile'
      ? 'mobile'
      : declaredClientType || payload.client || 'desktop';
  assertMobileRole(effectiveClientType, user, MOBILE_ACCESS_DENIED_MESSAGE);
  return {
    id: user.id,
    username: user.username,
    displayName: user.display_name,
    role: user.role,
    permissions: normalizePermissions(user.permissions),
    clientType: effectiveClientType,
    tokenVersion,
  };
}

/** 流水写权限：手机端一律只读，桌面端需 movements:write（boss / admin 隐含全权限）。 */
function requireMovementWrite(user) {
  if (!hasPermission(user, 'movements:write')) {
    throw forbidden('当前账号没有流水录入权限。');
  }
}

/** 职工管理权限：需 workers:manage（boss / admin 隐含全权限）。 */
function requireWorkerManage(user) {
  if (!hasPermission(user, 'workers:manage')) {
    throw forbidden('当前账号没有职工管理权限。');
  }
}

/** 账号管理：仅老板（boss）与管理员（admin）可访问账号接口。 */
function requireManager(user, message = '仅老板或管理员账号可以管理账号。') {
  if (!isManagerRole(user.role)) {
    throw forbidden(message);
  }
}

function optionalNumber(value) {
  if (value === null || value.trim() === '') {
    return undefined;
  }
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function normalizePageParams(searchParams) {
  const pageInput = optionalNumber(searchParams.get('page'));
  const sizeInput = optionalNumber(searchParams.get('pageSize'));
  const page = pageInput !== undefined && pageInput >= 1 ? Math.floor(pageInput) : 1;
  const pageSize =
    sizeInput !== undefined
      ? Math.min(MAX_PAGE_SIZE, Math.max(MIN_PAGE_SIZE, Math.floor(sizeInput)))
      : DEFAULT_PAGE_SIZE;
  return { page, pageSize };
}

function optionalKeyword(searchParams) {
  return (searchParams.get('keyword') ?? '').trim();
}

function optionalDirection(searchParams) {
  const raw = searchParams.get('direction');
  if (raw === null || raw === '') {
    return undefined;
  }
  if (!isDirection(raw)) {
    throw validationError('direction 必须是 in 或 out。', { field: 'direction' });
  }
  return raw;
}

function optionalDate(searchParams, field) {
  const raw = searchParams.get(field);
  if (raw === null || raw === '') {
    return undefined;
  }
  if (!isOccurredOn(raw)) {
    throw validationError(`${field} 必须是 YYYY-MM-DD 的有效日期。`, { field });
  }
  return raw;
}

function optionalWorkerId(searchParams) {
  const raw = searchParams.get('workerId');
  if (raw === null || raw === '') {
    return undefined;
  }
  if (!isUuid(raw)) {
    throw validationError('workerId 必须是有效的职工记录。', { field: 'workerId' });
  }
  return raw;
}

function parseIncludeInactive(searchParams) {
  const raw = (searchParams.get('includeInactive') ?? '').trim().toLowerCase();
  return raw === 'true' || raw === '1';
}

// ---------------------------------------------------------------------------
// 行映射：numeric 全链路字符串，日期转固定格式
// ---------------------------------------------------------------------------

function toIsoString(value) {
  return value instanceof Date ? value.toISOString() : String(value);
}

function mapMovementRow(row) {
  return {
    id: row.id,
    direction: row.direction,
    occurredOn: row.occurred_on,
    materialId: row.material_id,
    materialName: row.material_name,
    workerId: row.worker_id ?? null,
    workerName: row.worker_name ?? null,
    destination: row.destination ?? null,
    quantity: row.quantity,
    weightKg: row.weight_kg,
    createdBy: row.created_by,
    createdByName: row.created_by_name ?? '',
    updatedBy: row.updated_by,
    updatedByName: row.updated_by_name ?? '',
    createdAt: toIsoString(row.created_at),
    updatedAt: toIsoString(row.updated_at),
  };
}

function mapWorkerRow(row) {
  return {
    id: row.id,
    name: row.name,
    phone: row.phone ?? null,
    active: row.active,
    createdAt: toIsoString(row.created_at),
    updatedAt: toIsoString(row.updated_at),
    deactivatedAt: row.deactivated_at == null ? null : toIsoString(row.deactivated_at),
  };
}

function mapUserAccountRow(row) {
  return {
    id: row.id,
    username: row.username,
    displayName: row.display_name,
    role: row.role,
    permissions: normalizePermissions(row.permissions),
    enabled: row.enabled,
    createdAt: toIsoString(row.created_at),
  };
}

// ---------------------------------------------------------------------------
// 路由处理
// ---------------------------------------------------------------------------

async function handleLogin(req, res, store) {
  const body = await readJsonBody(req);
  const username = typeof body.username === 'string' ? body.username.trim() : '';
  const password = typeof body.password === 'string' ? body.password : '';
  if (username === '' || password === '') {
    throw validationError('用户名和密码不能为空。', {
      field: username === '' ? 'username' : 'password',
    });
  }
  const user = await store.findUserForLogin(username);
  // 在验密前先固定 token_version：验密后可能发生并发改密/重置，签发时必须用验密时的版本
  const tokenVersion = user ? Number(user.token_version) : null;
  if (!user || user.enabled !== true || !(await verifyPassword(password, user.password_hash))) {
    throw unauthorized('用户名或密码不正确。');
  }
  // 手机端只允许老板与管理员登录；body.client 与请求头任一命中 mobile 即生效
  const clientType = requestClientType(req, body);
  assertMobileRole(clientType, user, MOBILE_ROLE_DENIED_MESSAGE);
  const iatMs = Math.max(Date.now(), passwordUpdatedAtMs(user.password_updated_at) ?? 0);
  sendData(res, 200, {
    token: signToken(user.id, iatMs, {
      tv: tokenVersion,
      client: clientType === 'mobile' ? 'mobile' : 'desktop',
    }),
    user: mapSessionUser(user),
  });
}

/** 登录/会话返回的用户对象：含 username 与归一化 permissions（boss/admin 为 []）。 */
function mapSessionUser(user) {
  return {
    id: user.id,
    username: user.username,
    displayName: user.display_name,
    role: user.role,
    permissions: normalizePermissions(user.permissions),
  };
}

async function handleHealth(res, store) {
  let database = 'up';
  let status = 'ok';
  try {
    const reachable = await store.ping();
    if (!reachable) {
      throw new Error('数据库未返回结果');
    }
  } catch (error) {
    database = 'down';
    status = 'degraded';
    console.error('[material-api] 健康检查数据库不可用：', error instanceof Error ? error.message : String(error));
  }
  sendData(res, 200, { status, database });
}

async function handleListMovements(req, res, searchParams, store) {
  await authenticate(req, store);
  const keyword = optionalKeyword(searchParams);
  const direction = optionalDirection(searchParams);
  const from = optionalDate(searchParams, 'from');
  const to = optionalDate(searchParams, 'to');
  const workerId = optionalWorkerId(searchParams);
  const { page, pageSize } = normalizePageParams(searchParams);

  const { items, total } = await store.listMovements({
    keyword,
    direction,
    from,
    to,
    workerId,
    page,
    pageSize,
  });
  sendData(res, 200, {
    items: items.map(mapMovementRow),
    total,
    page,
    pageSize,
  });
}

async function handleCreateMovement(req, res, store) {
  const body = await readJsonBody(req);
  const user = await authenticate(req, store, body);
  assertNotMobileWrite(user.clientType, MOBILE_MOVEMENT_WRITE_DENIED_MESSAGE);
  requireMovementWrite(user);
  const issues = validateMovementInput(body, {
    requireWorker: isWorkerRequiredForDirection(body.direction),
    requireDestination: isDestinationRequiredForDirection(body.direction),
  });
  if (issues.length > 0) {
    throwValidationIssues(issues);
  }

  const isIn = body.direction === 'in';
  const movement = await store.applyMovement({
    op: 'create',
    actorId: user.id,
    direction: body.direction,
    occurredOn: body.occurredOn,
    materialId: body.materialId,
    workerId: isIn ? body.workerId : null,
    destination: isIn ? null : normalizeDestination(body.destination),
    quantity: body.quantity,
    weightKg: body.weightKg,
    clientRequestId: normalizeClientRequestId(body.clientRequestId),
  });
  sendData(res, 201, mapMovementRow(movement));
}

async function handleCreateMovementBatch(req, res, store) {
  const body = await readJsonBody(req);
  const user = await authenticate(req, store, body);
  assertNotMobileWrite(user.clientType, MOBILE_MOVEMENT_WRITE_DENIED_MESSAGE);
  requireMovementWrite(user);
  const issues = validateMovementBatchInput(body, {
    requireWorker: isWorkerRequiredForDirection(body.direction),
    requireDestination: isDestinationRequiredForDirection(body.direction),
  });
  if (issues.length > 0) {
    throwValidationIssues(issues);
  }

  const isIn = body.direction === 'in';
  const items = body.items.map((item) => ({
    materialId: item.materialId,
    quantity: item.quantity,
    weightKg: item.weightKg,
  }));
  const movements = await store.applyMovement({
    op: 'create_batch',
    actorId: user.id,
    direction: body.direction,
    occurredOn: body.occurredOn,
    workerId: isIn ? body.workerId : null,
    destination: isIn ? null : normalizeDestination(body.destination),
    items,
    clientRequestId: normalizeClientRequestId(body.clientRequestId),
  });
  sendData(res, 201, (Array.isArray(movements) ? movements : []).map(mapMovementRow));
}

async function handleUpdateMovement(req, res, id, store) {
  const body = await readJsonBody(req);
  const user = await authenticate(req, store, body);
  assertNotMobileWrite(user.clientType, MOBILE_MOVEMENT_WRITE_DENIED_MESSAGE);
  requireMovementWrite(user);
  if (!isUuid(id)) {
    throw notFound();
  }
  const issues = validateMovementPatch(body);
  if (issues.length > 0) {
    throw validationError(issues[0].message, { issues });
  }

  const existing = await store.findMovement(id);
  if (!existing) {
    throw notFound();
  }
  const nextDirection = body.direction ?? existing.direction;
  if (nextDirection === 'out' && isDestinationRequiredForDirection(nextDirection)) {
    const nextDestination =
      body.destination !== undefined
        ? typeof body.destination === 'string'
          ? body.destination.trim()
          : ''
        : (existing.destination ?? '');
    if (!nextDestination) {
      throwValidationIssues([{ field: 'destination', message: '请填写出库去向。' }]);
    }
  }
  if (nextDirection === 'in' && isWorkerRequiredForDirection(nextDirection)) {
    const nextWorkerId = body.workerId !== undefined ? body.workerId : existing.worker_id;
    if ((body.workerId !== undefined && !nextWorkerId) || (existing.direction !== 'in' && !nextWorkerId)) {
      throwValidationIssues([{ field: 'workerId', message: '入库必须选择职工。' }]);
    }
  }

  // 只把提交了的字段带进服务端函数：未提交的字段保持原值（名称快照也不回写）
  const payload = { op: 'update', actorId: user.id, id };
  for (const field of ['direction', 'occurredOn', 'materialId', 'workerId', 'destination', 'quantity', 'weightKg']) {
    if (body[field] !== undefined) {
      payload[field] =
        field === 'destination' && typeof body[field] === 'string' ? body[field].trim() : body[field];
    }
  }
  const movement = await store.applyMovement(payload);
  sendData(res, 200, mapMovementRow(movement));
}

async function handleDeleteMovement(req, res, id, store) {
  // 与其它写入口一致：先读 body 再鉴权，桌面端 JWT 显式携带 client=mobile 也要按手机端拒绝
  const body = await readJsonBody(req);
  const user = await authenticate(req, store, body);
  assertNotMobileWrite(user.clientType, MOBILE_MOVEMENT_WRITE_DENIED_MESSAGE);
  requireMovementWrite(user);
  if (!isUuid(id)) {
    throw notFound();
  }
  await store.applyMovement({ op: 'delete', actorId: user.id, id });
  sendData(res, 200, null);
}

// ---------------------------------------------------------------------------
// 职工主数据与职工产量：查询对已登录用户开放，增删改仅限老板（admin）
// ---------------------------------------------------------------------------

async function handleListWorkers(req, res, searchParams, store) {
  await authenticate(req, store);
  const keyword = optionalKeyword(searchParams);
  const includeInactive = parseIncludeInactive(searchParams);
  const items = await store.listWorkers({ keyword, includeInactive });
  sendData(res, 200, { items: items.map(mapWorkerRow) });
}

async function handleCreateWorker(req, res, store) {
  const user = await authenticate(req, store);
  requireWorkerManage(user);
  const body = await readJsonBody(req);
  const issues = [];
  const nameMessage = validateWorkerName(body.name);
  if (nameMessage) {
    issues.push({ field: 'name', message: nameMessage });
  }
  const phoneMessage = validateWorkerPhone(body.phone);
  if (phoneMessage) {
    issues.push({ field: 'phone', message: phoneMessage });
  }
  if (issues.length > 0) {
    throwValidationIssues(issues);
  }
  const created = await store.createWorker(body.name.trim(), normalizeWorkerPhone(body.phone));
  sendData(res, 201, mapWorkerRow(created));
}

async function handleUpdateWorker(req, res, id, store) {
  const user = await authenticate(req, store);
  requireWorkerManage(user);
  if (!isUuid(id)) {
    throw notFound('职工不存在。');
  }
  const body = await readJsonBody(req);
  const issues = validateWorkerPatch(body);
  if (issues.length > 0) {
    throwValidationIssues(issues);
  }
  const patch = {};
  if (body.name !== undefined) {
    patch.name = body.name.trim();
  }
  if (body.phone !== undefined) {
    patch.phone = normalizeWorkerPhone(body.phone);
  }
  if (body.active !== undefined) {
    patch.active = body.active;
  }
  const updated = await store.updateWorker(id, patch);
  if (!updated) {
    throw notFound('职工不存在。');
  }
  sendData(res, 200, mapWorkerRow(updated));
}

async function handleDeleteWorker(req, res, id, store) {
  const user = await authenticate(req, store);
  requireWorkerManage(user);
  if (!isUuid(id)) {
    throw notFound('职工不存在。');
  }
  const deleted = await store.deleteWorker(id);
  if (!deleted) {
    throw notFound('职工不存在。');
  }
  sendData(res, 200, null);
}

async function handleWorkerProduction(req, res, id, searchParams, store) {
  const user = await authenticate(req, store);
  requireWorkerManage(user);
  if (!isUuid(id)) {
    throw notFound('职工不存在。');
  }
  const from = optionalDate(searchParams, 'from');
  const to = optionalDate(searchParams, 'to');
  const direction = optionalDirection(searchParams);

  // 已离厂职工也允许查历史产量：这里只校验记录存在，不要求 active
  const worker = await store.findWorker(id);
  if (!worker) {
    throw notFound('职工不存在。');
  }
  const { items, movements } = await store.workerProduction({ workerId: id, from, to, direction });
  sendData(res, 200, {
    worker: mapWorkerRow(worker),
    from: from ?? null,
    to: to ?? null,
    direction: direction ?? null,
    items: items.map((row) => ({
      materialId: row.material_id,
      materialName: row.material_name,
      recordCount: row.record_count,
      inQty: row.in_qty,
      inWeight: row.in_weight,
      outQty: row.out_qty,
      outWeight: row.out_weight,
    })),
    movements: movements.map(mapMovementRow),
  });
}

// ---------------------------------------------------------------------------
// 账号与密码管理
// ---------------------------------------------------------------------------

/** 当前会话：返回与服务端登录一致的用户对象（含 permissions），不暴露鉴权内部字段。 */
async function handleGetMe(req, res, store) {
  // authenticate 返回额外带 clientType / tokenVersion 供写入口判定，会话响应只回登录口径
  const user = await authenticate(req, store);
  sendData(res, 200, {
    id: user.id,
    username: user.username,
    displayName: user.displayName,
    role: user.role,
    permissions: user.permissions,
  });
}

async function handleChangePassword(req, res, store) {
  const user = await authenticate(req, store);
  const body = await readJsonBody(req);
  const issues = [];
  if (typeof body.currentPassword !== 'string' || body.currentPassword === '') {
    issues.push({ field: 'currentPassword', message: '当前密码不能为空。' });
  }
  const passwordMessage = validatePassword(body.newPassword);
  if (passwordMessage) {
    issues.push({ field: 'newPassword', message: passwordMessage });
  }
  if (issues.length > 0) {
    throwValidationIssues(issues);
  }

  const credentials = await store.findUserCredentials(user.id);
  if (!credentials || !(await verifyPassword(body.currentPassword, credentials.password_hash))) {
    throw validationError('原密码不正确。', { field: 'currentPassword' });
  }
  // 条件更新：只有 token_version 仍与鉴权时一致才允许改密，避免覆盖并发密码重置
  const result = await store.changePassword(
    user.id,
    user.tokenVersion,
    await hashPassword(body.newPassword),
  );
  if (!result.updated) {
    throw unauthorized();
  }
  sendData(res, 200, null);
}

async function handleListUsers(req, res, store) {
  const user = await authenticate(req, store);
  requireManager(user);
  const items = await store.listUsers();
  sendData(res, 200, { items: items.map(mapUserAccountRow) });
}

async function handleCreateUser(req, res, store) {
  const user = await authenticate(req, store);
  requireManager(user);
  const body = await readJsonBody(req);
  const issues = validateCreateUserInput(body);
  if (issues.length > 0) {
    throwValidationIssues(issues);
  }
  const role = body.role ?? 'logger';
  if (role === 'admin' && user.role !== 'boss') {
    throw forbidden('仅老板账号（boss）可以新增管理员。');
  }

  const result = await store.createUser({
    actor: { id: user.id, tokenVersion: user.tokenVersion },
    username: body.username.trim(),
    displayName: body.displayName.trim(),
    role,
    permissions: permissionsForRole(role, body.permissions, DEFAULT_LOGGER_PERMISSIONS),
    passwordHash: await hashPassword(body.password),
  });
  if (result.status === 'actor_unauthorized') {
    throw unauthorized();
  }
  if (result.status === 'actor_forbidden') {
    throw forbidden('当前账号无权执行该操作。');
  }
  if (result.status !== 'ok' || !result.row) {
    throw validationError('用户名已存在。', { field: 'username' });
  }
  sendData(res, 201, mapUserAccountRow(result.row));
}

/** store.updateUser 的层级拒绝状态 → 对外错误（状态码 + 文案，与业务口径一一对应）。 */
const USER_UPDATE_REJECTIONS = {
  boss_self_only: { status: 403, message: '仅老板本人可修改自己的显示名。' },
  boss_protected: {
    status: 400,
    message: '老板账号仅允许本人修改显示名，不可修改启用状态、角色或权限。',
  },
  admin_self_forbidden: { status: 403, message: '仅老板账号（boss）可以调整管理员状态或角色。' },
  admin_others_forbidden: { status: 403, message: '仅老板账号（boss）可以管理其他管理员账号。' },
  promote_forbidden: { status: 403, message: '仅老板账号（boss）可以将账号提升为管理员。' },
};

/** 拒绝时回报的字段：优先指出被拒绝的具体字段，便于客户端定位。 */
function rejectedField(body) {
  for (const field of ['enabled', 'role', 'permissions', 'displayName']) {
    if (body[field] !== undefined) {
      return field;
    }
  }
  return 'id';
}

async function handleUpdateUser(req, res, id, store) {
  const user = await authenticate(req, store);
  requireManager(user);
  if (!isUuid(id)) {
    throw notFound('账号不存在。');
  }
  const body = await readJsonBody(req);
  const issues = validateUserPatch(body);
  if (issues.length > 0) {
    throwValidationIssues(issues);
  }

  // 权限落库口径：显式提交按提交值归一；提升为 admin 时清空；其余由 store 保持原值
  // （降级为 logger 且未提交权限时由 store 回填默认流水写权限）。
  let nextPermissions;
  if (body.permissions !== undefined) {
    nextPermissions = normalizePermissions(body.permissions);
  } else if (body.role === 'admin') {
    nextPermissions = [];
  } else {
    nextPermissions = undefined;
  }

  // B5：老板账号只允许本人改显示名，提交启用状态（即使是 enabled:true）、角色或权限一律 400。
  if (
    id === user.id &&
    user.role === 'boss' &&
    (body.enabled !== undefined || body.role !== undefined || body.permissions !== undefined)
  ) {
    throw validationError(USER_UPDATE_REJECTIONS.boss_protected.message, { field: rejectedField(body) });
  }

  const result = await store.updateUser({
    actor: { id: user.id, tokenVersion: user.tokenVersion },
    userId: id,
    displayName: body.displayName === undefined ? undefined : body.displayName.trim(),
    role: body.role,
    permissions: nextPermissions,
    enabled: body.enabled,
  });
  if (result.status === 'actor_unauthorized') {
    throw unauthorized();
  }
  if (result.status === 'actor_forbidden') {
    throw forbidden('当前账号无权执行该操作。');
  }
  if (result.status === 'not_found') {
    throw notFound('账号不存在。');
  }
  const rejection = USER_UPDATE_REJECTIONS[result.status];
  if (rejection) {
    throw new RequestError(
      rejection.status === 403 ? 'FORBIDDEN' : 'VALIDATION_ERROR',
      rejection.status,
      rejection.message,
      { field: rejectedField(body) },
    );
  }
  sendData(res, 200, mapUserAccountRow(result.row));
}

async function handleDeleteUser(req, res, id, store) {
  const user = await authenticate(req, store);
  requireManager(user);
  if (!isUuid(id)) {
    throw notFound('账号不存在。');
  }
  const result = await store.deleteUser({
    actor: { id: user.id, tokenVersion: user.tokenVersion },
    userId: id,
  });
  if (result.status === 'actor_unauthorized') {
    throw unauthorized();
  }
  if (result.status === 'actor_forbidden') {
    throw forbidden('当前账号无权执行该操作。');
  }
  if (result.status === 'not_found') {
    throw notFound('账号不存在。');
  }
  if (result.status === 'boss_protected') {
    throw validationError('老板账号不可删除。', { field: 'id' });
  }
  if (result.status === 'self_protected') {
    throw validationError('不能删除当前登录账号。', { field: 'id' });
  }
  if (result.status === 'admin_protected') {
    throw forbidden('仅老板账号（boss）可以删除管理员账号。');
  }
  sendData(res, 200, null);
}

async function handleResetUserPassword(req, res, id, store) {
  const user = await authenticate(req, store);
  requireManager(user);
  if (!isUuid(id)) {
    throw notFound('账号不存在。');
  }
  const body = await readJsonBody(req);
  const message = validatePassword(body.newPassword);
  if (message) {
    throw validationError(message, { field: 'newPassword' });
  }
  const result = await store.resetUserPassword({
    actor: { id: user.id, tokenVersion: user.tokenVersion },
    userId: id,
    passwordHash: await hashPassword(body.newPassword),
  });
  if (result.status === 'actor_unauthorized') {
    throw unauthorized();
  }
  if (result.status === 'actor_forbidden') {
    throw forbidden('当前账号无权执行该操作。');
  }
  if (result.status === 'not_found') {
    throw notFound('账号不存在。');
  }
  if (result.status === 'forbidden') {
    throw forbidden('仅老板账号（boss）可以重置管理员或老板密码。');
  }
  sendData(res, 200, null);
}

async function handleListStock(req, res, searchParams, store) {
  await authenticate(req, store);
  const keyword = optionalKeyword(searchParams);
  const from = optionalDate(searchParams, 'from');
  const to = optionalDate(searchParams, 'to');
  const { page, pageSize } = normalizePageParams(searchParams);

  const { items, total } = await store.listStock({ keyword, from, to, page, pageSize });
  sendData(res, 200, {
    items: items.map((row) => ({
      materialId: row.material_id,
      materialName: row.material_name,
      inQty: row.in_qty,
      inWeight: row.in_weight,
      outQty: row.out_qty,
      outWeight: row.out_weight,
      balanceQty: row.balance_qty,
      balanceWeight: row.balance_weight,
    })),
    total,
    page,
    pageSize,
  });
}

async function handleStatsToday(req, res, store) {
  await authenticate(req, store);
  // 基准日期以数据库的 Asia/Shanghai 当天为准，避免容器时区差异
  const row = await store.statsToday();
  sendData(res, 200, {
    date: row.date,
    in: { recordCount: row.in_count, quantity: row.in_qty, weightKg: row.in_weight },
    out: { recordCount: row.out_count, quantity: row.out_qty, weightKg: row.out_weight },
  });
}

async function handleListMaterials(req, res, searchParams, store) {
  await authenticate(req, store);
  const keyword = optionalKeyword(searchParams);
  const items = await store.listMaterials(keyword);
  sendData(res, 200, { items: items.map((row) => ({ id: row.id, name: row.name })) });
}

async function handleCreateMaterial(req, res, store) {
  const body = await readJsonBody(req);
  const user = await authenticate(req, store, body);
  assertNotMobileWrite(user.clientType, MOBILE_MATERIAL_WRITE_DENIED_MESSAGE);
  const message = validateMaterialName(body.name);
  if (message) {
    throw validationError(message, { field: 'name' });
  }
  const created = await store.createMaterial(body.name.trim());
  if (!created) {
    throw validationError('物料名称已存在。', { field: 'name' });
  }
  if (body.addToIn === true) {
    const currentIn = await store.quickMaterials('in');
    const nextIds = currentIn.map((item) => item.id);
    if (!nextIds.includes(created.id)) {
      nextIds.push(created.id);
    }
    await store.saveQuickMaterialsConfig('in', nextIds, user.id);
  }
  if (body.addToOut === true) {
    const currentOut = await store.quickMaterials('out');
    const nextIds = currentOut.map((item) => item.id);
    if (!nextIds.includes(created.id)) {
      nextIds.push(created.id);
    }
    await store.saveQuickMaterialsConfig('out', nextIds, user.id);
  }
  sendData(res, 201, { id: created.id, name: created.name });
}

async function handleQuickMaterials(req, res, searchParams, store) {
  await authenticate(req, store);
  const raw = searchParams.get('direction');
  if (!isDirection(raw)) {
    throw validationError('direction 必须是 in 或 out。', { field: 'direction' });
  }
  const items = await store.quickMaterials(raw);
  sendData(res, 200, {
    direction: raw,
    items: items.map((row) => ({ id: row.id, name: row.name })),
  });
}

async function handleGetQuickMaterialsConfig(req, res, store) {
  await authenticate(req, store);
  const quickIn = await store.quickMaterials('in');
  const quickOut = await store.quickMaterials('out');
  const allMaterials = await store.listMaterials('');
  sendData(res, 200, {
    in: quickIn.map((row) => ({ id: row.id, name: row.name })),
    out: quickOut.map((row) => ({ id: row.id, name: row.name })),
    allMaterials: allMaterials.map((row) => ({ id: row.id, name: row.name })),
  });
}

async function handleSaveQuickMaterialsConfig(req, res, store) {
  const body = await readJsonBody(req);
  const user = await authenticate(req, store, body);
  assertNotMobileWrite(user.clientType, MOBILE_QUICK_CONFIG_DENIED_MESSAGE);
  if (!isDirection(body.direction)) {
    throw validationError('direction 必须是 in 或 out。', { field: 'direction' });
  }
  if (!Array.isArray(body.materialIds)) {
    throw validationError('materialIds 必须是数组。', { field: 'materialIds' });
  }
  if (body.materialIds.length > 100) {
    throw validationError('常用物料最多配置 100 项。', { field: 'materialIds' });
  }
  for (const id of body.materialIds) {
    if (!isUuid(id)) {
      throw validationError('materialIds 必须全部为有效的物料 ID。', { field: 'materialIds' });
    }
  }
  await store.saveQuickMaterialsConfig(body.direction, body.materialIds, user.id);
  const quickIn = await store.quickMaterials('in');
  const quickOut = await store.quickMaterials('out');
  const allMaterials = await store.listMaterials('');
  sendData(res, 200, {
    in: quickIn.map((row) => ({ id: row.id, name: row.name })),
    out: quickOut.map((row) => ({ id: row.id, name: row.name })),
    allMaterials: allMaterials.map((row) => ({ id: row.id, name: row.name })),
  });
}

function decodePathId(segment) {
  try {
    return decodeURIComponent(segment);
  } catch {
    // 非法百分号转义按不存在处理，不把 URIError 抛成 500
    throw notFound();
  }
}

async function handleRequest(req, res, store) {
  const url = new URL(req.url ?? '/', 'http://localhost');
  const path = url.pathname.replace(/\/+$/, '') || '/';
  const method = req.method ?? 'GET';

  if (method === 'POST' && path === '/auth/login') {
    return handleLogin(req, res, store);
  }
  if (method === 'GET' && path === '/auth/me') {
    return handleGetMe(req, res, store);
  }
  if (method === 'POST' && path === '/auth/change-password') {
    return handleChangePassword(req, res, store);
  }
  if (method === 'GET' && path === '/health') {
    return handleHealth(res, store);
  }
  if (path === '/movements') {
    if (method === 'GET') {
      return handleListMovements(req, res, url.searchParams, store);
    }
    if (method === 'POST') {
      return handleCreateMovement(req, res, store);
    }
  }
  if (method === 'POST' && path === '/movements/batch') {
    return handleCreateMovementBatch(req, res, store);
  }
  const movementMatch = /^\/movements\/([^/]+)$/.exec(path);
  if (movementMatch) {
    const id = decodePathId(movementMatch[1]);
    if (method === 'PATCH') {
      return handleUpdateMovement(req, res, id, store);
    }
    if (method === 'DELETE') {
      return handleDeleteMovement(req, res, id, store);
    }
  }

  if (path === '/workers') {
    if (method === 'GET') {
      return handleListWorkers(req, res, url.searchParams, store);
    }
    if (method === 'POST') {
      return handleCreateWorker(req, res, store);
    }
  }
  const workerProductionMatch = /^\/workers\/([^/]+)\/production$/.exec(path);
  if (method === 'GET' && workerProductionMatch) {
    return handleWorkerProduction(
      req,
      res,
      decodePathId(workerProductionMatch[1]),
      url.searchParams,
      store,
    );
  }
  const workerMatch = /^\/workers\/([^/]+)$/.exec(path);
  if (workerMatch) {
    const id = decodePathId(workerMatch[1]);
    if (method === 'PATCH') {
      return handleUpdateWorker(req, res, id, store);
    }
    if (method === 'DELETE') {
      return handleDeleteWorker(req, res, id, store);
    }
  }

  if (path === '/users') {
    if (method === 'GET') {
      return handleListUsers(req, res, store);
    }
    if (method === 'POST') {
      return handleCreateUser(req, res, store);
    }
  }
  const userResetMatch = /^\/users\/([^/]+)\/reset-password$/.exec(path);
  if (method === 'POST' && userResetMatch) {
    return handleResetUserPassword(req, res, decodePathId(userResetMatch[1]), store);
  }
  const userMatch = /^\/users\/([^/]+)$/.exec(path);
  if (method === 'PATCH' && userMatch) {
    return handleUpdateUser(req, res, decodePathId(userMatch[1]), store);
  }
  if (method === 'DELETE' && userMatch) {
    return handleDeleteUser(req, res, decodePathId(userMatch[1]), store);
  }

  if (method === 'GET' && path === '/stock') {
    return handleListStock(req, res, url.searchParams, store);
  }
  if (method === 'GET' && path === '/stats/today') {
    return handleStatsToday(req, res, store);
  }
  if (path === '/materials') {
    if (method === 'GET') {
      return handleListMaterials(req, res, url.searchParams, store);
    }
    if (method === 'POST') {
      return handleCreateMaterial(req, res, store);
    }
  }
  if (method === 'GET' && path === '/materials/quick') {
    return handleQuickMaterials(req, res, url.searchParams, store);
  }
  if (path === '/materials/quick-config') {
    if (method === 'GET') {
      return handleGetQuickMaterialsConfig(req, res, store);
    }
    if (method === 'PUT') {
      return handleSaveQuickMaterialsConfig(req, res, store);
    }
  }
  throw new RequestError('NOT_FOUND', 404, '接口不存在。');
}

export function createServer({ store } = {}) {
  const activeStore = store ?? createDefaultStore(process.env);
  return createHttpServer((req, res) => {
    handleRequest(req, res, activeStore).catch((error) => respondError(res, error));
  });
}

export function startServer({
  port = Number(process.env.PORT ?? DEFAULT_PORT),
  host = process.env.HOST ?? DEFAULT_HOST,
  store,
} = {}) {
  if (JWT_SECRET === '') {
    throw new Error('缺少环境变量 JWT_SECRET。');
  }
  const server = createServer({ store });
  server.on('error', (error) => {
    console.error('[material-api] 启动失败：', error.message);
    process.exitCode = 1;
  });
  server.listen(port, host, () => {
    const address = server.address();
    const actualPort = address && typeof address === 'object' ? address.port : port;
    console.log(`[material-api] 已监听 http://${host}:${actualPort}`);
  });
  return server;
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  try {
    startServer();
  } catch (error) {
    console.error('[material-api] 启动失败：', error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}