import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import EmbeddedPostgres from 'embedded-postgres';
import pg from 'pg';

import { verifyPassword } from '../lib/password.mjs';
import { applyMigrations } from '../lib/pg.mjs';

const execFileAsync = promisify(execFile);
const { Client } = pg;

const HERE = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = resolve(HERE, '../..');
const SCRIPTS_DIR = join(PROJECT_ROOT, 'scripts');
const MIGRATIONS_DIR = join(PROJECT_ROOT, 'cloudbase/migrations');
const MINI_XLSX = join(HERE, 'fixtures/materials-mini.xlsx');
const REAL_XLSX = process.env.MATERIALS_XLSX;
const DB_PASSWORD = 'factory_test_pw';

async function findFreePort() {
  const server = net.createServer();
  await new Promise((ok, fail) => server.listen(0, '127.0.0.1', () => ok()).once('error', fail));
  const address = server.address();
  await new Promise((ok) => server.close(() => ok()));
  assert.ok(address && typeof address === 'object');
  return address.port;
}

async function runScript(scriptName, args, env) {
  return execFileAsync(process.execPath, [join(SCRIPTS_DIR, scriptName), ...args], {
    cwd: PROJECT_ROOT,
    env: { ...process.env, ...env },
  });
}

async function describeTable(client, tableName) {
  const { rows } = await client.query(
    `select column_name, data_type, is_nullable, numeric_precision, numeric_scale, character_maximum_length
       from information_schema.columns
      where table_schema = 'public' and table_name = $1
      order by ordinal_position`,
    [tableName],
  );
  return new Map(rows.map((row) => [row.column_name, row]));
}

test('迁移 / 种子 / 账号脚本对嵌入式 PG 实跑', { timeout: 240_000 }, async (t) => {
  const port = await findFreePort();
  const databaseDir = await mkdtemp(join(tmpdir(), 'factory-pg-'));
  const database = 'factory_test';
  const processLog = [];

  const embedded = new EmbeddedPostgres({
    databaseDir,
    port,
    user: 'factory_test',
    password: DB_PASSWORD,
    persistent: false,
    onLog: () => {},
    onError: (message) => processLog.push(String(message)),
  });

  const dbEnv = {
    PGHOST: '127.0.0.1',
    PGPORT: String(port),
    PGDATABASE: database,
    PGUSER: 'factory_test',
    PGPASSWORD: DB_PASSWORD,
  };

  try {
    await embedded.initialise();
    await embedded.start();
    await embedded.createDatabase(database);
  } catch (error) {
    assert.fail(`嵌入式 PG 启动失败：${error instanceof Error ? error.message : String(error)}\n${processLog.join('\n')}`);
  }

  const client = new Client({ host: '127.0.0.1', port, database, user: 'factory_test', password: DB_PASSWORD });
  await client.connect();

  // CloudBase 平台预置 anon / authenticated / service_role，加固迁移会对它们 REVOKE；
  // 本地库没有这三个角色，补同名的空角色（NOLOGIN、幂等）后才能重放全部迁移。
  await client.query(`
    DO $$
    DECLARE
      v_role text;
    BEGIN
      FOREACH v_role IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = v_role) THEN
          EXECUTE format('create role %I nologin', v_role);
        END IF;
      END LOOP;
    END;
    $$;
  `);

  t.after(async () => {
    await client.end().catch(() => {});
    await embedded.stop().catch(() => {});
    await rm(databaseDir, { recursive: true, force: true });
  });

  await t.test('迁移建立 users / materials / movements 三表且列类型符合 D1', async () => {
    const applied = await applyMigrations(client, MIGRATIONS_DIR);
    assert.deepEqual(applied, [
      '20261127121753_init.sql',
      '20261128090000_harden_grants_rls.sql',
      '20261128120000_apply_movement.sql',
      '20261128121500_revoke_apply_movement_execute.sql',
      '20261128140000_material_quick_seed.sql',
    ]);

    const tables = await client.query(
      "select table_name from information_schema.tables where table_schema = 'public' order by table_name",
    );
    assert.deepEqual(
      tables.rows.map((row) => row.table_name),
      ['material_quick_seed', 'materials', 'movements', 'users'],
    );

    const seedRows = await client.query(
      'select direction, count(*)::int as count from material_quick_seed group by direction order by direction',
    );
    assert.deepEqual(seedRows.rows, [
      { direction: 'in', count: 10 },
      { direction: 'out', count: 10 },
    ]);

    const users = await describeTable(client, 'users');
    assert.equal(users.get('id')?.data_type, 'uuid');
    assert.equal(users.get('id')?.is_nullable, 'NO');
    assert.equal(users.get('username')?.data_type, 'character varying');
    assert.equal(users.get('username')?.character_maximum_length, 50);
    assert.equal(users.get('password_hash')?.data_type, 'text');
    assert.equal(users.get('display_name')?.character_maximum_length, 50);
    assert.equal(users.get('role')?.data_type, 'text');
    assert.equal(users.get('enabled')?.is_nullable, 'NO');
    assert.equal(users.get('created_at')?.data_type, 'timestamp with time zone');

    const materials = await describeTable(client, 'materials');
    assert.equal(materials.get('id')?.data_type, 'uuid');
    assert.equal(materials.get('name')?.character_maximum_length, 100);
    assert.equal(materials.get('name')?.is_nullable, 'NO');

    const movements = await describeTable(client, 'movements');
    assert.equal(movements.get('direction')?.is_nullable, 'NO');
    assert.equal(movements.get('occurred_on')?.data_type, 'date');
    assert.equal(movements.get('material_id')?.data_type, 'uuid');
    assert.equal(movements.get('material_id')?.is_nullable, 'NO');
    assert.equal(movements.get('material_name')?.character_maximum_length, 100);
    assert.equal(movements.get('material_name')?.is_nullable, 'NO');
    assert.equal(movements.get('quantity')?.data_type, 'numeric');
    assert.equal(movements.get('quantity')?.numeric_precision, 18);
    assert.equal(movements.get('quantity')?.numeric_scale, 3);
    assert.equal(movements.get('weight_kg')?.numeric_precision, 18);
    assert.equal(movements.get('weight_kg')?.numeric_scale, 3);
    assert.equal(movements.get('created_by')?.is_nullable, 'NO');
    assert.equal(movements.get('updated_by')?.is_nullable, 'NO');
    assert.equal(movements.get('deleted_at')?.is_nullable, 'YES');
    assert.equal(movements.get('deleted_by')?.is_nullable, 'YES');
  });

  await t.test('外键、唯一约束与部分索引齐全', async () => {
    const constraints = await client.query(
      `select conname, contype, pg_get_constraintdef(oid) as definition
         from pg_constraint
        where conrelid in ('public.users'::regclass, 'public.materials'::regclass, 'public.movements'::regclass)`,
    );
    const definitions = constraints.rows.map((row) => row.definition);
    assert.ok(definitions.some((definition) => definition.includes('UNIQUE (username)')), 'users.username UNIQUE');
    assert.ok(definitions.some((definition) => definition.includes('UNIQUE (name)')), 'materials.name UNIQUE');
    assert.ok(
      definitions.some((definition) => definition.includes('FOREIGN KEY (material_id) REFERENCES materials(id)')),
      'movements.material_id FK',
    );
    assert.ok(
      definitions.filter((definition) => definition.includes('FOREIGN KEY (created_by) REFERENCES users(id)')).length === 1,
      'movements.created_by FK',
    );
    assert.ok(
      definitions.some((definition) => definition.includes('FOREIGN KEY (updated_by) REFERENCES users(id)')),
      'movements.updated_by FK',
    );
    assert.ok(
      definitions.some((definition) => definition.includes('FOREIGN KEY (deleted_by) REFERENCES users(id)')),
      'movements.deleted_by FK',
    );
    assert.ok(definitions.some((definition) => definition.includes('quantity > (0)::numeric')));
    assert.ok(definitions.some((definition) => definition.includes('weight_kg > (0)::numeric')));
    assert.ok(definitions.some((definition) => definition.includes("direction = ANY (ARRAY['in'::text, 'out'::text])")));

    const indexes = await client.query(
      "select indexname, indexdef from pg_indexes where schemaname = 'public' and tablename = 'movements' order by indexname",
    );
    const byName = new Map(indexes.rows.map((row) => [row.indexname, row.indexdef]));
    const occurred = byName.get('idx_movements_occurred_on');
    assert.ok(occurred?.includes('(occurred_on DESC, id DESC)'), String(occurred));
    assert.ok(occurred?.includes('WHERE (deleted_at IS NULL)'), String(occurred));
    const materialIndex = byName.get('idx_movements_material_id');
    assert.ok(materialIndex?.includes('(material_id)'), String(materialIndex));
    assert.ok(materialIndex?.includes('INCLUDE (direction, quantity, weight_kg)'), String(materialIndex));
    assert.ok(materialIndex?.includes('WHERE (deleted_at IS NULL)'), String(materialIndex));
  });

  await t.test('材料名称约束拒绝未去空格（CHECK 23514）', async () => {
    await assert.rejects(
      client.query("insert into materials (name) values (' 钢丝1.0 ')"),
      (error) => error.code === '23514',
    );
  });

  await t.test('种子脚本解析 Excel：去表头、空行、trim、去重', async () => {
    const first = await runScript('seed-materials.mjs', [MINI_XLSX], dbEnv);
    assert.match(first.stdout, /读到 3 个名称，新增 3 条，已存在 0 条/);

    const rows = await client.query('select name from materials');
    assert.deepEqual(rows.rows.map((row) => row.name).sort(), ['围甲1.8', '钢丝1.0', '钢丝2.0'].sort());

    const second = await runScript('seed-materials.mjs', [MINI_XLSX], dbEnv);
    assert.match(second.stdout, /读到 3 个名称，新增 0 条，已存在 3 条/);
    const count = await client.query('select count(*)::int as count from materials');
    assert.equal(count.rows[0].count, 3);
  });

  await t.test(
    '真实 Excel（简易出入库表）得到 87 个物料名称',
    { skip: REAL_XLSX ? false : '未设置 MATERIALS_XLSX，跳过真实 Excel 校验' },
    async () => {
      await client.query('delete from materials');
      const seeded = await runScript('seed-materials.mjs', [REAL_XLSX], dbEnv);
      assert.match(seeded.stdout, /读到 87 个名称，新增 87 条/);

      const count = await client.query('select count(*)::int as count from materials');
      assert.equal(count.rows[0].count, 87);
      const sample = await client.query(
        "select name from materials where name in ('钢丝2.0', '围甲1.8', '钢丝2.35') order by name",
      );
      assert.deepEqual(
        sample.rows.map((row) => row.name),
        ['围甲1.8', '钢丝2.0', '钢丝2.35'],
      );
    },
  );

  await t.test('账号脚本预建 editor + viewer，密码为 scrypt 哈希且可校验', async () => {
    const accountEnv = {
      EDITOR_USERNAME: 'editor_t',
      EDITOR_PASSWORD: 'editor-pass-1',
      EDITOR_DISPLAY_NAME: '王建国',
      VIEWER_USERNAME: 'viewer_t',
      VIEWER_PASSWORD: 'viewer-pass-1',
      VIEWER_DISPLAY_NAME: '李海燕',
    };
    const first = await runScript('create-accounts.mjs', [], { ...dbEnv, ...accountEnv });
    assert.match(first.stdout, /editor_t（editor）已创建/);
    assert.match(first.stdout, /viewer_t（viewer）已创建/);

    const users = await client.query('select username, display_name, role, enabled, password_hash from users order by username');
    assert.equal(users.rowCount, 2);
    const editor = users.rows.find((row) => row.username === 'editor_t');
    const viewer = users.rows.find((row) => row.username === 'viewer_t');
    assert.equal(editor.display_name, '王建国');
    assert.equal(editor.role, 'editor');
    assert.equal(editor.enabled, true);
    assert.match(editor.password_hash, /^scrypt\$16384\$8\$1\$[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+$/);
    assert.equal(viewer.role, 'viewer');
    assert.equal(await verifyPassword('editor-pass-1', editor.password_hash), true);
    assert.equal(await verifyPassword('editor-pass-2', editor.password_hash), false);
    assert.equal(await verifyPassword('viewer-pass-1', viewer.password_hash), true);

    const second = await runScript('create-accounts.mjs', [], { ...dbEnv, ...accountEnv });
    assert.match(second.stdout, /editor_t（editor）已存在，跳过/);
    const count = await client.query('select count(*)::int as count from users');
    assert.equal(count.rows[0].count, 2);
  });

  await t.test('重置密码脚本按用户名更新哈希', async () => {
    const reset = await runScript('reset-password.mjs', [], {
      ...dbEnv,
      RESET_USERNAME: 'viewer_t',
      RESET_PASSWORD: 'viewer-pass-2',
    });
    assert.match(reset.stdout, /已重置 viewer_t 的密码/);

    const row = await client.query('select password_hash from users where username = $1', ['viewer_t']);
    assert.equal(await verifyPassword('viewer-pass-2', row.rows[0].password_hash), true);
    assert.equal(await verifyPassword('viewer-pass-1', row.rows[0].password_hash), false);
  });

  await t.test('账号脚本缺环境变量或用户名不存在时失败退出', async () => {
    await assert.rejects(
      runScript('create-accounts.mjs', [], {
        ...dbEnv,
        EDITOR_USERNAME: 'editor_t',
        EDITOR_PASSWORD: 'editor-pass-1',
        VIEWER_USERNAME: 'viewer_t',
      }),
      (error) => error.code === 1 && /VIEWER_PASSWORD 至少 8 位/.test(String(error.stderr)),
    );

    await assert.rejects(
      runScript('reset-password.mjs', [], {
        ...dbEnv,
        RESET_USERNAME: 'nobody',
        RESET_PASSWORD: 'whatever-123',
      }),
      (error) => error.code === 1 && /用户名不存在：nobody/.test(String(error.stderr)),
    );

    await assert.rejects(
      runScript('create-accounts.mjs', [], {
        ...dbEnv,
        EDITOR_USERNAME: 'same_t',
        EDITOR_PASSWORD: 'editor-pass-1',
        VIEWER_USERNAME: 'same_t',
        VIEWER_PASSWORD: 'viewer-pass-1',
      }),
      (error) => error.code === 1 && /用户名不能重复：same_t/.test(String(error.stderr)),
    );
  });

  await t.test('流水约束：方向非法 / 数量为 0 / 物料不存在均被拒绝', async () => {
    const material = await client.query('select id from materials limit 1');
    const user = await client.query("select id from users where username = 'editor_t'");
    const materialId = material.rows[0].id;
    const userId = user.rows[0].id;

    const insert = 'insert into movements (direction, occurred_on, material_id, material_name, quantity, weight_kg, created_by, updated_by) values ($1, $2, $3, $4, $5, $6, $7, $8)';
    const valid = ['in', '2026-11-27', materialId, '钢丝2.0', '10.000', '20.500', userId, userId];
    await client.query(insert, valid);
    const inserted = await client.query('select quantity::text as quantity, weight_kg::text as weight_kg from movements');
    assert.equal(inserted.rowCount, 1);
    assert.equal(inserted.rows[0].quantity, '10.000');
    assert.equal(inserted.rows[0].weight_kg, '20.500');

    await assert.rejects(
      client.query(insert, ['IN', ...valid.slice(1)]),
      (error) => error.code === '23514',
    );
    await assert.rejects(
      client.query(insert, ['in', valid[1], materialId, '钢丝2.0', '0.000', '20.500', userId, userId]),
      (error) => error.code === '23514',
    );
    await assert.rejects(
      client.query(insert, ['in', valid[1], '00000000-0000-0000-0000-000000000000', '钢丝2.0', '1.000', '1.000', userId, userId]),
      (error) => error.code === '23503',
    );

    await client.query('delete from movements');
  });
});