import assert from 'node:assert/strict';
import net from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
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
const PROJECT_ROOT = resolve(HERE, '../../..');
const MIGRATIONS_DIR = join(PROJECT_ROOT, 'cloudbase/migrations');
const DB_PASSWORD = 'quick_fallback_pw';
const JWT_SECRET = 'quick-fallback-test-jwt-secret';

/** 与 design/prototype/js/core/demo-data.js 逐字一致（老板批准的原型清单） */
const IN_SEED = [
  '钢丝2.2',
  '钢丝1.95',
  '钢丝1.6',
  '钢丝4.8',
  '钢丝3.8（82B)',
  '钢丝1.4',
  '钢丝2.1',
  '钢丝1.75',
  '钢丝3.2',
  '钢丝4.0',
];
const OUT_SEED = [
  '钢丝1.95',
  '钢丝1.6',
  '钢丝2.2',
  '钢丝3.8（82B)',
  '钢丝4.0',
  '钢丝4.8',
  '钢丝1.75',
  '钢丝2.05',
  '钢丝3.0',
  '钢丝2.1',
];

async function findFreePort() {
  const server = net.createServer();
  await new Promise((ok, fail) => server.listen(0, '127.0.0.1', () => ok()).once('error', fail));
  const address = server.address();
  await new Promise((ok) => server.close(() => ok()));
  assert.ok(address && typeof address === 'object');
  return address.port;
}

test('常用物料：冷启动按原型种子补齐，有历史后频次优先', { timeout: 300_000 }, async (t) => {
  const port = await findFreePort();
  const databaseDir = await mkdtemp(join(tmpdir(), 'quick-fallback-pg-'));
  const database = 'quick_fallback_test';
  const processLog = [];

  const embedded = new EmbeddedPostgres({
    databaseDir,
    port,
    user: 'quick_test',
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
    user: 'quick_test',
    password: DB_PASSWORD,
  });
  await client.connect();
  // 云上由平台预置这两个角色（加固迁移要 REVOKE），本地补同名空角色
  await client.query('create role anon nologin');
  await client.query('create role authenticated nologin');
  await applyMigrations(client, MIGRATIONS_DIR);

  const loggerHash = await hashPassword('logger-pass-1');
  const logger = await client.query(
    `insert into users (username, password_hash, display_name, role, enabled)
     values ('quick_logger', $1, '王建国', 'logger', true)
     returning id`,
    [loggerHash],
  );
  const loggerId = logger.rows[0].id;

  // 种子清单里的物料必须真实存在于主数据，chips 才能带出可用 material_id
  const materialNames = [...new Set([...IN_SEED, ...OUT_SEED, '兜底外物料A', '兜底外物料B'])];
  await client.query('insert into materials (name) select unnest($1::text[])', [materialNames]);
  const materialRows = await client.query('select id, name from materials');
  const idByName = new Map(materialRows.rows.map((row) => [row.name, row.id]));

  Object.assign(process.env, { JWT_SECRET });
  const api = await import('../index.js');
  const server = api.createServer({ store: createPgStore(client) });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const base = `http://127.0.0.1:${address.port}`;

  t.after(async () => {
    server.closeIdleConnections();
    await new Promise((ok) => server.close(() => ok()));
    await client.end().catch(() => {});
    await embedded.stop().catch(() => {});
    await rm(databaseDir, { recursive: true, force: true });
  });

  async function request(path, token) {
    const response = await fetch(`${base}${path}`, {
      headers: token ? { authorization: `Bearer ${token}` } : {},
    });
    const text = await response.text();
    return { status: response.status, body: text === '' ? undefined : JSON.parse(text) };
  }

  async function login() {
    const response = await fetch(`${base}/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'quick_logger', password: 'logger-pass-1' }),
    });
    const body = await response.json();
    assert.equal(response.status, 200, JSON.stringify(body));
    return body.data.token;
  }

  async function quick(direction, token) {
    const result = await request(`/materials/quick?direction=${direction}`, token);
    assert.equal(result.status, 200, JSON.stringify(result.body));
    assert.equal(result.body.data.direction, direction);
    return result.body.data.items;
  }

  async function seedMovement(direction, materialName, times) {
    await client.query(
      `insert into movements (direction, occurred_on, material_id, material_name, quantity, weight_kg, created_by, updated_by)
       select $1, '2026-11-20'::date, $2::uuid, $3, 1, 1, $4::uuid, $4::uuid
         from generate_series(1, $5)`,
      [direction, idByName.get(materialName), materialName, loggerId, times],
    );
  }

  const token = await login();

  await t.test('冷启动（零流水）：两方向各 10 条且与原型种子逐字一致', async () => {
    const stock = await client.query('select count(*)::int as count from movements');
    assert.equal(stock.rows[0].count, 0);

    const inbound = await quick('in', token);
    assert.deepEqual(
      inbound.map((row) => row.name),
      IN_SEED,
    );
    const outbound = await quick('out', token);
    assert.deepEqual(
      outbound.map((row) => row.name),
      OUT_SEED,
    );

    // chips 必须能直接用于建单：id 指向 materials 里的真实物料
    for (const row of [...inbound, ...outbound]) {
      assert.equal(row.id, idByName.get(row.name), `物料「${row.name}」的 id 应来自主数据`);
    }
    assert.equal(new Set(inbound.map((row) => row.id)).size, 10);
    assert.equal(new Set(outbound.map((row) => row.id)).size, 10);
  });

  await t.test('有历史：频次优先，种子只补空缺且不重复', async () => {
    await seedMovement('out', '兜底外物料A', 5);
    await seedMovement('out', '兜底外物料B', 1);
    await seedMovement('out', '钢丝4.0', 3);
    await seedMovement('out', '钢丝1.95', 2);

    const outbound = await quick('out', token);
    assert.deepEqual(
      outbound.map((row) => row.name),
      [
        '兜底外物料A',
        '钢丝4.0',
        '钢丝1.95',
        '兜底外物料B',
        '钢丝1.6',
        '钢丝2.2',
        '钢丝3.8（82B)',
        '钢丝4.8',
        '钢丝1.75',
        '钢丝2.05',
      ],
    );
    assert.equal(outbound.length, 10);
    assert.equal(new Set(outbound.map((row) => row.id)).size, 10, '补齐后不应出现重复物料');

    // 入库方向没有流水，仍取完整种子
    const inbound = await quick('in', token);
    assert.deepEqual(
      inbound.map((row) => row.name),
      IN_SEED,
    );

    // 软删的流水不参与频次：删掉钢丝4.0 的出库后它退回种子顺位
    await client.query('update movements set deleted_at = now() where material_name = $1', ['钢丝4.0']);
    const afterDelete = await quick('out', token);
    assert.deepEqual(
      afterDelete.map((row) => row.name),
      [
        '兜底外物料A',
        '钢丝1.95',
        '兜底外物料B',
        '钢丝1.6',
        '钢丝2.2',
        '钢丝3.8（82B)',
        '钢丝4.0',
        '钢丝4.8',
        '钢丝1.75',
        '钢丝2.05',
      ],
    );
  });

  await t.test('兜底表权限：anon / authenticated 不可读', async () => {
    const privileges = await client.query(
      `select has_table_privilege('anon', 'public.material_quick_seed', 'SELECT') as anon,
              has_table_privilege('authenticated', 'public.material_quick_seed', 'SELECT') as authenticated`,
    );
    assert.deepEqual(privileges.rows[0], { anon: false, authenticated: false });
  });
});