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

import pg from 'pg';

const { Pool } = pg;
const scrypt = promisify(scryptCallback);

const DEFAULT_PORT = 9000;
const DEFAULT_HOST = '0.0.0.0';

/** 库存写操作串行化用的固定 advisory lock 键（文档 §6 第 2 步） */
const STOCK_LOCK_KEY = 1;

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

class InsufficientStockError extends RequestError {
  constructor(message, details) {
    super('INSUFFICIENT_STOCK', 409, message, details);
    this.name = 'InsufficientStockError';
  }
}

// ---------------------------------------------------------------------------
// 数据库连接池：模块顶层创建并复用；连接参数只来自环境变量
// ---------------------------------------------------------------------------

const REQUIRED_DB_ENV = ['PGHOST', 'PGPORT', 'PGDATABASE', 'PGUSER', 'PGPASSWORD'];

function readDbConfig(env) {
  const missing = REQUIRED_DB_ENV.filter((key) => !(env[key] ?? '').trim());
  if (missing.length > 0) {
    throw new Error(`缺少数据库环境变量：${missing.join(', ')}`);
  }
  const port = Number(env.PGPORT);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new Error('PGPORT 必须是 1~65535 的整数。');
  }
  return {
    host: env.PGHOST,
    port,
    database: env.PGDATABASE,
    user: env.PGUSER,
    password: env.PGPASSWORD,
  };
}

function readPoolMax(env) {
  const raw = Number(env.PGPOOL_MAX ?? 3);
  return Number.isInteger(raw) && raw >= 1 && raw <= 50 ? raw : 3;
}

const pool = new Pool({
  ...readDbConfig(process.env),
  max: readPoolMax(process.env),
  connectionTimeoutMillis: 3000,
  statement_timeout: 5000,
  idleTimeoutMillis: 30_000,
  application_name: 'material-api',
});

// 空闲连接报错不应带崩整个函数进程
pool.on('error', (error) => {
  console.error('[material-api] 连接池空闲连接出错：', error.message);
});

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

async function authenticate(req) {
  const header = req.headers.authorization;
  if (typeof header !== 'string' || !/^Bearer\s+/i.test(header)) {
    throw unauthorized('请先登录。');
  }
  const payload = verifyToken(header.replace(/^Bearer\s+/i, '').trim());
  if (!payload) {
    throw unauthorized();
  }
  // 每个受保护请求都回库校验用户仍存在且启用，并从数据库读取角色
  const { rows } = await pool.query(
    'select id, display_name, role, enabled from users where id = $1',
    [payload.sub],
  );
  const user = rows[0];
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

const MOVEMENT_COLUMNS = `m.id,
       m.direction,
       m.occurred_on::text as occurred_on,
       m.material_id,
       m.material_name,
       m.quantity::text as quantity,
       m.weight_kg::text as weight_kg,
       m.created_by,
       coalesce(created_user.display_name, '') as created_by_name,
       m.updated_by,
       coalesce(updated_user.display_name, '') as updated_by_name,
       m.created_at,
       m.updated_at`;

const MOVEMENT_JOINS = `left join users created_user on created_user.id = m.created_by
       left join users updated_user on updated_user.id = m.updated_by`;

const MOVEMENT_RETURNING = `id,
       direction,
       occurred_on::text as occurred_on,
       material_id,
       material_name,
       quantity::text as quantity,
       weight_kg::text as weight_kg,
       created_by,
       (select display_name from users where users.id = movements.created_by) as created_by_name,
       updated_by,
       (select display_name from users where users.id = movements.updated_by) as updated_by_name,
       created_at,
       updated_at`;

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
// 库存事务（文档 §6）：所有写路径共用同一个 withStockTx
// ---------------------------------------------------------------------------

async function assertNonNegativeStock(client, materialIds) {
  const ids = [...new Set(materialIds)].filter(isUuid);
  if (ids.length === 0) {
    return;
  }
  const { rows } = await client.query(
    `select material_id,
            coalesce(sum(case when direction = 'in' then quantity else -quantity end), 0)::numeric(18,3)::text as balance_qty,
            coalesce(sum(case when direction = 'in' then weight_kg else -weight_kg end), 0)::numeric(18,3)::text as balance_weight,
            coalesce(sum(case when direction = 'in' then quantity else -quantity end), 0) < 0 as qty_negative,
            coalesce(sum(case when direction = 'in' then weight_kg else -weight_kg end), 0) < 0 as weight_negative
       from movements
      where deleted_at is null
        and material_id = any($1::uuid[])
      group by material_id`,
    [ids],
  );
  const negative = rows.filter((row) => row.qty_negative || row.weight_negative);
  if (negative.length === 0) {
    return;
  }
  const names = await client.query('select id, name from materials where id = any($1::uuid[])', [ids]);
  const nameById = new Map(names.rows.map((row) => [row.id, row.name]));
  const first = negative[0];
  const materialName = nameById.get(first.material_id) ?? null;
  throw new InsufficientStockError(
    `操作后物料「${materialName ?? first.material_id}」结存小于 0，已回滚。`,
    {
      materialId: first.material_id,
      materialName,
      quantityBalance: first.balance_qty,
      weightBalance: first.balance_weight,
      items: negative.map((row) => ({
        materialId: row.material_id,
        materialName: nameById.get(row.material_id) ?? null,
        quantityBalance: row.balance_qty,
        weightBalance: row.balance_weight,
      })),
    },
  );
}

async function withStockTx(work) {
  const client = await pool.connect();
  try {
    await client.query('begin');
    await client.query('select pg_advisory_xact_lock($1::bigint)', [String(STOCK_LOCK_KEY)]);
    const { result, affectedMaterialIds } = await work(client);
    await assertNonNegativeStock(client, affectedMaterialIds);
    await client.query('commit');
    return result;
  } catch (error) {
    await client.query('rollback').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

async function findMaterial(client, materialId) {
  const { rows } = await client.query('select id, name from materials where id = $1', [materialId]);
  return rows[0] ?? null;
}

async function findMovementForWrite(client, id) {
  const { rows } = await client.query(
    `select ${MOVEMENT_COLUMNS} from movements m ${MOVEMENT_JOINS} where m.id = $1 and m.deleted_at is null`,
    [id],
  );
  return rows[0] ?? null;
}

// ---------------------------------------------------------------------------
// 路由处理
// ---------------------------------------------------------------------------

async function handleLogin(req, res) {
  const body = await readJsonBody(req);
  const username = typeof body.username === 'string' ? body.username.trim() : '';
  const password = typeof body.password === 'string' ? body.password : '';
  if (username === '' || password === '') {
    throw validationError('用户名和密码不能为空。', {
      field: username === '' ? 'username' : 'password',
    });
  }
  const { rows } = await pool.query(
    'select id, password_hash, display_name, role, enabled from users where username = $1',
    [username],
  );
  const user = rows[0];
  if (!user || user.enabled !== true || !(await verifyPassword(password, user.password_hash))) {
    throw unauthorized('用户名或密码不正确。');
  }
  sendData(res, 200, {
    token: signToken(user.id),
    user: { id: user.id, displayName: user.display_name, role: user.role },
  });
}

async function handleHealth(res) {
  let database = 'up';
  let status = 'ok';
  try {
    await pool.query('select 1');
  } catch (error) {
    database = 'down';
    status = 'degraded';
    console.error('[material-api] 健康检查数据库不可用：', error instanceof Error ? error.message : String(error));
  }
  sendData(res, 200, { status, database });
}

async function handleListMovements(req, res, searchParams) {
  await authenticate(req);
  const keyword = optionalKeyword(searchParams);
  const direction = optionalDirection(searchParams);
  const from = optionalDate(searchParams, 'from');
  const to = optionalDate(searchParams, 'to');
  const { page, pageSize } = normalizePageParams(searchParams);

  const conditions = ['m.deleted_at is null'];
  const params = [];
  if (keyword !== '') {
    params.push(keyword);
    conditions.push(`position(lower($${params.length}) in lower(m.material_name)) > 0`);
  }
  if (direction !== undefined) {
    params.push(direction);
    conditions.push(`m.direction = $${params.length}`);
  }
  if (from !== undefined) {
    params.push(from);
    conditions.push(`m.occurred_on >= $${params.length}::date`);
  }
  if (to !== undefined) {
    params.push(to);
    conditions.push(`m.occurred_on <= $${params.length}::date`);
  }
  const whereSql = conditions.join(' and ');

  const countResult = await pool.query(
    `select count(*)::int as total from movements m where ${whereSql}`,
    params,
  );
  const total = countResult.rows[0]?.total ?? 0;
  const offset = (page - 1) * pageSize;
  const listParams = [...params, pageSize, offset];
  const listResult = await pool.query(
    `select ${MOVEMENT_COLUMNS}
       from movements m
       ${MOVEMENT_JOINS}
      where ${whereSql}
      order by m.occurred_on desc, m.id desc
      limit $${params.length + 1} offset $${params.length + 2}`,
    listParams,
  );
  sendData(res, 200, {
    items: listResult.rows.map(mapMovementRow),
    total,
    page,
    pageSize,
  });
}

async function handleCreateMovement(req, res) {
  const user = await authenticate(req);
  requireEditor(user);
  const body = await readJsonBody(req);
  const issues = validateMovementInput(body);
  if (issues.length > 0) {
    throw validationError(issues[0].message, { issues });
  }

  const movement = await withStockTx(async (client) => {
    const material = await findMaterial(client, body.materialId);
    if (!material) {
      throw validationError('物料不存在，请先在物料主数据中创建。', { field: 'materialId' });
    }
    const { rows } = await client.query(
      `insert into movements
         (direction, occurred_on, material_id, material_name, quantity, weight_kg, created_by, updated_by)
       values ($1, $2::date, $3::uuid, $4, $5::numeric, $6::numeric, $7::uuid, $7::uuid)
       returning ${MOVEMENT_RETURNING}`,
      [body.direction, body.occurredOn, material.id, material.name, body.quantity, body.weightKg, user.id],
    );
    return { result: rows[0], affectedMaterialIds: [material.id] };
  });
  sendData(res, 201, mapMovementRow(movement));
}

async function handleUpdateMovement(req, res, id) {
  const user = await authenticate(req);
  requireEditor(user);
  if (!isUuid(id)) {
    throw notFound();
  }
  const body = await readJsonBody(req);
  const issues = validateMovementPatch(body);
  if (issues.length > 0) {
    throw validationError(issues[0].message, { issues });
  }

  const movement = await withStockTx(async (client) => {
    const existing = await findMovementForWrite(client, id);
    if (!existing) {
      throw notFound();
    }
    const sets = [];
    const params = [];
    const setField = (column, value) => {
      params.push(value);
      sets.push(`${column} = $${params.length}`);
    };
    if (body.direction !== undefined) {
      setField('direction', body.direction);
    }
    if (body.occurredOn !== undefined) {
      params.push(body.occurredOn);
      sets.push(`occurred_on = $${params.length}::date`);
    }
    if (body.quantity !== undefined) {
      params.push(body.quantity);
      sets.push(`quantity = $${params.length}::numeric`);
    }
    if (body.weightKg !== undefined) {
      params.push(body.weightKg);
      sets.push(`weight_kg = $${params.length}::numeric`);
    }
    if (body.materialId !== undefined) {
      const material = await findMaterial(client, body.materialId);
      if (!material) {
        throw validationError('物料不存在，请先在物料主数据中创建。', { field: 'materialId' });
      }
      setField('material_id', material.id);
      setField('material_name', material.name);
    }
    params.push(user.id);
    sets.push(`updated_by = $${params.length}`);
    sets.push('updated_at = now()');
    params.push(id);
    const { rows } = await client.query(
      `update movements set ${sets.join(', ')} where id = $${params.length} returning ${MOVEMENT_RETURNING}`,
      params,
    );
    return {
      result: rows[0],
      affectedMaterialIds: [existing.material_id, body.materialId ?? existing.material_id],
    };
  });
  sendData(res, 200, mapMovementRow(movement));
}

async function handleDeleteMovement(req, res, id) {
  const user = await authenticate(req);
  requireEditor(user);
  if (!isUuid(id)) {
    throw notFound();
  }
  await withStockTx(async (client) => {
    const existing = await findMovementForWrite(client, id);
    if (!existing) {
      throw notFound();
    }
    await client.query(
      `update movements
          set deleted_at = now(), deleted_by = $2::uuid, updated_at = now(), updated_by = $2::uuid
        where id = $1::uuid`,
      [id, user.id],
    );
    return { result: null, affectedMaterialIds: [existing.material_id] };
  });
  sendData(res, 200, null);
}

async function handleListStock(req, res, searchParams) {
  await authenticate(req);
  const keyword = optionalKeyword(searchParams);
  const { page, pageSize } = normalizePageParams(searchParams);

  const params = [];
  let keywordClause = '';
  if (keyword !== '') {
    params.push(keyword);
    keywordClause = `and position(lower($${params.length}) in lower(mat.name)) > 0`;
  }

  const countResult = await pool.query(
    `select count(*)::int as total
       from (
         select m.material_id
           from movements m
           join materials mat on mat.id = m.material_id
          where m.deleted_at is null ${keywordClause}
          group by m.material_id
       ) grouped`,
    params,
  );
  const total = countResult.rows[0]?.total ?? 0;
  const offset = (page - 1) * pageSize;
  const listParams = [...params, pageSize, offset];
  const listResult = await pool.query(
    `select m.material_id,
            mat.name as material_name,
            sum(case when m.direction = 'in' then m.quantity else 0 end)::numeric(18,3)::text as in_qty,
            sum(case when m.direction = 'in' then m.weight_kg else 0 end)::numeric(18,3)::text as in_weight,
            sum(case when m.direction = 'out' then m.quantity else 0 end)::numeric(18,3)::text as out_qty,
            sum(case when m.direction = 'out' then m.weight_kg else 0 end)::numeric(18,3)::text as out_weight,
            sum(case when m.direction = 'in' then m.quantity else -m.quantity end)::numeric(18,3)::text as balance_qty,
            sum(case when m.direction = 'in' then m.weight_kg else -m.weight_kg end)::numeric(18,3)::text as balance_weight
       from movements m
       join materials mat on mat.id = m.material_id
      where m.deleted_at is null ${keywordClause}
      group by m.material_id, mat.name
      order by mat.name asc, m.material_id asc
      limit $${params.length + 1} offset $${params.length + 2}`,
    listParams,
  );
  sendData(res, 200, {
    items: listResult.rows.map((row) => ({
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

async function handleStatsToday(req, res) {
  await authenticate(req);
  // 基准日期以数据库的 Asia/Shanghai 当天为准，避免容器时区差异
  const { rows } = await pool.query(
    `select (now() at time zone 'Asia/Shanghai')::date::text as date,
            count(*) filter (where direction = 'in')::int as in_count,
            coalesce(sum(quantity) filter (where direction = 'in'), 0)::numeric(18,3)::text as in_qty,
            coalesce(sum(weight_kg) filter (where direction = 'in'), 0)::numeric(18,3)::text as in_weight,
            count(*) filter (where direction = 'out')::int as out_count,
            coalesce(sum(quantity) filter (where direction = 'out'), 0)::numeric(18,3)::text as out_qty,
            coalesce(sum(weight_kg) filter (where direction = 'out'), 0)::numeric(18,3)::text as out_weight
       from movements
      where deleted_at is null
        and occurred_on = (now() at time zone 'Asia/Shanghai')::date`,
  );
  const row = rows[0];
  sendData(res, 200, {
    date: row.date,
    in: { recordCount: row.in_count, quantity: row.in_qty, weightKg: row.in_weight },
    out: { recordCount: row.out_count, quantity: row.out_qty, weightKg: row.out_weight },
  });
}

async function handleListMaterials(req, res, searchParams) {
  await authenticate(req);
  const keyword = optionalKeyword(searchParams);
  const { rows } =
    keyword === ''
      ? await pool.query('select id, name from materials order by name asc, id asc')
      : await pool.query(
          `select id, name
             from materials
            where position(lower($1) in lower(name)) > 0
            order by name asc, id asc`,
          [keyword],
        );
  sendData(res, 200, { items: rows.map((row) => ({ id: row.id, name: row.name })) });
}

async function handleCreateMaterial(req, res) {
  const user = await authenticate(req);
  requireEditor(user);
  const body = await readJsonBody(req);
  const message = validateMaterialName(body.name);
  if (message) {
    throw validationError(message, { field: 'name' });
  }
  const name = body.name.trim();
  const { rows } = await pool.query(
    'insert into materials (name) values ($1) on conflict (name) do nothing returning id, name',
    [name],
  );
  if (rows.length === 0) {
    throw validationError('物料名称已存在。', { field: 'name' });
  }
  sendData(res, 201, { id: rows[0].id, name: rows[0].name });
}

async function handleQuickMaterials(req, res, searchParams) {
  await authenticate(req);
  const raw = searchParams.get('direction');
  if (!isDirection(raw)) {
    throw validationError('direction 必须是 in 或 out。', { field: 'direction' });
  }
  const { rows } = await pool.query(
    `select m.material_id as id, mat.name as name
       from movements m
       join materials mat on mat.id = m.material_id
      where m.deleted_at is null and m.direction = $1
      group by m.material_id, mat.name
      order by count(*) desc, max(m.occurred_on) desc, mat.name asc, m.material_id asc
      limit 10`,
    [raw],
  );
  sendData(res, 200, {
    direction: raw,
    items: rows.map((row) => ({ id: row.id, name: row.name })),
  });
}

async function handleRequest(req, res) {
  const url = new URL(req.url ?? '/', 'http://localhost');
  const path = url.pathname.replace(/\/+$/, '') || '/';
  const method = req.method ?? 'GET';

  if (method === 'POST' && path === '/auth/login') {
    return handleLogin(req, res);
  }
  if (method === 'GET' && path === '/health') {
    return handleHealth(res);
  }
  if (path === '/movements') {
    if (method === 'GET') {
      return handleListMovements(req, res, url.searchParams);
    }
    if (method === 'POST') {
      return handleCreateMovement(req, res);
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
      return handleUpdateMovement(req, res, id);
    }
    if (method === 'DELETE') {
      return handleDeleteMovement(req, res, id);
    }
  }
  if (method === 'GET' && path === '/stock') {
    return handleListStock(req, res, url.searchParams);
  }
  if (method === 'GET' && path === '/stats/today') {
    return handleStatsToday(req, res);
  }
  if (path === '/materials') {
    if (method === 'GET') {
      return handleListMaterials(req, res, url.searchParams);
    }
    if (method === 'POST') {
      return handleCreateMaterial(req, res);
    }
  }
  if (method === 'GET' && path === '/materials/quick') {
    return handleQuickMaterials(req, res, url.searchParams);
  }
  throw new RequestError('NOT_FOUND', 404, '接口不存在。');
}

export function createServer() {
  return createHttpServer((req, res) => {
    handleRequest(req, res).catch((error) => respondError(res, error));
  });
}

export function startServer({ port = Number(process.env.PORT ?? DEFAULT_PORT), host = process.env.HOST ?? DEFAULT_HOST } = {}) {
  if (JWT_SECRET === '') {
    throw new Error('缺少环境变量 JWT_SECRET。');
  }
  const server = createServer();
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

export async function closePool() {
  await pool.end();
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