/**
 * CloudBase HTTP 云函数 material-api。
 *
 * 只使用 Node.js 原生 http 路由，监听 0.0.0.0:9000（可用 PORT/HOST 覆盖，便于本地集成测试）。
 * 契约与字段校验口径对齐 packages/shared（DTO、validation、ERROR_CODES）；
 * 云函数部署包必须独立可运行，因此校验逻辑在此按同一口径实现，不在运行时依赖 monorepo 包。
 */
import { createHmac, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto';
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

function validateMovementInput(input) {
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
  return issues;
}

function validateMovementPatch(input) {
  const present = ['direction', 'occurredOn', 'materialId', 'quantity', 'weightKg'].filter(
    (field) => input[field] !== undefined,
  );
  if (present.length === 0) {
    return [{ field: 'body', message: '至少需要提交一个业务字段。' }];
  }
  return validateMovementInput(input).filter((issue) => present.includes(issue.field));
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

// ---------------------------------------------------------------------------
// JWT（HS256，30 天；不做 refresh token）
// ---------------------------------------------------------------------------

function base64UrlJson(value) {
  return Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');
}

function signToken(userId) {
  const now = Math.floor(Date.now() / 1000);
  const encoded = [
    base64UrlJson({ alg: 'HS256', typ: 'JWT' }),
    base64UrlJson({ sub: userId, iat: now, exp: now + TOKEN_TTL_SECONDS }),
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
  return { id: user.id, displayName: user.display_name, role: user.role };
}

function requireEditor(user) {
  if (user.role !== 'editor') {
    throw new RequestError('FORBIDDEN', 403, '当前账号只能查看，不能修改数据。');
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
  sendData(res, 200, {
    token: signToken(user.id),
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
  const { page, pageSize } = normalizePageParams(searchParams);

  const { items, total } = await store.listMovements({ keyword, direction, from, to, page, pageSize });
  sendData(res, 200, {
    items: items.map(mapMovementRow),
    total,
    page,
    pageSize,
  });
}

async function handleCreateMovement(req, res, store) {
  const user = await authenticate(req, store);
  requireEditor(user);
  const body = await readJsonBody(req);
  const issues = validateMovementInput(body);
  if (issues.length > 0) {
    throw validationError(issues[0].message, { issues });
  }

  const movement = await store.applyMovement({
    op: 'create',
    actorId: user.id,
    direction: body.direction,
    occurredOn: body.occurredOn,
    materialId: body.materialId,
    quantity: body.quantity,
    weightKg: body.weightKg,
  });
  sendData(res, 201, mapMovementRow(movement));
}

async function handleUpdateMovement(req, res, id, store) {
  const user = await authenticate(req, store);
  requireEditor(user);
  if (!isUuid(id)) {
    throw notFound();
  }
  const body = await readJsonBody(req);
  const issues = validateMovementPatch(body);
  if (issues.length > 0) {
    throw validationError(issues[0].message, { issues });
  }

  // 只把提交了的字段带进服务端函数：未提交的字段保持原值（名称快照也不回写）
  const payload = { op: 'update', actorId: user.id, id };
  for (const field of ['direction', 'occurredOn', 'materialId', 'quantity', 'weightKg']) {
    if (body[field] !== undefined) {
      payload[field] = body[field];
    }
  }
  const movement = await store.applyMovement(payload);
  sendData(res, 200, mapMovementRow(movement));
}

async function handleDeleteMovement(req, res, id, store) {
  const user = await authenticate(req, store);
  requireEditor(user);
  if (!isUuid(id)) {
    throw notFound();
  }
  await store.applyMovement({ op: 'delete', actorId: user.id, id });
  sendData(res, 200, null);
}

async function handleListStock(req, res, searchParams, store) {
  await authenticate(req, store);
  const keyword = optionalKeyword(searchParams);
  const { page, pageSize } = normalizePageParams(searchParams);

  const { items, total } = await store.listStock({ keyword, page, pageSize });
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
  requireEditor(user);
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

async function handleRequest(req, res, store) {
  const url = new URL(req.url ?? '/', 'http://localhost');
  const path = url.pathname.replace(/\/+$/, '') || '/';
  const method = req.method ?? 'GET';

  if (method === 'POST' && path === '/auth/login') {
    return handleLogin(req, res, store);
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
  const movementMatch = /^\/movements\/([^/]+)$/.exec(path);
  if (movementMatch) {
    let id;
    try {
      id = decodeURIComponent(movementMatch[1]);
    } catch {
      // 非法百分号转义按不存在处理，不把 URIError 抛成 500
      throw notFound();
    }
    if (method === 'PATCH') {
      return handleUpdateMovement(req, res, id, store);
    }
    if (method === 'DELETE') {
      return handleDeleteMovement(req, res, id, store);
    }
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