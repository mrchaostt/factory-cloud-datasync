import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import EmbeddedPostgres from 'embedded-postgres';
import pg from 'pg';

import { hashPassword } from '../../../scripts/lib/password.mjs';
import { applyMigrations } from '../../../scripts/lib/pg.mjs';

import { EXPORT_BATCH_SIZE, createStore, literal } from '../db/store.js';
import { createPgExecutor, createPgStore } from './helpers/pg-executor.mjs';
import { unzip } from './helpers/unzip.mjs';
import {
  DETAIL_HEADERS,
  SHEET_NAMES,
  buildMovementsWorkbook,
  excelDateSerial,
} from '../lib/movement-workbook.js';

const { Client } = pg;

const HERE = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = resolve(HERE, '../../..');
const MIGRATIONS_DIR = join(PROJECT_ROOT, 'cloudbase/migrations');
const DB_PASSWORD = 'export_test_pw';
const JWT_SECRET = 'export-test-jwt-secret';
const DAY = '2026-11-30';
const OTHER_DAY = '2026-11-29';
const EMPTY_DAY = '2026-10-01';

function signToken(payload, secret = JWT_SECRET) {
  const encode = (value) => Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');
  const encoded = [encode({ alg: 'HS256', typ: 'JWT' }), encode(payload)].join('.');
  return `${encoded}.${createHmac('sha256', secret).update(encoded).digest('base64url')}`;
}

async function findFreePort() {
  const server = net.createServer();
  await new Promise((ok, fail) => server.listen(0, '127.0.0.1', () => ok()).once('error', fail));
  const address = server.address();
  await new Promise((ok) => server.close(() => ok()));
  assert.ok(address && typeof address === 'object');
  return address.port;
}

function escapeXml(value) {
  return String(value)
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

function parseSharedStrings(xml) {
  const values = [];
  for (const match of xml.matchAll(/<si><t[^>]*>([\s\S]*?)<\/t><\/si>/g)) {
    values.push(escapeXml(match[1]));
  }
  return values;
}

/** 解析一个 sheet 的单元格：ref → { style, type, value, formula }，空单元格 value 为 undefined。 */
function parseCells(sheetXml, sharedStrings) {
  const cells = new Map();
  for (const match of sheetXml.matchAll(/<c r="([A-Z]+\d+)"([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
    const [, ref, attrs, inner = ''] = match;
    const styleMatch = /s="(\d+)"/.exec(attrs);
    const typeMatch = /t="([^"]+)"/.exec(attrs);
    const formulaMatch = /<f>([\s\S]*?)<\/f>/.exec(inner);
    const valueMatch = /<v>([\s\S]*?)<\/v>/.exec(inner);
    const type = typeMatch?.[1];
    let value;
    if (valueMatch) {
      value = type === 's' ? sharedStrings[Number(valueMatch[1])] : valueMatch[1];
    }
    cells.set(ref, {
      style: styleMatch ? Number(styleMatch[1]) : undefined,
      type,
      value,
      formula: formulaMatch ? escapeXml(formulaMatch[1]) : undefined,
    });
  }
  return cells;
}

function rowsOf(sheetXml) {
  return [...sheetXml.matchAll(/<row r="(\d+)"[^>]*>([\s\S]*?)<\/row>/g)].map((match) => ({
    index: Number(match[1]),
    xml: match[2],
  }));
}

function workbookSheetNames(workbookXml) {
  return [...workbookXml.matchAll(/<sheet name="([^"]+)"/g)].map((match) => escapeXml(match[1]));
}

function assertNoCachedFormulaValues(sheetXml) {
  for (const match of sheetXml.matchAll(/<c [^>]*>([\s\S]*?)<\/c>/g)) {
    if (match[1].includes('<f>')) {
      assert.equal(match[1].includes('<v>'), false, '公式单元格不应带历史缓存值');
    }
  }
}

test('导出接口：权限/日期/姓名排除/真实 XLSX 结构/全部匹配行', { timeout: 300_000 }, async (t) => {
  const port = await findFreePort();
  const databaseDir = await mkdtemp(join(tmpdir(), 'factory-export-pg-'));
  const database = 'factory_export_test';
  const processLog = [];

  const embedded = new EmbeddedPostgres({
    databaseDir,
    port,
    user: 'export_test',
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
    user: 'export_test',
    password: DB_PASSWORD,
  });
  await client.connect();
  await client.query('create role anon nologin');
  await client.query('create role authenticated nologin');
  await applyMigrations(client, MIGRATIONS_DIR);

  const loggerHash = await hashPassword('logger-pass-1');
  const adminHash = await hashPassword('admin-pass-1');
  const users = await client.query(
    `insert into users (username, password_hash, display_name, role, enabled)
     values ('export_logger', $1, '王建国', 'logger', true),
            ('export_admin', $2, '李海燕', 'admin', true)
     returning id, username`,
    [loggerHash, adminHash],
  );
  const userIds = new Map(users.rows.map((row) => [row.username, row.id]));
  const loggerId = userIds.get('export_logger');
  const adminId = userIds.get('export_admin');

  const worker = await client.query(
    `insert into workers (name, phone) values ('王师傅-隐私', '13800138000') returning id`,
  );
  const workerId = worker.rows[0].id;

  const materials = await client.query(
    `insert into materials (name) values ('钢丝1.0'), ('铝箔2.0'), ('ABS 塑料') returning id, name`,
  );
  const materialIds = new Map(materials.rows.map((row) => [row.name, row.id]));

  const expectedRows = [];
  const insertMovement = async (row) => {
    const inserted = await client.query(
      `insert into movements
         (direction, occurred_on, material_id, material_name, worker_id, worker_name,
          destination, quantity, weight_kg, created_by, updated_by, deleted_at, deleted_by)
       values ($1, $2::date, $3::uuid, $4, $5::uuid, $6, $7, $8::numeric, $9::numeric, $10::uuid, $10::uuid, $11, $12::uuid)`,
      [
        row.direction,
        row.occurredOn,
        materialIds.get(row.materialName),
        row.materialName,
        row.direction === 'in' ? workerId : null,
        row.direction === 'in' ? '王师傅-隐私' : null,
        row.direction === 'out' ? '客户甲' : null,
        row.quantity,
        row.weightKg,
        loggerId,
        row.deleted ? new Date() : null,
        row.deleted ? loggerId : null,
      ],
    );
    assert.ok(inserted);
  };

  const materialNames = ['钢丝1.0', '铝箔2.0', 'ABS 塑料'];
  for (let index = 0; index < 25; index += 1) {
    const direction = index % 2 === 0 ? 'in' : 'out';
    const quantity = `${index + 1}.000`;
    const weightKg = `${((index + 1) * 1.5).toFixed(3)}`;
    const materialName = materialNames[index % materialNames.length];
    await insertMovement({ direction, occurredOn: DAY, materialName, quantity, weightKg });
    expectedRows.push({ materialName, direction, quantity, weightKg });
  }
  // 同日软删 + 其它日期：都不得出现在导出里
  await insertMovement({
    direction: 'in',
    occurredOn: DAY,
    materialName: '钢丝1.0',
    quantity: '999.000',
    weightKg: '999.000',
    deleted: true,
  });
  await insertMovement({
    direction: 'out',
    occurredOn: OTHER_DAY,
    materialName: '铝箔2.0',
    quantity: '777.000',
    weightKg: '777.000',
  });

  Object.assign(process.env, { JWT_SECRET });
  const api = await import('../index.js');
  const store = createPgStore(client);
  const server = api.createServer({ store });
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

  async function request(method, path, options = {}) {
    const headers = { ...(options.headers ?? {}) };
    if (options.token) {
      headers.Authorization = `Bearer ${options.token}`;
    }
    let body;
    if (options.body !== undefined) {
      body = JSON.stringify(options.body);
      headers['Content-Type'] = 'application/json';
    }
    const response = await fetch(`${base}${path}`, { method, headers, body });
    const text = await response.text();
    return { status: response.status, text, body: text === '' ? undefined : JSON.parse(text) };
  }

  const loggerToken = signToken({
    sub: loggerId,
    iat: Math.floor(Date.now() / 1000),
    exp: Math.floor(Date.now() / 1000) + 600,
  });
  const adminToken = signToken({
    sub: adminId,
    iat: Math.floor(Date.now() / 1000),
    exp: Math.floor(Date.now() / 1000) + 600,
  });

  function decodeWorkbook(result) {
    const files = unzip(Buffer.from(result.base64, 'base64'));
    const sharedStrings = parseSharedStrings(files.get('xl/sharedStrings.xml').toString('utf8'));
    const workbook = files.get('xl/workbook.xml').toString('utf8');
    return { files, sharedStrings, workbook };
  }

  await t.test('鉴权与日期校验：未登录 401、手机端 logger 403、非法日期 400', async () => {
    const anonymous = await request('GET', `/movements/export?date=${DAY}`);
    assert.equal(anonymous.status, 401);
    assert.equal(anonymous.body.error.code, 'UNAUTHORIZED');

    const missing = await request('GET', '/movements/export', { token: loggerToken });
    assert.equal(missing.status, 400);
    assert.equal(missing.body.error.code, 'VALIDATION_ERROR');
    assert.equal(missing.body.error.details.field, 'date');

    for (const value of ['2026-02-30', '2026-11-31', 'not-a-date', '2026-1-1']) {
      const bad = await request('GET', `/movements/export?date=${encodeURIComponent(value)}`, {
        token: loggerToken,
      });
      assert.equal(bad.status, 400, value);
      assert.equal(bad.body.error.code, 'VALIDATION_ERROR');
      assert.equal(bad.body.error.details.field, 'date');
    }

    const mobileLogger = await request('GET', `/movements/export?date=${DAY}`, {
      token: loggerToken,
      headers: { 'x-client-type': 'mobile' },
    });
    assert.equal(mobileLogger.status, 403);
    assert.equal(mobileLogger.body.error.code, 'FORBIDDEN');

    const admin = await request('GET', `/movements/export?date=${DAY}`, { token: adminToken });
    assert.equal(admin.status, 200, admin.text);
    assert.equal(admin.body.data.rowCount, 25);
  });

  await t.test('导出结果：完整工作簿结构、仅允许列、日期为 Excel date、全部匹配行', async () => {
    const result = await request('GET', `/movements/export?date=${DAY}`, { token: loggerToken });
    assert.equal(result.status, 200, result.text);
    const data = result.body.data;
    assert.deepEqual(Object.keys(data).sort(), ['base64', 'fileName', 'rowCount']);
    assert.equal(data.fileName, `出入库明细-${DAY}.xlsx`);
    assert.equal(data.rowCount, 25);

    // 列表的筛选/分页参数不得影响导出范围
    const ignoredFilters = await request(
      'GET',
      `/movements/export?date=${DAY}&keyword=${encodeURIComponent('钢丝1.0')}&direction=in&page=2&pageSize=1`,
      { token: loggerToken },
    );
    assert.equal(ignoredFilters.status, 200, ignoredFilters.text);
    assert.equal(ignoredFilters.body.data.rowCount, 25);

    const buffer = Buffer.from(data.base64, 'base64');
    assert.equal(buffer.subarray(0, 2).toString('latin1'), 'PK');
    const { files, sharedStrings, workbook } = decodeWorkbook(data);

    for (const required of [
      '[Content_Types].xml',
      '_rels/.rels',
      'docProps/core.xml',
      'docProps/app.xml',
      'xl/workbook.xml',
      'xl/_rels/workbook.xml.rels',
      'xl/styles.xml',
      'xl/sharedStrings.xml',
    ]) {
      assert.ok(files.has(required), `缺少 XLSX 必需部件：${required}`);
    }
    for (let index = 1; index <= 10; index += 1) {
      assert.ok(files.has(`xl/worksheets/sheet${index}.xml`), `缺少工作表：${index}`);
    }
    assert.equal(files.has('xl/vbaProject.bin'), false, '不应包含宏');
    assert.deepEqual(workbookSheetNames(workbook), SHEET_NAMES);
    for (const name of files.keys()) {
      assert.equal(name.startsWith('xl/drawings/'), false, `不应包含绘图：${name}`);
      assert.equal(name.startsWith('xl/media/'), false, `不应包含图片：${name}`);
      assert.equal(name.startsWith('xl/externalLinks'), false, `不应包含外部链接：${name}`);
      assert.notEqual(name, 'docProps/custom.xml');
      if (name.endsWith('.rels')) {
        const rels = files.get(name).toString('utf8');
        assert.equal(rels.includes('Target="http'), false, `不应包含外部关系：${name}`);
        assert.equal(rels.includes('TargetMode="External"'), false, `不应包含外部关系：${name}`);
      }
    }
    assert.match(workbook, /fullCalcOnLoad="1"/);

    // 明细表：标题 + 9 个原表头 + 第 3 行起仅当天数据
    const detailXml = files.get('xl/worksheets/sheet5.xml').toString('utf8');
    const detailRows = rowsOf(detailXml);
    const detailCells = parseCells(detailXml, sharedStrings);
    assert.equal(detailCells.get('A1').value, '出入库明细');
    assert.deepEqual(
      DETAIL_HEADERS.map((_header, index) => detailCells.get(`${String.fromCharCode(65 + index)}2`).value),
      DETAIL_HEADERS,
    );
    assert.equal(detailRows.length, 27, '行 1/2 + 25 条数据');
    assert.match(detailXml, /<autoFilter ref="A2:I27"\/>/);

    const serial = excelDateSerial(DAY);
    const actualRows = [];
    for (const row of detailRows.filter((entry) => entry.index >= 3)) {
      const cells = parseCells(`<row r="${row.index}">${row.xml}</row>`, sharedStrings);
      for (const column of ['B', 'D', 'G']) {
        const cell = cells.get(`${column}${row.index}`);
        assert.ok(cell, `B/D/G 应保留空单元格样式：${column}${row.index}`);
        assert.equal(cell.value, undefined);
        assert.equal(cell.formula, undefined);
      }
      for (const column of ['J', 'K', 'L', 'M', 'N', 'O', 'P', 'Q', 'R', 'S', 'T']) {
        assert.equal(cells.has(`${column}${row.index}`), false, `不应写入 ${column} 列`);
      }
      const dateCell = cells.get(`A${row.index}`);
      assert.equal(dateCell.type, undefined, '日期应为数值型 Excel date');
      assert.equal(Number(dateCell.value), serial);
      assert.equal(dateCell.style, 3, '日期应使用日期数字格式');

      const isIn = cells.get(`E${row.index}`).value !== undefined;
      assert.notEqual(isIn, cells.get(`F${row.index}`).value !== undefined, 'E/F 只能有一边有值');
      assert.equal(
        cells.get(`H${row.index}`).value !== undefined,
        isIn,
        'H/I 与 E/F 方向一致',
      );
      assert.equal(
        cells.get(`I${row.index}`).value !== undefined,
        !isIn,
        'H/I 与 E/F 方向一致',
      );
      actualRows.push({
        materialName: cells.get(`C${row.index}`).value,
        direction: isIn ? 'in' : 'out',
        quantity: String(Number(isIn ? cells.get(`E${row.index}`).value : cells.get(`F${row.index}`).value).toFixed(3)),
        weightKg: String(Number(isIn ? cells.get(`H${row.index}`).value : cells.get(`I${row.index}`).value).toFixed(3)),
      });
    }

    const expectedSorted = expectedRows
      .slice()
      .sort((left, right) => {
        if (left.materialName !== right.materialName) {
          return left.materialName < right.materialName ? -1 : 1;
        }
        if (left.direction !== right.direction) {
          return left.direction < right.direction ? -1 : 1;
        }
        const quantityDiff = Number(left.quantity) - Number(right.quantity);
        return quantityDiff !== 0 ? quantityDiff : Number(left.weightKg) - Number(right.weightKg);
      });
    assert.deepEqual(actualRows, expectedSorted);
    assert.equal(actualRows.some((row) => row.quantity === '999.000' || row.quantity === '777.000'), false);

    // 汇总/查询/商品名称只保留当天物料，公式保留但不带历史缓存值
    const summaryXml = files.get('xl/worksheets/sheet3.xml').toString('utf8');
    const summaryCells = parseCells(summaryXml, sharedStrings);
    assert.deepEqual(
      ['B2', 'C2', 'D2', 'E2', 'F2', 'G2'].map((ref) => summaryCells.get(ref).value),
      ['入库件数', '出库件数', '库存件数', '入库重量', '出库重量', '库存重量'],
    );
    const expectedNames = [...new Set(expectedRows.map((row) => row.materialName))].sort();
    assert.deepEqual(
      expectedNames.map((_name, index) => summaryCells.get(`A${index + 3}`).value),
      expectedNames,
    );
    assert.match(
      summaryCells.get('B3').formula,
      /^SUMIFS\(明细表!E\$2:E\$999995,明细表!\$C\$2:\$C\$999995,"="&SUBSTITUTE\(/,
      '汇总条件必须强制等值并转义通配符，不能把物料名当模式',
    );
    assert.equal(summaryCells.get('D3').formula, 'B3-C3');
    assertNoCachedFormulaValues(summaryXml);

    const queryXml = files.get('xl/worksheets/sheet4.xml').toString('utf8');
    const queryCells = parseCells(queryXml, sharedStrings);
    assert.match(queryXml, /<mergeCell ref="B4:C5"\/>/);
    assert.match(queryXml, /sqref="D3"/);
    assert.equal(queryCells.get('D3').value, undefined, '查询条件不应带历史值');
    assert.match(queryCells.get('C6').formula, /^IF\(\$B\$3="",IF\(\$D\$3="",SUM\(明细表!E\$2:E\$999995\)/);
    assert.match(queryCells.get('C6').formula, /SUBSTITUTE\(/);
    assert.equal(queryCells.get('C6').formula.includes('DSUM('), false);
    assert.equal(queryCells.get('C8').formula, 'C6-C7');
    assertNoCachedFormulaValues(queryXml);

    const namesXml = files.get('xl/worksheets/sheet6.xml').toString('utf8');
    const namesCells = parseCells(namesXml, sharedStrings);
    assert.deepEqual(
      expectedNames.map((_name, index) => namesCells.get(`A${index + 2}`).value),
      expectedNames,
    );

    // 其余页：主页/Sheet2-4 为空，说明保留公开文字，Sheet1 仅保留表头
    const homeXml = files.get('xl/worksheets/sheet1.xml').toString('utf8');
    assert.equal(rowsOf(homeXml).length, 0);
    const helpXml = files.get('xl/worksheets/sheet2.xml').toString('utf8');
    assert.equal(parseCells(helpXml, sharedStrings).get('A2').value, '使用说明（使用前务必阅读）');
    const scratchXml = files.get('xl/worksheets/sheet7.xml').toString('utf8');
    assert.equal(parseCells(scratchXml, sharedStrings).get('A1').value, '出入库汇总');
    assert.equal(rowsOf(scratchXml).length, 2);
    for (const index of [8, 9, 10]) {
      assert.equal(rowsOf(files.get(`xl/worksheets/sheet${index}.xml`).toString('utf8')).length, 0);
    }

    // 绝不泄露工人/创建人/去向等个人信息
    const allXml = [...files.values()].map((value) => value.toString('utf8')).join('\n');
    for (const secret of ['王师傅', '王建国', '李海燕', '客户甲', 'worker_name', 'created_by', 'destination']) {
      assert.equal(allXml.includes(secret), false, `不应包含敏感内容：${secret}`);
    }
  });

  await t.test('当天无流水：返回带表头和完整工作簿的 0 行文件', async () => {
    const result = await request('GET', `/movements/export?date=${EMPTY_DAY}`, { token: loggerToken });
    assert.equal(result.status, 200, result.text);
    assert.equal(result.body.data.rowCount, 0);
    assert.equal(result.body.data.fileName, `出入库明细-${EMPTY_DAY}.xlsx`);

    const { files, sharedStrings, workbook } = decodeWorkbook(result.body.data);
    assert.deepEqual(workbookSheetNames(workbook), SHEET_NAMES);
    const detailXml = files.get('xl/worksheets/sheet5.xml').toString('utf8');
    const detailCells = parseCells(detailXml, sharedStrings);
    assert.equal(rowsOf(detailXml).length, 2);
    assert.equal(detailCells.get('A1').value, '出入库明细');
    assert.deepEqual(
      DETAIL_HEADERS.map((_header, index) => detailCells.get(`${String.fromCharCode(65 + index)}2`).value),
      DETAIL_HEADERS,
    );
    assert.equal(detailXml.includes('<dataValidations'), false, '没有商品时不下发空下拉');
  });

  await t.test('单日超过 5000 条：稳定分批取全，工作簿行数完整', { timeout: 300_000 }, async () => {
    const bulkMaterial = await client.query(
      `insert into materials (name) values ('批量物料') returning id`,
    );
    const bulkMaterialId = bulkMaterial.rows[0].id;
    const bulkDay = '2026-11-28';
    await client.query(
      `insert into movements
         (direction, occurred_on, material_id, material_name, worker_id, worker_name,
          destination, quantity, weight_kg, created_by, updated_by)
       select case when g % 2 = 0 then 'in' else 'out' end,
              $3::date, $1::uuid, '批量物料', null, null, null,
              (g % 997 + 1)::numeric(18,3), (g % 89 + 1)::numeric(18,3),
              $2::uuid, $2::uuid
         from generate_series(1, 5001) as g`,
      [bulkMaterialId, loggerId, bulkDay],
    );

    let exportQueries = 0;
    const pgExecutor = createPgExecutor(client);
    const countingExecutor = {
      async query(sql) {
        if (sql.includes('m.occurred_on')) {
          exportQueries += 1;
        }
        return pgExecutor.query(sql);
      },
    };
    const bulkServer = api.createServer({ store: createStore(countingExecutor) });
    await new Promise((ok) => bulkServer.listen(0, '127.0.0.1', ok));
    const bulkAddress = bulkServer.address();
    assert.ok(bulkAddress && typeof bulkAddress === 'object');
    try {
      const response = await fetch(
        `http://127.0.0.1:${bulkAddress.port}/movements/export?date=${bulkDay}`,
        { headers: { Authorization: `Bearer ${loggerToken}` } },
      );
      const result = { status: response.status, body: JSON.parse(await response.text()) };
      assert.equal(result.status, 200, JSON.stringify(result.body));
      assert.equal(result.body.data.rowCount, 5001);
      assert.equal(
        exportQueries,
        1 + Math.ceil(5001 / EXPORT_BATCH_SIZE),
        '应按稳定排序键分批查询并额外做一次总数核对',
      );

      const { files, sharedStrings } = decodeWorkbook(result.body.data);
      const detailXml = files.get('xl/worksheets/sheet5.xml').toString('utf8');
      const detailRows = rowsOf(detailXml).filter((row) => row.index >= 3);
      assert.equal(detailRows.length, 5001);
      for (const row of detailRows) {
        const cells = parseCells(`<row r="${row.index}">${row.xml}</row>`, sharedStrings);
        assert.equal(cells.get(`C${row.index}`).value, '批量物料');
        const inValue = cells.get(`E${row.index}`).value;
        const outValue = cells.get(`F${row.index}`).value;
        assert.equal(inValue !== undefined, outValue === undefined);
      }
    } finally {
      bulkServer.closeIdleConnections();
      await new Promise((ok) => bulkServer.close(() => ok()));
    }
  });

  const largeDay = '2026-11-20';

  let shared = null;
  try {
    shared = await import('../../../packages/shared/dist/src/index.js');
  } catch {
    shared = null;
  }

  await t.test('单日导出超过 6MB：默认配置完整下载分块，SHA 与行数一致', { timeout: 300_000 }, async (t) => {
    const largeMaterial = await client.query(
      `insert into materials (name) values ('大文件物料') returning id`,
    );
    const largeMaterialId = largeMaterial.rows[0].id;
    const largeRowCount = 120_000;
    await client.query(
      `insert into movements
         (direction, occurred_on, material_id, material_name, worker_id, worker_name,
          destination, quantity, weight_kg, created_by, updated_by)
       select case when g % 2 = 0 then 'in' else 'out' end,
              $3::date, $1::uuid,
              '大文件物料-' || g || '-' || md5(g::text) || md5((g * 7)::text),
              null, null, null,
              (g % 997 + 1)::numeric(18,3), (g % 89 + 1)::numeric(18,3),
              $2::uuid, $2::uuid
         from generate_series(1, $4) as g`,
      [largeMaterialId, loggerId, largeDay, largeRowCount],
    );

    const startedAt = Date.now();
    const manifestUrl = `${base}/movements/export?date=${largeDay}`;
    const measuredResponses = [];
    let file;
    let manifestResponseBytes;
    let chunkResponseBytes;
    if (shared) {
      // 真实客户端默认配置：桌面/手机入口都不传 timeoutMs，首请求靠导出专用超时兜底
      const realClient = new shared.ApiClient({
        baseUrl: base,
        token: loggerToken,
        fetchImpl: async (url, init) => {
          const response = await fetch(url, init);
          measuredResponses.push({
            url,
            bytes: Number(response.headers.get('content-length') ?? 0),
          });
          return response;
        },
      });
      assert.equal(realClient.timeoutMs, shared.DEFAULT_TIMEOUT_MS, '必须用客户端默认超时配置');
      const exported = await realClient.exportMovementsExcel(largeDay);
      assert.equal(exported.fileName, `出入库明细-${largeDay}.xlsx`);
      assert.equal(exported.rowCount, largeRowCount);
      file = Buffer.from(exported.base64, 'base64');
      manifestResponseBytes = measuredResponses.find((entry) => entry.url === manifestUrl)?.bytes;
      chunkResponseBytes = measuredResponses
        .filter((entry) => entry.url.includes('/chunks/'))
        .map((entry) => entry.bytes);
    } else {
      // packages/shared 未构建时沿用裸 fetch，保证云函数测试可独立运行
      const result = await request('GET', `/movements/export?date=${largeDay}`, { token: loggerToken });
      assert.equal(result.status, 200, result.text);
      const data = result.body.data;
      assert.equal(data.base64, undefined, '超过内联阈值时不应在首个响应里携带文件');
      assert.equal(data.fileName, `出入库明细-${largeDay}.xlsx`);
      assert.equal(data.rowCount, largeRowCount);
      assert.ok(data.totalChunks > 1);
      manifestResponseBytes = result.text.length;

      const chunks = [];
      chunkResponseBytes = [];
      let totalBytes = 0;
      for (let index = 0; index < data.totalChunks; index += 1) {
        const chunkResult = await request(
          'GET',
          `/movements/export/${data.exportId}/chunks/${index}`,
          { token: loggerToken },
        );
        assert.equal(chunkResult.status, 200, chunkResult.text);
        chunkResponseBytes.push(chunkResult.text.length);
        const chunk = chunkResult.body.data;
        assert.equal(chunk.exportId, data.exportId);
        assert.equal(chunk.index, index, '分片必须按请求顺序返回');
        assert.equal(chunk.totalChunks, data.totalChunks);
        const bytes = Buffer.from(chunk.base64, 'base64');
        assert.equal(bytes.length, chunk.size);
        assert.equal(createHash('sha256').update(bytes).digest('hex'), chunk.sha256);
        chunks.push(bytes);
        totalBytes += bytes.length;
      }
      assert.equal(totalBytes, data.totalBytes);
      file = Buffer.concat(chunks);
    }
    assert.ok(
      manifestResponseBytes < 6 * 1024 * 1024,
      `首个响应必须低于平台 6MB 上限，实际 ${manifestResponseBytes}`,
    );
    for (const [index, bytes] of chunkResponseBytes.entries()) {
      assert.ok(bytes < 6 * 1024 * 1024, `分片 ${index} 响应必须低于 6MB，实际 ${bytes}`);
    }

    // 清单里的期望值直接取自已发布 job，避免再跑一次大文件生成
    const job = (
      await client.query(
        `select id, file_name, row_count, total_bytes::int as total_bytes,
                total_chunks, sha256
           from export_jobs
          where occurred_on = $1::date and status = 'ready'
          order by ready_at desc
          limit 1`,
        [largeDay],
      )
    ).rows[0];
    assert.ok(job, '应存在已发布的导出 job');
    assert.equal(job.file_name, `出入库明细-${largeDay}.xlsx`);
    assert.equal(job.row_count, largeRowCount);
    assert.ok(job.total_bytes > 6 * 1024 * 1024, `实际文件应超过 6MB，实际 ${job.total_bytes}`);
    assert.ok(job.total_chunks > 1);
    assert.equal(file.length, job.total_bytes);
    assert.equal(
      createHash('sha256').update(file).digest('hex'),
      job.sha256,
      '最终文件 SHA-256 必须与清单一致',
    );
    assert.equal(file.subarray(0, 2).toString('latin1'), 'PK');
    const { files, workbook } = decodeWorkbook({ base64: file.toString('base64') });
    assert.deepEqual(workbookSheetNames(workbook), SHEET_NAMES);
    const detailRows = rowsOf(files.get('xl/worksheets/sheet5.xml').toString('utf8'));
    assert.equal(detailRows.length, largeRowCount + 2, '拼回后的工作簿必须包含全部明细行');
    t.diagnostic(
      `大文件导出：${job.total_bytes} bytes / ${job.total_chunks} 片 / 首响应 ${manifestResponseBytes} bytes / ${Date.now() - startedAt}ms / ${shared ? 'ApiClient 默认配置' : '裸 fetch 回退'}`,
    );

    const chunkPath = `/movements/export/${job.id}/chunks/0`;
    const anonymous = await request('GET', chunkPath);
    assert.equal(anonymous.status, 401);
    assert.equal(anonymous.body.error.code, 'UNAUTHORIZED');

    const otherOwner = await request('GET', chunkPath, { token: adminToken });
    assert.equal(otherOwner.status, 404, '非所有者不能读取分片');
    assert.equal(otherOwner.body.error.code, 'NOT_FOUND');

    const mobileLogger = await request('GET', chunkPath, {
      token: loggerToken,
      headers: { 'x-client-type': 'mobile' },
    });
    assert.equal(mobileLogger.status, 403);
    assert.equal(mobileLogger.body.error.code, 'FORBIDDEN');

    const invalidId = await request('GET', '/movements/export/not-a-uuid/chunks/0', {
      token: loggerToken,
    });
    assert.equal(invalidId.status, 404);
    const invalidIndex = await request(
      'GET',
      `/movements/export/${job.id}/chunks/${job.total_chunks}`,
      { token: loggerToken },
    );
    assert.equal(invalidIndex.status, 404);

    // 未发布（building）的 job 不可读：构建失败不会暴露半文件
    await client.query(`update export_jobs set status = 'building' where id = $1`, [job.id]);
    const unpublished = await request('GET', chunkPath, { token: loggerToken });
    assert.equal(unpublished.status, 404);
    await client.query(`update export_jobs set status = 'ready' where id = $1`, [job.id]);

    // 过期后不可读，且下一次清理会同时删掉 job 与分片
    await client.query(
      `update export_jobs set expires_at = now() - interval '1 minute' where id = $1`,
      [job.id],
    );
    const expired = await request('GET', chunkPath, { token: loggerToken });
    assert.equal(expired.status, 404);
    assert.equal(expired.body.error.code, 'NOT_FOUND');
    const deleted = await store.deleteExpiredExportJobs();
    assert.ok(deleted >= 1);
    const remaining = await client.query(
      `select (select count(*) from export_jobs where id = $1)::int as jobs,
              (select count(*) from export_chunks where job_id = $1)::int as chunks`,
      [job.id],
    );
    assert.equal(remaining.rows[0].jobs, 0);
    assert.equal(remaining.rows[0].chunks, 0, '过期清理必须级联删除分片');
  });

  await t.test('大文件暂存中途失败：删除未发布 job，不留下可下载半文件', { timeout: 300_000 }, async () => {
    let failedJobId = null;
    const failingStore = {
      ...store,
      async beginExportJob(input) {
        failedJobId = input.exportId;
        return store.beginExportJob(input);
      },
      async appendExportChunk(input) {
        if (input.index === 1) {
          throw new Error('模拟分片写入失败');
        }
        return store.appendExportChunk(input);
      },
    };
    const failingServer = api.createServer({ store: failingStore });
    await new Promise((ok) => failingServer.listen(0, '127.0.0.1', ok));
    const failingAddress = failingServer.address();
    assert.ok(failingAddress && typeof failingAddress === 'object');
    try {
      const response = await fetch(
        `http://127.0.0.1:${failingAddress.port}/movements/export?date=${largeDay}`,
        { headers: { Authorization: `Bearer ${loggerToken}` } },
      );
      const result = { status: response.status, body: JSON.parse(await response.text()) };
      assert.equal(result.status, 500, JSON.stringify(result.body));
      assert.equal(result.body.error.code, 'INTERNAL_ERROR');
      assert.equal(result.body.data, undefined);
      assert.ok(failedJobId);
      const remaining = await client.query(
        `select (select count(*) from export_jobs where id = $1)::int as jobs,
                (select count(*) from export_chunks where job_id = $1)::int as chunks`,
        [failedJobId],
      );
      assert.equal(remaining.rows[0].jobs, 0, '失败后必须删除未发布的 job');
      assert.equal(remaining.rows[0].chunks, 0, '失败后必须级联删除已写入的分片');
    } finally {
      failingServer.closeIdleConnections();
      await new Promise((ok) => failingServer.close(() => ok()));
    }
  });

  await t.test('并发同数量改动：取到的行不是同一快照就拒绝', { timeout: 300_000 }, async () => {
    const material = await client.query(
      `insert into materials (name) values ('并发物料') returning id`,
    );
    const materialId = material.rows[0].id;
    const insertDay = async (day) => {
      await client.query(
        `insert into movements
           (direction, occurred_on, material_id, material_name, worker_id, worker_name,
            destination, quantity, weight_kg, created_by, updated_by)
         select case when g % 2 = 0 then 'in' else 'out' end,
                $1::date, $2::uuid, '并发物料', null, null, null,
                (g % 97 + 1)::numeric(18,3), (g % 31 + 1)::numeric(18,3),
                $3::uuid, $3::uuid
           from generate_series(1, 1500) as g`,
        [day, materialId, loggerId],
      );
    };

    const rejectionDay = '2026-11-25';
    await insertDay(rejectionDay);
    let mutated = false;
    const pgExecutor = createPgExecutor(client);
    const racingExecutor = {
      async query(sql) {
        if (!mutated && sql.includes('limit ')) {
          mutated = true;
          const updated = await pgExecutor.query(
            `update movements
                set quantity = quantity + 0.001
              where id = (
                select id from movements
                 where occurred_on = ${literal(rejectionDay)}::date
                   and deleted_at is null
                 order by id
                 limit 1
              )
              returning id`,
          );
          assert.equal(updated.rows.length, 1, '并发测试应改到一行');
        }
        return pgExecutor.query(sql);
      },
    };
    const rejectionServer = api.createServer({ store: createStore(racingExecutor) });
    await new Promise((ok) => rejectionServer.listen(0, '127.0.0.1', ok));
    const rejectionAddress = rejectionServer.address();
    assert.ok(rejectionAddress && typeof rejectionAddress === 'object');
    try {
      const response = await fetch(
        `http://127.0.0.1:${rejectionAddress.port}/movements/export?date=${rejectionDay}`,
        { headers: { Authorization: `Bearer ${loggerToken}` } },
      );
      const result = { status: response.status, body: JSON.parse(await response.text()) };
      assert.equal(mutated, true);
      assert.equal(result.status, 409, JSON.stringify(result.body));
      assert.equal(result.body.error.code, 'CONFLICT');
      assert.match(result.body.error.message, /导出期间流水发生变化/);
      assert.equal(result.body.error.details.expected, 1500);
      assert.equal(result.body.error.details.received, 1500);
      assert.equal(result.body.data, undefined);
    } finally {
      rejectionServer.closeIdleConnections();
      await new Promise((ok) => rejectionServer.close(() => ok()));
    }

    const snapshotDay = '2026-11-24';
    await insertDay(snapshotDay);
    let mutatedAfterFetch = false;
    const snapshotExecutor = {
      async query(sql) {
        const result = await pgExecutor.query(sql);
        if (!mutatedAfterFetch && sql.includes('limit ') && result.rows.length < EXPORT_BATCH_SIZE) {
          mutatedAfterFetch = true;
          const updated = await pgExecutor.query(
            `update movements
                set quantity = quantity + 0.001
              where id = (
                select id from movements
                 where occurred_on = ${literal(snapshotDay)}::date
                   and deleted_at is null
                 order by id
                 limit 1
              )
              returning id`,
          );
          assert.equal(updated.rows.length, 1, '并发测试应改到一行');
        }
        return result;
      },
    };
    const snapshotServer = api.createServer({ store: createStore(snapshotExecutor) });
    await new Promise((ok) => snapshotServer.listen(0, '127.0.0.1', ok));
    const snapshotAddress = snapshotServer.address();
    assert.ok(snapshotAddress && typeof snapshotAddress === 'object');
    try {
      const response = await fetch(
        `http://127.0.0.1:${snapshotAddress.port}/movements/export?date=${snapshotDay}`,
        { headers: { Authorization: `Bearer ${loggerToken}` } },
      );
      const result = { status: response.status, body: JSON.parse(await response.text()) };
      assert.equal(mutatedAfterFetch, true);
      assert.equal(result.status, 200, JSON.stringify(result.body));
      assert.equal(result.body.data.rowCount, 1500, '改动发生在取全之后，返回的仍是原快照');
    } finally {
      snapshotServer.closeIdleConnections();
      await new Promise((ok) => snapshotServer.close(() => ok()));
    }
  });

  await t.test('超过 5000 条不再有业务上限；平台截断仍显式报错', async () => {
    const fakeUser = {
      id: '11111111-1111-4111-8111-111111111111',
      display_name: '合成测试账号',
      role: 'logger',
      enabled: true,
      password_updated_at: null,
    };
    const token = signToken({
      sub: fakeUser.id,
      iat: Math.floor(Date.now() / 1000),
      exp: Math.floor(Date.now() / 1000) + 600,
    });
    const createFakeServer = async (exportMovements) => {
      const fakeStore = {
        async findActiveUser() {
          return fakeUser;
        },
        exportMovements,
      };
      const fake = api.createServer({ store: fakeStore });
      await new Promise((ok) => fake.listen(0, '127.0.0.1', ok));
      const fakeAddress = fake.address();
      assert.ok(fakeAddress && typeof fakeAddress === 'object');
      return { fake, fakeBase: `http://127.0.0.1:${fakeAddress.port}` };
    };
    const call = async (fakeBase) => {
      const response = await fetch(`${fakeBase}/movements/export?date=${DAY}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      return { status: response.status, body: JSON.parse(await response.text()) };
    };

    const many = await createFakeServer(async () => ({
      total: 5001,
      rows: Array.from({ length: 5001 }, (_value, index) => ({
        material_name: '超量物料',
        direction: index % 2 === 0 ? 'in' : 'out',
        quantity: `${(index % 9) + 1}.000`,
        weight_kg: `${(index % 7) + 1}.000`,
      })),
    }));
    try {
      const result = await call(many.fakeBase);
      assert.equal(result.status, 200, JSON.stringify(result.body));
      assert.equal(result.body.data.rowCount, 5001);
      const { files } = decodeWorkbook(result.body.data);
      assert.equal(rowsOf(files.get('xl/worksheets/sheet5.xml').toString('utf8')).length, 5003);
    } finally {
      await new Promise((ok) => many.fake.close(() => ok()));
    }

    const truncated = await createFakeServer(async () => ({
      total: 3,
      rows: [
        { material_name: '甲', direction: 'in', quantity: '1.000', weight_kg: '1.000' },
        { material_name: '乙', direction: 'out', quantity: '2.000', weight_kg: '2.000' },
      ],
    }));
    try {
      const result = await call(truncated.fakeBase);
      assert.equal(result.status, 500);
      assert.equal(result.body.error.code, 'INTERNAL_ERROR');
      assert.equal(result.body.error.details.expected, 3);
      assert.equal(result.body.error.details.received, 2);
      assert.equal(result.body.data, undefined);
    } finally {
      await new Promise((ok) => truncated.fake.close(() => ok()));
    }
  });

  await t.test('物料名按字面匹配：通配符与开头比较运算符不被解释', () => {
    const literalDay = '2026-11-27';
    const rows = [
      { occurred_on: literalDay, material_name: 'A*B?C~D', direction: 'in', quantity: '1.000', weight_kg: '2.000' },
      { occurred_on: literalDay, material_name: '<前缀=比较', direction: 'out', quantity: '3.000', weight_kg: '4.000' },
    ];
    const { buffer } = buildMovementsWorkbook({ occurredOn: literalDay, rows });
    const files = unzip(buffer);
    const sharedStrings = parseSharedStrings(files.get('xl/sharedStrings.xml').toString('utf8'));
    const summaryCells = parseCells(
      files.get('xl/worksheets/sheet3.xml').toString('utf8'),
      sharedStrings,
    );
    const queryCells = parseCells(
      files.get('xl/worksheets/sheet4.xml').toString('utf8'),
      sharedStrings,
    );
    const summaryFormulas = ['B3', 'B4'].map((ref) => summaryCells.get(ref).formula);
    for (const formula of summaryFormulas) {
      assert.match(formula, /"="&SUBSTITUTE\(SUBSTITUTE\(SUBSTITUTE\(\$A\d,"~","~~"\),"\*","~\*"\),"\?","~\?"\)/);
    }
    const queryFormula = queryCells.get('C6').formula;
    assert.match(queryFormula, /SUBSTITUTE\(SUBSTITUTE\(SUBSTITUTE\(\$D\$3,"~","~~"\),"\*","~\*"\),"\?","~\?"\)/);
    assert.equal(queryFormula.includes('DSUM('), false, '查询页也不能用会把条件当模式的 DSUM');
  });

  await t.test('高精度数值与 OOXML 文本：逐字保留、汇总查询不漏行、XML 合法', () => {
    const precisionDay = '2026-11-26';
    const precise = '123456789012345.678';
    const rows = [
      {
        occurred_on: precisionDay,
        material_name: 'A*B?C~D',
        direction: 'in',
        quantity: precise,
        weight_kg: precise,
      },
      {
        occurred_on: precisionDay,
        material_name: '_x0041_\u0001&<>',
        direction: 'out',
        quantity: '2.000',
        weight_kg: '3.000',
      },
    ];
    const { buffer, rowCount } = buildMovementsWorkbook({ occurredOn: precisionDay, rows });
    assert.equal(rowCount, 2);
    const files = unzip(buffer);
    const sharedStrings = parseSharedStrings(files.get('xl/sharedStrings.xml').toString('utf8'));
    const sharedXml = files.get('xl/sharedStrings.xml').toString('utf8');
    const detailXml = files.get('xl/worksheets/sheet5.xml').toString('utf8');
    const detailCells = parseCells(detailXml, sharedStrings);

    assert.equal(detailCells.get('E3').type, 's', '超过 15 位有效数字必须按文本逐字保留');
    assert.equal(detailCells.get('E3').value, precise);
    assert.equal(detailCells.get('H3').type, 's');
    assert.equal(detailCells.get('H3').value, precise);

    const summaryXml = files.get('xl/worksheets/sheet3.xml').toString('utf8');
    const summaryCells = parseCells(summaryXml, sharedStrings);
    const summaryNameRows = new Map();
    for (let index = 3; index <= 4; index += 1) {
      summaryNameRows.set(summaryCells.get(`A${index}`).value, index);
    }
    const preciseRow = summaryNameRows.get('A*B?C~D');
    assert.ok(preciseRow, '汇总页应包含高精度物料');
    assert.equal(summaryCells.get(`B${preciseRow}`).type, 's');
    assert.equal(summaryCells.get(`B${preciseRow}`).value, precise, '汇总不能静默漏掉高精度行');
    assert.equal(summaryCells.get(`C${preciseRow}`).value, '0.000');
    assert.equal(summaryCells.get(`D${preciseRow}`).type, 's');
    assert.equal(summaryCells.get(`D${preciseRow}`).value, precise);
    assert.ok(summaryCells.get('I1').value.includes('15 位有效数字'));

    const queryXml = files.get('xl/worksheets/sheet4.xml').toString('utf8');
    const queryCells = parseCells(queryXml, sharedStrings);
    assert.ok(queryCells.get('C6').formula, '高精度数量也要保留可筛选的查询公式');
    assert.equal(queryCells.get('C6').value, undefined, '查询结果不得退回导出时静态值');
    assert.ok(queryCells.get('C7').formula);
    assert.equal(queryCells.get('C7').value, undefined);
    assert.ok(queryCells.get('C8').formula);
    assert.equal(queryCells.get('C8').value, undefined);
    assert.ok(queryCells.get('F1').value.includes('隐藏分段公式'));
    assertNoCachedFormulaValues(queryXml);

    assert.equal(sharedXml.includes('\u0001'), false, '非法 XML 控制字符必须替换');
    assert.match(sharedXml, /_x005F_x0041_/, '字面 _xHHHH_ 必须转义，避免被 Excel 解码');
    assert.equal(sharedStrings.includes('_x0041_\u0001&<>'), false);
    assert.ok(
      sharedStrings.some((value) => value.startsWith('_x005F_x0041_') && value.endsWith('&<>')),
      '字面 _xHHHH_ 转义后应保留为文本',
    );
    for (const [name, content] of files) {
      if (!name.endsWith('.xml')) {
        continue;
      }
      assert.doesNotMatch(
        content.toString('utf8'),
        /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/,
        `${name} 含非法 XML 字符`,
      );
    }
  });

  await t.test('重量高精度不拖累数量：数量仍为 Excel 数值且汇总/查询保留公式', () => {
    const quantityDay = '2026-11-23';
    const preciseWeight = '123456789012345.678';
    const rows = [
      {
        occurred_on: quantityDay,
        material_name: '普通物料',
        direction: 'in',
        quantity: '5.000',
        weight_kg: '2.500',
      },
      {
        occurred_on: quantityDay,
        material_name: '超高精度重量',
        direction: 'in',
        quantity: '7.000',
        weight_kg: preciseWeight,
      },
      {
        occurred_on: quantityDay,
        material_name: '超高精度重量',
        direction: 'out',
        quantity: '2.000',
        weight_kg: '0.100',
      },
    ];
    const { buffer } = buildMovementsWorkbook({ occurredOn: quantityDay, rows });
    const files = unzip(buffer);
    const sharedStrings = parseSharedStrings(files.get('xl/sharedStrings.xml').toString('utf8'));

    const detailCells = parseCells(files.get('xl/worksheets/sheet5.xml').toString('utf8'), sharedStrings);
    assert.equal(detailCells.get('E3').type, undefined, '数量应写 Excel 数值单元格');
    assert.equal(Number(detailCells.get('E3').value), 5);
    assert.equal(Number.isInteger(Number(detailCells.get('E3').value)), true, '整数数量应保持整数');
    assert.equal(detailCells.get('F5').type, undefined, '出库数量也应写 Excel 数值单元格');
    assert.equal(Number(detailCells.get('F5').value), 2);
    assert.equal(detailCells.get('H4').type, 's', '超 15 位有效数字的重量仍按文本逐字保留');
    assert.equal(detailCells.get('H4').value, preciseWeight);

    const summaryCells = parseCells(
      files.get('xl/worksheets/sheet3.xml').toString('utf8'),
      sharedStrings,
    );
    const summaryNameRows = new Map();
    for (let index = 3; index <= 4; index += 1) {
      summaryNameRows.set(summaryCells.get(`A${index}`).value, index);
    }
    const normalRow = summaryNameRows.get('普通物料');
    assert.ok(normalRow, '汇总页应包含普通物料');
    for (const column of ['B', 'C', 'D', 'E', 'F', 'G']) {
      assert.ok(summaryCells.get(`${column}${normalRow}`).formula, `普通物料 ${column} 应保留公式`);
    }

    const preciseWeightRow = summaryNameRows.get('超高精度重量');
    assert.ok(preciseWeightRow, '汇总页应包含高精度重量物料');
    assert.match(
      summaryCells.get(`B${preciseWeightRow}`).formula,
      /^SUMIFS\(明细表!E\$2:E\$999995/,
      '重量高精度不得让数量统计退化为静态值',
    );
    assert.match(summaryCells.get(`C${preciseWeightRow}`).formula, /^SUMIFS\(明细表!F\$2:F\$999995/);
    assert.equal(summaryCells.get(`D${preciseWeightRow}`).formula, `B${preciseWeightRow}-C${preciseWeightRow}`);
    for (const column of ['E', 'F', 'G']) {
      assert.equal(summaryCells.get(`${column}${preciseWeightRow}`).formula, undefined, `重量 ${column} 应改为静态精确值`);
    }
    assert.equal(summaryCells.get(`E${preciseWeightRow}`).type, 's');
    assert.equal(summaryCells.get(`E${preciseWeightRow}`).value, preciseWeight);
    assert.equal(summaryCells.get(`F${preciseWeightRow}`).value, '0.100');
    assert.ok(summaryCells.get('I1').value.includes('数值'), '提示应说明按文本保留的是数值');

    const queryCells = parseCells(files.get('xl/worksheets/sheet4.xml').toString('utf8'), sharedStrings);
    assert.ok(queryCells.get('C6').formula, '重量精度不应让查询数量结果退化为静态值');
    assert.equal(queryCells.get('C6').type, undefined);
  });
});
