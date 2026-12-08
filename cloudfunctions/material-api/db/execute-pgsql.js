import { createHash, createHmac } from 'node:crypto';

/**
 * CloudBase SHARED PostgreSQL 没有云函数可达的内网直连地址（见 docs/7-6-deployment.md 实测），
 * 因此数据库访问统一走「应用侧 TC3 签名调云 API tcb:ExecutePGSql」：
 * - 凭据只用函数运行时注入的临时凭据（TENCENTCLOUD_SECRETID/SECRETKEY/SESSIONTOKEN），零存储口令；
 * - 单次调用由平台包成一个事务，§6 的原子语义因此在服务端函数内成立；
 * - 平台限频 20 次/秒（API＋地域＋子账号维度），写路径一次请求只发一次调用，不做自动重试。
 */

const TCB_ENDPOINT = 'https://tcb.tencentcloudapi.com/';
const TCB_HOST = 'tcb.tencentcloudapi.com';
const TCB_SERVICE = 'tcb';
const TCB_API_VERSION = '2018-06-08';
const TCB_ACTION = 'ExecutePGSql';
const TCB_DEFAULT_REGION = 'ap-shanghai';

/** 一次调用的总预算：既含平台排队，也含 SQL 执行；不重试，超时直接交给上层报 500。 */
export const DEFAULT_TIMEOUT_MS = 8000;

/** ExecutePGSql 的 SQL 错误把 SQLSTATE 写在 message 里，DETAIL 不透传。 */
const SQL_ERROR_PATTERN = /ERROR:\s*([\s\S]*?)\s*\(SQLSTATE ([0-9A-Z]{5})\)/;

const BUSINESS_STATUS = {
  VALIDATION_ERROR: 400,
  UNAUTHORIZED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  INSUFFICIENT_STOCK: 409,
  CONFLICT: 409,
};

const SQLSTATE_STATUS = {
  '22007': 400, // invalid_datetime_format
  '22023': 400, // invalid_parameter_value
  '22P02': 400, // invalid_text_representation
  '23502': 400, // not_null_violation
  '23514': 400, // check_violation
  '28000': 401, // invalid_authorization_specification
  '28P01': 401, // invalid_password
  '42501': 403, // insufficient_privilege
  'P0002': 404, // no_data_found
  '42P01': 404, // undefined_table
  '23505': 409, // unique_violation
  '40001': 409, // serialization_failure
  '40P01': 409, // deadlock_detected
};

const STATUS_CODE = {
  400: 'VALIDATION_ERROR',
  401: 'UNAUTHORIZED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  409: 'CONFLICT',
};

const STATUS_MESSAGE = {
  400: '请求数据不合法。',
  401: '登录已失效，请重新登录。',
  403: '当前账号无权执行该操作。',
  404: '资源不存在或已删除。',
  409: '操作与当前数据状态冲突，请刷新后重试。',
};

export class SqlError extends Error {
  constructor(message, { sqlstate = null, platformCode = null, requestId = null, payload = null, cause } = {}) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = 'SqlError';
    this.sqlstate = sqlstate;
    this.platformCode = platformCode;
    this.requestId = requestId;
    this.payload = payload;
  }
}

function sha256Hex(message) {
  return createHash('sha256').update(message).digest('hex');
}

function hmacSha256(key, message) {
  return createHmac('sha256', key).update(message).digest();
}

function utcDate(timestamp) {
  const date = new Date(timestamp * 1000);
  return [
    date.getUTCFullYear(),
    String(date.getUTCMonth() + 1).padStart(2, '0'),
    String(date.getUTCDate()).padStart(2, '0'),
  ].join('-');
}

/**
 * TC3-HMAC-SHA256 签名（与腾讯云 SDK / CloudBase CLI 的 tcb 服务一致：signedHeaders=content-type;host）。
 * 抽成纯函数便于用固定向量做单测，不接触任何真实凭据。
 */
export function buildAuthorization({ secretId, secretKey, host, service, timestamp, body }) {
  const canonicalRequest = [
    'POST',
    '/',
    '',
    `content-type:application/json\nhost:${host}\n`,
    'content-type;host',
    sha256Hex(body),
  ].join('\n');
  const date = utcDate(timestamp);
  const stringToSign = [
    'TC3-HMAC-SHA256',
    String(timestamp),
    `${date}/${service}/tc3_request`,
    sha256Hex(canonicalRequest),
  ].join('\n');
  const signingKey = hmacSha256(hmacSha256(hmacSha256(`TC3${secretKey}`, date), service), 'tc3_request');
  const signature = createHmac('sha256', signingKey).update(stringToSign).digest('hex');
  return `TC3-HMAC-SHA256 Credential=${secretId}/${date}/${service}/tc3_request, SignedHeaders=content-type;host, Signature=${signature}`;
}

/**
 * 平台返回值全是字符串化 JSON（Rows 每项是 `["1","2.500"]` 这样的字符串），
 * 这里按 Columns/ColumnTypes 还原：
 * - numeric 保持字符串（禁止 parseFloat，避免浮点污染金额/重量）；
 * - int/ bool / jsonb 还原成 JS 原生类型；时间统一 ISO 串。
 */
export function normalizeRows(columns, columnTypes, rawRows) {
  const names = Array.isArray(columns) ? columns : [];
  const types = Array.isArray(columnTypes) ? columnTypes : [];
  const rows = Array.isArray(rawRows) ? rawRows : [];
  return rows.map((raw) => {
    const values = typeof raw === 'string' ? JSON.parse(raw) : raw;
    const row = {};
    for (let index = 0; index < names.length; index += 1) {
      row[names[index]] = convertValue(values?.[index], types[index]);
    }
    return row;
  });
}

function convertValue(value, columnType) {
  if (value === null || value === undefined) {
    return null;
  }
  switch (columnType) {
    case 'bool':
      return value === true || value === 'true' || value === 't';
    case 'int2':
    case 'int4':
    case 'int8':
      return typeof value === 'number' ? value : Number(value);
    case 'numeric':
    case 'float4':
    case 'float8':
      return String(value);
    case 'json':
    case 'jsonb':
      return typeof value === 'string' ? JSON.parse(value) : value;
    default:
      return value instanceof Date ? value.toISOString() : value;
  }
}

/** 从平台错误里拆出 SQLSTATE 与业务 JSON（PL/pgSQL 把 {code,message,details} 放在 MESSAGE 里）。 */
export function parseExecuteSqlError(code, message) {
  const text = typeof message === 'string' ? message : '';
  const match = SQL_ERROR_PATTERN.exec(text);
  const sqlstate = match ? match[2] : null;
  const body = (match ? match[1] : text).trim();
  let payload = null;
  if (body.startsWith('{')) {
    try {
      payload = JSON.parse(body);
    } catch {
      payload = null;
    }
  }
  return { platformCode: code ?? null, sqlstate, payload };
}

export function createSqlError(platformCode, message, requestId) {
  const parsed = parseExecuteSqlError(platformCode, message);
  return new SqlError(message || parsed.platformCode || '数据库调用失败。', {
    ...parsed,
    requestId: requestId ?? null,
  });
}

/**
 * 把数据库层错误翻译成对外错误信封（HTTP 状态 + 业务错误码 + details），
 * 非数据库错误返回 null，交给 index.js 按 500 兜底。
 */
export function mapSqlError(error) {
  if (!(error instanceof SqlError)) {
    return null;
  }
  const payload = error.payload;
  if (payload && typeof payload.code === 'string' && BUSINESS_STATUS[payload.code] !== undefined) {
    return {
      status: BUSINESS_STATUS[payload.code],
      code: payload.code,
      message:
        typeof payload.message === 'string'
          ? payload.message.replaceAll('工人', '职工')
          : STATUS_MESSAGE[BUSINESS_STATUS[payload.code]],
      details: payload.details && typeof payload.details === 'object' ? payload.details : {},
    };
  }
  const status = SQLSTATE_STATUS[error.sqlstate] ?? 500;
  if (status === 500) {
    return { status, code: 'INTERNAL_ERROR', message: '服务器内部错误，请稍后重试。', details: {} };
  }
  return { status, code: STATUS_CODE[status], message: STATUS_MESSAGE[status], details: {} };
}

/**
 * 常驻执行器：模块级创建一次，复用同一份运行时凭据。
 * 不重试：超时/网络错误直接抛出，避免把一次写操作意外放大成多次事务。
 */
export function createExecutePgsql({
  envId,
  secretId,
  secretKey,
  token,
  region,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  fetchImpl = globalThis.fetch,
  now = Date.now,
} = {}) {
  if (!envId) {
    throw new Error('缺少环境变量 CLOUDBASE_ENV_ID（或 TCB_ENV）。');
  }
  if (!secretId || !secretKey) {
    throw new Error('缺少运行时注入的云 API 临时凭据（TENCENTCLOUD_SECRETID/SECRETKEY）。');
  }
  if (typeof fetchImpl !== 'function') {
    throw new Error('当前运行时没有可用的 fetch。');
  }
  const resolvedRegion = (region ?? '').trim() || TCB_DEFAULT_REGION;

  async function query(sql) {
    if (typeof sql !== 'string' || sql.trim() === '') {
      throw new TypeError('SQL 必须是非空字符串。');
    }
    const body = JSON.stringify({ EnvId: envId, Sql: sql });
    const timestamp = Math.floor(now() / 1000);
    const headers = {
      'content-type': 'application/json',
      'x-tc-action': TCB_ACTION,
      'x-tc-version': TCB_API_VERSION,
      'x-tc-timestamp': String(timestamp),
      'x-tc-region': resolvedRegion,
      authorization: buildAuthorization({
        secretId,
        secretKey,
        host: TCB_HOST,
        service: TCB_SERVICE,
        timestamp,
        body,
      }),
    };
    if (token) {
      headers['x-tc-token'] = token;
    }

    let response;
    try {
      response = await fetchImpl(TCB_ENDPOINT, {
        method: 'POST',
        headers,
        body,
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      throw new SqlError(`数据库调用失败：${error instanceof Error ? error.message : String(error)}`, {
        cause: error,
      });
    }

    let result;
    try {
      result = await response.json();
    } catch (error) {
      throw new SqlError(`数据库返回无法解析（HTTP ${response.status}）。`, { cause: error });
    }
    const payload = result?.Response;
    if (!payload) {
      throw new SqlError(`数据库返回缺少 Response（HTTP ${response.status}）。`);
    }
    if (payload.Error) {
      throw createSqlError(payload.Error.Code, payload.Error.Message, payload.RequestId);
    }
    return {
      rows: normalizeRows(payload.Columns, payload.ColumnTypes, payload.Rows),
      affectedRows: typeof payload.AffectedRows === 'number' ? payload.AffectedRows : 0,
      executionTimeMs: payload.ExecutionTimeMs ?? null,
      requestId: payload.RequestId ?? null,
    };
  }

  return { query };
}

/** 从进程环境创建执行器（函数运行时只注入临时凭据，没有任何存储口令）。 */
export function createExecutePgsqlFromEnv(env = process.env) {
  return createExecutePgsql({
    envId: (env.CLOUDBASE_ENV_ID ?? env.TCB_ENV ?? env.SCF_NAMESPACE ?? '').trim(),
    secretId: (env.TENCENTCLOUD_SECRETID ?? '').trim(),
    secretKey: (env.TENCENTCLOUD_SECRETKEY ?? '').trim(),
    token: (env.TENCENTCLOUD_SESSIONTOKEN ?? '').trim(),
    region: (env.CLOUDBASE_REGION ?? env.TENCENTCLOUD_REGION ?? '').trim(),
    timeoutMs: readTimeout(env),
  });
}

function readTimeout(env) {
  const raw = Number(env.EXECUTE_PGSQL_TIMEOUT_MS);
  return Number.isInteger(raw) && raw >= 1000 && raw <= 30_000 ? raw : DEFAULT_TIMEOUT_MS;
}