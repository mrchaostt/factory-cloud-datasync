import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import EmbeddedPostgres from 'embedded-postgres';
import pg from 'pg';

import { hashPassword } from '../../../scripts/lib/password.mjs';
import { applyMigrations } from '../../../scripts/lib/pg.mjs';

import { createPgStore } from './helpers/pg-executor.mjs';

const { Client } = pg;

const HERE = dirname(fileURLToPath(import.meta.url));
const FUNCTION_DIR = resolve(HERE, '..');
const PROJECT_ROOT = resolve(HERE, '../../..');
const MIGRATIONS_DIR = join(PROJECT_ROOT, 'cloudbase/migrations');
const DB_PASSWORD = 'factory_api_test_pw';
const JWT_SECRET = 'integration-test-jwt-secret';

async function findFreePort() {
  const server = net.createServer();
  await new Promise((ok, fail) => server.listen(0, '127.0.0.1', () => ok()).once('error', fail));
  const address = server.address();
  await new Promise((ok) => server.close(() => ok()));
  assert.ok(address && typeof address === 'object');
  return address.port;
}

/** Asia/Shanghai 的日期，offset 以天为单位；固定格式 YYYY-MM-DD */
function shanghaiDate(offsetDays = 0) {
  const date = new Date(Date.now() + offsetDays * 24 * 60 * 60 * 1000);
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

function signTokenWithSecret(payload, secret = JWT_SECRET) {
  const encode = (value) => Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');
  const encoded = [encode({ alg: 'HS256', typ: 'JWT' }), encode(payload)].join('.');
  return `${encoded}.${createHmac('sha256', secret).update(encoded).digest('base64url')}`;
}

test('material-api 集成测试（嵌入式 PostgreSQL）', { timeout: 300_000 }, async (t) => {
  const port = await findFreePort();
  const databaseDir = await mkdtemp(join(tmpdir(), 'factory-api-pg-'));
  const database = 'factory_api_test';
  const processLog = [];

  const embedded = new EmbeddedPostgres({
    databaseDir,
    port,
    user: 'factory_api',
    password: DB_PASSWORD,
    persistent: false,
    onLog: () => {},
    onError: (message) => processLog.push(String(message)),
  });

  try {
    await embedded.initialise();
    await embedded.start();
    await embedded.createDatabase(database);
  } catch (error) {
    assert.fail(
      `嵌入式 PG 启动失败：${error instanceof Error ? error.message : String(error)}\n${processLog.join('\n')}`,
    );
  }

  const client = new Client({
    host: '127.0.0.1',
    port,
    database,
    user: 'factory_api',
    password: DB_PASSWORD,
  });
  await client.connect();
  // 加固迁移会 REVOKE anon/authenticated：CloudBase 上这两个角色由平台预置，本地补同名的空角色
  await client.query('create role anon nologin');
  await client.query('create role authenticated nologin');
  await applyMigrations(client, MIGRATIONS_DIR);

  const loggerHash = await hashPassword('logger-pass-1');
  const adminHash = await hashPassword('admin-pass-1');
  const users = await client.query(
    `insert into users (username, password_hash, display_name, role, enabled)
     values ('logger_t', $1, '王建国', 'logger', true),
            ('admin_t', $2, '李海燕', 'admin', true),
            ('disabled_t', $2, '停用账号', 'logger', false)
     returning id, username`,
    [loggerHash, adminHash],
  );
  const userIds = new Map(users.rows.map((row) => [row.username, row.id]));
  const loggerId = userIds.get('logger_t');

  Object.assign(process.env, {
    JWT_SECRET,
  });
  const api = await import('../index.js');
  const server = api.createServer({ store: createPgStore(client) });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  const serverAddress = server.address();
  assert.ok(serverAddress && typeof serverAddress === 'object');
  const base = `http://127.0.0.1:${serverAddress.port}`;

  t.after(async () => {
    server.closeIdleConnections();
    await new Promise((ok) => server.close(() => ok()));
    await client.end().catch(() => {});
    await embedded.stop().catch(() => {});
    await rm(databaseDir, { recursive: true, force: true });
  });

  async function request(method, path, options = {}) {
    const headers = { ...(options.headers ?? {}) };
    if (options.token) {
      headers.Authorization = `Bearer ${options.token}`;
    }
    let body;
    if (options.raw !== undefined) {
      body = options.raw;
      headers['Content-Type'] = 'application/json';
    } else if (options.body !== undefined) {
      body = JSON.stringify(options.body);
      headers['Content-Type'] = 'application/json';
    }
    const response = await fetch(`${base}${path}`, { method, headers, body });
    const text = await response.text();
    return { status: response.status, text, body: text === '' ? undefined : JSON.parse(text) };
  }

  async function login(username, password) {
    const result = await request('POST', '/auth/login', { body: { username, password } });
    assert.equal(result.status, 200, `登录失败：${result.text}`);
    return result.body.data.token;
  }

  async function createMaterial(name, token = loggerToken) {
    const result = await request('POST', '/materials', { token, body: { name } });
    assert.equal(result.status, 201, `创建物料失败：${result.text}`);
    return result.body.data;
  }

  async function createMovement(token, body) {
    // 入库默认带主录入工人，出库默认带出库去向；需要验证缺省时用 request 直接发原始 body
    const payload = { ...body };
    if (payload.direction === 'out') {
      if (!('destination' in payload)) {
        payload.destination = '默认客户公司';
      }
    } else if (!('workerId' in payload)) {
      payload.workerId = defaultWorkerId;
    }
    return request('POST', '/movements', { token, body: payload });
  }

  async function stockOf(materialId, token = loggerToken) {
    const result = await request('GET', '/stock?pageSize=100', { token });
    assert.equal(result.status, 200, result.text);
    return result.body.data.items.find((row) => row.materialId === materialId);
  }

  const day = {
    m30: shanghaiDate(-30),
    m29: shanghaiDate(-29),
    m20: shanghaiDate(-20),
    m15: shanghaiDate(-15),
    m12: shanghaiDate(-12),
    m10: shanghaiDate(-10),
    m9: shanghaiDate(-9),
    m8: shanghaiDate(-8),
    m7: shanghaiDate(-7),
    m6: shanghaiDate(-6),
    m5: shanghaiDate(-5),
    m4: shanghaiDate(-4),
    m3: shanghaiDate(-3),
    m2: shanghaiDate(-2),
    m1: shanghaiDate(-1),
    today: shanghaiDate(0),
    tomorrow: shanghaiDate(1),
  };

  let loggerToken;
  let adminToken;
  let defaultWorkerId;

  await t.test('登录：复用 scrypt 格式，签发 30 天 JWT', async () => {
    const result = await request('POST', '/auth/login', {
      body: { username: 'logger_t', password: 'logger-pass-1' },
    });
    assert.equal(result.status, 200);
    loggerToken = result.body.data.token;
    assert.equal(result.body.data.user.id, loggerId);
    assert.equal(result.body.data.user.displayName, '王建国');
    assert.equal(result.body.data.user.role, 'logger');

    const payload = JSON.parse(Buffer.from(loggerToken.split('.')[1], 'base64url').toString('utf8'));
    assert.equal(payload.sub, loggerId);
    assert.equal(payload.exp - payload.iat, 30 * 24 * 60 * 60);

    const authRes = await request('GET', '/movements', { token: loggerToken });
    assert.equal(authRes.status, 200);

    adminToken = await login('admin_t', 'admin-pass-1');

    for (const [username, password] of [
      ['logger_t', 'wrong-pass'],
      ['nobody', 'whatever-1'],
      ['disabled_t', 'admin-pass-1'],
    ]) {
      const bad = await request('POST', '/auth/login', { body: { username, password } });
      assert.equal(bad.status, 401);
      assert.equal(bad.body.error.code, 'UNAUTHORIZED');
    }

    const missing = await request('POST', '/auth/login', { body: { username: 'logger_t' } });
    assert.equal(missing.status, 400);
    assert.equal(missing.body.error.code, 'VALIDATION_ERROR');
  });

  await t.test('鉴权：401 / 403 与 token 篡改、过期', async () => {
    const anonymous = await request('GET', '/movements');
    assert.equal(anonymous.status, 401);
    assert.equal(anonymous.body.error.code, 'UNAUTHORIZED');

    const garbage = await request('GET', '/movements', { headers: { Authorization: 'Bearer not-a-jwt' } });
    assert.equal(garbage.status, 401);

    const parts = loggerToken.split('.');
    const tamperedPayload = Buffer.from(
      JSON.stringify({ sub: loggerId, iat: 1, exp: 4102444800 }),
      'utf8',
    ).toString('base64url');
    const tampered = await request('GET', '/movements', {
      headers: { Authorization: `Bearer ${parts[0]}.${tamperedPayload}.${parts[2]}` },
    });
    assert.equal(tampered.status, 401);

    const expired = signTokenWithSecret({ sub: loggerId, iat: 1, exp: 2 });
    const expiredRes = await request('GET', '/movements', {
      headers: { Authorization: `Bearer ${expired}` },
    });
    assert.equal(expiredRes.status, 401);

    const forgedSecret = signTokenWithSecret(
      { sub: loggerId, iat: 1, exp: Math.floor(Date.now() / 1000) + 600 },
      'another-secret',
    );
    const forgedRes = await request('GET', '/movements', {
      headers: { Authorization: `Bearer ${forgedSecret}` },
    });
    assert.equal(forgedRes.status, 401);

    const material = await createMaterial('鉴权用物料');
    const adminCreate = await createMovement(adminToken, {
      direction: 'in',
      occurredOn: day.m10,
      materialId: material.id,
      quantity: '1',
      weightKg: '1',
    });
    assert.equal(adminCreate.status, 403);
    assert.equal(adminCreate.body.error.code, 'FORBIDDEN');

    const adminPatch = await request('PATCH', '/movements/00000000-0000-4000-8000-000000000000', {
      token: adminToken,
      body: { quantity: '2' },
    });
    assert.equal(adminPatch.status, 403);

    const adminDelete = await request('DELETE', '/movements/00000000-0000-4000-8000-000000000000', {
      token: adminToken,
    });
    assert.equal(adminDelete.status, 403);

    // 老板（admin）与录入员均可新增物料规格（供「设置 → 常用物料管理」使用）
    const adminMaterial = await request('POST', '/materials', {
      token: adminToken,
      body: { name: '老板新建物料' },
    });
    assert.equal(adminMaterial.status, 201);

    const adminRead = await request('GET', '/movements', { token: adminToken });
    assert.equal(adminRead.status, 200);
    const adminStock = await request('GET', '/stock', { token: adminToken });
    assert.equal(adminStock.status, 200);
    const adminStats = await request('GET', '/stats/today', { token: adminToken });
    assert.equal(adminStats.status, 200);
  });

  await t.test('手机端限制：logger 登录与访问均 403，admin 正常放行', async () => {
    const loggerMobileLogin = await request('POST', '/auth/login', {
      body: { username: 'logger_t', password: 'logger-pass-1', client: 'MOBILE' },
    });
    assert.equal(loggerMobileLogin.status, 403);
    assert.equal(loggerMobileLogin.body.error.code, 'FORBIDDEN');
    assert.equal(loggerMobileLogin.body.error.message, '手机端仅限老板账号（admin）登录。');

    // 只带请求头（值为任意大小写）同样拦截
    const headerOnly = await request('POST', '/auth/login', {
      headers: { 'X-Client-Type': 'Mobile' },
      body: { username: 'logger_t', password: 'logger-pass-1' },
    });
    assert.equal(headerOnly.status, 403);
    assert.equal(headerOnly.body.error.code, 'FORBIDDEN');

    const loggerMobileAccess = await request('GET', '/workers', {
      token: loggerToken,
      headers: { 'x-client-type': 'mobile' },
    });
    assert.equal(loggerMobileAccess.status, 403);
    assert.equal(loggerMobileAccess.body.error.code, 'FORBIDDEN');
    assert.match(loggerMobileAccess.body.error.message, /手机端/);

    const loggerDesktopAccess = await request('GET', '/workers', {
      token: loggerToken,
      headers: { 'x-client-type': 'desktop' },
    });
    assert.equal(loggerDesktopAccess.status, 200);

    const adminMobileLogin = await request('POST', '/auth/login', {
      headers: { 'X-Client-Type': 'mobile' },
      body: { username: 'admin_t', password: 'admin-pass-1' },
    });
    assert.equal(adminMobileLogin.status, 200, adminMobileLogin.text);
    assert.equal(adminMobileLogin.body.data.user.role, 'admin');
    const adminMobileToken = adminMobileLogin.body.data.token;
    const adminMobileAccess = await request('GET', '/workers', {
      token: adminMobileToken,
      headers: { 'x-client-type': 'mobile' },
    });
    assert.equal(adminMobileAccess.status, 200);
    const adminMobileUsers = await request('GET', '/users', {
      token: adminMobileToken,
      headers: { 'x-client-type': 'mobile' },
    });
    assert.equal(adminMobileUsers.status, 200);
  });

  const materials = {};

  await t.test('物料主数据：trim、名称唯一、子串查询、仅 logger 可写', async () => {
    materials.steel2 = await createMaterial('  钢丝2.0  ');
    assert.equal(materials.steel2.name, '钢丝2.0');
    materials.steel1 = await createMaterial('钢丝1.0');
    materials.foil = await createMaterial('铝箔1.0');
    materials.abs = await createMaterial('ABS 塑料');

    const duplicate = await request('POST', '/materials', {
      token: loggerToken,
      body: { name: ' 钢丝2.0 ' },
    });
    assert.equal(duplicate.status, 400);
    assert.equal(duplicate.body.error.code, 'VALIDATION_ERROR');
    assert.equal(duplicate.body.error.details.field, 'name');

    for (const badName of ['', '   ', 'x'.repeat(101), 42, null]) {
      const bad = await request('POST', '/materials', { token: loggerToken, body: { name: badName } });
      assert.equal(bad.status, 400, `应拒绝物料名：${String(badName)}`);
      assert.equal(bad.body.error.code, 'VALIDATION_ERROR');
    }

    const keyword = await request('GET', '/materials?keyword=%E9%92%A2%E4%B8%9D', { token: loggerToken });
    assert.equal(keyword.status, 200);
    assert.deepEqual(
      keyword.body.data.items.map((row) => row.name).sort(),
      ['钢丝1.0', '钢丝2.0'].sort(),
    );

    const all = await request('GET', '/materials', { token: loggerToken });
    assert.equal(all.status, 200);
    assert.deepEqual(
      all.body.data.items.map((row) => row.name).sort(),
      ['ABS 塑料', '老板新建物料', '钢丝1.0', '钢丝2.0', '铝箔1.0', '鉴权用物料'].sort(),
    );

    const anonymous = await request('GET', '/materials');
    assert.equal(anonymous.status, 401);
  });

  const workers = {};

  await t.test('工人主数据：重名允许、姓名/电话 trim、软删离厂、admin 可写', async () => {
    const created = await request('POST', '/workers', {
      token: loggerToken,
      body: { name: '  王师傅  ', phone: '  13800138000  ' },
    });
    assert.equal(created.status, 201, created.text);
    workers.main = created.body.data;
    assert.equal(workers.main.name, '王师傅');
    assert.equal(workers.main.phone, '13800138000');
    assert.equal(workers.main.active, true);
    assert.equal(workers.main.deactivatedAt, null);
    assert.match(workers.main.createdAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    assert.match(workers.main.updatedAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);

    const adminCreated = await request('POST', '/workers', {
      token: adminToken,
      body: { name: ' 李师傅 ' },
    });
    assert.equal(adminCreated.status, 201, adminCreated.text);
    workers.second = adminCreated.body.data;
    assert.equal(workers.second.name, '李师傅');
    // 电话选填：未提交/空白串均为 null
    assert.equal(workers.second.phone, null);

    const blankPhone = await request('POST', '/workers', {
      token: loggerToken,
      body: { name: '电话空白', phone: '   ' },
    });
    assert.equal(blankPhone.status, 201, blankPhone.text);
    assert.equal(blankPhone.body.data.phone, null);
    const blankPhoneDeleted = await request('DELETE', `/workers/${blankPhone.body.data.id}`, {
      token: loggerToken,
    });
    assert.equal(blankPhoneDeleted.status, 200);

    // 工人允许重名：同名再建一条也成功
    const duplicated = await request('POST', '/workers', {
      token: loggerToken,
      body: { name: '王师傅' },
    });
    assert.equal(duplicated.status, 201, duplicated.text);
    workers.duplicate = duplicated.body.data;
    assert.equal(workers.duplicate.name, '王师傅');
    assert.notEqual(workers.duplicate.id, workers.main.id);

    workers.temp = (
      await request('POST', '/workers', { token: loggerToken, body: { name: '临时工人' } })
    ).body.data;

    for (const badName of ['', '   ', 'x'.repeat(51), 42, null]) {
      const bad = await request('POST', '/workers', { token: loggerToken, body: { name: badName } });
      assert.equal(bad.status, 400, `应拒绝工人姓名：${String(badName)}`);
      assert.equal(bad.body.error.code, 'VALIDATION_ERROR');
      assert.equal(bad.body.error.details.field, 'name');
    }

    const defaultList = await request('GET', '/workers', { token: loggerToken });
    assert.equal(defaultList.status, 200);
    assert.deepEqual(Object.keys(defaultList.body.data), ['items']);
    assert.equal(defaultList.body.data.items.length, 4);
    assert.ok(defaultList.body.data.items.every((row) => row.active === true));
    assert.deepEqual(
      defaultList.body.data.items.map((row) => row.id).sort(),
      [workers.main.id, workers.second.id, workers.duplicate.id, workers.temp.id].sort(),
    );

    const keyword = await request('GET', `/workers?keyword=${encodeURIComponent('王师傅')}`, {
      token: adminToken,
    });
    assert.equal(keyword.status, 200);
    assert.deepEqual(
      keyword.body.data.items.map((row) => row.id).sort(),
      [workers.main.id, workers.duplicate.id].sort(),
    );

    // 关键字同时匹配姓名与电话
    const phoneKeyword = await request('GET', '/workers?keyword=13800138000', {
      token: adminToken,
    });
    assert.equal(phoneKeyword.status, 200, phoneKeyword.text);
    assert.deepEqual(
      phoneKeyword.body.data.items.map((row) => row.id),
      [workers.main.id],
    );

    // 改名（admin 也可以写）
    const renamed = await request('PATCH', `/workers/${workers.duplicate.id}`, {
      token: adminToken,
      body: { name: '  王师傅改  ', phone: ' 13900139000 ' },
    });
    assert.equal(renamed.status, 200, renamed.text);
    assert.equal(renamed.body.data.name, '王师傅改');
    assert.equal(renamed.body.data.phone, '13900139000');
    assert.equal(renamed.body.data.active, true);

    // 清空电话：空白串归一为 null
    const clearedPhone = await request('PATCH', `/workers/${workers.duplicate.id}`, {
      token: adminToken,
      body: { phone: '   ' },
    });
    assert.equal(clearedPhone.status, 200, clearedPhone.text);
    assert.equal(clearedPhone.body.data.phone, null);

    // 停用离厂 + 复职
    const deactivated = await request('PATCH', `/workers/${workers.second.id}`, {
      token: loggerToken,
      body: { active: false },
    });
    assert.equal(deactivated.status, 200, deactivated.text);
    assert.equal(deactivated.body.data.active, false);
    assert.ok(deactivated.body.data.deactivatedAt);
    const afterDeactivate = await request('GET', '/workers', { token: loggerToken });
    assert.equal(
      afterDeactivate.body.data.items.some((row) => row.id === workers.second.id),
      false,
    );
    const allAfterDeactivate = await request('GET', '/workers?includeInactive=true', {
      token: loggerToken,
    });
    const inactiveRow = allAfterDeactivate.body.data.items.find((row) => row.id === workers.second.id);
    assert.equal(inactiveRow.active, false);
    assert.ok(inactiveRow.deactivatedAt);

    const reactivated = await request('PATCH', `/workers/${workers.second.id}`, {
      token: loggerToken,
      body: { active: true },
    });
    assert.equal(reactivated.status, 200, reactivated.text);
    assert.equal(reactivated.body.data.active, true);
    assert.equal(reactivated.body.data.deactivatedAt, null);

    // 软删除：保留记录但离厂，列表默认排除；历史流水不受影响
    const deleted = await request('DELETE', `/workers/${workers.temp.id}`, { token: loggerToken });
    assert.equal(deleted.status, 200, deleted.text);
    assert.equal(deleted.body.data, null);
    const afterDelete = await request('GET', '/workers?includeInactive=true', { token: loggerToken });
    const deletedRow = afterDelete.body.data.items.find((row) => row.id === workers.temp.id);
    assert.equal(deletedRow.active, false);
    assert.ok(deletedRow.deactivatedAt);
    const activeCount = afterDelete.body.data.items.filter((row) => row.active).length;
    assert.ok(afterDelete.body.data.items.slice(0, activeCount).every((row) => row.active));
    assert.ok(afterDelete.body.data.items.slice(activeCount).every((row) => row.active === false));

    // 二次删除仍视为记录存在（幂等），未知 id 才是 404
    const deleteAgain = await request('DELETE', `/workers/${workers.temp.id}`, {
      token: loggerToken,
    });
    assert.equal(deleteAgain.status, 200);
    for (const method of ['PATCH', 'DELETE']) {
      const missing = await request(method, '/workers/11111111-1111-4111-8111-111111111111', {
        token: loggerToken,
        body: method === 'PATCH' ? { name: '未知' } : undefined,
      });
      assert.equal(missing.status, 404);
      assert.equal(missing.body.error.code, 'NOT_FOUND');
    }
    const badId = await request('DELETE', '/workers/not-a-uuid', { token: loggerToken });
    assert.equal(badId.status, 404);
    const badNamePatch = await request('PATCH', `/workers/${workers.main.id}`, {
      token: loggerToken,
      body: { name: '   ' },
    });
    assert.equal(badNamePatch.status, 400);
    const emptyPatch = await request('PATCH', `/workers/${workers.main.id}`, {
      token: loggerToken,
      body: {},
    });
    assert.equal(emptyPatch.status, 400);
    const badActive = await request('PATCH', `/workers/${workers.main.id}`, {
      token: loggerToken,
      body: { active: 'false' },
    });
    assert.equal(badActive.status, 400);

    for (const badPhone of ['x'.repeat(31), 42, true]) {
      const badCreatePhone = await request('POST', '/workers', {
        token: loggerToken,
        body: { name: '电话非法', phone: badPhone },
      });
      assert.equal(badCreatePhone.status, 400, `应拒绝工人电话：${String(badPhone)}`);
      assert.equal(badCreatePhone.body.error.details.field, 'phone');
    }
    const badPhonePatch = await request('PATCH', `/workers/${workers.main.id}`, {
      token: loggerToken,
      body: { phone: 'x'.repeat(31) },
    });
    assert.equal(badPhonePatch.status, 400);
    assert.equal(badPhonePatch.body.error.details.field, 'phone');

    defaultWorkerId = workers.main.id;
  });

  await t.test('新增入库：服务端校验、名称快照与 numeric 字符串', async () => {
    const created = await createMovement(loggerToken, {
      direction: 'in',
      occurredOn: day.m10,
      materialId: materials.steel2.id,
      quantity: '10',
      weightKg: '20.5',
      createdBy: '00000000-0000-4000-8000-000000000000',
      materialName: '伪造名称',
    });
    assert.equal(created.status, 201, created.text);
    const movement = created.body.data;
    assert.equal(movement.direction, 'in');
    assert.equal(movement.occurredOn, day.m10);
    assert.equal(movement.materialId, materials.steel2.id);
    assert.equal(movement.materialName, '钢丝2.0');
    assert.equal(movement.workerId, defaultWorkerId);
    assert.equal(movement.workerName, '王师傅');
    assert.equal(movement.quantity, '10.000');
    assert.equal(movement.weightKg, '20.500');
    assert.equal(typeof movement.quantity, 'string');
    assert.equal(typeof movement.weightKg, 'string');
    assert.equal(movement.createdBy, loggerId);
    assert.equal(movement.createdByName, '王建国');
    assert.equal(movement.updatedBy, loggerId);
    assert.equal(movement.updatedByName, '王建国');
    assert.match(movement.id, /^[0-9a-f-]{36}$/);

    const totalBefore = (await request('GET', '/movements', { token: loggerToken })).body.data.total;

    const badBodies = [
      { direction: 'IN', occurredOn: day.m10, materialId: materials.steel1.id, quantity: '1', weightKg: '1' },
      { direction: 'in', occurredOn: '2026-02-30', materialId: materials.steel1.id, quantity: '1', weightKg: '1' },
      { direction: 'in', occurredOn: day.m10, materialId: materials.steel1.id, quantity: '0.000', weightKg: '1' },
      { direction: 'in', occurredOn: day.m10, materialId: materials.steel1.id, quantity: '1', weightKg: '-1' },
      { direction: 'in', occurredOn: day.m10, materialId: materials.steel1.id, quantity: 1, weightKg: '1' },
      { direction: 'in', occurredOn: day.m10, materialId: materials.steel1.id, quantity: '1.0000', weightKg: '1' },
      { direction: 'in', materialId: materials.steel1.id, quantity: '1', weightKg: '1' },
      { direction: 'in', occurredOn: day.m10, quantity: '1', weightKg: '1' },
    ];
    for (const body of badBodies) {
      const bad = await createMovement(loggerToken, body);
      assert.equal(bad.status, 400, `应拒绝：${JSON.stringify(body)}`);
      assert.equal(bad.body.error.code, 'VALIDATION_ERROR');
      assert.ok(Array.isArray(bad.body.error.details.issues));
    }

    const unknownMaterial = await createMovement(loggerToken, {
      direction: 'in',
      occurredOn: day.m10,
      materialId: '00000000-0000-4000-8000-000000000000',
      quantity: '1',
      weightKg: '1',
    });
    assert.equal(unknownMaterial.status, 400);
    assert.equal(unknownMaterial.body.error.code, 'VALIDATION_ERROR');
    assert.equal(unknownMaterial.body.error.details.field, 'materialId');

    const totalAfter = (await request('GET', '/movements', { token: loggerToken })).body.data.total;
    assert.equal(totalAfter, totalBefore);
  });

  await t.test('流水查询：筛选、分页、排序与参数校验', async () => {
    const ins = await createMovement(loggerToken, {
      direction: 'in',
      occurredOn: day.m10,
      materialId: materials.steel1.id,
      quantity: '5',
      weightKg: '10',
    });
    assert.equal(ins.status, 201);
    const insLater = await createMovement(loggerToken, {
      direction: 'in',
      occurredOn: day.m5,
      materialId: materials.steel1.id,
      quantity: '3',
      weightKg: '6',
    });
    assert.equal(insLater.status, 201);
    const outs = await createMovement(loggerToken, {
      direction: 'out',
      occurredOn: day.m20,
      materialId: materials.steel1.id,
      quantity: '2',
      weightKg: '4',
    });
    assert.equal(outs.status, 201);

    const filtered = await request(
      'GET',
      `/movements?keyword=${encodeURIComponent('钢丝1.0')}&direction=in&from=${day.m10}&to=${day.m5}`,
      { token: loggerToken },
    );
    assert.equal(filtered.status, 200);
    assert.equal(filtered.body.data.total, 2);
    assert.deepEqual(
      filtered.body.data.items.map((row) => row.occurredOn),
      [day.m5, day.m10],
    );
    assert.equal(filtered.body.data.items[0].createdByName, '王建国');
    assert.equal(filtered.body.data.items[0].createdBy, loggerId);

    const pageOne = await request('GET', '/movements?page=1&pageSize=2', { token: loggerToken });
    assert.equal(pageOne.status, 200);
    assert.equal(pageOne.body.data.page, 1);
    assert.equal(pageOne.body.data.pageSize, 2);
    assert.equal(pageOne.body.data.items.length, 2);
    assert.equal(pageOne.body.data.total, 4);

    const pageTwo = await request('GET', '/movements?page=2&pageSize=2', { token: loggerToken });
    assert.equal(pageTwo.body.data.items.length, 2);
    const dates = [...pageOne.body.data.items, ...pageTwo.body.data.items].map((row) => row.occurredOn);
    assert.deepEqual(dates, [day.m5, day.m10, day.m10, day.m20]);

    const clamp = await request('GET', '/movements?page=0&pageSize=500', { token: loggerToken });
    assert.equal(clamp.status, 200);
    assert.equal(clamp.body.data.page, 1);
    assert.equal(clamp.body.data.pageSize, 100);

    const badDirection = await request('GET', '/movements?direction=sideways', { token: loggerToken });
    assert.equal(badDirection.status, 400);
    assert.equal(badDirection.body.error.code, 'VALIDATION_ERROR');

    const badDate = await request('GET', '/movements?from=2026-02-30', { token: loggerToken });
    assert.equal(badDate.status, 400);
    assert.equal(badDate.body.error.code, 'VALIDATION_ERROR');
  });

  await t.test('结存：按物料聚合、主数据当前名、字符串合计', async () => {
    const stock = await request('GET', '/stock?pageSize=100', { token: loggerToken });
    assert.equal(stock.status, 200);
    const steel1 = stock.body.data.items.find((row) => row.materialId === materials.steel1.id);
    assert.deepEqual(steel1, {
      materialId: materials.steel1.id,
      materialName: '钢丝1.0',
      inQty: '8.000',
      inWeight: '16.000',
      outQty: '2.000',
      outWeight: '4.000',
      balanceQty: '6.000',
      balanceWeight: '12.000',
    });
    const steel2 = stock.body.data.items.find((row) => row.materialId === materials.steel2.id);
    assert.equal(steel2.inQty, '10.000');
    assert.equal(steel2.outQty, '0.000');
    assert.equal(steel2.balanceQty, '10.000');
    assert.equal(steel2.balanceWeight, '20.500');

    const keyword = await request('GET', `/stock?keyword=${encodeURIComponent('钢丝')}&pageSize=1`, {
      token: loggerToken,
    });
    assert.equal(keyword.status, 200);
    assert.equal(keyword.body.data.total, 2);
    assert.equal(keyword.body.data.items.length, 1);

    // 日期区间：仅聚合 occurred_on 落在 [from, to] 内的未删除流水
    const ranged = await request(
      'GET',
      `/stock?keyword=${encodeURIComponent('钢丝1.0')}&from=${day.m10}&to=${day.m5}&pageSize=100`,
      { token: loggerToken },
    );
    assert.equal(ranged.status, 200, ranged.text);
    assert.equal(ranged.body.data.total, 1);
    assert.deepEqual(ranged.body.data.items[0], {
      materialId: materials.steel1.id,
      materialName: '钢丝1.0',
      inQty: '8.000',
      inWeight: '16.000',
      outQty: '0.000',
      outWeight: '0.000',
      balanceQty: '8.000',
      balanceWeight: '16.000',
    });

    const fromOnly = await request(
      'GET',
      `/stock?keyword=${encodeURIComponent('钢丝1.0')}&from=${day.m10}&pageSize=100`,
      { token: loggerToken },
    );
    assert.equal(fromOnly.status, 200, fromOnly.text);
    assert.equal(fromOnly.body.data.items[0].outQty, '0.000');
    assert.equal(fromOnly.body.data.items[0].balanceQty, '8.000');

    const toOnly = await request(
      'GET',
      `/stock?keyword=${encodeURIComponent('钢丝1.0')}&to=${day.m10}&pageSize=100`,
      { token: loggerToken },
    );
    assert.equal(toOnly.status, 200, toOnly.text);
    assert.equal(toOnly.body.data.items[0].inQty, '5.000');
    assert.equal(toOnly.body.data.items[0].outQty, '2.000');
    assert.equal(toOnly.body.data.items[0].balanceQty, '3.000');

    for (const badQuery of ['from=2026-02-30', 'to=not-a-date']) {
      const badRange = await request('GET', `/stock?${badQuery}`, { token: loggerToken });
      assert.equal(badRange.status, 400, badQuery);
      assert.equal(badRange.body.error.code, 'VALIDATION_ERROR');
    }

    const renamed = await createMaterial('临时改名');
    const renameIn = await createMovement(loggerToken, {
      direction: 'in',
      occurredOn: day.m6,
      materialId: renamed.id,
      quantity: '1',
      weightKg: '1',
    });
    assert.equal(renameIn.status, 201);
    await client.query("update materials set name = '改名后的物料' where id = $1", [renamed.id]);
    const renamedStock = await stockOf(renamed.id);
    assert.equal(renamedStock.materialName, '改名后的物料');
    const snapshot = await request('GET', `/movements?keyword=${encodeURIComponent('临时改名')}`, {
      token: loggerToken,
    });
    assert.equal(snapshot.body.data.total, 1);
    assert.equal(snapshot.body.data.items[0].materialName, '临时改名');
  });

  await t.test('今日统计：Asia/Shanghai 当天、未删除', async () => {
    const empty = await request('GET', '/stats/today', { token: loggerToken });
    assert.equal(empty.status, 200);
    assert.equal(empty.body.data.date, day.today);
    assert.deepEqual(empty.body.data.in, { recordCount: 0, quantity: '0.000', weightKg: '0.000' });
    assert.deepEqual(empty.body.data.out, { recordCount: 0, quantity: '0.000', weightKg: '0.000' });

    const todayIn = await createMovement(loggerToken, {
      direction: 'in',
      occurredOn: day.today,
      materialId: materials.steel2.id,
      quantity: '2',
      weightKg: '3',
    });
    assert.equal(todayIn.status, 201);
    const todayOut = await createMovement(loggerToken, {
      direction: 'out',
      occurredOn: day.today,
      materialId: materials.steel2.id,
      quantity: '1',
      weightKg: '1.5',
    });
    assert.equal(todayOut.status, 201);
    const yesterday = await createMovement(loggerToken, {
      direction: 'in',
      occurredOn: day.m1,
      materialId: materials.steel2.id,
      quantity: '100',
      weightKg: '100',
    });
    assert.equal(yesterday.status, 201);

    const stats = await request('GET', '/stats/today', { token: loggerToken });
    assert.equal(stats.status, 200);
    assert.equal(stats.body.data.date, day.today);
    assert.deepEqual(stats.body.data.in, { recordCount: 1, quantity: '2.000', weightKg: '3.000' });
    assert.deepEqual(stats.body.data.out, { recordCount: 1, quantity: '1.000', weightKg: '1.500' });
  });

  await t.test('超库存：数量/重量不足均 409 且不落库', async () => {
    const material = await createMaterial('库存校验');
    const inRes = await createMovement(loggerToken, {
      direction: 'in',
      occurredOn: day.m9,
      materialId: material.id,
      quantity: '5',
      weightKg: '10',
    });
    assert.equal(inRes.status, 201);

    const qtyShort = await createMovement(loggerToken, {
      direction: 'out',
      occurredOn: day.m8,
      materialId: material.id,
      quantity: '6',
      weightKg: '1',
    });
    assert.equal(qtyShort.status, 409);
    assert.equal(qtyShort.body.error.code, 'INSUFFICIENT_STOCK');
    assert.equal(qtyShort.body.error.details.materialId, material.id);
    assert.equal(qtyShort.body.error.details.materialName, '库存校验');
    assert.equal(qtyShort.body.error.details.quantityBalance, '-1.000');
    assert.equal(qtyShort.body.error.details.weightBalance, '9.000');
    assert.equal(qtyShort.body.error.details.items.length, 1);

    const weightShort = await createMovement(loggerToken, {
      direction: 'out',
      occurredOn: day.m8,
      materialId: material.id,
      quantity: '1',
      weightKg: '11',
    });
    assert.equal(weightShort.status, 409);
    assert.equal(weightShort.body.error.details.weightBalance, '-1.000');

    const rows = await client.query(
      'select count(*)::int as count from movements where material_id = $1 and deleted_at is null',
      [material.id],
    );
    assert.equal(rows.rows[0].count, 1);

    const stock = await stockOf(material.id);
    assert.equal(stock.balanceQty, '5.000');
    assert.equal(stock.balanceWeight, '10.000');
  });

  await t.test('改/删历史入库致负结存：整事务回滚、非法 id 与空 patch', async () => {
    const material = await createMaterial('回滚验证');
    const inRes = await createMovement(loggerToken, {
      direction: 'in',
      occurredOn: day.m30,
      materialId: material.id,
      quantity: '10',
      weightKg: '20',
    });
    const outRes = await createMovement(loggerToken, {
      direction: 'out',
      occurredOn: day.m29,
      materialId: material.id,
      quantity: '8',
      weightKg: '16',
    });
    assert.equal(inRes.status, 201);
    assert.equal(outRes.status, 201);
    const inId = inRes.body.data.id;
    const outId = outRes.body.data.id;

    const shrink = await request('PATCH', `/movements/${inId}`, {
      token: loggerToken,
      body: { quantity: '5' },
    });
    assert.equal(shrink.status, 409);
    assert.equal(shrink.body.error.code, 'INSUFFICIENT_STOCK');
    assert.equal(shrink.body.error.details.quantityBalance, '-3.000');

    const afterShrink = await request('GET', `/movements?keyword=${encodeURIComponent('回滚验证')}`, {
      token: loggerToken,
    });
    assert.equal(afterShrink.body.data.total, 2);
    const inRow = afterShrink.body.data.items.find((row) => row.id === inId);
    assert.equal(inRow.quantity, '10.000');

    const growOut = await request('PATCH', `/movements/${outId}`, {
      token: loggerToken,
      body: { quantity: '10' },
    });
    assert.equal(growOut.status, 200);
    assert.equal(growOut.body.data.quantity, '10.000');
    assert.equal(growOut.body.data.weightKg, '16.000');
    assert.equal(growOut.body.data.updatedBy, loggerId);

    const deleteIn = await request('DELETE', `/movements/${inId}`, { token: loggerToken });
    assert.equal(deleteIn.status, 409);
    assert.equal(deleteIn.body.error.code, 'INSUFFICIENT_STOCK');

    const stillThere = await client.query('select deleted_at from movements where id = $1', [inId]);
    assert.equal(stillThere.rows[0].deleted_at, null);

    const deleteOut = await request('DELETE', `/movements/${outId}`, { token: loggerToken });
    assert.equal(deleteOut.status, 200);
    assert.equal(deleteOut.body.data, null);
    const afterDeleteOut = await stockOf(material.id);
    assert.equal(afterDeleteOut.balanceQty, '10.000');
    assert.equal(afterDeleteOut.balanceWeight, '20.000');

    const deleteInOk = await request('DELETE', `/movements/${inId}`, { token: loggerToken });
    assert.equal(deleteInOk.status, 200);
    const gone = await stockOf(material.id);
    assert.equal(gone, undefined);

    const deleteAgain = await request('DELETE', `/movements/${inId}`, { token: loggerToken });
    assert.equal(deleteAgain.status, 404);
    assert.equal(deleteAgain.body.error.code, 'NOT_FOUND');
    const patchDeleted = await request('PATCH', `/movements/${inId}`, {
      token: loggerToken,
      body: { quantity: '9' },
    });
    assert.equal(patchDeleted.status, 404);

    const patchUnknown = await request('PATCH', '/movements/11111111-1111-4111-8111-111111111111', {
      token: loggerToken,
      body: { quantity: '9' },
    });
    assert.equal(patchUnknown.status, 404);
    const deleteUnknown = await request('DELETE', '/movements/11111111-1111-4111-8111-111111111111', {
      token: loggerToken,
    });
    assert.equal(deleteUnknown.status, 404);
    const patchBadId = await request('PATCH', '/movements/not-a-uuid', {
      token: loggerToken,
      body: { quantity: '9' },
    });
    assert.equal(patchBadId.status, 404);

    const patchEmpty = await request('PATCH', `/movements/${outId}`, { token: loggerToken, body: {} });
    assert.equal(patchEmpty.status, 400);
    assert.equal(patchEmpty.body.error.details.issues[0].field, 'body');
    const patchSpoof = await request('PATCH', `/movements/${outId}`, {
      token: loggerToken,
      body: { createdBy: loggerId },
    });
    assert.equal(patchSpoof.status, 400);
    const patchName = await request('PATCH', `/movements/${outId}`, {
      token: loggerToken,
      body: { materialName: '改名' },
    });
    assert.equal(patchName.status, 400);
  });

  await t.test('跨物料修改：同时校验新旧分组，快照随主数据更新', async () => {
    const legalA = await createMaterial('跨组合法A');
    const legalB = await createMaterial('跨组合法B');
    const failA = await createMaterial('跨组失败A');
    const failB = await createMaterial('跨组失败B');

    const setup = async (material, direction, quantity, occurredOn) => {
      const result = await createMovement(loggerToken, {
        direction,
        occurredOn,
        materialId: material.id,
        quantity: String(quantity),
        weightKg: String(quantity),
      });
      assert.equal(result.status, 201, result.text);
      return result.body.data;
    };

    await setup(legalA, 'in', 10, day.m8);
    const legalOut = await setup(legalA, 'out', 3, day.m7);
    await setup(legalB, 'in', 5, day.m8);

    const moved = await request('PATCH', `/movements/${legalOut.id}`, {
      token: loggerToken,
      body: { materialId: legalB.id },
    });
    assert.equal(moved.status, 200, moved.text);
    assert.equal(moved.body.data.materialId, legalB.id);
    assert.equal(moved.body.data.materialName, '跨组合法B');
    assert.equal(moved.body.data.quantity, '3.000');
    assert.equal((await stockOf(legalA.id)).balanceQty, '10.000');
    assert.equal((await stockOf(legalB.id)).balanceQty, '2.000');

    await setup(failA, 'in', 10, day.m8);
    const failOut = await setup(failA, 'out', 10, day.m7);
    await setup(failB, 'in', 5, day.m8);

    const blocked = await request('PATCH', `/movements/${failOut.id}`, {
      token: loggerToken,
      body: { materialId: failB.id },
    });
    assert.equal(blocked.status, 409);
    assert.equal(blocked.body.error.code, 'INSUFFICIENT_STOCK');
    assert.equal(blocked.body.error.details.materialId, failB.id);
    assert.equal(blocked.body.error.details.materialName, '跨组失败B');
    assert.equal(blocked.body.error.details.quantityBalance, '-5.000');

    const unchanged = await request('GET', `/movements?keyword=${encodeURIComponent('跨组失败A')}`, {
      token: loggerToken,
    });
    const failOutRow = unchanged.body.data.items.find((row) => row.id === failOut.id);
    assert.equal(failOutRow.materialId, failA.id);
    assert.equal((await stockOf(failA.id)).balanceQty, '0.000');
    assert.equal((await stockOf(failB.id)).balanceQty, '5.000');
  });

  await t.test('改历史入库物料致旧分组负结存：整事务回滚', async () => {
    const oldGroup = await createMaterial('旧组负结存A');
    const newGroup = await createMaterial('旧组负结存B');
    const oldIn = await createMovement(loggerToken, {
      direction: 'in',
      occurredOn: day.m12,
      materialId: oldGroup.id,
      quantity: '10',
      weightKg: '10',
    });
    assert.equal(oldIn.status, 201);
    const laterOut = await createMovement(loggerToken, {
      direction: 'out',
      occurredOn: day.m12,
      materialId: oldGroup.id,
      quantity: '6',
      weightKg: '6',
    });
    assert.equal(laterOut.status, 201);

    // 把历史入库改到 B：旧分组 A 只剩出库 6，结存 -6
    const moved = await request('PATCH', `/movements/${oldIn.body.data.id}`, {
      token: loggerToken,
      body: { materialId: newGroup.id },
    });
    assert.equal(moved.status, 409);
    assert.equal(moved.body.error.code, 'INSUFFICIENT_STOCK');
    assert.equal(moved.body.error.details.materialId, oldGroup.id);
    assert.equal(moved.body.error.details.materialName, '旧组负结存A');
    assert.equal(moved.body.error.details.quantityBalance, '-6.000');

    const unchanged = await client.query('select material_id from movements where id = $1', [
      oldIn.body.data.id,
    ]);
    assert.equal(unchanged.rows[0].material_id, oldGroup.id);
    assert.equal((await stockOf(oldGroup.id)).balanceQty, '4.000');
    assert.equal(await stockOf(newGroup.id), undefined);
  });

  await t.test('非法百分号转义的流水 id 按 404 处理', async () => {
    const patched = await request('PATCH', '/movements/%E0%A4%A', {
      token: loggerToken,
      body: { quantity: '1' },
    });
    assert.equal(patched.status, 404);
    assert.equal(patched.body.error.code, 'NOT_FOUND');

    const deleted = await request('DELETE', '/movements/%E0%A4%A', { token: loggerToken });
    assert.equal(deleted.status, 404);
    assert.equal(deleted.body.error.code, 'NOT_FOUND');
  });

  await t.test('并发出库：串行化后仅一个事务提交（§9-4）', async () => {
    const material = await createMaterial('并发验证');
    const inRes = await createMovement(loggerToken, {
      direction: 'in',
      occurredOn: day.m4,
      materialId: material.id,
      quantity: '10',
      weightKg: '20',
    });
    assert.equal(inRes.status, 201);

    const [first, second] = await Promise.all([
      createMovement(loggerToken, {
        direction: 'out',
        occurredOn: day.m3,
        materialId: material.id,
        quantity: '8',
        weightKg: '10',
      }),
      createMovement(loggerToken, {
        direction: 'out',
        occurredOn: day.m3,
        materialId: material.id,
        quantity: '8',
        weightKg: '10',
      }),
    ]);
    assert.deepEqual([first.status, second.status].sort(), [201, 409]);
    const rejected = first.status === 409 ? first : second;
    assert.equal(rejected.body.error.code, 'INSUFFICIENT_STOCK');

    const stock = await stockOf(material.id);
    assert.equal(stock.balanceQty, '2.000');
    assert.equal(stock.balanceWeight, '10.000');
    const outCount = await client.query(
      `select count(*)::int as count from movements
        where material_id = $1 and direction = 'out' and deleted_at is null`,
      [material.id],
    );
    assert.equal(outCount.rows[0].count, 1);
  });

  await t.test('软删：查询/结存/统计均排除，二次操作 404', async () => {
    const material = await createMaterial('软删验证');
    const inRes = await createMovement(loggerToken, {
      direction: 'in',
      occurredOn: day.m3,
      materialId: material.id,
      quantity: '3',
      weightKg: '6',
    });
    const outRes = await createMovement(loggerToken, {
      direction: 'out',
      occurredOn: day.m2,
      materialId: material.id,
      quantity: '1',
      weightKg: '2',
    });
    assert.equal(inRes.status, 201);
    assert.equal(outRes.status, 201);

    const deleted = await request('DELETE', `/movements/${outRes.body.data.id}`, { token: loggerToken });
    assert.equal(deleted.status, 200);

    const listed = await request('GET', `/movements?keyword=${encodeURIComponent('软删验证')}`, {
      token: loggerToken,
    });
    assert.equal(listed.body.data.total, 1);
    assert.equal(listed.body.data.items[0].id, inRes.body.data.id);

    const stock = await stockOf(material.id);
    assert.equal(stock.inQty, '3.000');
    assert.equal(stock.outQty, '0.000');
    assert.equal(stock.balanceQty, '3.000');
    assert.equal(stock.balanceWeight, '6.000');

    const patchDeleted = await request('PATCH', `/movements/${outRes.body.data.id}`, {
      token: loggerToken,
      body: { quantity: '2' },
    });
    assert.equal(patchDeleted.status, 404);

    const before = await request('GET', '/stats/today', { token: loggerToken });
    const todayRow = await createMovement(loggerToken, {
      direction: 'in',
      occurredOn: day.today,
      materialId: material.id,
      quantity: '7',
      weightKg: '7',
    });
    assert.equal(todayRow.status, 201);
    const mid = await request('GET', '/stats/today', { token: loggerToken });
    assert.equal(mid.body.data.in.recordCount, before.body.data.in.recordCount + 1);
    const deletedToday = await request('DELETE', `/movements/${todayRow.body.data.id}`, {
      token: loggerToken,
    });
    assert.equal(deletedToday.status, 200);
    const after = await request('GET', '/stats/today', { token: loggerToken });
    assert.deepEqual(after.body.data, before.body.data);

    const softDeleted = await client.query(
      'select deleted_at, deleted_by from movements where id = $1',
      [outRes.body.data.id],
    );
    assert.ok(softDeleted.rows[0].deleted_at instanceof Date);
    assert.equal(softDeleted.rows[0].deleted_by, loggerId);
  });

  await t.test('物料快捷项：方向必填、按使用次数 Top10', async () => {
    const missing = await request('GET', '/materials/quick', { token: loggerToken });
    assert.equal(missing.status, 400);
    const invalid = await request('GET', '/materials/quick?direction=in-out', { token: loggerToken });
    assert.equal(invalid.status, 400);
    const anonymous = await request('GET', '/materials/quick?direction=in');
    assert.equal(anonymous.status, 401);

    const quickMaterials = [];
    for (let index = 1; index <= 12; index += 1) {
      const name = `快取${String(index).padStart(2, '0')}`;
      const inserted = await client.query('insert into materials (name) values ($1) returning id', [name]);
      const id = inserted.rows[0].id;
      const count = index + 8;
      await client.query(
        `insert into movements (direction, occurred_on, material_id, material_name, quantity, weight_kg, created_by, updated_by)
         select 'in', $1::date, $2::uuid, $3, 1, 1, $4::uuid, $4::uuid
           from generate_series(1, $5)`,
        [day.m12, id, name, loggerId, count],
      );
      quickMaterials.push({ id, name, count });
    }

    const quickIn = await request('GET', '/materials/quick?direction=in', { token: loggerToken });
    assert.equal(quickIn.status, 200);
    assert.equal(quickIn.body.data.direction, 'in');
    assert.equal(quickIn.body.data.items.length, 10);
    assert.deepEqual(
      quickIn.body.data.items.map((row) => row.id),
      quickMaterials
        .slice()
        .sort((left, right) => right.count - left.count)
        .slice(0, 10)
        .map((row) => row.id),
    );

    const outCounts = [
      { name: '出库快取A', count: 9 },
      { name: '出库快取B', count: 8 },
      { name: '出库快取C', count: 7 },
    ];
    const outIds = [];
    for (const entry of outCounts) {
      const inserted = await client.query('insert into materials (name) values ($1) returning id', [entry.name]);
      const id = inserted.rows[0].id;
      await client.query(
        `insert into movements (direction, occurred_on, material_id, material_name, quantity, weight_kg, created_by, updated_by)
         select 'in', $1::date, $2::uuid, $3, 100, 100, $4::uuid, $4::uuid
           from generate_series(1, 1)`,
        [day.m12, id, entry.name, loggerId],
      );
      await client.query(
        `insert into movements (direction, occurred_on, material_id, material_name, quantity, weight_kg, created_by, updated_by)
         select 'out', $1::date, $2::uuid, $3, 1, 1, $4::uuid, $4::uuid
           from generate_series(1, $5)`,
        [day.m12, id, entry.name, loggerId, entry.count],
      );
      outIds.push(id);
    }

    const quickOut = await request('GET', '/materials/quick?direction=out', { token: loggerToken });
    assert.equal(quickOut.status, 200);
    assert.deepEqual(
      quickOut.body.data.items.slice(0, 3).map((row) => row.id),
      outIds,
    );
  });

  await t.test('写入口权限：apply_movement 仅 owner 可执行，anon/authenticated 无权调用', async () => {
    const privileges = await client.query(
      `select has_function_privilege('anon', 'public.apply_movement(jsonb)', 'EXECUTE') as anon,
              has_function_privilege('authenticated', 'public.apply_movement(jsonb)', 'EXECUTE') as authenticated,
              has_function_privilege(current_user, 'public.apply_movement(jsonb)', 'EXECUTE') as owner`,
    );
    assert.deepEqual(privileges.rows[0], { anon: false, authenticated: false, owner: true });
  });

  await t.test('numeric 精度：大数与三位小数原样透传，无浮点污染', async () => {
    const material = await createMaterial('精度验证');
    const created = await createMovement(loggerToken, {
      direction: 'in',
      occurredOn: day.m7,
      materialId: material.id,
      quantity: '123456789.001',
      weightKg: '0.001',
    });
    assert.equal(created.status, 201, created.text);
    assert.equal(created.body.data.quantity, '123456789.001');
    assert.equal(created.body.data.weightKg, '0.001');
    assert.equal(typeof created.body.data.quantity, 'string');

    const stock = await stockOf(material.id);
    assert.equal(stock.balanceQty, '123456789.001');
    assert.equal(stock.balanceWeight, '0.001');
  });

  await t.test('流水批量录入、按工人筛选与快照保留、工人产量统计', async () => {
    const prodWorker = (
      await request('POST', '/workers', { token: loggerToken, body: { name: '赵产量' } })
    ).body.data;
    const otherWorker = (
      await request('POST', '/workers', { token: loggerToken, body: { name: '钱辅助' } })
    ).body.data;
    const matA = await createMaterial('产量规格A');
    const matB = await createMaterial('产量规格B');

    // 单条缺少 workerId 被拒绝
    const missingWorker = await request('POST', '/movements', {
      token: loggerToken,
      body: {
        direction: 'in',
        occurredOn: day.m5,
        materialId: matA.id,
        quantity: '1',
        weightKg: '1',
      },
    });
    assert.equal(missingWorker.status, 400);
    assert.equal(missingWorker.body.error.code, 'VALIDATION_ERROR');
    assert.equal(missingWorker.body.error.details.field, 'workerId');

    // 批量入库成功：一次提交 2 个规格
    const batchIn = await request('POST', '/movements/batch', {
      token: loggerToken,
      body: {
        direction: 'in',
        occurredOn: day.m5,
        workerId: prodWorker.id,
        items: [
          { materialId: matA.id, quantity: '10', weightKg: '20.5' },
          { materialId: matB.id, quantity: '5', weightKg: '12' },
        ],
      },
    });
    assert.equal(batchIn.status, 201, batchIn.text);
    assert.equal(batchIn.body.data.length, 2);
    assert.equal(batchIn.body.data[0].workerId, prodWorker.id);
    assert.equal(batchIn.body.data[0].workerName, '赵产量');
    assert.equal(batchIn.body.data[0].materialId, matA.id);
    assert.equal(batchIn.body.data[1].materialId, matB.id);

    // 出库去向可空：不传或空白串均归一为 null 并正常落库
    const emptyDest = await request('POST', '/movements', {
      token: loggerToken,
      body: {
        direction: 'out',
        occurredOn: day.m2,
        materialId: matA.id,
        quantity: '1',
        weightKg: '1',
      },
    });
    assert.equal(emptyDest.status, 201, emptyDest.text);
    assert.equal(emptyDest.body.data.destination, null);
    // 软删该测试条，保持后续断言结存基线一致
    const delEmptyDest = await request('DELETE', `/movements/${emptyDest.body.data.id}`, {
      token: loggerToken,
    });
    assert.equal(delEmptyDest.status, 200);

    // 出库不关联工人、必填出库去向、不写 worker_productions、正确扣减全厂总结存
    const outOne = await request('POST', '/movements', {
      token: loggerToken,
      body: {
        direction: 'out',
        occurredOn: day.m2,
        materialId: matA.id,
        destination: '  华星制造公司  ',
        quantity: '3',
        weightKg: '6.5',
      },
    });
    assert.equal(outOne.status, 201, outOne.text);
    assert.equal(outOne.body.data.workerId, null);
    assert.equal(outOne.body.data.workerName, null);
    assert.equal(outOne.body.data.destination, '华星制造公司');
    const outWpCheck = await client.query(
      'select count(*)::int as count from worker_productions where movement_id = $1',
      [outOne.body.data.id],
    );
    assert.equal(outWpCheck.rows[0].count, 0);

    // 另一位工人录入 matA 入库，确认按 workerId 不会串数据
    const otherIn = await createMovement(loggerToken, {
      direction: 'in',
      occurredOn: day.m5,
      materialId: matA.id,
      workerId: otherWorker.id,
      quantity: '4',
      weightKg: '8',
    });
    assert.equal(otherIn.status, 201, otherIn.text);

    // 批量出库致负结存：整单回滚（matA 够、matB 不够 -> 两条都不落库）
    const batchFail = await request('POST', '/movements/batch', {
      token: loggerToken,
      body: {
        direction: 'out',
        occurredOn: day.m1,
        destination: '华星制造公司',
        items: [
          { materialId: matA.id, quantity: '1', weightKg: '1' },
          { materialId: matB.id, quantity: '99', weightKg: '1' },
        ],
      },
    });
    assert.equal(batchFail.status, 409);
    assert.equal(batchFail.body.error.code, 'INSUFFICIENT_STOCK');
    assert.equal((await stockOf(matA.id)).balanceQty, '11.000');
    assert.equal((await stockOf(matB.id)).balanceQty, '5.000');

    // admin 不能批量录入
    const adminBatch = await request('POST', '/movements/batch', {
      token: adminToken,
      body: {
        direction: 'in',
        occurredOn: day.m1,
        workerId: prodWorker.id,
        items: [{ materialId: matA.id, quantity: '1', weightKg: '1' }],
      },
    });
    assert.equal(adminBatch.status, 403);

    // GET /movements 按 workerId、工人名与出库去向 keyword 查询
    const byWorkerId = await request('GET', `/movements?workerId=${prodWorker.id}`, { token: loggerToken });
    assert.equal(byWorkerId.status, 200);
    assert.equal(byWorkerId.body.data.total, 2);
    assert.ok(byWorkerId.body.data.items.every((row) => row.workerId === prodWorker.id));
    assert.ok(byWorkerId.body.data.items.every((row) => row.workerName === '赵产量'));

    const byWorkerKeyword = await request(
      'GET',
      `/movements?keyword=${encodeURIComponent('赵产量')}`,
      { token: adminToken },
    );
    assert.equal(byWorkerKeyword.status, 200);
    assert.equal(byWorkerKeyword.body.data.total, 2);

    const byDestKeyword = await request(
      'GET',
      `/movements?keyword=${encodeURIComponent('华星制造')}`,
      { token: adminToken },
    );
    assert.equal(byDestKeyword.status, 200);
    assert.equal(byDestKeyword.body.data.total, 1);
    assert.equal(byDestKeyword.body.data.items[0].destination, '华星制造公司');

    const badWorkerIdQuery = await request('GET', '/movements?workerId=not-a-uuid', { token: loggerToken });
    assert.equal(badWorkerIdQuery.status, 400);

    // 工人改名并离厂：历史流水快照不变，离厂后仍可查历史产量
    const renamed = await request('PATCH', `/workers/${prodWorker.id}`, {
      token: loggerToken,
      body: { name: '赵产量新名' },
    });
    assert.equal(renamed.status, 200);
    const deactivated = await request('DELETE', `/workers/${prodWorker.id}`, { token: loggerToken });
    assert.equal(deactivated.status, 200);

    const afterLeaveMovements = await request('GET', `/movements?workerId=${prodWorker.id}`, {
      token: loggerToken,
    });
    assert.equal(afterLeaveMovements.status, 200);
    assert.ok(afterLeaveMovements.body.data.items.every((row) => row.workerName === '赵产量'));

    // 离厂工人不能再用于新增流水
    const inactiveCreate = await createMovement(loggerToken, {
      direction: 'in',
      occurredOn: day.m1,
      materialId: matA.id,
      workerId: prodWorker.id,
      quantity: '1',
      weightKg: '1',
    });
    assert.equal(inactiveCreate.status, 400);
    assert.equal(inactiveCreate.body.error.details.field, 'workerId');

    // PATCH /movements/:id 编辑入库：切换在职工人并改数量/重量同步更新 worker_productions；传离厂工人/清空工人均 400
    const patchTarget = await createMovement(loggerToken, {
      direction: 'in',
      occurredOn: day.m1,
      materialId: matA.id,
      workerId: defaultWorkerId,
      quantity: '2',
      weightKg: '4',
    });
    assert.equal(patchTarget.status, 201, patchTarget.text);
    const switchedWorker = await request('PATCH', `/movements/${patchTarget.body.data.id}`, {
      token: loggerToken,
      body: { workerId: otherWorker.id, quantity: '3', weightKg: '6' },
    });
    assert.equal(switchedWorker.status, 200, switchedWorker.text);
    assert.equal(switchedWorker.body.data.workerId, otherWorker.id);
    assert.equal(switchedWorker.body.data.workerName, '钱辅助');
    const wpAfterEdit = await client.query(
      'select worker_id, worker_name, quantity::text as quantity, weight_kg::text as weight_kg, deleted_at from worker_productions where movement_id = $1',
      [patchTarget.body.data.id],
    );
    assert.equal(wpAfterEdit.rows[0].worker_id, otherWorker.id);
    assert.equal(wpAfterEdit.rows[0].worker_name, '钱辅助');
    assert.equal(wpAfterEdit.rows[0].quantity, '3.000');
    assert.equal(wpAfterEdit.rows[0].weight_kg, '6.000');
    assert.equal(wpAfterEdit.rows[0].deleted_at, null);

    const patchInactiveWorker = await request('PATCH', `/movements/${patchTarget.body.data.id}`, {
      token: loggerToken,
      body: { workerId: prodWorker.id },
    });
    assert.equal(patchInactiveWorker.status, 400);
    assert.equal(patchInactiveWorker.body.error.details.field, 'workerId');

    const clearedWorker = await request('PATCH', `/movements/${patchTarget.body.data.id}`, {
      token: loggerToken,
      body: { workerId: null },
    });
    assert.equal(clearedWorker.status, 400);
    assert.equal(clearedWorker.body.error.code, 'VALIDATION_ERROR');
    assert.equal(clearedWorker.body.error.details.field, 'workerId');

    // 入库改出库（基于当前活跃的 worker_productions）：去向可空，不传 destination 也能改出库并软删 worker_productions
    const inToOutNoDest = await request('PATCH', `/movements/${patchTarget.body.data.id}`, {
      token: loggerToken,
      body: { direction: 'out' },
    });
    assert.equal(inToOutNoDest.status, 200, inToOutNoDest.text);
    assert.equal(inToOutNoDest.body.data.destination, null);

    const inToOutOk = await request('PATCH', `/movements/${patchTarget.body.data.id}`, {
      token: loggerToken,
      body: { direction: 'out', destination: '改出库客户' },
    });
    assert.equal(inToOutOk.status, 200, inToOutOk.text);
    assert.equal(inToOutOk.body.data.direction, 'out');
    assert.equal(inToOutOk.body.data.workerId, null);
    assert.equal(inToOutOk.body.data.destination, '改出库客户');
    const wpAfterSwitchToOut = await client.query(
      'select deleted_at from worker_productions where movement_id = $1',
      [patchTarget.body.data.id],
    );
    assert.ok(wpAfterSwitchToOut.rows[0].deleted_at instanceof Date);

    // 出库改入库：缺 workerId 报 400；带合法 workerId 成功恢复 worker_productions 且清空 destination
    const outToInNoWorker = await request('PATCH', `/movements/${patchTarget.body.data.id}`, {
      token: loggerToken,
      body: { direction: 'in' },
    });
    assert.equal(outToInNoWorker.status, 400);
    assert.equal(outToInNoWorker.body.error.details.field, 'workerId');

    const outToInOk = await request('PATCH', `/movements/${patchTarget.body.data.id}`, {
      token: loggerToken,
      body: { direction: 'in', workerId: otherWorker.id },
    });
    assert.equal(outToInOk.status, 200, outToInOk.text);
    assert.equal(outToInOk.body.data.direction, 'in');
    assert.equal(outToInOk.body.data.workerId, otherWorker.id);
    assert.equal(outToInOk.body.data.destination, null);
    const wpAfterSwitchToIn = await client.query(
      'select worker_id, deleted_at from worker_productions where movement_id = $1',
      [patchTarget.body.data.id],
    );
    assert.equal(wpAfterSwitchToIn.rows[0].worker_id, otherWorker.id);
    assert.equal(wpAfterSwitchToIn.rows[0].deleted_at, null);

    // GET /workers/:id/production：从 worker_productions 读取纯入库产量，不受出库影响
    const prodAll = await request('GET', `/workers/${prodWorker.id}/production`, { token: adminToken });
    assert.equal(prodAll.status, 200, prodAll.text);
    assert.equal(prodAll.body.data.worker.id, prodWorker.id);
    assert.equal(prodAll.body.data.worker.name, '赵产量新名');
    assert.equal(prodAll.body.data.worker.phone, null);
    assert.equal(prodAll.body.data.worker.active, false);
    assert.equal(prodAll.body.data.from, null);
    assert.equal(prodAll.body.data.to, null);
    assert.equal(prodAll.body.data.direction, null);
    assert.equal(prodAll.body.data.movements.length, 2);
    assert.equal(prodAll.body.data.items.length, 2);
    const itemA = prodAll.body.data.items.find((row) => row.materialId === matA.id);
    assert.deepEqual(itemA, {
      materialId: matA.id,
      materialName: '产量规格A',
      recordCount: 1,
      inQty: '10.000',
      inWeight: '20.500',
      outQty: '0.000',
      outWeight: '0.000',
    });

    const prodFiltered = await request(
      'GET',
      `/workers/${prodWorker.id}/production?from=${day.m3}&to=${day.m1}&direction=out`,
      { token: loggerToken },
    );
    assert.equal(prodFiltered.status, 200, prodFiltered.text);
    assert.equal(prodFiltered.body.data.from, day.m3);
    assert.equal(prodFiltered.body.data.to, day.m1);
    assert.equal(prodFiltered.body.data.direction, 'out');
    assert.equal(prodFiltered.body.data.items.length, 0);
    assert.equal(prodFiltered.body.data.movements.length, 0);

    const prodMissing = await request(
      'GET',
      '/workers/11111111-1111-4111-8111-111111111111/production',
      { token: loggerToken },
    );
    assert.equal(prodMissing.status, 404);
  });

  await t.test('账号与密码管理：admin 专属、角色不可切换、账号软删除', async () => {
    // logger 访问 /users 全部 403（含新增的删除接口）
    const loggerListUsers = await request('GET', '/users', { token: loggerToken });
    assert.equal(loggerListUsers.status, 403);
    const loggerCreateUser = await request('POST', '/users', {
      token: loggerToken,
      body: { username: 'nope', displayName: '无权', role: 'logger', password: '123456' },
    });
    assert.equal(loggerCreateUser.status, 403);
    const loggerPatchUser = await request('PATCH', `/users/${loggerId}`, {
      token: loggerToken,
      body: { displayName: '篡改' },
    });
    assert.equal(loggerPatchUser.status, 403);
    const loggerDeleteUser = await request('DELETE', `/users/${loggerId}`, { token: loggerToken });
    assert.equal(loggerDeleteUser.status, 403);
    const loggerResetUser = await request('POST', `/users/${loggerId}/reset-password`, {
      token: loggerToken,
      body: { newPassword: '123456' },
    });
    assert.equal(loggerResetUser.status, 403);

    // admin 列出账号：严禁包含 password_hash
    const usersList = await request('GET', '/users', { token: adminToken });
    assert.equal(usersList.status, 200, usersList.text);
    assert.equal(usersList.text.includes('password_hash'), false);
    assert.equal(usersList.text.includes('passwordHash'), false);
    const adminRow = usersList.body.data.items.find((u) => u.username === 'admin_t');
    assert.ok(adminRow);

    // 老板账号只有一位：新增非 logger 角色一律 400
    for (const role of ['admin', 'editor', 'viewer']) {
      const forbiddenRole = await request('POST', '/users', {
        token: adminToken,
        body: { username: `role_${role}`, displayName: '角色非法', role, password: 'pass-01' },
      });
      assert.equal(forbiddenRole.status, 400, String(role));
      assert.equal(forbiddenRole.body.error.code, 'VALIDATION_ERROR');
      assert.equal(forbiddenRole.body.error.message, '老板账号只有一位，不能新增。');
      assert.equal(forbiddenRole.body.error.details.field, 'role');
    }

    // 创建后不可切换角色：PATCH 只要携带 role 就拒绝
    for (const role of ['admin', 'logger']) {
      const switchRole = await request('PATCH', `/users/${adminRow.id}`, {
        token: adminToken,
        body: { role },
      });
      assert.equal(switchRole.status, 400, String(role));
      assert.equal(switchRole.body.error.message, '不支持切换角色，请新建账号并删除原账号。');
      assert.equal(switchRole.body.error.details.field, 'role');
    }

    // 老板账号不可停用
    const disableAdmin = await request('PATCH', `/users/${adminRow.id}`, {
      token: adminToken,
      body: { enabled: false },
    });
    assert.equal(disableAdmin.status, 400);
    assert.equal(disableAdmin.body.error.code, 'VALIDATION_ERROR');
    assert.equal(disableAdmin.body.error.message, '老板账号不可停用。');
    assert.equal(disableAdmin.body.error.details.field, 'enabled');

    // admin 新增 logger：省略 role 时默认 logger；用户名/显示名 trim
    const createdUser = await request('POST', '/users', {
      token: adminToken,
      body: {
        username: '  clerk_new  ',
        displayName: '  新仓管  ',
        password: 'pass-01',
      },
    });
    assert.equal(createdUser.status, 201, createdUser.text);
    const clerk = createdUser.body.data;
    assert.equal(clerk.username, 'clerk_new');
    assert.equal(clerk.displayName, '新仓管');
    assert.equal(clerk.role, 'logger');
    assert.equal(clerk.enabled, true);

    // 显式传 logger 同样允许
    const explicitLogger = await request('POST', '/users', {
      token: adminToken,
      body: {
        username: 'clerk_two',
        displayName: '第二仓管',
        role: 'logger',
        password: 'pass-01',
      },
    });
    assert.equal(explicitLogger.status, 201, explicitLogger.text);
    assert.equal(explicitLogger.body.data.role, 'logger');

    const dupUser = await request('POST', '/users', {
      token: adminToken,
      body: {
        username: 'clerk_new',
        displayName: '重名',
        role: 'logger',
        password: 'pass-01',
      },
    });
    assert.equal(dupUser.status, 400);
    assert.equal(dupUser.body.error.details.field, 'username');

    // 新账号登录并自己改密：原密码错 400，改密成功后旧 Token 立刻 401，新密码可立刻重登
    const clerkOldToken = await login('clerk_new', 'pass-01');
    const wrongCurrent = await request('POST', '/auth/change-password', {
      token: clerkOldToken,
      body: { currentPassword: 'wrong-password', newPassword: 'pass-02' },
    });
    assert.equal(wrongCurrent.status, 400);
    assert.equal(wrongCurrent.body.error.message, '原密码不正确。');
    assert.equal(wrongCurrent.body.error.details.field, 'currentPassword');

    const shortNew = await request('POST', '/auth/change-password', {
      token: clerkOldToken,
      body: { currentPassword: 'pass-01', newPassword: '12345' },
    });
    assert.equal(shortNew.status, 400);
    assert.equal(shortNew.body.error.details.field, 'newPassword');

    // 确保改密时间严格晚于旧 token 签发毫秒
    await new Promise((ok) => setTimeout(ok, 15));
    const changed = await request('POST', '/auth/change-password', {
      token: clerkOldToken,
      body: { currentPassword: 'pass-01', newPassword: 'pass-02' },
    });
    assert.equal(changed.status, 200, changed.text);
    assert.equal(changed.body.data, null);

    const staleAfterChange = await request('GET', '/workers', { token: clerkOldToken });
    assert.equal(staleAfterChange.status, 401);

    const clerkToken2 = await login('clerk_new', 'pass-02');
    const okAfterRelogin = await request('GET', '/workers', { token: clerkToken2 });
    assert.equal(okAfterRelogin.status, 200);

    // 管理员只能改显示名/启用状态（role 已被上面的用例拒绝）
    const renamedClerk = await request('PATCH', `/users/${clerk.id}`, {
      token: adminToken,
      body: { displayName: '新仓管改名' },
    });
    assert.equal(renamedClerk.status, 200, renamedClerk.text);
    assert.equal(renamedClerk.body.data.displayName, '新仓管改名');
    assert.equal(renamedClerk.body.data.role, 'logger');

    // admin 重置目标账号密码 -> 旧 Token 立刻 401，新密码可登录
    const clerkToken3 = await login('clerk_new', 'pass-02');
    await new Promise((ok) => setTimeout(ok, 15));
    const resetRes = await request('POST', `/users/${clerk.id}/reset-password`, {
      token: adminToken,
      body: { newPassword: 'pass-03' },
    });
    assert.equal(resetRes.status, 200, resetRes.text);
    assert.equal(resetRes.body.data, null);
    const staleAfterReset = await request('GET', '/workers', { token: clerkToken3 });
    assert.equal(staleAfterReset.status, 401);

    const clerkToken4 = await login('clerk_new', 'pass-03');
    assert.equal((await request('GET', '/users', { token: clerkToken4 })).status, 403);

    // logger 录入一条流水，供软删后核查历史 created_by 显示名
    const clerkMovement = await createMovement(clerkToken4, {
      direction: 'in',
      occurredOn: day.m1,
      materialId: materials.steel1.id,
      quantity: '1',
      weightKg: '2',
    });
    assert.equal(clerkMovement.status, 201, clerkMovement.text);
    assert.equal(clerkMovement.body.data.createdBy, clerk.id);
    assert.equal(clerkMovement.body.data.createdByName, '新仓管改名');

    // 停用 logger：旧 Token 立刻 401，重新启用也不会复活停用前的 Token
    await new Promise((ok) => setTimeout(ok, 15));
    const disabledClerk = await request('PATCH', `/users/${clerk.id}`, {
      token: adminToken,
      body: { enabled: false },
    });
    assert.equal(disabledClerk.status, 200, disabledClerk.text);
    assert.equal(disabledClerk.body.data.enabled, false);
    assert.equal((await request('GET', '/workers', { token: clerkToken4 })).status, 401);

    const reenabledClerk = await request('PATCH', `/users/${clerk.id}`, {
      token: adminToken,
      body: { enabled: true },
    });
    assert.equal(reenabledClerk.status, 200, reenabledClerk.text);
    assert.equal(reenabledClerk.body.data.enabled, true);
    assert.equal((await request('GET', '/workers', { token: clerkToken4 })).status, 401);

    // 不存在的账号重置返回 404
    const resetMissing = await request(
      'POST',
      '/users/11111111-1111-4111-8111-111111111111/reset-password',
      { token: adminToken, body: { newPassword: 'pass-03' } },
    );
    assert.equal(resetMissing.status, 404);

    // 老板账号不可删除
    const deleteAdmin = await request('DELETE', `/users/${adminRow.id}`, { token: adminToken });
    assert.equal(deleteAdmin.status, 400);
    assert.equal(deleteAdmin.body.error.code, 'VALIDATION_ERROR');
    assert.equal(deleteAdmin.body.error.message, '老板账号不可删除。');

    // 软删 logger：旧 Token 立刻 401，列表不再返回，历史流水仍显示创建人
    const deletedClerk = await request('DELETE', `/users/${clerk.id}`, { token: adminToken });
    assert.equal(deletedClerk.status, 200, deletedClerk.text);
    assert.equal(deletedClerk.body.data, null);
    assert.equal((await request('GET', '/workers', { token: clerkToken4 })).status, 401);
    const loginDeleted = await request('POST', '/auth/login', {
      body: { username: 'clerk_new', password: 'pass-03' },
    });
    assert.equal(loginDeleted.status, 401);

    const usersAfterDelete = await request('GET', '/users', { token: adminToken });
    assert.equal(
      usersAfterDelete.body.data.items.some((row) => row.id === clerk.id),
      false,
    );

    const clerkHistory = await request(
      'GET',
      `/movements?from=${day.m1}&to=${day.m1}&pageSize=100`,
      { token: adminToken },
    );
    assert.equal(clerkHistory.status, 200, clerkHistory.text);
    const clerkHistoryRow = clerkHistory.body.data.items.find((row) => row.id === clerkMovement.body.data.id);
    assert.ok(clerkHistoryRow);
    assert.equal(clerkHistoryRow.createdBy, clerk.id);
    assert.equal(clerkHistoryRow.createdByName, '新仓管改名');

    // 已删除账号：再次删除/重置按不存在处理
    assert.equal(
      (await request('DELETE', `/users/${clerk.id}`, { token: adminToken })).status,
      404,
    );
    assert.equal(
      (await request('POST', `/users/${clerk.id}/reset-password`, {
        token: adminToken,
        body: { newPassword: 'pass-04' },
      })).status,
      404,
    );
    assert.equal(
      (await request('DELETE', '/users/not-a-uuid', { token: adminToken })).status,
      404,
    );

    // 删除后用户名释放：同名可重建并登录
    const recreated = await request('POST', '/users', {
      token: adminToken,
      body: {
        username: 'clerk_new',
        displayName: '重建仓管',
        role: 'logger',
        password: 'pass-04',
      },
    });
    assert.equal(recreated.status, 201, recreated.text);
    assert.notEqual(recreated.body.data.id, clerk.id);
    assert.equal(recreated.body.data.role, 'logger');
    const recreatedToken = await login('clerk_new', 'pass-04');
    assert.equal((await request('GET', '/workers', { token: recreatedToken })).status, 200);

    // 清理显式创建的第二个 logger 与重建账号
    assert.equal(
      (await request('DELETE', `/users/${explicitLogger.body.data.id}`, { token: adminToken })).status,
      200,
    );
    assert.equal(
      (await request('DELETE', `/users/${recreated.body.data.id}`, { token: adminToken })).status,
      200,
    );
  });

  await t.test('健康检查：数据库连通且不泄露环境信息', async () => {
    const health = await request('GET', '/health');
    assert.equal(health.status, 200);
    assert.deepEqual(health.body.data, { status: 'ok', database: 'up' });
    assert.doesNotMatch(health.text, /PGHOST|PGPASSWORD|JWT_SECRET|127\.0\.0\.1|factory_api_test_pw/i);
  });

  await t.test('错误信封与未知路由', async () => {
    const unknown = await request('GET', '/does-not-exist');
    assert.equal(unknown.status, 404);
    assert.deepEqual(Object.keys(unknown.body), ['error']);
    assert.equal(unknown.body.error.code, 'NOT_FOUND');
    assert.equal(typeof unknown.body.error.message, 'string');
    assert.deepEqual(unknown.body.error.details, {});

    const invalidJson = await request('POST', '/auth/login', { raw: '{"username": ' });
    assert.equal(invalidJson.status, 400);
    assert.equal(invalidJson.body.error.code, 'VALIDATION_ERROR');

    const arrayBody = await request('POST', '/auth/login', { raw: '[]' });
    assert.equal(arrayBody.status, 400);

    const emptyBody = await request('POST', '/movements', { token: loggerToken });
    assert.equal(emptyBody.status, 400);
    assert.equal(emptyBody.body.error.code, 'VALIDATION_ERROR');
  });

  await t.test('scf_bootstrap：LF 换行、执行位、Node 24 绝对路径', async () => {
    const bootstrapPath = join(FUNCTION_DIR, 'scf_bootstrap');
    const content = await readFile(bootstrapPath, 'utf8');
    assert.equal(content, '#!/bin/bash\n/var/lang/node24/bin/node index.js\n');
    assert.equal(content.includes('\r'), false);
    const info = await stat(bootstrapPath);
    assert.notEqual(info.mode & 0o111, 0, 'scf_bootstrap 必须有执行位');
    assert.equal(bootstrapPath.endsWith('scf_bootstrap'), true);
    assert.equal(bootstrapPath.includes('.'), false);

    const manifest = JSON.parse(await readFile(join(FUNCTION_DIR, 'package.json'), 'utf8'));
    assert.equal(manifest.dependencies?.pg, undefined, '运行时不再依赖 pg 直连');
    assert.equal(manifest.type, 'module');
    const indexSource = await readFile(join(FUNCTION_DIR, 'index.js'), 'utf8');
    assert.equal(indexSource.includes("from 'pg'"), false, 'index.js 不应再 import pg');
  });

  let shared = null;
  try {
    shared = await import('../../../packages/shared/dist/src/index.js');
  } catch {
    shared = null;
  }

  await t.test(
    '与 packages/shared 校验口径一致',
    { skip: shared ? false : 'packages/shared 未构建（npm run build），跳过' },
    async () => {
      assert.equal(shared.isOccurredOn('2026-02-30'), false);
      assert.equal(shared.isOccurredOn('2024-02-29'), true);
      assert.equal(shared.isPositiveDecimal('0.000'), false);
      assert.equal(shared.isPositiveDecimal('1.000'), true);
      assert.equal(shared.validateMaterialName('   '), '物料名称不能为空。');
      assert.equal(shared.ERROR_CODES.INSUFFICIENT_STOCK, 'INSUFFICIENT_STOCK');

      const leapDay = await createMovement(loggerToken, {
        direction: 'in',
        occurredOn: '2024-02-29',
        materialId: materials.steel2.id,
        quantity: '1',
        weightKg: '1',
      });
      assert.equal(leapDay.status, 201);

      const zero = await createMovement(loggerToken, {
        direction: 'in',
        occurredOn: '2024-02-29',
        materialId: materials.steel2.id,
        quantity: '0.000',
        weightKg: '1',
      });
      assert.equal(zero.status, 400);
      assert.equal(zero.body.error.message, '数量必须大于 0。');

      const invalidDate = await createMovement(loggerToken, {
        direction: 'in',
        occurredOn: '2026-02-30',
        materialId: materials.steel2.id,
        quantity: '1',
        weightKg: '1',
      });
      assert.equal(invalidDate.status, 400);
      assert.equal(invalidDate.body.error.message, '日期必须是 YYYY-MM-DD 的有效日期。');

      const blankName = await request('POST', '/materials', {
        token: loggerToken,
        body: { name: '   ' },
      });
      assert.equal(blankName.status, 400);
      assert.equal(blankName.body.error.message, '物料名称不能为空。');
    },
  );

  await t.test('离线同步幂等：相同 clientRequestId 重复提交单条或批量均不重复入账', async () => {
    const workerRes = await request('GET', '/workers', { token: loggerToken });
    const workerId = workerRes.body.data.items[0].id;
    const reqId = 'req-dedup-single-001';
    const payload = {
      direction: 'in',
      occurredOn: day.m1,
      materialId: materials.steel2.id,
      workerId,
      quantity: '7.000',
      weightKg: '14.000',
      clientRequestId: reqId,
    };
    const first = await createMovement(loggerToken, payload);
    assert.equal(first.status, 201, first.text);
    const second = await createMovement(loggerToken, payload);
    assert.equal(second.status, 201, second.text);
    assert.equal(second.body.data.id, first.body.data.id);

    const batchReqId = 'req-dedup-batch-001';
    const batchPayload = {
      direction: 'in',
      occurredOn: day.m1,
      workerId,
      clientRequestId: batchReqId,
      items: [
        { materialId: materials.steel1.id, quantity: '2.000', weightKg: '3.000' },
        { materialId: materials.steel2.id, quantity: '4.000', weightKg: '5.000' },
      ],
    };
    const b1 = await request('POST', '/movements/batch', { token: loggerToken, body: batchPayload });
    assert.equal(b1.status, 201, b1.text);
    const b2 = await request('POST', '/movements/batch', { token: loggerToken, body: batchPayload });
    assert.equal(b2.status, 201, b2.text);
    assert.deepEqual(
      b2.body.data.map((m) => m.id),
      b1.body.data.map((m) => m.id),
    );
  });

  await t.test('常用物料云端配置：admin 与 logger 均可调整入/出库显隐与排序，新增规格支持勾选加入常用', async () => {
    const putIn = await request('PUT', '/materials/quick-config', {
      token: adminToken,
      body: {
        direction: 'in',
        materialIds: [materials.steel2.id, materials.abs.id],
      },
    });
    assert.equal(putIn.status, 200, putIn.text);
    assert.deepEqual(
      putIn.body.data.in.map((m) => m.id),
      [materials.steel2.id, materials.abs.id],
    );

    const quickIn = await request('GET', '/materials/quick?direction=in', { token: loggerToken });
    assert.equal(quickIn.status, 200);
    assert.deepEqual(
      quickIn.body.data.items.map((m) => m.id),
      [materials.steel2.id, materials.abs.id],
    );

    // 录入员调整出库常用为空列表（全部隐藏）
    const putOutEmpty = await request('PUT', '/materials/quick-config', {
      token: loggerToken,
      body: { direction: 'out', materialIds: [] },
    });
    assert.equal(putOutEmpty.status, 200, putOutEmpty.text);
    assert.deepEqual(putOutEmpty.body.data.out, []);

    const quickOut = await request('GET', '/materials/quick?direction=out', { token: loggerToken });
    assert.equal(quickOut.status, 200);
    assert.deepEqual(quickOut.body.data.items, []);

    // 新增规格并勾选加入入库/出库常用
    const createdMat = await request('POST', '/materials', {
      token: adminToken,
      body: { name: '新规格测试9.9', addToIn: true, addToOut: true },
    });
    assert.equal(createdMat.status, 201, createdMat.text);

    const cfgAfter = await request('GET', '/materials/quick-config', { token: loggerToken });
    assert.equal(cfgAfter.status, 200);
    assert.equal(cfgAfter.body.data.in.at(-1).id, createdMat.body.data.id);
    assert.equal(cfgAfter.body.data.out.at(-1).id, createdMat.body.data.id);
  });
});