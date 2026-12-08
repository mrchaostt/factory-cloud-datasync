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

  await t.test('迁移建立 users / materials / movements / workers 四表且列类型符合 D1', async () => {
    const applied = await applyMigrations(client, MIGRATIONS_DIR);
    assert.deepEqual(applied, [
      '20261127121753_init.sql',
      '20261128090000_harden_grants_rls.sql',
      '20261128120000_apply_movement.sql',
      '20261128121500_revoke_apply_movement_execute.sql',
      '20261128140000_material_quick_seed.sql',
      '20261128160000_workers_and_accounts.sql',
      '20261128170000_worker_productions_and_destination.sql',
      '20261128220000_worker_phone_and_roles.sql',
      '20261201120000_offline_sync_quick_config_nullable_dest.sql',
      '20261203120000_boss_role_and_permissions.sql',
    ]);

    const tables = await client.query(
      "select table_name from information_schema.tables where table_schema = 'public' order by table_name",
    );
    assert.deepEqual(
      tables.rows.map((row) => row.table_name),
      [
        'material_quick_config',
        'material_quick_config_meta',
        'material_quick_seed',
        'materials',
        'movement_request_dedup',
        'movements',
        'users',
        'worker_productions',
        'workers',
      ],
    );

    const seedRows = await client.query(
      'select direction, count(*)::int as count from material_quick_seed group by direction order by direction',
    );
    assert.deepEqual(seedRows.rows, [
      { direction: 'in', count: 10 },
      { direction: 'out', count: 10 },
    ]);

    const usersTable = await describeTable(client, 'users');
    assert.equal(usersTable.get('id')?.data_type, 'uuid');
    assert.equal(usersTable.get('id')?.is_nullable, 'NO');
    assert.equal(usersTable.get('username')?.data_type, 'character varying');
    assert.equal(usersTable.get('username')?.character_maximum_length, 50);
    assert.equal(usersTable.get('password_hash')?.data_type, 'text');
    assert.equal(usersTable.get('display_name')?.character_maximum_length, 50);
    assert.equal(usersTable.get('role')?.data_type, 'text');
    assert.equal(usersTable.get('permissions')?.data_type, 'jsonb');
    assert.equal(usersTable.get('permissions')?.is_nullable, 'NO');
    assert.equal(usersTable.get('enabled')?.is_nullable, 'NO');
    assert.equal(usersTable.get('created_at')?.data_type, 'timestamp with time zone');
    assert.equal(usersTable.get('password_updated_at')?.data_type, 'timestamp with time zone');
    assert.equal(usersTable.get('password_updated_at')?.is_nullable, 'NO');
    assert.equal(usersTable.get('deleted_at')?.data_type, 'timestamp with time zone');
    assert.equal(usersTable.get('deleted_at')?.is_nullable, 'YES');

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
    assert.equal(movements.get('worker_id')?.data_type, 'uuid');
    assert.equal(movements.get('worker_id')?.is_nullable, 'YES');
    assert.equal(movements.get('worker_name')?.data_type, 'character varying');
    assert.equal(movements.get('worker_name')?.character_maximum_length, 50);
    assert.equal(movements.get('worker_name')?.is_nullable, 'YES');
    assert.equal(movements.get('destination')?.data_type, 'character varying');
    assert.equal(movements.get('destination')?.character_maximum_length, 100);
    assert.equal(movements.get('destination')?.is_nullable, 'YES');

    const workerProductions = await describeTable(client, 'worker_productions');
    assert.equal(workerProductions.get('movement_id')?.data_type, 'uuid');
    assert.equal(workerProductions.get('movement_id')?.is_nullable, 'NO');
    assert.equal(workerProductions.get('worker_id')?.data_type, 'uuid');
    assert.equal(workerProductions.get('worker_name')?.character_maximum_length, 50);
    assert.equal(workerProductions.get('material_name')?.character_maximum_length, 100);
    assert.equal(workerProductions.get('quantity')?.numeric_precision, 18);
    assert.equal(workerProductions.get('quantity')?.numeric_scale, 3);
    assert.equal(workerProductions.get('weight_kg')?.numeric_precision, 18);
    assert.equal(workerProductions.get('weight_kg')?.numeric_scale, 3);
    assert.equal(workerProductions.get('deleted_at')?.is_nullable, 'YES');

    const wpRls = await client.query(
      "select relrowsecurity from pg_class where oid = 'public.worker_productions'::regclass",
    );
    assert.equal(wpRls.rows[0]?.relrowsecurity, true);
    const wpGrants = await client.query(
      "select has_table_privilege('anon', 'public.worker_productions', 'SELECT') as anon_select, has_table_privilege('authenticated', 'public.worker_productions', 'INSERT') as authenticated_insert",
    );
    assert.equal(wpGrants.rows[0]?.anon_select, false);
    assert.equal(wpGrants.rows[0]?.authenticated_insert, false);

    const workers = await describeTable(client, 'workers');
    assert.equal(workers.get('id')?.data_type, 'uuid');
    assert.equal(workers.get('id')?.is_nullable, 'NO');
    assert.equal(workers.get('name')?.data_type, 'character varying');
    assert.equal(workers.get('name')?.character_maximum_length, 50);
    assert.equal(workers.get('name')?.is_nullable, 'NO');
    assert.equal(workers.get('active')?.data_type, 'boolean');
    assert.equal(workers.get('active')?.is_nullable, 'NO');
    assert.equal(workers.get('created_at')?.data_type, 'timestamp with time zone');
    assert.equal(workers.get('updated_at')?.data_type, 'timestamp with time zone');
    assert.equal(workers.get('deactivated_at')?.data_type, 'timestamp with time zone');
    assert.equal(workers.get('deactivated_at')?.is_nullable, 'YES');
    assert.equal(workers.get('phone')?.data_type, 'character varying');
    assert.equal(workers.get('phone')?.character_maximum_length, 30);
    assert.equal(workers.get('phone')?.is_nullable, 'YES');

    const workerRls = await client.query(
      "select relrowsecurity from pg_class where oid = 'public.workers'::regclass",
    );
    assert.equal(workerRls.rows[0]?.relrowsecurity, true);
    const workerGrants = await client.query(
      "select has_table_privilege('anon', 'public.workers', 'SELECT') as anon_select, has_table_privilege('authenticated', 'public.workers', 'INSERT') as authenticated_insert",
    );
    assert.equal(workerGrants.rows[0]?.anon_select, false);
    assert.equal(workerGrants.rows[0]?.authenticated_insert, false);

    const workerNameConstraint = await client.query(
      `select pg_get_constraintdef(oid) as definition
         from pg_constraint
        where conrelid = 'public.workers'::regclass and conname = 'workers_name_check'`,
    );
    assert.match(String(workerNameConstraint.rows[0]?.definition), /btrim/);
    assert.match(String(workerNameConstraint.rows[0]?.definition), /char_length/);

    const workerPhoneConstraint = await client.query(
      `select pg_get_constraintdef(oid) as definition
         from pg_constraint
        where conrelid = 'public.workers'::regclass and conname = 'workers_phone_check'`,
    );
    assert.match(String(workerPhoneConstraint.rows[0]?.definition), /btrim/);
    assert.match(String(workerPhoneConstraint.rows[0]?.definition), /30/);
  });

  await t.test('外键、唯一约束与部分索引齐全', async () => {
    const constraints = await client.query(
      `select conname, contype, pg_get_constraintdef(oid) as definition
         from pg_constraint
        where conrelid in ('public.users'::regclass, 'public.materials'::regclass, 'public.movements'::regclass, 'public.workers'::regclass)`,
    );
    const definitions = constraints.rows.map((row) => row.definition);
    // username 不再用全表唯一约束：改为仅约束未删除账号的部分唯一索引
    assert.equal(
      constraints.rows.some((row) => row.conname === 'users_username_key'),
      false,
      'users_username_key 应已删除',
    );
    assert.ok(definitions.some((definition) => definition.includes('UNIQUE (name)')), 'materials.name UNIQUE');
    assert.ok(
      constraints.rows.some(
        (row) =>
          row.conname === 'users_role_check' &&
          row.definition.includes("role = ANY (ARRAY['boss'::text, 'admin'::text, 'logger'::text])"),
      ),
      'users.role 允许 boss/admin/logger',
    );
    assert.ok(
      constraints.rows.some(
        (row) =>
          row.conname === 'users_permissions_check' &&
          row.definition.includes("jsonb_typeof(permissions) = 'array'::text"),
      ),
      'users.permissions 必须是 jsonb 数组',
    );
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
    assert.ok(
      definitions.some((definition) => definition.includes('FOREIGN KEY (worker_id) REFERENCES workers(id)')),
      'movements.worker_id FK',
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
    const workerIndex = byName.get('idx_movements_worker_id');
    assert.ok(workerIndex?.includes('(worker_id, occurred_on DESC, id DESC)'), String(workerIndex));
    assert.ok(workerIndex?.includes('WHERE ((deleted_at IS NULL) AND (worker_id IS NOT NULL))'), String(workerIndex));

    const userIndexes = await client.query(
      "select indexname, indexdef from pg_indexes where schemaname = 'public' and tablename = 'users' order by indexname",
    );
    const userIndex = new Map(userIndexes.rows.map((row) => [row.indexname, row.indexdef]));
    const activeUsernameIndex = userIndex.get('idx_users_username_active');
    assert.ok(activeUsernameIndex?.includes('(username)'), String(activeUsernameIndex));
    assert.ok(activeUsernameIndex?.includes('WHERE (deleted_at IS NULL)'), String(activeUsernameIndex));
    const singleBossIndex = userIndex.get('idx_users_single_boss');
    assert.ok(singleBossIndex?.includes('(role)'), String(singleBossIndex));
    assert.ok(singleBossIndex?.includes('WHERE ((role = \'boss\'::text) AND (deleted_at IS NULL))'), String(singleBossIndex));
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

  await t.test('账号脚本预建 logger + admin，密码为 scrypt 哈希且可校验', async () => {
    const accountEnv = {
      LOGGER_USERNAME: 'logger_t',
      LOGGER_PASSWORD: 'logger-pass-1',
      LOGGER_DISPLAY_NAME: '王建国',
      ADMIN_USERNAME: 'admin_t',
      ADMIN_PASSWORD: 'admin-pass-1',
      ADMIN_DISPLAY_NAME: '李海燕',
    };
    const first = await runScript('create-accounts.mjs', [], { ...dbEnv, ...accountEnv });
    assert.match(first.stdout, /logger_t（logger）已创建/);
    assert.match(first.stdout, /admin_t（admin）已创建/);

    const users = await client.query('select username, display_name, role, enabled, password_hash, permissions from users order by username');
    assert.equal(users.rowCount, 2);
    const logger = users.rows.find((row) => row.username === 'logger_t');
    const admin = users.rows.find((row) => row.username === 'admin_t');
    assert.equal(logger.display_name, '王建国');
    assert.equal(logger.role, 'logger');
    assert.equal(logger.enabled, true);
    assert.match(logger.password_hash, /^scrypt\$16384\$8\$1\$[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+$/);
    assert.equal(admin.role, 'admin');
    // logger 默认流水写权限；admin 权限恒为空数组
    assert.deepEqual(logger.permissions, ['movements:write']);
    assert.deepEqual(admin.permissions, []);
    assert.equal(await verifyPassword('logger-pass-1', logger.password_hash), true);
    assert.equal(await verifyPassword('logger-pass-2', logger.password_hash), false);
    assert.equal(await verifyPassword('admin-pass-1', admin.password_hash), true);

    const second = await runScript('create-accounts.mjs', [], { ...dbEnv, ...accountEnv });
    assert.match(second.stdout, /logger_t（logger）已存在，跳过/);
    const count = await client.query('select count(*)::int as count from users');
    assert.equal(count.rows[0].count, 2);

    // 旧变量名 VIEWER_* / EDITOR_* 仍兼容；默认角色映射为 admin / logger
    await client.query('delete from users');
    const legacy = await runScript('create-accounts.mjs', [], {
      ...dbEnv,
      EDITOR_USERNAME: 'legacy_logger',
      EDITOR_PASSWORD: 'legacy-pass-1',
      VIEWER_USERNAME: 'legacy_admin',
      VIEWER_PASSWORD: 'legacy-pass-1',
    });
    assert.match(legacy.stdout, /legacy_logger（logger）已创建/);
    assert.match(legacy.stdout, /legacy_admin（admin）已创建/);

    // 软删后同名可重建：部分唯一索引只约束未删除账号
    const deleted = await client.query('select id from users where username = $1', ['legacy_logger']);
    await client.query(
      'update users set username = $2, deleted_at = now(), enabled = false where id = $1',
      [deleted.rows[0].id, 'legacy_old'],
    );
    await client.query(
      "insert into users (username, password_hash, display_name, role) values ('legacy_logger', 'x', '重建', 'logger')",
    );
    const rebuilt = await client.query('select count(*)::int as count from users where username = $1', [
      'legacy_logger',
    ]);
    assert.equal(rebuilt.rows[0].count, 1);
    await assert.rejects(
      client.query(
        "insert into users (username, password_hash, display_name, role) values ('legacy_admin', 'x', '重名', 'admin')",
      ),
      (error) => error.code === '23505',
    );

    // 恢复主账号，供后续流水/事务测试使用
    await client.query('delete from users');
    await runScript('create-accounts.mjs', [], { ...dbEnv, ...accountEnv });
    const restored = await client.query('select count(*)::int as count from users');
    assert.equal(restored.rows[0].count, 2);
  });

  await t.test('BOSS_* 可选创建老板账号，boss 唯一性由部分唯一索引兜底', async () => {
    await client.query('delete from users');
    const bossEnv = {
      BOSS_USERNAME: 'boss_t',
      BOSS_PASSWORD: 'boss-pass-1',
      BOSS_DISPLAY_NAME: '张老板',
      LOGGER_USERNAME: 'logger_b',
      LOGGER_PASSWORD: 'logger-pass-1',
      ADMIN_USERNAME: 'admin_b',
      ADMIN_PASSWORD: 'admin-pass-1',
    };
    const created = await runScript('create-accounts.mjs', [], { ...dbEnv, ...bossEnv });
    assert.match(created.stdout, /boss_t（boss）已创建/);
    assert.match(created.stdout, /logger_b（logger）已创建/);
    assert.match(created.stdout, /admin_b（admin）已创建/);

    const rows = await client.query(
      'select username, role, permissions from users order by username',
    );
    assert.deepEqual(
      rows.rows.map((row) => [row.username, row.role, row.permissions]),
      [
        ['admin_b', 'admin', []],
        ['boss_t', 'boss', []],
        ['logger_b', 'logger', ['movements:write']],
      ],
    );

    // 第二位在用 boss 被部分唯一索引拒绝
    await assert.rejects(
      client.query(
        "insert into users (username, password_hash, display_name, role) values ('boss_two', 'x', '二号老板', 'boss')",
      ),
      (error) => error.code === '23505',
    );

    // 未设置 BOSS_USERNAME 时脚本跳过老板创建，不影响既有账号
    await client.query('delete from users');
    const withoutBoss = await runScript('create-accounts.mjs', [], {
      ...dbEnv,
      LOGGER_USERNAME: 'logger_t',
      LOGGER_PASSWORD: 'logger-pass-1',
      ADMIN_USERNAME: 'admin_t',
      ADMIN_PASSWORD: 'admin-pass-1',
    });
    assert.doesNotMatch(withoutBoss.stdout, /（boss）/);
    const count = await client.query('select count(*)::int as count from users');
    assert.equal(count.rows[0].count, 2);
  });

  await t.test('重置密码脚本按用户名更新哈希，已删除账号不重置', async () => {
    const reset = await runScript('reset-password.mjs', [], {
      ...dbEnv,
      RESET_USERNAME: 'admin_t',
      RESET_PASSWORD: 'admin-pass-2',
    });
    assert.match(reset.stdout, /已重置 admin_t 的密码/);

    const row = await client.query('select password_hash from users where username = $1', ['admin_t']);
    assert.equal(await verifyPassword('admin-pass-2', row.rows[0].password_hash), true);
    assert.equal(await verifyPassword('admin-pass-1', row.rows[0].password_hash), false);

    await client.query('update users set deleted_at = now(), enabled = false where username = $1', ['admin_t']);
    await assert.rejects(
      runScript('reset-password.mjs', [], {
        ...dbEnv,
        RESET_USERNAME: 'admin_t',
        RESET_PASSWORD: 'admin-pass-3',
      }),
      (error) => error.code === 1 && /用户名不存在：admin_t/.test(String(error.stderr)),
    );
    await client.query('update users set deleted_at = null, enabled = true where username = $1', ['admin_t']);
  });

  await t.test('账号脚本缺环境变量或用户名不存在时失败退出', async () => {
    await assert.rejects(
      runScript('create-accounts.mjs', [], {
        ...dbEnv,
        LOGGER_USERNAME: 'logger_t',
        LOGGER_PASSWORD: 'logger-pass-1',
        ADMIN_USERNAME: 'admin_t',
      }),
      (error) => error.code === 1 && /ADMIN_PASSWORD 至少 6 位/.test(String(error.stderr)),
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
        LOGGER_USERNAME: 'same_t',
        LOGGER_PASSWORD: 'logger-pass-1',
        ADMIN_USERNAME: 'same_t',
        ADMIN_PASSWORD: 'admin-pass-1',
      }),
      (error) => error.code === 1 && /用户名不能重复：same_t/.test(String(error.stderr)),
    );
  });

  await t.test('流水约束：方向非法 / 数量为 0 / 物料不存在均被拒绝', async () => {
    const material = await client.query('select id from materials limit 1');
    const user = await client.query("select id from users where username = 'logger_t'");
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

  await t.test('工人表允许重名，姓名未去空格或超长被拒绝', async () => {
    const same = await client.query(
      "insert into workers (name) values ('李师傅'), ('李师傅') returning id, name, active, deactivated_at",
    );
    assert.equal(same.rowCount, 2);
    assert.deepEqual(same.rows.map((row) => row.name), ['李师傅', '李师傅']);
    assert.equal(same.rows[0].active, true);
    assert.equal(same.rows[0].deactivated_at, null);

    await assert.rejects(
      client.query("insert into workers (name) values (' 李师傅 ')"),
      (error) => error.code === '23514',
    );
    await assert.rejects(
      client.query("insert into workers (name) values ('')"),
      (error) => error.code === '23514',
    );
    await assert.rejects(
      client.query(`insert into workers (name) values ('${'x'.repeat(51)}')`),
      (error) => error.code === '22001',
    );

    // 电话选填：NULL / 去空格后的 1~30 字符合法；未去空格或超长被拒绝
    const phones = await client.query(
      "insert into workers (name, phone) values ('电话空', null), ('电话有效', '13800138000') returning phone",
    );
    assert.deepEqual(phones.rows.map((row) => row.phone), [null, '13800138000']);
    await assert.rejects(
      client.query("insert into workers (name, phone) values ('电话未去空格', ' 13800138000')"),
      (error) => error.code === '23514',
    );
    await assert.rejects(
      client.query(`insert into workers (name, phone) values ('电话超长', '${'1'.repeat(31)}')`),
      (error) => error.code === '22001',
    );

    await client.query('delete from workers');
  });

  await t.test('apply_movement 支持工人快照与 create_batch，多物料负结存整批回滚', async () => {
    const user = await client.query("select id from users where username = 'logger_t'");
    const userId = user.rows[0].id;
    const materials = await client.query('select id, name from materials order by name asc, id asc limit 2');
    assert.equal(materials.rowCount, 2);
    const first = materials.rows[0];
    const second = materials.rows[1];

    const worker = await client.query("insert into workers (name) values ('王师傅') returning id, name");
    const workerId = worker.rows[0].id;
    const workerName = worker.rows[0].name;

    const apply = async (payload) => {
      const { rows } = await client.query('select apply_movement($1::jsonb) as result', [JSON.stringify(payload)]);
      return rows[0].result;
    };
    const parseError = (error) => {
      try {
        return JSON.parse(error.message);
      } catch {
        return null;
      }
    };

    // create：写入 worker_id + worker_name 快照
    const created = await apply({
      op: 'create',
      actorId: userId,
      direction: 'in',
      occurredOn: '2026-11-28',
      materialId: first.id,
      workerId,
      quantity: '10.000',
      weightKg: '20.000',
    });
    assert.equal(created.worker_id, workerId);
    assert.equal(created.worker_name, workerName);
    assert.equal(created.material_id, first.id);
    assert.equal(created.quantity, '10.000');

    // create 未传 workerId 时仍为 NULL，兼容一期历史写入
    const legacy = await apply({
      op: 'create',
      actorId: userId,
      direction: 'in',
      occurredOn: '2026-11-28',
      materialId: first.id,
      quantity: '1.000',
      weightKg: '2.000',
    });
    assert.equal(legacy.worker_id, null);
    assert.equal(legacy.worker_name, null);

    // 离厂工人不可用于新录入
    await client.query('update workers set active = false, deactivated_at = now() where id = $1', [workerId]);
    await assert.rejects(
      apply({
        op: 'create',
        actorId: userId,
        direction: 'in',
        occurredOn: '2026-11-28',
        materialId: first.id,
        workerId,
        quantity: '1.000',
        weightKg: '1.000',
      }),
      (error) => {
        assert.equal(error.code, '22023');
        assert.equal(parseError(error)?.code, 'VALIDATION_ERROR');
        return true;
      },
    );

    // 不存在的工人同样拒绝
    await assert.rejects(
      apply({
        op: 'create',
        actorId: userId,
        direction: 'in',
        occurredOn: '2026-11-28',
        materialId: first.id,
        workerId: '00000000-0000-0000-0000-000000000000',
        quantity: '1.000',
        weightKg: '1.000',
      }),
      (error) => error.code === '22023' && parseError(error)?.code === 'VALIDATION_ERROR',
    );

    // create_batch：同一工人多条规格，按插入顺序返回
    await client.query('update workers set active = true, deactivated_at = null where id = $1', [workerId]);
    const batchItems = [
      { materialId: first.id, quantity: '3.000', weightKg: '6.000' },
      { materialId: second.id, quantity: '2.000', weightKg: '4.000' },
      { materialId: first.id, quantity: '1.500', weightKg: '3.000' },
    ];
    const batch = await apply({
      op: 'create_batch',
      actorId: userId,
      direction: 'in',
      occurredOn: '2026-11-28',
      workerId,
      items: batchItems,
    });
    assert.ok(Array.isArray(batch));
    assert.equal(batch.length, 3);
    assert.deepEqual(
      batch.map((row) => row.material_id),
      [first.id, second.id, first.id],
    );
    assert.deepEqual(
      batch.map((row) => row.worker_id),
      [workerId, workerId, workerId],
    );
    assert.deepEqual(
      batch.map((row) => row.worker_name),
      [workerName, workerName, workerName],
    );

    // 空 items 拒绝
    await assert.rejects(
      apply({
        op: 'create_batch',
        actorId: userId,
        direction: 'in',
        occurredOn: '2026-11-28',
        workerId,
        items: [],
      }),
      (error) => error.code === '22023' && parseError(error)?.code === 'VALIDATION_ERROR',
    );

    // 批次内任一条目物料不存在即整批 22023，不留下半截数据
    const beforeBadBatch = await client.query('select count(*)::int as count from movements');
    await assert.rejects(
      apply({
        op: 'create_batch',
        actorId: userId,
        direction: 'in',
        occurredOn: '2026-11-28',
        workerId,
        items: [batchItems[0], { materialId: '00000000-0000-0000-0000-000000000000', quantity: '1.000', weightKg: '1.000' }],
      }),
      (error) => error.code === '22023' && parseError(error)?.code === 'VALIDATION_ERROR',
    );
    const afterBadBatch = await client.query('select count(*)::int as count from movements');
    assert.equal(afterBadBatch.rows[0].count, beforeBadBatch.rows[0].count);

    // 整批出库超过结存：在最后统一校验时抛 INSUFFICIENT_STOCK 并整批回滚
    const beforeNegative = await client.query('select count(*)::int as count from movements');
    await assert.rejects(
      apply({
        op: 'create_batch',
        actorId: userId,
        direction: 'out',
        occurredOn: '2026-11-28',
        workerId,
        items: [
          { materialId: second.id, quantity: '999.000', weightKg: '999.000' },
          { materialId: first.id, quantity: '1.000', weightKg: '1.000' },
        ],
      }),
      (error) => error.code === 'P0001' && parseError(error)?.code === 'INSUFFICIENT_STOCK',
    );
    const afterNegative = await client.query('select count(*)::int as count from movements');
    assert.equal(afterNegative.rows[0].count, beforeNegative.rows[0].count);

    // update：显式 workerId=null 清空关联与快照
    const target = batch[0].id;
    const cleared = await apply({
      op: 'update',
      actorId: userId,
      id: target,
      workerId: null,
    });
    assert.equal(cleared.worker_id, null);
    assert.equal(cleared.worker_name, null);

    // 离厂工人在历史记录内保持原关联允许，但切换新工人必须在职
    await client.query('update workers set active = false, deactivated_at = now() where id = $1', [workerId]);
    await assert.rejects(
      apply({
        op: 'update',
        actorId: userId,
        id: batch[0].id,
        workerId,
      }),
      (error) => error.code === '22023' && parseError(error)?.code === 'VALIDATION_ERROR',
    );

    const preserved = await apply({
      op: 'update',
      actorId: userId,
      id: batch[1].id,
      workerId,
    });
    assert.equal(preserved.worker_id, workerId);
    assert.equal(preserved.worker_name, workerName);

    // 未提交 workerId 时保持原快照不回写
    const untouched = await apply({
      op: 'update',
      actorId: userId,
      id: batch[1].id,
      quantity: '1.000',
    });
    assert.equal(untouched.worker_id, workerId);
    assert.equal(untouched.worker_name, workerName);

    await client.query('update workers set active = true, deactivated_at = null where id = $1', [workerId]);
    await client.query("update workers set name = '王师傅（改名）' where id = $1", [workerId]);
    const renamedUntouched = await apply({
      op: 'update',
      actorId: userId,
      id: batch[1].id,
      weightKg: '5.000',
    });
    assert.equal(renamedUntouched.worker_name, workerName, '工人改名不回写历史快照');
    assert.equal(renamedUntouched.worker_id, workerId);

    // 验证 worker_productions 双写、出库 destination 与软删联动
    const wpCount = await client.query(
      'select count(*)::int as count from worker_productions where deleted_at is null',
    );
    assert.equal(wpCount.rows[0].count, 3); // created + batch[1] + batch[2]（batch[0] 已清 workerId 被软删）

    const outCreated = await apply({
      op: 'create',
      actorId: userId,
      direction: 'out',
      occurredOn: '2026-11-28',
      materialId: first.id,
      workerId,
      destination: '  测试客户公司  ',
      quantity: '2.000',
      weightKg: '4.000',
    });
    assert.equal(outCreated.worker_id, null);
    assert.equal(outCreated.worker_name, null);
    assert.equal(outCreated.destination, '测试客户公司');

    const wpAfterOut = await client.query(
      'select count(*)::int as count from worker_productions where movement_id = $1',
      [outCreated.id],
    );
    assert.equal(wpAfterOut.rows[0].count, 0);

    // 软删入库同步软删 worker_productions
    await apply({ op: 'delete', actorId: userId, id: batch[1].id });
    const wpDeleted = await client.query(
      'select deleted_at from worker_productions where movement_id = $1',
      [batch[1].id],
    );
    assert.ok(wpDeleted.rows[0].deleted_at instanceof Date);

    // 清理测试流水，保持后续断言环境干净
    await client.query('delete from worker_productions');
    await client.query('delete from movements');
    await client.query('delete from workers');
  });

  await t.test('boss/token_version 约束：版本号、老板启用状态与停用账号不被提升', async () => {
    // 列与默认值：token_version bigint NOT NULL DEFAULT 1
    const columns = await describeTable(client, 'users');
    const tokenVersion = columns.get('token_version');
    assert.ok(tokenVersion, 'users.token_version 必须存在');
    assert.equal(tokenVersion.data_type, 'bigint');
    assert.equal(tokenVersion.is_nullable, 'NO');
    const columnDefault = await client.query(
      `select column_default
         from information_schema.columns
        where table_schema = 'public' and table_name = 'users' and column_name = 'token_version'`,
    );
    assert.equal(columnDefault.rows[0]?.column_default, '1');

    // 约束定义
    const constraints = await client.query(
      `select conname, pg_get_constraintdef(oid) as definition
         from pg_constraint
        where conrelid = 'public.users'::regclass
          and conname in ('users_token_version_check', 'users_boss_enabled_check')`,
    );
    const byName = new Map(constraints.rows.map((row) => [row.conname, row.definition]));
    assert.match(
      String(byName.get('users_token_version_check')),
      /CHECK \(\(token_version >= 1\)\)/,
      'users_token_version_check 必须约束 token_version >= 1',
    );
    assert.match(
      String(byName.get('users_boss_enabled_check')),
      /role <> 'boss'::text/,
      'users_boss_enabled_check 定义',
    );
    assert.match(
      String(byName.get('users_boss_enabled_check')),
      /deleted_at IS NOT NULL/,
      'users_boss_enabled_check 允许已删除 boss',
    );
    assert.match(
      String(byName.get('users_boss_enabled_check')),
      /enabled = true/,
      'users_boss_enabled_check 要求在用 boss 处于启用状态',
    );

    // CHECK 实际生效：token_version = 0 被拒绝
    await assert.rejects(
      client.query(
        `insert into users (username, password_hash, display_name, role, token_version)
         values ('tv_zero', 'x', '零版本', 'logger', 0)`,
      ),
      (error) => error.code === '23514',
    );

    // 在用 boss 不允许被停用（直接改库同样被 CHECK 拦下）
    const boss = await client.query(
      `insert into users (username, password_hash, display_name, role, permissions, enabled)
       values ('boss_constraint', 'x', '约束老板', 'boss', '[]'::jsonb, true)
       returning id, token_version`,
    );
    const bossId = boss.rows[0].id;
    assert.equal(boss.rows[0].token_version, '1', '新建账号 token_version 默认 1');
    await assert.rejects(
      client.query('update users set enabled = false where id = $1', [bossId]),
      (error) => error.code === '23514',
    );
    // 已删除 boss 不占用唯一名额，也不受「必须启用」约束
    await client.query(
      'update users set deleted_at = now(), enabled = false, token_version = token_version + 1 where id = $1',
      [bossId],
    );

    // 停用 admin 不参与「存量 admin 升级为 boss」：升级语句只挑 enabled = true 的账号
    // 此时库内已无在用 boss，重放迁移的升级语句验证停用账号不会被提升。
    const disabledAdmin = await client.query(
      `insert into users (username, password_hash, display_name, role, enabled, permissions)
       values ('admin_disabled_upgrade', 'x', '停用管理员', 'admin', false, '[]'::jsonb)
       returning id`,
    );
    const disabledAdminId = disabledAdmin.rows[0].id;
    const enabledAdmin = await client.query(
      `insert into users (username, password_hash, display_name, role, enabled, permissions)
       values ('admin_enabled_upgrade', 'x', '在用管理员', 'admin', true, '[]'::jsonb)
       returning id`,
    );
    const enabledAdminId = enabledAdmin.rows[0].id;

    // 与迁移脚本一致的升级语句（只升级 username = 'admin' 的账号）
    await client.query(
      `update users
          set role = 'boss',
              permissions = '[]'::jsonb
        where username = 'admin'
          and deleted_at is null
          and enabled = true
          and role = 'admin'
          and not exists (select 1 from users where role = 'boss' and deleted_at is null)`,
    );
    // 两名临时 admin 用户名都不是 admin，因此保持 admin；关键是停用账号未被提升
    const afterUpgrade = await client.query(
      'select username, role, enabled from users where id = any($1::uuid[]) order by username',
      [[disabledAdminId, enabledAdminId]],
    );
    assert.deepEqual(
      afterUpgrade.rows.map((row) => [row.username, row.role, row.enabled]),
      [
        ['admin_disabled_upgrade', 'admin', false],
        ['admin_enabled_upgrade', 'admin', true],
      ],
      '停用 admin 不应被提升为 boss',
    );

    // 再补一名 username = 'admin' 的停用账号，重放升级语句确认它也不被提升（真正的反例）
    await client.query('delete from users where id = any($1::uuid[])', [
      [disabledAdminId, enabledAdminId],
    ]);
    const legacyDisabled = await client.query(
      `insert into users (username, password_hash, display_name, role, enabled, permissions)
       values ('admin', 'x', '停用的老老板', 'admin', false, '[]'::jsonb)
       returning id`,
    );
    await client.query(
      `update users
          set role = 'boss',
              permissions = '[]'::jsonb
        where username = 'admin'
          and deleted_at is null
          and enabled = true
          and role = 'admin'
          and not exists (select 1 from users where role = 'boss' and deleted_at is null)`,
    );
    const legacyDisabledAfter = await client.query(
      'select role, enabled from users where id = $1',
      [legacyDisabled.rows[0].id],
    );
    assert.equal(legacyDisabledAfter.rows[0].role, 'admin', '停用的 username=admin 账号不应升级为 boss');
    assert.equal(legacyDisabledAfter.rows[0].enabled, false);

    // 恢复环境：清掉临时账号，重建一位启用 boss 供后续脚本用例使用
    await client.query('delete from users');
    await runScript('create-accounts.mjs', [], {
      ...dbEnv,
      BOSS_USERNAME: 'boss_t',
      BOSS_PASSWORD: 'boss-pass-1',
      BOSS_DISPLAY_NAME: '张老板',
      LOGGER_USERNAME: 'logger_t',
      LOGGER_PASSWORD: 'logger-pass-1',
      ADMIN_USERNAME: 'admin_t',
      ADMIN_PASSWORD: 'admin-pass-1',
    });
    const restoredBoss = await client.query(
      "select role, enabled, token_version from users where username = 'boss_t'",
    );
    assert.equal(restoredBoss.rows[0].role, 'boss');
    assert.equal(restoredBoss.rows[0].enabled, true);
    assert.equal(restoredBoss.rows[0].token_version, '1');
  });
});