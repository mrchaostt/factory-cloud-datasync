import { runCli } from './lib/cli.mjs';

/**
 * 文档 §9 端到端验收脚本：对已部署的 material-api 实例逐条实跑并输出 PASS/FAIL 清单。
 *
 * 只走 HTTP 接口（不直连数据库），因此可对 CloudBase 默认域名 / 网关路由 / 本地实例复用。
 * 所有脚本写入的物料名都带本次运行编号，互不干扰；运行后保留数据作为走查证据。
 *
 * 环境变量（缺一即退出）：
 *   API_BASE_URL       例：https://xxx.service.tcloudbase.com/material-api
 *   LOGGER_USERNAME / LOGGER_PASSWORD
 *   ADMIN_USERNAME / ADMIN_PASSWORD
 * 可选：
 *   E2E_RUN_ID         本次运行编号（默认取时间戳）
 *   E2E_HTTP_TIMEOUT_MS 单请求超时（默认 15000）
 */

const REQUIRED_ENV = [
  'API_BASE_URL',
  'LOGGER_USERNAME',
  'LOGGER_PASSWORD',
  'ADMIN_USERNAME',
  'ADMIN_PASSWORD',
];

function readEnv(env) {
  const missing = REQUIRED_ENV.filter((key) => (env[key] ?? '').trim() === '');
  if (missing.length > 0) {
    throw new Error(`缺少环境变量：${missing.join(', ')}`);
  }
  const baseUrl = env.API_BASE_URL.trim().replace(/\/+$/, '');
  if (!/^https?:\/\//.test(baseUrl)) {
    throw new Error('API_BASE_URL 必须以 http:// 或 https:// 开头。');
  }
  const timeout = Number(env.E2E_HTTP_TIMEOUT_MS ?? 15000);
  if (!Number.isInteger(timeout) || timeout <= 0) {
    throw new Error('E2E_HTTP_TIMEOUT_MS 必须是正整数。');
  }
  return {
    baseUrl,
    logger: { username: env.LOGGER_USERNAME.trim(), password: env.LOGGER_PASSWORD },
    admin: { username: env.ADMIN_USERNAME.trim(), password: env.ADMIN_PASSWORD },
    runId: (env.E2E_RUN_ID ?? '').trim() || `e2e${Date.now()}`,
    timeout,
  };
}

/** Asia/Shanghai 的日期，offset 以天为单位；固定格式 YYYY-MM-DD */
function shanghaiDate(offsetDays = 0) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(Date.now() + offsetDays * 24 * 60 * 60 * 1000));
}

/** numeric 以字符串返回（'10.000'），断言时统一折成数字 */
function dec(value) {
  return Number(value);
}

/** 结存断言按 3 位小数（numeric(18,3) 口径）比较，避免浮点尾差 */
function round3(value) {
  return Number(value.toFixed(3));
}

function fail(message) {
  throw new Error(message);
}

function assertEqual(actual, expected, label) {
  if (actual !== expected) {
    fail(`${label}：期望 ${JSON.stringify(expected)}，实际 ${JSON.stringify(actual)}`);
  }
}

function assertTrue(condition, label) {
  if (!condition) {
    fail(label);
  }
}

/**
 * 被测实例的薄封装：统一 JSON、token 与错误体读取。
 */
function createClient({ baseUrl, timeout }) {
  async function request(method, path, { token, body, headers: extraHeaders } = {}) {
    const headers = { ...(extraHeaders ?? {}) };
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
    let payload;
    if (body !== undefined) {
      headers['content-type'] = 'application/json';
      payload = JSON.stringify(body);
    }
    const response = await fetch(`${baseUrl}${path}`, {
      method,
      headers,
      body: payload,
      signal: AbortSignal.timeout(timeout),
    });
    const text = await response.text();
    let json;
    if (text !== '') {
      try {
        json = JSON.parse(text);
      } catch {
        fail(`${method} ${path} 返回非 JSON：${text.slice(0, 200)}`);
      }
    }
    return { status: response.status, body: json, text };
  }

  async function login(account) {
    const result = await request('POST', '/auth/login', { body: account });
    if (result.status !== 200) {
      fail(`登录失败（${account.username}）：${result.text.slice(0, 200)}`);
    }
    return result.body.data;
  }

  return { request, login };
}

/**
 * §9 与物料单键验收逐条实跑。每条 check 独立记录结果，单条失败不影响后续用例。
 */
async function runAcceptance(config, log) {
  const client = createClient(config);
  const { runId } = config;
  const today = shanghaiDate(0);
  const yesterday = shanghaiDate(-1);
  const results = [];

  const logger = await client.login(config.logger);
  const admin = await client.login(config.admin);
  const loggerToken = logger.token;
  const adminToken = admin.token;

  /** 本次运行创建的流水台账，用于与 /stock、/stats/today 对账 */
  const ledger = [];
  const materialIds = new Map();

  async function createMaterial(name, token = loggerToken) {
    const result = await client.request('POST', '/materials', { token, body: { name } });
    assertEqual(result.status, 201, `创建物料「${name}」`);
    materialIds.set(name, result.body.data.id);
    return result.body.data;
  }

  async function createMovement(token, body) {
    const result = await client.request('POST', '/movements', { token, body });
    if (result.status === 201) {
      ledger.push({
        id: result.body.data.id,
        materialId: result.body.data.materialId,
        direction: result.body.data.direction,
        quantity: dec(result.body.data.quantity),
        weightKg: dec(result.body.data.weightKg),
        occurredOn: result.body.data.occurredOn,
        deleted: false,
      });
    }
    return result;
  }

  async function patchMovement(id, body, token = loggerToken) {
    const result = await client.request('PATCH', `/movements/${id}`, { token, body });
    if (result.status === 200) {
      const row = ledger.find((item) => item.id === id);
      Object.assign(row, {
        materialId: result.body.data.materialId,
        direction: result.body.data.direction,
        quantity: dec(result.body.data.quantity),
        weightKg: dec(result.body.data.weightKg),
        occurredOn: result.body.data.occurredOn,
      });
    }
    return result;
  }

  async function deleteMovement(id, token = loggerToken) {
    const result = await client.request('DELETE', `/movements/${id}`, { token });
    if (result.status === 200) {
      const row = ledger.find((item) => item.id === id);
      row.deleted = true;
    }
    return result;
  }

  async function listMovements(query, token = loggerToken) {
    const result = await client.request('GET', `/movements?${query}`, { token });
    assertEqual(result.status, 200, `GET /movements?${query}`);
    return result.body.data;
  }

  async function stockRows(keyword, token = loggerToken) {
    const result = await client.request('GET', `/stock?pageSize=100&keyword=${encodeURIComponent(keyword)}`, {
      token,
    });
    assertEqual(result.status, 200, `GET /stock?keyword=${keyword}`);
    return result.body.data;
  }

  function expectedBalance(materialId) {
    return ledger.reduce(
      (acc, row) => {
        if (row.deleted || row.materialId !== materialId) {
          return acc;
        }
        const sign = row.direction === 'in' ? 1 : -1;
        return {
          quantity: acc.quantity + sign * row.quantity,
          weightKg: acc.weightKg + sign * row.weightKg,
        };
      },
      { quantity: 0, weightKg: 0 },
    );
  }

  async function check(id, title, body) {
    try {
      await body();
      results.push({ id, title, ok: true });
      log(`[PASS] ${id} ${title}`);
    } catch (error) {
      results.push({ id, title, ok: false, error: error instanceof Error ? error.message : String(error) });
      log(`[FAIL] ${id} ${title} —— ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  // -------------------------------------------------------------------------
  // §9-1 录入员新增入库，老板看到同一条记录与结存
  // -------------------------------------------------------------------------
  await check('§9-1', '编辑新增入库 A/S/10 件/20 千克，老板可见同记录与结存', async () => {
    const material = await createMaterial(`验收A-规格S-${runId}`);
    const created = await createMovement(loggerToken, {
      direction: 'in',
      occurredOn: today,
      materialId: material.id,
      quantity: '10',
      weightKg: '20',
    });
    assertEqual(created.status, 201, '编辑新增入库');
    const movement = created.body.data;
    assertEqual(dec(movement.quantity), 10, '入库数量');
    assertEqual(dec(movement.weightKg), 20, '入库重量');
    assertEqual(movement.materialName, material.name, '物料名称快照');

    const listed = await listMovements(
      `keyword=${encodeURIComponent(material.name)}&pageSize=100`,
      adminToken,
    );
    const seen = listed.items.find((row) => row.id === movement.id);
    assertTrue(seen !== undefined, '老板列表中未找到该入库记录');
    assertEqual(seen.materialName, material.name, '老板看到的物料名');
    assertEqual(dec(seen.quantity), 10, '老板看到的数量');

    const stock = await stockRows(material.name, adminToken);
    const row = stock.items.find((item) => item.materialId === material.id);
    assertTrue(row !== undefined, '老板结存中未找到该物料');
    assertEqual(dec(row.balanceQty), 10, '老板看到的结存数量');
    assertEqual(dec(row.balanceWeight), 20, '老板看到的结存重量');
  });

  // -------------------------------------------------------------------------
  // §9-2 出库超量返回 409 且无新增记录
  // -------------------------------------------------------------------------
  await check('§9-2', '出库超量返回 409，数据库无新增记录', async () => {
    const name = `验收B-${runId}`;
    const material = await createMaterial(name);
    assertEqual(
      (await createMovement(loggerToken, {
        direction: 'in',
        occurredOn: today,
        materialId: material.id,
        quantity: '10',
        weightKg: '20',
      })).status,
      201,
      '前置入库',
    );
    const before = await listMovements(`keyword=${encodeURIComponent(name)}&pageSize=100`);

    const rejected = await createMovement(loggerToken, {
      direction: 'out',
      occurredOn: today,
      materialId: material.id,
      quantity: '11',
      weightKg: '5',
    });
    assertEqual(rejected.status, 409, '超量出库状态码');
    assertEqual(rejected.body.error.code, 'INSUFFICIENT_STOCK', '超量出库错误码');
    assertTrue(rejected.body.error.details.materialName === name, '409 未给出物料名');

    const after = await listMovements(`keyword=${encodeURIComponent(name)}&pageSize=100`);
    assertEqual(after.total, before.total, '409 后流水条数（应无新增）');
    const row = (await stockRows(name)).items.find((item) => item.materialId === material.id);
    assertEqual(dec(row.balanceQty), 10, '409 后结存数量不变');
  });

  // -------------------------------------------------------------------------
  // §9-3 改/删历史入库致负结存整单回滚；合法操作正常提交
  // -------------------------------------------------------------------------
  await check('§9-3', '改/删历史入库致负结存时回滚；合法修改正常提交', async () => {
    const name = `验收C-${runId}`;
    const material = await createMaterial(name);
    const inbound = await createMovement(loggerToken, {
      direction: 'in',
      occurredOn: yesterday,
      materialId: material.id,
      quantity: '10',
      weightKg: '20',
    });
    assertEqual(inbound.status, 201, '前置入库');
    const outbound = await createMovement(loggerToken, {
      direction: 'out',
      occurredOn: today,
      materialId: material.id,
      quantity: '9',
      weightKg: '18',
    });
    assertEqual(outbound.status, 201, '前置出库');

    const deleteRejected = await deleteMovement(inbound.body.data.id);
    assertEqual(deleteRejected.status, 409, '删除入库致负结存的状态码');
    const stillThere = await listMovements(`keyword=${encodeURIComponent(name)}&pageSize=100`);
    assertEqual(stillThere.total, 2, '回滚后流水条数');

    const patchRejected = await patchMovement(inbound.body.data.id, { quantity: '8' });
    assertEqual(patchRejected.status, 409, '改小入库致负结存的状态码');

    const patchOk = await patchMovement(outbound.body.data.id, { quantity: '8' });
    assertEqual(patchOk.status, 200, '合法修改出库数量');
    const row = (await stockRows(name)).items.find((item) => item.materialId === material.id);
    assertEqual(dec(row.balanceQty), 2, '合法修改后的结存');
  });

  // -------------------------------------------------------------------------
  // §9-4 两个并发出库共同超过库存时只过一个
  // -------------------------------------------------------------------------
  await check('§9-4', '两个并发出库超库存只允许一个提交', async () => {
    const name = `验收D-${runId}`;
    const material = await createMaterial(name);
    assertEqual(
      (await createMovement(loggerToken, {
        direction: 'in',
        occurredOn: today,
        materialId: material.id,
        quantity: '10',
        weightKg: '20',
      })).status,
      201,
      '前置入库',
    );

    const body = (quantity) => ({
      direction: 'out',
      occurredOn: today,
      materialId: material.id,
      quantity,
      weightKg: '5',
    });
    const [first, second] = await Promise.all([
      createMovement(loggerToken, body('6')),
      createMovement(loggerToken, body('6')),
    ]);
    const statuses = [first.status, second.status].sort();
    assertEqual(statuses.join(','), '201,409', '并发出库状态码组合');
    const row = (await stockRows(name)).items.find((item) => item.materialId === material.id);
    assertEqual(dec(row.balanceQty), 4, '并发出库后的结存');
  });

  // -------------------------------------------------------------------------
  // §9-5 修改记录导致物料分组变化时同时校验原分组与新分组
  // -------------------------------------------------------------------------
  await check('§9-5', '改物料时新旧分组同时校验', async () => {
    const oldName = `验收E1-${runId}`;
    const newName = `验收E2-${runId}`;
    const oldMaterial = await createMaterial(oldName);
    const newMaterial = await createMaterial(newName);

    const oldIn = await createMovement(loggerToken, {
      direction: 'in',
      occurredOn: today,
      materialId: oldMaterial.id,
      quantity: '10',
      weightKg: '20',
    });
    const oldOut = await createMovement(loggerToken, {
      direction: 'out',
      occurredOn: today,
      materialId: oldMaterial.id,
      quantity: '8',
      weightKg: '16',
    });
    assertEqual(oldIn.status, 201, '原分组入库');
    assertEqual(oldOut.status, 201, '原分组出库');

    const newIn = await createMovement(loggerToken, {
      direction: 'in',
      occurredOn: today,
      materialId: newMaterial.id,
      quantity: '5',
      weightKg: '10',
    });
    const newOut = await createMovement(loggerToken, {
      direction: 'out',
      occurredOn: today,
      materialId: newMaterial.id,
      quantity: '5',
      weightKg: '10',
    });
    assertEqual(newIn.status, 201, '新分组入库');
    assertEqual(newOut.status, 201, '新分组出库');

    // 把新分组唯一入库（5）挪到原分组：新分组结存变 -5，应回滚
    const rejected = await patchMovement(newIn.body.data.id, { materialId: oldMaterial.id });
    assertEqual(rejected.status, 409, '跨分组致新分组负结存的状态码');

    // 把原分组出库（8）挪到新分组：原分组 10、新分组 5-5-8=-8，应回滚
    const rejectedOld = await patchMovement(oldOut.body.data.id, { materialId: newMaterial.id });
    assertEqual(rejectedOld.status, 409, '跨分组致新分组负结存的另一种方向');

    // 先把新分组补到 20，再把原分组出库挪过去：两边都不为负 → 提交成功
    const topUp = await createMovement(loggerToken, {
      direction: 'in',
      occurredOn: today,
      materialId: newMaterial.id,
      quantity: '20',
      weightKg: '40',
    });
    assertEqual(topUp.status, 201, '新分组补货');
    const moved = await patchMovement(oldOut.body.data.id, { materialId: newMaterial.id });
    assertEqual(moved.status, 200, '合法跨分组修改');

    const oldStock = (await stockRows(oldName)).items.find((item) => item.materialId === oldMaterial.id);
    const newStock = (await stockRows(newName)).items.find((item) => item.materialId === newMaterial.id);
    assertEqual(dec(oldStock.balanceQty), 10, '原分组结存');
    assertEqual(dec(newStock.balanceQty), 12, '新分组结存');
  });

  // -------------------------------------------------------------------------
  // §9-6 手机端流水只读 403、未登录 401；桌面端 boss/admin 可写
  // -------------------------------------------------------------------------
  await check('§9-6', '手机端写 403、未登录 401', async () => {
    const name = `验收F-${runId}`;
    const material = await createMaterial(name);
    const created = await createMovement(loggerToken, {
      direction: 'in',
      occurredOn: today,
      materialId: material.id,
      quantity: '10',
      weightKg: '10',
    });
    assertEqual(created.status, 201, '前置入库');
    const id = created.body.data.id;

    const outBody = {
      direction: 'out',
      occurredOn: today,
      materialId: material.id,
      quantity: '1',
      weightKg: '1',
    };

    // 桌面端：老板（admin）隐含 movements:write，可正常写入
    const adminCreate = await client.request('POST', '/movements', {
      token: adminToken,
      body: outBody,
    });
    assertEqual(adminCreate.status, 201, '桌面端老板新增流水');

    const adminPatch = await client.request('PATCH', `/movements/${adminCreate.body.data.id}`, {
      token: adminToken,
      body: { quantity: '2' },
    });
    assertEqual(adminPatch.status, 200, '桌面端老板修改流水');
    const adminDelete = await client.request('DELETE', `/movements/${adminCreate.body.data.id}`, {
      token: adminToken,
    });
    assertEqual(adminDelete.status, 200, '桌面端老板删除流水');

    // 手机端：带 X-Client-Type: mobile 的写请求一律 403（流水严格只读）
    for (const [method, path, body] of [
      ['POST', '/movements', outBody],
      ['PATCH', `/movements/${id}`, { quantity: '3' }],
      ['DELETE', `/movements/${id}`, undefined],
    ]) {
      const mobileDenied = await client.request(method, path, {
        token: adminToken,
        headers: { 'X-Client-Type': 'mobile' },
        body,
      });
      assertEqual(mobileDenied.status, 403, `手机端 ${method} ${path}`);
    }

    const anonymousList = await client.request('GET', '/movements');
    assertEqual(anonymousList.status, 401, '未登录查流水');
    const anonymousCreate = await client.request('POST', '/movements', {
      body: { direction: 'in', occurredOn: today, materialId: material.id, quantity: '1', weightKg: '1' },
    });
    assertEqual(anonymousCreate.status, 401, '未登录新增流水');
  });

  // -------------------------------------------------------------------------
  // §9-7 筛选 / 分页 / 今日统计 / 结存与台账一致，软删排除
  // -------------------------------------------------------------------------
  await check('§9-7', '筛选、分页、今日统计、结存与台账一致；软删排除', async () => {
    const name = `验收G-${runId}`;
    const material = await createMaterial(name);
    for (const [index, day] of [today, today, today, today, yesterday].entries()) {
      const result = await createMovement(loggerToken, {
        direction: 'in',
        occurredOn: day,
        materialId: material.id,
        quantity: String(index + 1),
        weightKg: String((index + 1) * 2),
      });
      assertEqual(result.status, 201, `分页样本第 ${index + 1} 条`);
    }

    const firstPage = await listMovements(`keyword=${encodeURIComponent(name)}&pageSize=2&page=1`);
    assertEqual(firstPage.total, 5, '筛选总数');
    assertEqual(firstPage.items.length, 2, '第 1 页条数');
    const secondPage = await listMovements(`keyword=${encodeURIComponent(name)}&pageSize=2&page=2`);
    assertEqual(secondPage.items.length, 2, '第 2 页条数');
    const overlap = secondPage.items.filter((row) => firstPage.items.some((item) => item.id === row.id));
    assertEqual(overlap.length, 0, '分页出现重复记录');
    assertEqual(firstPage.items[0].occurredOn, today, '分页按日期倒序');

    const inOnly = await listMovements(`keyword=${encodeURIComponent(name)}&direction=in&pageSize=100`);
    assertEqual(inOnly.total, 5, '方向筛选（入库）');
    const outOnly = await listMovements(`keyword=${encodeURIComponent(name)}&direction=out&pageSize=100`);
    assertEqual(outOnly.total, 0, '方向筛选（出库）');

    const todayOnly = await listMovements(
      `keyword=${encodeURIComponent(name)}&from=${today}&to=${today}&pageSize=100`,
    );
    assertEqual(todayOnly.total, 4, '日期筛选（今日）');

    const statsBefore = (await client.request('GET', '/stats/today', { token: loggerToken })).body.data;
    const inRecord = await createMovement(loggerToken, {
      direction: 'in',
      occurredOn: today,
      materialId: material.id,
      quantity: '7',
      weightKg: '14',
    });
    const outRecord = await createMovement(loggerToken, {
      direction: 'out',
      occurredOn: today,
      materialId: material.id,
      quantity: '2',
      weightKg: '4',
    });
    assertEqual(inRecord.status, 201, '统计样本入库');
    assertEqual(outRecord.status, 201, '统计样本出库');
    const statsAfter = (await client.request('GET', '/stats/today', { token: loggerToken })).body.data;
    assertEqual(statsAfter.date, today, '今日统计日期');
    assertEqual(statsAfter.in.recordCount - statsBefore.in.recordCount, 1, '今日入库记录数增量');
    assertEqual(dec(statsAfter.in.quantity) - dec(statsBefore.in.quantity), 7, '今日入库数量增量');
    assertEqual(dec(statsAfter.in.weightKg) - dec(statsBefore.in.weightKg), 14, '今日入库重量增量');
    assertEqual(statsAfter.out.recordCount - statsBefore.out.recordCount, 1, '今日出库记录数增量');
    assertEqual(dec(statsAfter.out.quantity) - dec(statsBefore.out.quantity), 2, '今日出库数量增量');

    // 软删除：删除一条今日入库后，列表、分页总数、今日统计、结存同步减少
    const deleted = await deleteMovement(inRecord.body.data.id);
    assertEqual(deleted.status, 200, '软删除今日入库');
    const afterDelete = await listMovements(`keyword=${encodeURIComponent(name)}&pageSize=100`);
    assertTrue(
      afterDelete.items.every((row) => row.id !== inRecord.body.data.id),
      '软删记录仍出现在列表',
    );
    assertEqual(afterDelete.total, 6, '软删后列表总数');
    const statsDeleted = (await client.request('GET', '/stats/today', { token: loggerToken })).body.data;
    assertEqual(
      statsDeleted.in.recordCount - statsBefore.in.recordCount,
      0,
      '软删后今日入库记录数回到删除前',
    );

    // 结存与台账逐物料对账
    const stock = await stockRows(runId);
    const scriptMaterials = [...materialIds.entries()].filter(([key]) => key.includes(runId));
    const rowsById = new Map(stock.items.map((row) => [row.materialId, row]));
    for (const [materialName, materialId] of scriptMaterials) {
      const expected = expectedBalance(materialId);
      const profile = ledger.find((row) => row.materialId === materialId && !row.deleted);
      if (!profile) {
        assertTrue(!rowsById.has(materialId), `物料「${materialName}」无有效流水却出现在结存中`);
        continue;
      }
      const row = rowsById.get(materialId);
      assertTrue(row !== undefined, `结存缺少物料「${materialName}」`);
      assertEqual(dec(row.balanceQty), round3(expected.quantity), `物料「${materialName}」结存数量`);
      assertEqual(dec(row.balanceWeight), round3(expected.weightKg), `物料「${materialName}」结存重量`);
    }
  });

  // -------------------------------------------------------------------------
  // 物料单键：同名分组唯一 / 内联新建（logger）/ quick 方向 Top10
  // -------------------------------------------------------------------------
  await check('物料-唯一', '同名物料唯一（重复创建 400）', async () => {
    const name = `验收H-${runId}`;
    const first = await createMaterial(name);
    assertTrue(first.id !== undefined, '首次创建物料未返回 id');
    const duplicate = await client.request('POST', '/materials', { token: loggerToken, body: { name } });
    assertEqual(duplicate.status, 400, '重复物料状态码');
    const trimmed = await client.request('POST', '/materials', {
      token: loggerToken,
      body: { name: `  ${name}  ` },
    });
    assertEqual(trimmed.status, 400, '首尾空格视为同名');
  });

  await check('物料-内联新建', '录入员内联新建物料并可立即使用', async () => {
    const name = `验收I-内联-${runId}`;
    const material = await createMaterial(name);
    const movement = await createMovement(loggerToken, {
      direction: 'in',
      occurredOn: today,
      materialId: material.id,
      quantity: '1',
      weightKg: '1',
    });
    assertEqual(movement.status, 201, '内联新建后立即入库');
    assertEqual(movement.body.data.materialName, name, '快照名称');
  });

  await check('物料-Top10', 'quick 方向 Top10 按次数排序、上限 10 条、老板可读', async () => {
    const hotName = `验收J-热点-${runId}`;
    const coldName = `验收K-冷门-${runId}`;
    const hot = await createMaterial(hotName);
    const cold = await createMaterial(coldName);
    // 次数拉开差距：单次运行内其他物料最多 6 次入库，热点物料 15 次足以进入 Top10
    for (let index = 0; index < 15; index += 1) {
      const result = await createMovement(loggerToken, {
        direction: 'in',
        occurredOn: today,
        materialId: hot.id,
        quantity: '1',
        weightKg: '1',
      });
      assertEqual(result.status, 201, `热点样本第 ${index + 1} 条`);
    }
    assertEqual(
      (await createMovement(loggerToken, {
        direction: 'in',
        occurredOn: today,
        materialId: cold.id,
        quantity: '1',
        weightKg: '1',
      })).status,
      201,
      '冷门样本',
    );

    const quick = await client.request('GET', '/materials/quick?direction=in', { token: adminToken });
    assertEqual(quick.status, 200, 'quick 接口状态码');
    const ids = quick.body.data.items.map((item) => item.id);
    assertTrue(ids.length > 0 && ids.length <= 10, 'quick 返回条数不在 1~10');
    const hotIndex = ids.indexOf(hot.id);
    assertTrue(hotIndex >= 0, '入库最多的物料未进入 quick Top10');
    const coldIndex = ids.indexOf(cold.id);
    if (coldIndex >= 0) {
      assertTrue(hotIndex < coldIndex, 'quick 未按使用次数降序');
    }

    const invalid = await client.request('GET', '/materials/quick?direction=foo', { token: adminToken });
    assertEqual(invalid.status, 400, 'quick 非法 direction');
  });

  return { results, runId };
}

async function main() {
  const jsonIndex = process.argv.indexOf('--json');
  const reportPath = jsonIndex > 0 ? process.argv[jsonIndex + 1] : undefined;
  const config = readEnv(process.env);
  const { results, runId } = await runAcceptance(config, console.log);

  const failed = results.filter((row) => !row.ok);
  if (reportPath) {
    const { writeFile } = await import('node:fs/promises');
    await writeFile(
      reportPath,
      `${JSON.stringify({ runId, baseUrl: config.baseUrl, finishedAt: new Date().toISOString(), results }, null, 2)}\n`,
      'utf8',
    );
  }
  console.log('');
  console.log(`acceptance-e2e：运行编号 ${runId}，API ${config.baseUrl}`);
  console.log(`acceptance-e2e：通过 ${results.length - failed.length} 条，失败 ${failed.length} 条。`);
  if (failed.length > 0) {
    process.exitCode = 1;
  }
}

runCli(import.meta.url, 'acceptance-e2e', main);