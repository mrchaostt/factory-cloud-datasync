import assert from 'node:assert/strict';
import test from 'node:test';

import { unzipSync } from 'fflate';

import type { ApiRequestInitLike, Movement } from '../src/index.js';
import { ApiClient, ApiError, isApiError } from '../src/index.js';

interface RecordedCall {
  url: string;
  init: ApiRequestInitLike;
}

function jsonResponse(body: unknown, status = 200): { ok: boolean; status: number; text(): Promise<string> } {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(body),
  };
}

function emptyResponse(status = 204): { ok: boolean; status: number; text(): Promise<string> } {
  return { ok: status >= 200 && status < 300, status, text: async () => '' };
}

function recordingFetch(
  responder: (url: string, init: ApiRequestInitLike) => { ok: boolean; status: number; text(): Promise<string> },
  calls: RecordedCall[],
) {
  return async (url: string, init: ApiRequestInitLike) => {
    calls.push({ url, init });
    return responder(url, init);
  };
}

test('login 不带 token，成功后返回 token 与 user', async () => {
  const calls: RecordedCall[] = [];
  const client = new ApiClient({
    baseUrl: 'https://api.example.com/material-api/',
    fetchImpl: recordingFetch(
      () => jsonResponse({ data: { token: 'jwt-1', user: { id: 'u1', displayName: '王建国', role: 'logger' } } }),
      calls,
    ),
  });

  const result = await client.login('logger01', 'secret');
  assert.equal(result.token, 'jwt-1');
  assert.equal(result.user.role, 'logger');
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.url, 'https://api.example.com/material-api/auth/login');
  assert.equal(calls[0]?.init.method, 'POST');
  assert.equal(calls[0]?.init.headers.Authorization, undefined);
  assert.equal(calls[0]?.init.headers['Content-Type'], 'application/json');
  assert.equal(calls[0]?.init.body, JSON.stringify({ username: 'logger01', password: 'secret' }));
});

test('受保护请求带 Bearer token，缺 token 直接抛 UNAUTHORIZED 且不发请求', async () => {
  const calls: RecordedCall[] = [];
  const client = new ApiClient({
    baseUrl: 'https://api.example.com',
    fetchImpl: recordingFetch(() => jsonResponse({ data: { status: 'ok', database: 'up' } }), calls),
  });

  await assert.rejects(client.statsToday(), (error: unknown) => isApiError(error) && error.code === 'UNAUTHORIZED');
  assert.equal(calls.length, 0);

  client.setToken('jwt-2');
  await client.statsToday();
  assert.equal(calls[0]?.init.headers.Authorization, 'Bearer jwt-2');
});

test('分页默认值与上限按契约写入查询串', async () => {
  const calls: RecordedCall[] = [];
  const client = new ApiClient({
    baseUrl: 'https://api.example.com',
    token: 'jwt',
    fetchImpl: recordingFetch(() => jsonResponse({ data: { items: [], total: 0, page: 1, pageSize: 20 } }), calls),
  });

  await client.listMovements();
  assert.equal(calls[0]?.url, 'https://api.example.com/movements?page=1&pageSize=20');

  await client.listMovements({ keyword: '钢丝', direction: 'out', from: '2026-11-01', to: '2026-11-27', page: 2, pageSize: 999 });
  const url = new URL(calls[1]?.url ?? '');
  assert.equal(url.searchParams.get('keyword'), '钢丝');
  assert.equal(url.searchParams.get('direction'), 'out');
  assert.equal(url.searchParams.get('from'), '2026-11-01');
  assert.equal(url.searchParams.get('to'), '2026-11-27');
  assert.equal(url.searchParams.get('page'), '2');
  assert.equal(url.searchParams.get('pageSize'), '100');

  await client.listStock({
    keyword: '围甲',
    from: '2026-11-01',
    to: '2026-11-28',
    page: 0,
    pageSize: 0,
  });
  const stockUrl = new URL(calls[2]?.url ?? '');
  assert.equal(stockUrl.pathname, '/stock');
  assert.equal(stockUrl.searchParams.get('keyword'), '围甲');
  assert.equal(stockUrl.searchParams.get('from'), '2026-11-01');
  assert.equal(stockUrl.searchParams.get('to'), '2026-11-28');
  assert.equal(stockUrl.searchParams.get('page'), '1');
  assert.equal(stockUrl.searchParams.get('pageSize'), '1');
});

test('错误信封映射为 ApiError（含 details）', async () => {
  const client = new ApiClient({
    baseUrl: 'https://api.example.com',
    token: 'jwt',
    fetchImpl: async () =>
      jsonResponse(
        {
          error: {
            code: 'INSUFFICIENT_STOCK',
            message: '「钢丝2.0」数量不足。',
            details: { materialId: 'm1', quantityBalance: '5.000' },
          },
        },
        409,
      ),
  });

  await assert.rejects(client.createMovement({
    direction: 'out',
    occurredOn: '2026-11-27',
    materialId: '8f1b6c2e-2d6a-4f0e-9d6c-2f7a1b3c4d5e',
    quantity: '10.000',
    weightKg: '1.000',
  }), (error: unknown) => {
    assert.ok(isApiError(error));
    assert.equal(error.code, 'INSUFFICIENT_STOCK');
    assert.equal(error.status, 409);
    assert.equal(error.message, '「钢丝2.0」数量不足。');
    assert.equal(error.details.quantityBalance, '5.000');
    return true;
  });
});

test('写请求失败不自动重试', async () => {
  const calls: RecordedCall[] = [];
  const client = new ApiClient({
    baseUrl: 'https://api.example.com',
    token: 'jwt',
    fetchImpl: recordingFetch(
      () => jsonResponse({ error: { code: 'INTERNAL_ERROR', message: '服务暂时不可用。', details: {} } }, 500),
      calls,
    ),
  });

  await assert.rejects(client.createMaterial('钢丝9.9'));
  assert.equal(calls.length, 1);
});

test('非 JSON 错误响应归一为 INTERNAL_ERROR，且不泄露原文', async () => {
  const client = new ApiClient({
    baseUrl: 'https://api.example.com',
    token: 'jwt',
    fetchImpl: async () => ({ ok: false, status: 502, text: async () => '<html>bad gateway</html>' }),
  });

  await assert.rejects(client.health(), (error: unknown) => {
    assert.ok(isApiError(error));
    assert.equal(error.code, 'INTERNAL_ERROR');
    assert.equal(error.status, 502);
    assert.equal(error.message, '请求失败，请稍后重试。');
    return true;
  });
});

test('成功响应缺少 data 信封时判为 INTERNAL_ERROR', async () => {
  const client = new ApiClient({
    baseUrl: 'https://api.example.com',
    token: 'jwt',
    fetchImpl: async () => jsonResponse({ token: 'jwt' }),
  });

  await assert.rejects(client.statsToday(), (error: unknown) => isApiError(error) && error.code === 'INTERNAL_ERROR');
});

test('DELETE 允许空响应体，返回 void', async () => {
  const calls: RecordedCall[] = [];
  const client = new ApiClient({
    baseUrl: 'https://api.example.com',
    token: 'jwt',
    fetchImpl: recordingFetch(() => emptyResponse(204), calls),
  });

  assert.equal(await client.deleteMovement('mv-1'), undefined);
  assert.equal(calls[0]?.init.method, 'DELETE');
  assert.equal(calls[0]?.url, 'https://api.example.com/movements/mv-1');
});

const EXPORT_DAY = '2026-11-30';

function movementFixture(id: string, overrides: Partial<Movement> = {}): Movement {
  return {
    id,
    direction: 'in',
    occurredOn: EXPORT_DAY,
    materialId: '9f1b6c2e-2d6a-4f0e-9d6c-2f7a1b3c4d5e',
    materialName: '钢丝1.0',
    workerId: '6c2e2d6a-4f0e-4d6c-9f7a-2f7a1b3c4d5e',
    workerName: '王师傅-隐私',
    destination: '客户甲-隐私',
    quantity: '1.000',
    weightKg: '2.500',
    createdBy: 'u-1',
    createdByName: '王建国-隐私',
    updatedBy: 'u-1',
    updatedByName: '王建国-隐私',
    createdAt: '2026-11-30T01:00:00.000Z',
    updatedAt: '2026-11-30T01:00:00.000Z',
    ...overrides,
  };
}

function movementPage(rows: Movement[], page: number, pageSize: number, total = rows.length) {
  return jsonResponse({
    data: { items: rows.slice((page - 1) * pageSize, page * pageSize), total, page, pageSize },
  });
}

function pagedMovementsFetch(rows: Movement[], calls: RecordedCall[]) {
  return async (url: string, init: ApiRequestInitLike) => {
    calls.push({ url, init });
    const params = new URL(url).searchParams;
    return movementPage(rows, Number(params.get('page')), Number(params.get('pageSize')));
  };
}

function exportClient(fetchImpl: (url: string, init: ApiRequestInitLike) => Promise<{
  ok: boolean;
  status: number;
  text(): Promise<string>;
}>) {
  return new ApiClient({ baseUrl: 'https://api.example.com/material-api/', token: 'jwt', fetchImpl });
}

test('导出流水 Excel：按日分页读全流水，在本机生成 10 页工作簿并保留旧返回契约', async () => {
  const rows = Array.from({ length: 250 }, (_value, index) =>
    movementFixture(`mv-${String(index + 1).padStart(3, '0')}`, {
      direction: index % 2 === 0 ? 'in' : 'out',
      materialName: index % 3 === 0 ? '铝箔2.0' : '钢丝1.0',
      quantity: index === 249 ? '123456789012345.678' : `${index + 1}.000`,
      weightKg: '1.500',
    }),
  );
  const calls: RecordedCall[] = [];
  const client = exportClient(pagedMovementsFetch(rows, calls));

  const result = await client.exportMovementsExcel(EXPORT_DAY);
  assert.equal(result.fileName, `出入库明细-${EXPORT_DAY}.xlsx`);
  assert.equal(result.rowCount, 250);
  assert.equal(result.base64.startsWith('UEsD'), true, '应是 ZIP/XLSX 字节的 base64');
  assert.equal(calls.length, 3, '250 行按每页 100 行应读 3 页');
  for (const [index, call] of calls.entries()) {
    const url = new URL(call.url);
    assert.equal(url.pathname, '/material-api/movements');
    assert.equal(url.searchParams.get('from'), EXPORT_DAY);
    assert.equal(url.searchParams.get('to'), EXPORT_DAY);
    assert.equal(url.searchParams.get('page'), String(index + 1));
    assert.equal(url.searchParams.get('pageSize'), '100');
    assert.equal(url.searchParams.get('keyword'), null, '导出不得继承列表的搜索条件');
    assert.equal(url.searchParams.get('direction'), null, '导出不得继承列表的方向筛选');
  }

  const files = unzipSync(Buffer.from(result.base64, 'base64'));
  const text = (name: string): string => Buffer.from(files[name] ?? new Uint8Array(0)).toString('utf8');
  for (const required of [
    '[Content_Types].xml',
    '_rels/.rels',
    'docProps/app.xml',
    'xl/workbook.xml',
    'xl/styles.xml',
    'xl/sharedStrings.xml',
  ]) {
    assert.ok(files[required], `缺少 XLSX 必需部件：${required}`);
  }
  for (let index = 1; index <= 10; index += 1) {
    assert.ok(files[`xl/worksheets/sheet${index}.xml`], `缺少工作表：${index}`);
  }

  const workbookXml = text('xl/workbook.xml');
  assert.equal((workbookXml.match(/<sheet /g) ?? []).length, 10, '应保留原表 10 个工作表');
  assert.match(workbookXml, /<sheet name="明细表"/);
  assert.match(workbookXml, /<sheet name="查询"/);

  const detailXml = text('xl/worksheets/sheet5.xml');
  assert.equal((detailXml.match(/<row /g) ?? []).length, 252, '标题/表头 2 行 + 250 条流水');
  assert.match(detailXml, /<autoFilter ref="A2:I252"\/>/);
  assert.match(detailXml, /<c r="A1"[^>]*t="s"><v>\d+<\/v><\/c>/);
  assert.match(detailXml, /<c r="M252"[^>]*><v>12345678<\/v><\/c>/, '高精度数量保留隐藏分段列');

  const sharedStrings = text('xl/sharedStrings.xml');
  assert.match(sharedStrings, /铝箔2\.0/);
  assert.match(sharedStrings, /钢丝1\.0/);
  assert.match(sharedStrings, /出入库明细/);
  assert.equal(sharedStrings.includes('123456789012345.678'), true, '超过 15 位有效数字按文本保留');

  for (const [name, content] of Object.entries(files)) {
    const body = Buffer.from(content).toString('utf8');
    for (const secret of ['王师傅-隐私', '客户甲-隐私', '王建国-隐私']) {
      assert.equal(body.includes(secret), false, `${name} 不应包含工人/去向/创建人字段：${secret}`);
    }
  }
});

test('导出流水 Excel：跨页一致性校验失败时抛错，不返回残缺文件', async (t) => {
  const hundred = Array.from({ length: 100 }, (_value, index) => movementFixture(`mv-${index}`));

  await t.test('总数在翻页后变化', async () => {
    const responses = [movementPage(hundred, 1, 100, 150), movementPage(hundred, 2, 100, 151)];
    const client = exportClient(async (url) => {
      const page = Number(new URL(url).searchParams.get('page'));
      return responses[page - 1] ?? movementPage([], page, 100, 150);
    });
    await assert.rejects(
      client.exportMovementsExcel(EXPORT_DAY),
      (error: unknown) =>
        isApiError(error) &&
        error.code === 'INTERNAL_ERROR' &&
        error.message === '导出数据在读取过程中发生变化，请重新导出。',
    );
  });

  await t.test('并发插入把同一行挤到下一页（重复 ID）', async () => {
    const secondPage = Array.from({ length: 50 }, (_value, index) => movementFixture(`mv-${index + 99}`));
    const responses = [movementPage(hundred, 1, 100, 150), movementPage(secondPage, 2, 100, 150)];
    const client = exportClient(async (url) => {
      const page = Number(new URL(url).searchParams.get('page'));
      return responses[page - 1] ?? movementPage([], page, 100, 150);
    });
    await assert.rejects(
      client.exportMovementsExcel(EXPORT_DAY),
      (error: unknown) => isApiError(error) && error.code === 'INTERNAL_ERROR',
    );
  });

  await t.test('返回了其它日期的流水', async () => {
    const client = exportClient(async () =>
      movementPage([movementFixture('mv-other', { occurredOn: '2026-11-29' })], 1, 100),
    );
    await assert.rejects(
      client.exportMovementsExcel(EXPORT_DAY),
      (error: unknown) => isApiError(error) && error.code === 'INTERNAL_ERROR',
    );
  });

  await t.test('未取满总数就出现短页（并发删除）', async () => {
    const shortPage = Array.from({ length: 20 }, (_value, index) => movementFixture(`mv-${index}`));
    const responses = [movementPage(hundred, 1, 100, 150), movementPage(shortPage, 2, 100, 150)];
    const client = exportClient(async (url) => {
      const page = Number(new URL(url).searchParams.get('page'));
      return responses[page - 1] ?? movementPage([], page, 100, 150);
    });
    await assert.rejects(
      client.exportMovementsExcel(EXPORT_DAY),
      (error: unknown) => isApiError(error) && error.code === 'INTERNAL_ERROR',
    );
  });

  await t.test('单页行数超过声明的总数', async () => {
    const client = exportClient(async () => movementPage(hundred, 1, 100, 50));
    await assert.rejects(
      client.exportMovementsExcel(EXPORT_DAY),
      (error: unknown) => isApiError(error) && error.code === 'INTERNAL_ERROR',
    );
  });

  await t.test('响应结构不符合分页契约', async () => {
    const client = exportClient(async () =>
      jsonResponse({ data: { items: hundred, total: 100, page: 2, pageSize: 100 } }),
    );
    await assert.rejects(
      client.exportMovementsExcel(EXPORT_DAY),
      (error: unknown) => isApiError(error) && error.code === 'INTERNAL_ERROR',
    );
  });
});

test('导出流水 Excel：空数据仍生成有效空表，非法日期不发请求', async () => {
  const calls: RecordedCall[] = [];
  const client = exportClient(pagedMovementsFetch([], calls));

  const empty = await client.exportMovementsExcel(EXPORT_DAY);
  assert.equal(empty.rowCount, 0);
  assert.equal(calls.length, 1);
  const files = unzipSync(Buffer.from(empty.base64, 'base64'));
  assert.equal((Buffer.from(files['xl/worksheets/sheet5.xml'] ?? new Uint8Array(0)).toString('utf8').match(/<row /g) ?? []).length, 2);

  const invalidCalls: RecordedCall[] = [];
  const invalid = exportClient(pagedMovementsFetch([], invalidCalls));
  for (const value of ['2026-02-30', '2026-11-31', 'not-a-date', '2026-1-1']) {
    await assert.rejects(
      invalid.exportMovementsExcel(value),
      (error: unknown) =>
        isApiError(error) && error.code === 'VALIDATION_ERROR' && error.details.field === 'date',
      value,
    );
  }
  assert.equal(invalidCalls.length, 0, '非法日期不应发出任何请求');
});

test('物料接口：搜索、新建、按方向 Top10', async () => {
  const calls: RecordedCall[] = [];
  const client = new ApiClient({
    baseUrl: 'https://api.example.com',
    token: 'jwt',
    fetchImpl: recordingFetch((url) => {
      if (url.includes('/materials/quick')) {
        return jsonResponse({ data: { direction: 'out', items: [{ id: 'm1', name: '钢丝1.95' }] } });
      }
      if (url.includes('/materials?')) {
        return jsonResponse({ data: { items: [{ id: 'm2', name: '钢丝2.0' }] } });
      }
      return jsonResponse({ data: { id: 'm3', name: '镀锌钢丝4.0' } }, 201);
    }, calls),
  });

  assert.deepEqual(await client.listMaterials('钢丝'), [{ id: 'm2', name: '钢丝2.0' }]);
  assert.deepEqual(await client.quickMaterials('out'), [{ id: 'm1', name: '钢丝1.95' }]);
  assert.deepEqual(await client.createMaterial('镀锌钢丝4.0'), { id: 'm3', name: '镀锌钢丝4.0' });

  assert.equal(calls[0]?.url, 'https://api.example.com/materials?keyword=%E9%92%A2%E4%B8%9D');
  assert.equal(calls[1]?.url, 'https://api.example.com/materials/quick?direction=out');
  assert.equal(calls[2]?.init.body, JSON.stringify({ name: '镀锌钢丝4.0' }));
});

test('超时归一为 TIMEOUT', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const client = new ApiClient({
    baseUrl: 'https://api.example.com',
    token: 'jwt',
    timeoutMs: 12_000,
    fetchImpl: (_url, init) =>
      new Promise((_resolve, reject) => {
        init.signal.addEventListener('abort', () => reject(new Error('aborted by client')));
      }),
  });

  const pending = client.statsToday();
  t.mock.timers.tick(12_000);
  await assert.rejects(pending, (error: unknown) => isApiError(error) && error.code === 'TIMEOUT');
});

test('响应体读取阶段超时同样归一为 TIMEOUT', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const client = new ApiClient({
    baseUrl: 'https://api.example.com',
    token: 'jwt',
    timeoutMs: 12_000,
    fetchImpl: (_url, init) =>
      Promise.resolve({
        ok: true,
        status: 200,
        text: () =>
          new Promise<string>((_resolve, reject) => {
            init.signal.addEventListener('abort', () => reject(new Error('aborted while reading body')));
          }),
      }),
  });

  const pending = client.statsToday();
  // 让 fetch 先 resolve，请求停在读取响应体阶段
  await new Promise((resolve) => setImmediate(resolve));
  t.mock.timers.tick(12_000);
  await assert.rejects(pending, (error: unknown) => isApiError(error) && error.code === 'TIMEOUT');
});

test('网络异常归一为 NETWORK_ERROR', async () => {
  const client = new ApiClient({
    baseUrl: 'https://api.example.com',
    token: 'jwt',
    fetchImpl: async () => {
      throw new TypeError('fetch failed');
    },
  });

  await assert.rejects(client.statsToday(), (error: unknown) => isApiError(error) && error.code === 'NETWORK_ERROR');
});

test('超时下限抬到 10s，默认 15s', () => {
  assert.equal(new ApiClient({ baseUrl: 'https://api.example.com', timeoutMs: 1_000 }).timeoutMs, 10_000);
  assert.equal(new ApiClient({ baseUrl: 'https://api.example.com' }).timeoutMs, 15_000);
  assert.throws(
    () => new ApiClient({ baseUrl: 'ftp://api.example.com' }),
    (error: unknown) => error instanceof ApiError && error.code === 'VALIDATION_ERROR',
  );
});

test('clientType 为所有请求附加 X-Client-Type，并在登录体带 client', async () => {
  const calls: RecordedCall[] = [];
  const client = new ApiClient({
    baseUrl: 'https://api.example.com',
    clientType: 'mobile',
    fetchImpl: recordingFetch((url) => {
      if (url.includes('/auth/login')) {
        return jsonResponse({ data: { token: 'jwt-m', user: { id: 'u1', displayName: '老板', role: 'admin' } } });
      }
      return jsonResponse({ data: { status: 'ok', database: 'up' } });
    }, calls),
  });

  await client.login('boss', 'secret');
  assert.equal(calls[0]?.init.headers['X-Client-Type'], 'mobile');
  assert.equal(calls[0]?.init.body, JSON.stringify({ username: 'boss', password: 'secret', client: 'mobile' }));

  client.setToken('jwt-m');
  await client.statsToday();
  assert.equal(calls[1]?.init.headers['X-Client-Type'], 'mobile');
});

test('listMovements 支持 workerId 查询参数', async () => {
  const calls: RecordedCall[] = [];
  const client = new ApiClient({
    baseUrl: 'https://api.example.com',
    token: 'jwt',
    fetchImpl: recordingFetch(
      () => jsonResponse({ data: { items: [], total: 0, page: 1, pageSize: 20 } }),
      calls,
    ),
  });

  await client.listMovements({ workerId: '1f6a2c3d-4b5e-4a7b-8c9d-0e1f2a3b4c5d', direction: 'in' });
  const url = new URL(calls[0]?.url ?? '');
  assert.equal(url.searchParams.get('workerId'), '1f6a2c3d-4b5e-4a7b-8c9d-0e1f2a3b4c5d');
  assert.equal(url.searchParams.get('direction'), 'in');
  assert.equal(url.searchParams.get('page'), '1');
  assert.equal(url.searchParams.get('pageSize'), '20');
});

test('批量录入与工人接口：路径、方法、查询参数与返回值', async () => {
  const calls: RecordedCall[] = [];
  const worker = {
    id: 'w-1',
    name: '张三',
    phone: '13800138000',
    active: true,
    createdAt: '2026-11-28T00:00:00.000Z',
    updatedAt: '2026-11-28T00:00:00.000Z',
    deactivatedAt: null,
  };
  const movement = {
    id: 'mv-1',
    direction: 'in',
    occurredOn: '2026-11-28',
    materialId: 'm-1',
    materialName: '钢丝2.0',
    workerId: 'w-1',
    workerName: '张三',
    quantity: '10.000',
    weightKg: '20.000',
    createdBy: 'u1',
    createdByName: '王建国',
    updatedBy: 'u1',
    updatedByName: '王建国',
    createdAt: '2026-11-28T00:00:00.000Z',
    updatedAt: '2026-11-28T00:00:00.000Z',
  };
  const client = new ApiClient({
    baseUrl: 'https://api.example.com',
    token: 'jwt',
    fetchImpl: recordingFetch((url, init) => {
      const path = new URL(url).pathname;
      if (init.method === 'POST' && path === '/movements/batch') {
        return jsonResponse({ data: [movement] }, 201);
      }
      if (init.method === 'GET' && path === '/workers') {
        return jsonResponse({ data: { items: [worker] } });
      }
      if (init.method === 'POST' && path === '/workers') {
        return jsonResponse({ data: worker }, 201);
      }
      if (init.method === 'PATCH' && path === '/workers/w-1') {
        return jsonResponse({ data: worker });
      }
      if (init.method === 'DELETE' && path === '/workers/w-1') {
        return emptyResponse(204);
      }
      if (init.method === 'GET' && path === '/workers/w-1/production') {
        return jsonResponse({
          data: {
            worker,
            from: '2026-11-01',
            to: '2026-11-28',
            direction: 'in',
            items: [
              {
                materialId: 'm-1',
                materialName: '钢丝2.0',
                recordCount: 2,
                inQty: '20.000',
                inWeight: '40.000',
                outQty: '0.000',
                outWeight: '0.000',
              },
            ],
            movements: [movement],
          },
        });
      }
      throw new Error(`未预期的请求：${init.method} ${url}`);
    }, calls),
  });

  const batch = await client.createMovementsBatch({
    direction: 'in',
    occurredOn: '2026-11-28',
    workerId: 'w-1',
    items: [
      { materialId: 'm-1', quantity: '10.000', weightKg: '20.000' },
      { materialId: 'm-2', quantity: '1.000', weightKg: '2.000' },
    ],
  });
  assert.deepEqual(batch, [movement]);

  assert.deepEqual(await client.listWorkers({ keyword: '张', includeInactive: true }), [worker]);
  const workersUrl = new URL(calls[1]?.url ?? '');
  assert.equal(workersUrl.searchParams.get('keyword'), '张');
  assert.equal(workersUrl.searchParams.get('includeInactive'), 'true');

  assert.deepEqual(await client.createWorker({ name: '张三', phone: '13800138000' }), worker);
  assert.deepEqual(
    await client.updateWorker('w-1', { name: '张三', phone: null, active: false }),
    worker,
  );
  assert.equal(
    calls[3]?.init.body,
    JSON.stringify({ name: '张三', phone: null, active: false }),
  );
  assert.equal(await client.deleteWorker('w-1'), undefined);

  const production = await client.getWorkerProduction('w-1', {
    from: '2026-11-01',
    to: '2026-11-28',
    direction: 'in',
  });
  assert.equal(production.worker.id, 'w-1');
  assert.equal(production.items[0]?.recordCount, 2);
  const productionUrl = new URL(calls[5]?.url ?? '');
  assert.equal(productionUrl.pathname, '/workers/w-1/production');
  assert.equal(productionUrl.searchParams.get('from'), '2026-11-01');
  assert.equal(productionUrl.searchParams.get('to'), '2026-11-28');
  assert.equal(productionUrl.searchParams.get('direction'), 'in');
});

test('账号管理接口：改密、列表、新建、更新与重置密码', async () => {
  const calls: RecordedCall[] = [];
  const account = {
    id: 'u-1',
    username: 'logger01',
    displayName: '王建国',
    role: 'logger',
    enabled: true,
    createdAt: '2026-11-28T00:00:00.000Z',
  };
  const client = new ApiClient({
    baseUrl: 'https://api.example.com',
    token: 'jwt',
    fetchImpl: recordingFetch((url, init) => {
      const path = new URL(url).pathname;
      if (init.method === 'POST' && path === '/auth/change-password') {
        return jsonResponse({ data: null });
      }
      if (init.method === 'GET' && path === '/users') {
        return jsonResponse({ data: { items: [account] } });
      }
      if (init.method === 'POST' && path === '/users') {
        return jsonResponse({ data: account }, 201);
      }
      if (init.method === 'PATCH' && path === '/users/u-1') {
        return jsonResponse({ data: account });
      }
      if (init.method === 'POST' && path === '/users/u-1/reset-password') {
        return jsonResponse({ data: null });
      }
      if (init.method === 'DELETE' && path === '/users/u-1') {
        return jsonResponse({ data: null });
      }
      throw new Error(`未预期的请求：${init.method} ${url}`);
    }, calls),
  });

  assert.equal(
    await client.changePassword({ currentPassword: 'old-pass-1', newPassword: 'new-pass-1' }),
    undefined,
  );
  assert.deepEqual(await client.listUsers(), [account]);
  assert.deepEqual(
    await client.createUser({
      username: 'logger01',
      displayName: '王建国',
      role: 'logger',
      password: 'secret-123',
    }),
    account,
  );
  assert.deepEqual(await client.updateUser('u-1', { displayName: '王建国', enabled: false }), account);
  assert.equal(await client.resetUserPassword('u-1', { newPassword: 'reset-pass-1' }), undefined);
  assert.equal(await client.deleteUser('u-1'), undefined);

  assert.equal(calls[0]?.init.body, JSON.stringify({ currentPassword: 'old-pass-1', newPassword: 'new-pass-1' }));
  assert.equal(calls[2]?.init.body, JSON.stringify({
    username: 'logger01',
    displayName: '王建国',
    role: 'logger',
    password: 'secret-123',
  }));
  assert.equal(calls[3]?.init.body, JSON.stringify({ displayName: '王建国', enabled: false }));
  assert.equal(calls[4]?.url, 'https://api.example.com/users/u-1/reset-password');
  assert.equal(calls[4]?.init.body, JSON.stringify({ newPassword: 'reset-pass-1' }));
  assert.equal(calls[5]?.url, 'https://api.example.com/users/u-1');
  assert.equal(calls[5]?.init.method, 'DELETE');
});