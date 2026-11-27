import assert from 'node:assert/strict';
import test from 'node:test';

import {
  buildAuthorization,
  createExecutePgsql,
  createExecutePgsqlFromEnv,
  mapSqlError,
  normalizeRows,
  parseExecuteSqlError,
  SqlError,
} from '../db/execute-pgsql.js';

test('TC3 签名：固定向量与独立实现（Python hmac/hashlib）一致', () => {
  const authorization = buildAuthorization({
    secretId: 'AKIDEXAMPLE_TEST_SECRET_ID',
    secretKey: 'example-secret-key',
    host: 'tcb.tencentcloudapi.com',
    service: 'tcb',
    timestamp: 1764288000,
    body: '{"EnvId":"env-test","Sql":"select 1"}',
  });
  assert.equal(
    authorization,
    'TC3-HMAC-SHA256 Credential=AKIDEXAMPLE_TEST_SECRET_ID/2025-11-28/tcb/tc3_request, ' +
      'SignedHeaders=content-type;host, ' +
      'Signature=b12acad11bd95b7989aa41d4dc8cbd570fa3a8481ebb33fe67f9bf5644aa75a3',
  );
});

test('结果归一：numeric 保字符串，int/bool/jsonb 还原类型，null 保留', () => {
  const rows = normalizeRows(
    ['quantity', 'total', 'enabled', 'payload', 'note'],
    ['numeric', 'int4', 'bool', 'jsonb', 'text'],
    ['["20.500","3","true","{\\"materialId\\":\\"a\\"}","备注"]', '["0.001","0","false",null,null]'],
  );
  assert.deepEqual(rows, [
    { quantity: '20.500', total: 3, enabled: true, payload: { materialId: 'a' }, note: '备注' },
    { quantity: '0.001', total: 0, enabled: false, payload: null, note: null },
  ]);
  assert.equal(typeof rows[0].quantity, 'string');
});

test('错误解析：平台把 SQLSTATE 与业务 JSON 塞在 message 里', () => {
  const message =
    '[ExecutePGSql] execute sql: ERROR: {"code": "NOT_FOUND", "message": "流水不存在或已删除。", "details": {}} ' +
    '(SQLSTATE P0002)';
  const parsed = parseExecuteSqlError('FailedOperation.PGExecuteSqlError', message);
  assert.equal(parsed.platformCode, 'FailedOperation.PGExecuteSqlError');
  assert.equal(parsed.sqlstate, 'P0002');
  assert.deepEqual(parsed.payload, { code: 'NOT_FOUND', message: '流水不存在或已删除。', details: {} });

  const raw = parseExecuteSqlError('FailedOperation.PGExecuteSqlError', 'syntax error at or near "slect"');
  assert.equal(raw.sqlstate, null);
  assert.equal(raw.payload, null);
});

test('错误映射：业务码优先，其次 SQLSTATE，未知一律 500', () => {
  const insufficient = new SqlError('x', {
    sqlstate: 'P0001',
    payload: {
      code: 'INSUFFICIENT_STOCK',
      message: '操作后物料「A」结存小于 0，已回滚。',
      details: { materialId: 'a', materialName: 'A', quantityBalance: '-1.000', items: [] },
    },
  });
  assert.deepEqual(mapSqlError(insufficient), {
    status: 409,
    code: 'INSUFFICIENT_STOCK',
    message: '操作后物料「A」结存小于 0，已回滚。',
    details: { materialId: 'a', materialName: 'A', quantityBalance: '-1.000', items: [] },
  });

  assert.equal(mapSqlError(new SqlError('x', { sqlstate: '42501' })).status, 403);
  assert.equal(mapSqlError(new SqlError('x', { sqlstate: '28P01' })).status, 401);
  assert.equal(mapSqlError(new SqlError('x', { sqlstate: '22023' })).status, 400);
  assert.equal(mapSqlError(new SqlError('x', { sqlstate: '42P01' })).status, 404);
  assert.equal(mapSqlError(new SqlError('x', { sqlstate: 'XX000' })).status, 500);
  assert.equal(mapSqlError(new Error('boom')), null);
});

test('执行器：一次请求一次调用，签名头与请求体符合 tcb:ExecutePGSql 口径', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    return new Response(
      JSON.stringify({
        Response: {
          RequestId: 'request-1',
          Rows: ['["1","2.500"]'],
          Columns: ['id', 'amount'],
          ColumnTypes: ['int4', 'numeric'],
          AffectedRows: 0,
          ExecutionTimeMs: 7,
        },
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  };
  const db = createExecutePgsql({
    envId: 'env-test',
    secretId: 'secret-id',
    secretKey: 'secret-key',
    token: 'session-token',
    region: 'ap-shanghai',
    fetchImpl,
    now: () => 1764288000 * 1000,
  });

  const result = await db.query('select 1 as id');
  assert.deepEqual(result.rows, [{ id: 1, amount: '2.500' }]);
  assert.equal(result.requestId, 'request-1');
  assert.equal(calls.length, 1);

  const [{ url, init }] = calls;
  assert.equal(url, 'https://tcb.tencentcloudapi.com/');
  assert.equal(init.method, 'POST');
  assert.deepEqual(JSON.parse(init.body), { EnvId: 'env-test', Sql: 'select 1 as id' });
  assert.equal(init.headers['x-tc-action'], 'ExecutePGSql');
  assert.equal(init.headers['x-tc-version'], '2018-06-08');
  assert.equal(init.headers['x-tc-region'], 'ap-shanghai');
  assert.equal(init.headers['x-tc-token'], 'session-token');
  assert.match(
    init.headers.authorization,
    /^TC3-HMAC-SHA256 Credential=secret-id\/2025-11-28\/tcb\/tc3_request, SignedHeaders=content-type;host, Signature=[0-9a-f]{64}$/,
  );
});

test('执行器：平台错误转 SqlError，业务码可映射 409', async () => {
  const fetchImpl = async () =>
    new Response(
      JSON.stringify({
        Response: {
          RequestId: 'request-2',
          Error: {
            Code: 'FailedOperation.PGExecuteSqlError',
            Message:
              '[ExecutePGSql] execute sql: ERROR: {"code": "INSUFFICIENT_STOCK", "message": "结存不足", ' +
              '"details": {"materialId": "m1"}} (SQLSTATE P0001)',
          },
        },
      }),
      { status: 200 },
    );
  const db = createExecutePgsql({ envId: 'env-test', secretId: 's', secretKey: 'k', fetchImpl });
  await assert.rejects(
    () => db.query('select apply_movement(null)'),
    (error) => {
      assert.ok(error instanceof SqlError);
      assert.equal(error.sqlstate, 'P0001');
      assert.equal(error.platformCode, 'FailedOperation.PGExecuteSqlError');
      assert.equal(mapSqlError(error).status, 409);
      assert.deepEqual(mapSqlError(error).details, { materialId: 'm1' });
      return true;
    },
  );
});

test('执行器：超时不重试（只发一次请求）', async () => {
  let calls = 0;
  const fetchImpl = (_url, init) => {
    calls += 1;
    return new Promise((_resolve, reject) => {
      init.signal.addEventListener('abort', () => reject(init.signal.reason));
    });
  };
  const db = createExecutePgsql({
    envId: 'env-test',
    secretId: 's',
    secretKey: 'k',
    timeoutMs: 20,
    fetchImpl,
  });
  await assert.rejects(() => db.query('select pg_sleep(10)'), (error) => {
    assert.ok(error instanceof SqlError);
    assert.equal(mapSqlError(error).status, 500);
    return true;
  });
  assert.equal(calls, 1);
});

test('执行器：网络异常不重试，且不泄露请求内容', async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    throw new Error('connect ECONNREFUSED');
  };
  const db = createExecutePgsql({ envId: 'env-test', secretId: 's', secretKey: 'k', fetchImpl });
  await assert.rejects(() => db.query("select '敏感查询'"), (error) => {
    assert.ok(error instanceof SqlError);
    assert.equal(error.sqlstate, null);
    assert.match(error.message, /ECONNREFUSED/);
    return true;
  });
  assert.equal(calls, 1);
});

test('环境注入：缺少凭据/环境 ID 时明确报错，读超时配置有边界', () => {
  assert.throws(() => createExecutePgsql({ envId: '', secretId: 's', secretKey: 'k' }), /CLOUDBASE_ENV_ID/);
  assert.throws(() => createExecutePgsql({ envId: 'env-test', secretId: '', secretKey: '' }), /TENCENTCLOUD_SECRETID/);

  const fromEnv = createExecutePgsqlFromEnv({
    CLOUDBASE_ENV_ID: 'env-test',
    TENCENTCLOUD_SECRETID: 's',
    TENCENTCLOUD_SECRETKEY: 'k',
    TENCENTCLOUD_SESSIONTOKEN: 't',
    TENCENTCLOUD_REGION: 'ap-shanghai',
    EXECUTE_PGSQL_TIMEOUT_MS: '50',
  });
  assert.equal(typeof fromEnv.query, 'function');
});