/**
 * CloudBase HTTP 云函数 material-api。
 *
 * 只使用 Node.js 原生 http 路由，监听 0.0.0.0:9000（可用 PORT/HOST 覆盖，便于本地集成测试）。
 * 契约与字段校验口径对齐 packages/shared（DTO、validation、ERROR_CODES）；
 * 云函数部署包必须独立可运行，因此校验逻辑在此按同一口径实现，不在运行时依赖 monorepo 包。
 */
import {
  createHash,
  createHmac,
  randomBytes,
  randomUUID,
  scrypt as scryptCallback,
  timingSafeEqual,
} from 'node:crypto';
import { createServer as createHttpServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

import { createDefaultStore } from './db/index.js';
import { mapSqlError } from './db/execute-pgsql.js';
import { ExportSnapshotChangedError } from './db/store.js';
import { buildMovementsWorkbook } from './lib/movement-workbook.js';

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
const USERNAME_MAX_LENGTH = 50;
const DISPLAY_NAME_MAX_LENGTH = 50;
const PASSWORD_MIN_LENGTH = 6;
/** 按工人一次录入多条规格产量：与前端表单口径一致，超出上限整单拒绝 */
const MAX_BATCH_ITEMS = 50;

/**
 * 导出响应策略：
 * - 云函数单次响应上限约 6MB；内联 base64 序列化后不超过 5MiB 时保持原响应形态；
 * - 超过时改为数据库分块暂存，返回小清单，由客户端逐片下载后自行拼回同一 XLSX；
 * - 单片 1MiB（base64 约 1.34MiB），既远低于响应上限，也让单次写库 SQL 保持小载荷。
 */
const EXPORT_INLINE_MAX_BYTES = 5 * 1024 * 1024;
const EXPORT_CHUNK_BYTES = 1024 * 1024;
const EXPORT_STAGING_TTL_SECONDS = 15 * 60;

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
function isDestinationRequiredForDirection(direction) {
  return direction === 'out';
}

function validateDestination(value) {
  if (typeof value !== 'string') {
    return '出库去向必须是字符串。';
  }
  const destination = value.trim();
  if (destination.length === 0) {
    return '出库去向不能为空。';
  }
  if (destination.length > DESTINATION_MAX_LENGTH) {
    return `出库去向不能超过 ${DESTINATION_MAX_LENGTH} 个字符。`;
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
    return '工人姓名必须是字符串。';
  }
  const name = value.trim();
  if (name.length === 0) {
    return '工人姓名不能为空。';
  }
  if (name.length > WORKER_NAME_MAX_LENGTH) {
    return `工人姓名不能超过 ${WORKER_NAME_MAX_LENGTH} 个字符。`;
  }
  return null;
}

/** 工人电话选填：null/undefined/空串均视为未填写；非空去首尾空格后 1~30 字符 */
function validateWorkerPhone(value) {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value !== 'string') {
    return '工人电话号码必须是字符串。';
  }
  const phone = value.trim();
  if (phone.length === 0) {
    return null;
  }
  if (phone.length > WORKER_PHONE_MAX_LENGTH) {
    return `工人电话号码不能超过 ${WORKER_PHONE_MAX_LENGTH} 个字符。`;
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
  // 老板账号只有一位：新建仅支持 logger，省略时默认 logger。
  if (input.role !== undefined && input.role !== 'logger') {
    issues.push({ field: 'role', message: '老板账号只有一位，不能新增。' });
  }
  const passwordMessage = validatePassword(input.password);
  if (passwordMessage) {
    issues.push({ field: 'password', message: passwordMessage });
  }
  return issues;
}

function validateUserPatch(input) {
  // 账号角色创建后不可切换；只要提交了 role 就按该口径拒绝。
  if (input.role !== undefined) {
    return [{ field: 'role', message: '不支持切换角色，请新建账号并删除原账号。' }];
  }
  const present = ['displayName', 'enabled'].filter((field) => input[field] !== undefined);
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
  if (clientType === 'mobile' && user.role !== 'admin') {
    throw forbidden(message);
  }
}

// ---------------------------------------------------------------------------
// JWT（HS256，30 天；不做 refresh token）
// ---------------------------------------------------------------------------

function base64UrlJson(value) {
  return Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');
}

function signToken(userId, issuedAtMs = Date.now()) {
  const nowMs = issuedAtMs;
  const now = Math.floor(nowMs / 1000);
  const encoded = [
    base64UrlJson({ alg: 'HS256', typ: 'JWT' }),
    // iatMs 仅用于与 password_updated_at 做毫秒级比对，iat/exp 保持原有秒级语义
    base64UrlJson({ sub: userId, iat: now, iatMs: nowMs, exp: now + TOKEN_TTL_SECONDS }),
  ].join('.');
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
  if (error instanceof ExportSnapshotChangedError) {
    sendJson(res, 409, {
      error: {
        code: 'CONFLICT',
        message: error.message,
        details: error.details ?? {},
      },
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

async function authenticate(req, store) {
  const header = req.headers.authorization;
  if (typeof header !== 'string' || !/^Bearer\s+/i.test(header)) {
    throw unauthorized('请先登录。');
  }
  const payload = verifyToken(header.replace(/^Bearer\s+/i, '').trim());
  if (!payload) {
    throw unauthorized();
  }
  // 每个受保护请求都回库校验用户仍存在且启用，并从数据库读取角色
  const user = await store.findActiveUser(payload.sub);
  if (!user || user.enabled !== true) {
    throw unauthorized();
  }
  assertTokenNotStale(payload, user);
  const clientType = requestClientType(req);
  assertMobileRole(clientType, user, '手机端仅限老板账号（admin）访问。');
  return { id: user.id, displayName: user.display_name, role: user.role };
}

function requireLogger(user) {
  if (user.role !== 'logger') {
    throw new RequestError('FORBIDDEN', 403, '当前账号只能查看，不能修改数据。');
  }
}

function requireAdmin(user) {
  if (user.role !== 'admin') {
    throw forbidden('仅老板账号（admin）可以管理账号。');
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
    throw validationError('workerId 必须是有效的工人记录。', { field: 'workerId' });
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
  if (!user || user.enabled !== true || !(await verifyPassword(password, user.password_hash))) {
    throw unauthorized('用户名或密码不正确。');
  }
  // 手机端只允许老板（admin）登录；body.client 与请求头任一命中 mobile 即生效
  const clientType = requestClientType(req, body);
  assertMobileRole(clientType, user, '手机端仅限老板账号（admin）登录。');
  const iatMs = Math.max(Date.now(), passwordUpdatedAtMs(user.password_updated_at) ?? 0);
  sendData(res, 200, {
    token: signToken(user.id, iatMs),
    user: { id: user.id, displayName: user.display_name, role: user.role },
  });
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
  const user = await authenticate(req, store);
  requireLogger(user);
  const body = await readJsonBody(req);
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
    destination: isIn ? null : typeof body.destination === 'string' ? body.destination.trim() : null,
    quantity: body.quantity,
    weightKg: body.weightKg,
  });
  sendData(res, 201, mapMovementRow(movement));
}

async function handleCreateMovementBatch(req, res, store) {
  const user = await authenticate(req, store);
  requireLogger(user);
  const body = await readJsonBody(req);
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
    destination: isIn ? null : typeof body.destination === 'string' ? body.destination.trim() : null,
    items,
  });
  sendData(res, 201, (Array.isArray(movements) ? movements : []).map(mapMovementRow));
}

async function handleUpdateMovement(req, res, id, store) {
  const user = await authenticate(req, store);
  requireLogger(user);
  if (!isUuid(id)) {
    throw notFound();
  }
  const body = await readJsonBody(req);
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
      throwValidationIssues([{ field: 'workerId', message: '入库必须选择工人。' }]);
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
  const user = await authenticate(req, store);
  requireLogger(user);
  if (!isUuid(id)) {
    throw notFound();
  }
  await store.applyMovement({ op: 'delete', actorId: user.id, id });
  sendData(res, 200, null);
}

function exportFileSha256(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

/**
 * 大文件暂存：逐片小载荷写库，全部写完才发布。
 * 失败时尽力删除 job（分片随外键级联删除），不留可下载的半文件；进程被杀时由过期清理兜底。
 */
async function stageExportFile({ store, ownerId, occurredOn, fileName, rowCount, buffer }) {
  const exportId = randomUUID();
  const totalBytes = buffer.length;
  const totalChunks = Math.ceil(totalBytes / EXPORT_CHUNK_BYTES);
  const sha256 = exportFileSha256(buffer);
  await store.beginExportJob({
    exportId,
    ownerId,
    occurredOn,
    fileName,
    rowCount,
    totalBytes,
    sha256,
    chunkSize: EXPORT_CHUNK_BYTES,
    totalChunks,
    ttlSeconds: EXPORT_STAGING_TTL_SECONDS,
  });
  try {
    for (let index = 0; index < totalChunks; index += 1) {
      const chunk = buffer.subarray(index * EXPORT_CHUNK_BYTES, (index + 1) * EXPORT_CHUNK_BYTES);
      await store.appendExportChunk({
        exportId,
        index,
        content: chunk.toString('base64'),
        byteSize: chunk.length,
        sha256: exportFileSha256(chunk),
      });
    }
    if (!(await store.publishExportJob(exportId))) {
      throw new Error('导出分片未完整发布。');
    }
  } catch (error) {
    try {
      await store.deleteExportJob(exportId);
    } catch (cleanupError) {
      console.error(
        '[material-api] 导出暂存清理失败：',
        cleanupError instanceof Error ? cleanupError.message : String(cleanupError),
      );
    }
    throw error;
  }
  return {
    fileName,
    rowCount,
    exportId,
    totalChunks,
    totalBytes,
    chunkSize: EXPORT_CHUNK_BYTES,
    sha256,
  };
}

/**
 * 按业务日导出全部有效流水为 XLSX。
 * - 只认 date 一个参数，不继承列表的 keyword/direction/from/to/page，避免 UI 筛选影响导出范围；
 * - 鉴权与 /movements 一致：登录即可读，手机端仍受 admin 限制；
 * - 数据层按稳定排序键分批取全，总数与实取行数不一致时显式报错，不生成残缺文件；
 * - 小文件原样返回 base64；超过响应上限时返回分块清单，客户端逐片下载后拼回同一文件。
 */
async function handleExportMovements(req, res, searchParams, store) {
  const user = await authenticate(req, store);
  const raw = searchParams.get('date');
  if (raw === null || raw === '') {
    throw validationError('date 必须是 YYYY-MM-DD 的有效日期。', { field: 'date' });
  }
  if (!isOccurredOn(raw)) {
    throw validationError('date 必须是 YYYY-MM-DD 的有效日期。', { field: 'date' });
  }

  const { rows, total } = await store.exportMovements({ occurredOn: raw });
  if (rows.length !== total) {
    throw new RequestError('INTERNAL_ERROR', 500, '导出数据不完整，已拒绝生成文件。', {
      expected: total,
      received: rows.length,
    });
  }

  const { buffer, rowCount } = buildMovementsWorkbook({ occurredOn: raw, rows });
  const fileName = `出入库明细-${raw}.xlsx`;
  const inline = { fileName, base64: buffer.toString('base64'), rowCount };
  if (Buffer.byteLength(JSON.stringify({ data: inline })) <= EXPORT_INLINE_MAX_BYTES) {
    sendData(res, 200, inline);
    return;
  }

  const manifest = await stageExportFile({
    store,
    ownerId: user.id,
    occurredOn: raw,
    fileName,
    rowCount,
    buffer,
  });
  sendData(res, 200, manifest);
}

/**
 * 下载大文件导出的单个分片。
 * 鉴权口径同导出接口；非所有者、未发布、已过期一律按不存在处理，客户端拿不到半成品。
 */
async function handleExportChunk(req, res, exportId, indexText, store) {
  const user = await authenticate(req, store);
  if (!isUuid(exportId)) {
    throw notFound('导出文件不存在或已过期。');
  }
  const index = Number(indexText);
  if (!Number.isInteger(index) || index < 0 || String(index) !== indexText) {
    throw validationError('分片序号必须是非负整数。', { field: 'index' });
  }
  const chunk = await store.findExportChunk({ exportId, ownerId: user.id, index });
  if (!chunk) {
    throw notFound('导出文件不存在或已过期。');
  }
  sendData(res, 200, {
    exportId,
    index: chunk.chunk_index,
    base64: chunk.content,
    size: chunk.byte_size,
    sha256: chunk.sha256,
    totalChunks: chunk.total_chunks,
  });
}

// ---------------------------------------------------------------------------
// 工人主数据与工人产量：admin / logger 均可读写（权限只区分「能否登录/能否管账号」）
// ---------------------------------------------------------------------------

async function handleListWorkers(req, res, searchParams, store) {
  await authenticate(req, store);
  const keyword = optionalKeyword(searchParams);
  const includeInactive = parseIncludeInactive(searchParams);
  const items = await store.listWorkers({ keyword, includeInactive });
  sendData(res, 200, { items: items.map(mapWorkerRow) });
}

async function handleCreateWorker(req, res, store) {
  await authenticate(req, store);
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
  await authenticate(req, store);
  if (!isUuid(id)) {
    throw notFound('工人不存在。');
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
    throw notFound('工人不存在。');
  }
  sendData(res, 200, mapWorkerRow(updated));
}

async function handleDeleteWorker(req, res, id, store) {
  await authenticate(req, store);
  if (!isUuid(id)) {
    throw notFound('工人不存在。');
  }
  const deleted = await store.deleteWorker(id);
  if (!deleted) {
    throw notFound('工人不存在。');
  }
  sendData(res, 200, null);
}

async function handleWorkerProduction(req, res, id, searchParams, store) {
  await authenticate(req, store);
  if (!isUuid(id)) {
    throw notFound('工人不存在。');
  }
  const from = optionalDate(searchParams, 'from');
  const to = optionalDate(searchParams, 'to');
  const direction = optionalDirection(searchParams);

  // 已离厂工人也允许查历史产量：这里只校验记录存在，不要求 active
  const worker = await store.findWorker(id);
  if (!worker) {
    throw notFound('工人不存在。');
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
  await store.changePassword(user.id, await hashPassword(body.newPassword));
  sendData(res, 200, null);
}

async function handleListUsers(req, res, store) {
  const user = await authenticate(req, store);
  requireAdmin(user);
  const items = await store.listUsers();
  sendData(res, 200, { items: items.map(mapUserAccountRow) });
}

async function handleCreateUser(req, res, store) {
  const user = await authenticate(req, store);
  requireAdmin(user);
  const body = await readJsonBody(req);
  const issues = validateCreateUserInput(body);
  if (issues.length > 0) {
    throwValidationIssues(issues);
  }

  const created = await store.createUser({
    username: body.username.trim(),
    displayName: body.displayName.trim(),
    role: body.role ?? 'logger',
    passwordHash: await hashPassword(body.password),
  });
  if (!created) {
    throw validationError('用户名已存在。', { field: 'username' });
  }
  sendData(res, 201, mapUserAccountRow(created));
}

async function handleUpdateUser(req, res, id, store) {
  const user = await authenticate(req, store);
  requireAdmin(user);
  if (!isUuid(id)) {
    throw notFound('账号不存在。');
  }
  const body = await readJsonBody(req);
  const issues = validateUserPatch(body);
  if (issues.length > 0) {
    throwValidationIssues(issues);
  }

  const patch = {};
  if (body.displayName !== undefined) {
    patch.displayName = body.displayName.trim();
  }
  if (body.enabled !== undefined) {
    patch.enabled = body.enabled;
  }
  const result = await store.updateUser(id, patch);
  if (result.status === 'not_found') {
    throw notFound('账号不存在。');
  }
  if (result.status === 'admin_protected') {
    throw validationError('老板账号不可停用。', { field: 'enabled' });
  }
  sendData(res, 200, mapUserAccountRow(result.row));
}

async function handleDeleteUser(req, res, id, store) {
  const user = await authenticate(req, store);
  requireAdmin(user);
  if (!isUuid(id)) {
    throw notFound('账号不存在。');
  }
  const result = await store.deleteUser(id);
  if (result.status === 'not_found') {
    throw notFound('账号不存在。');
  }
  if (result.status === 'admin_protected') {
    throw validationError('老板账号不可删除。', { field: 'id' });
  }
  sendData(res, 200, null);
}

async function handleResetUserPassword(req, res, id, store) {
  const user = await authenticate(req, store);
  requireAdmin(user);
  if (!isUuid(id)) {
    throw notFound('账号不存在。');
  }
  const body = await readJsonBody(req);
  const message = validatePassword(body.newPassword);
  if (message) {
    throw validationError(message, { field: 'newPassword' });
  }
  const updated = await store.resetUserPassword(id, await hashPassword(body.newPassword));
  if (!updated) {
    throw notFound('账号不存在。');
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
  const user = await authenticate(req, store);
  requireLogger(user);
  const body = await readJsonBody(req);
  const message = validateMaterialName(body.name);
  if (message) {
    throw validationError(message, { field: 'name' });
  }
  const created = await store.createMaterial(body.name.trim());
  if (!created) {
    throw validationError('物料名称已存在。', { field: 'name' });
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
  if (method === 'GET' && path === '/movements/export') {
    return handleExportMovements(req, res, url.searchParams, store);
  }
  const exportChunkMatch = /^\/movements\/export\/([^/]+)\/chunks\/([^/]+)$/.exec(path);
  if (method === 'GET' && exportChunkMatch) {
    return handleExportChunk(
      req,
      res,
      decodePathId(exportChunkMatch[1]),
      decodePathId(exportChunkMatch[2]),
      store,
    );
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