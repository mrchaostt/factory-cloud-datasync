import assert from 'node:assert/strict';
import test from 'node:test';

import {
  ALL_PERMISSIONS,
  DECIMAL_PATTERN,
  DEFAULT_LOGGER_PERMISSIONS,
  DESTINATION_MAX_LENGTH,
  DISPLAY_NAME_MAX_LENGTH,
  MATERIAL_NAME_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  USERNAME_MAX_LENGTH,
  WORKER_NAME_MAX_LENGTH,
  WORKER_PHONE_MAX_LENGTH,
  canEditDisplayName,
  canManageAccount,
  canResetUserPassword,
  hasPermission,
  isAssignableRole,
  isBossRole,
  isDecimal,
  isDirection,
  isManagerRole,
  isOccurredOn,
  isPermission,
  isPositiveDecimal,
  isRole,
  isUuid,
  normalizeDestination,
  normalizeMaterialName,
  normalizePageParams,
  normalizePermissions,
  normalizeWorkerName,
  normalizeWorkerPhone,
  validateDestination,
  validateMaterialName,
  validateMovementBatchInput,
  validateMovementInput,
  validateMovementPatch,
  validatePassword,
  validatePermissions,
  validateWorkerName,
  validateWorkerPhone,
} from '../src/index.js';

test('DECIMAL_PATTERN 接受 1~15 位整数与最多 3 位小数', () => {
  for (const value of ['1', '0', '12.500', '999999999999999', '0.001', '123456789012345.999']) {
    assert.equal(DECIMAL_PATTERN.test(value), true, value);
  }
});

test('DECIMAL_PATTERN 拒绝负数、科学计数、超长与超 3 位小数', () => {
  for (const value of ['-1', '+1', '1e3', '12.5000', '.5', '1.', '1234567890123456', '1,000', '']) {
    assert.equal(DECIMAL_PATTERN.test(value), false, value);
  }
});

test('isDecimal 仅接受字符串', () => {
  assert.equal(isDecimal('12.500'), true);
  assert.equal(isDecimal(12.5), false);
  assert.equal(isDecimal(null), false);
  assert.equal(isDecimal(undefined), false);
});

test('isPositiveDecimal 精确判断 > 0', () => {
  assert.equal(isPositiveDecimal('0.001'), true);
  assert.equal(isPositiveDecimal('0.000'), false);
  assert.equal(isPositiveDecimal('0'), false);
  assert.equal(isPositiveDecimal('1.000'), true);
  assert.equal(isPositiveDecimal('0.0000001'), false);
});

test('isDirection 只接受 in / out', () => {
  assert.equal(isDirection('in'), true);
  assert.equal(isDirection('out'), true);
  assert.equal(isDirection('IN'), false);
  assert.equal(isDirection(''), false);
});

test('isOccurredOn 校验格式与真实日期', () => {
  assert.equal(isOccurredOn('2026-11-27'), true);
  assert.equal(isOccurredOn('2024-02-29'), true);
  assert.equal(isOccurredOn('2026-02-30'), false);
  assert.equal(isOccurredOn('2026-13-01'), false);
  assert.equal(isOccurredOn('2026-1-1'), false);
  assert.equal(isOccurredOn('20261127'), false);
});

test('isUuid 校验小写与大写十六进制', () => {
  assert.equal(isUuid('8f1b6c2e-2d6a-4f0e-9d6c-2f7a1b3c4d5e'), true);
  assert.equal(isUuid('8F1B6C2E-2D6A-4F0E-9D6C-2F7A1B3C4D5E'), true);
  assert.equal(isUuid('not-a-uuid'), false);
});

test('物料名称去首尾空格并限制非空、≤100', () => {
  assert.equal(normalizeMaterialName('  钢丝2.0  '), '钢丝2.0');
  assert.equal(validateMaterialName('  钢丝2.0 '), null);
  assert.equal(validateMaterialName('   '), '物料名称不能为空。');
  assert.equal(validateMaterialName('x'.repeat(101)), '物料名称不能超过 100 个字符。');
  assert.equal(validateMaterialName(123), '物料名称必须是字符串。');
});

test('分页默认 page=1/pageSize=20，越界裁剪到 1~100', () => {
  assert.deepEqual(normalizePageParams(), { page: 1, pageSize: 20 });
  assert.deepEqual(normalizePageParams({ page: 0, pageSize: 0 }), { page: 1, pageSize: 1 });
  assert.deepEqual(normalizePageParams({ page: -3, pageSize: 999 }), { page: 1, pageSize: 100 });
  assert.deepEqual(normalizePageParams({ page: 2.9, pageSize: 6.8 }), { page: 2, pageSize: 6 });
});

test('validateMovementInput 一次返回全部字段问题', () => {
  const issues = validateMovementInput({});
  assert.deepEqual(
    issues.map((issue) => issue.field),
    ['direction', 'occurredOn', 'materialId', 'quantity', 'weightKg'],
  );

  const valid = validateMovementInput({
    direction: 'out',
    occurredOn: '2026-11-27',
    materialId: '8f1b6c2e-2d6a-4f0e-9d6c-2f7a1b3c4d5e',
    quantity: '10.000',
    weightKg: '20.500',
  });
  assert.deepEqual(valid, []);
});

test('validateMovementInput 拒绝 <= 0 与非法小数', () => {
  const base = {
    direction: 'in' as const,
    occurredOn: '2026-11-27',
    materialId: '8f1b6c2e-2d6a-4f0e-9d6c-2f7a1b3c4d5e',
    quantity: '0.000',
    weightKg: '1.2345',
  };
  assert.deepEqual(
    validateMovementInput(base).map((issue) => issue.field),
    ['quantity', 'weightKg'],
  );
});

test('validateMovementPatch 要求至少一个业务字段', () => {
  assert.deepEqual(
    validateMovementPatch({}).map((issue) => issue.field),
    ['body'],
  );
  assert.deepEqual(validateMovementPatch({ quantity: '1.000' }), []);
  assert.deepEqual(
    validateMovementPatch({ quantity: '0' }).map((issue) => issue.field),
    ['quantity'],
  );
});

test('职工姓名去首尾空格并限制非空、≤50', () => {
  assert.equal(normalizeWorkerName('  张三  '), '张三');
  assert.equal(validateWorkerName('  张三 '), null);
  assert.equal(validateWorkerName('   '), '职工姓名不能为空。');
  assert.equal(validateWorkerName('x'.repeat(51)), '职工姓名不能超过 50 个字符。');
  assert.equal(validateWorkerName(123), '职工姓名必须是字符串。');
});

test('isRole 只接受 boss / admin / logger', () => {
  assert.equal(isRole('boss'), true);
  assert.equal(isRole('admin'), true);
  assert.equal(isRole('logger'), true);
  assert.equal(isRole('editor'), false);
  assert.equal(isRole('viewer'), false);
  assert.equal(isRole('BOSS'), false);
  assert.equal(isRole(''), false);
  assert.equal(isRole(null), false);
  assert.equal(isRole(undefined), false);
  assert.equal(isRole(1), false);
});

test('isAssignableRole 只接受可分配的 admin / logger', () => {
  assert.equal(isAssignableRole('admin'), true);
  assert.equal(isAssignableRole('logger'), true);
  assert.equal(isAssignableRole('boss'), false);
  assert.equal(isAssignableRole('editor'), false);
  assert.equal(isAssignableRole(null), false);
  assert.equal(isAssignableRole(undefined), false);
});

test('isPermission 只接受已定义的权限码', () => {
  for (const permission of ALL_PERMISSIONS) {
    assert.equal(isPermission(permission), true, permission);
  }
  assert.equal(isPermission('movements:read'), false);
  assert.equal(isPermission('MOVEMENTS:WRITE'), false);
  assert.equal(isPermission(''), false);
  assert.equal(isPermission(null), false);
  assert.equal(isPermission(undefined), false);
});

test('ALL_PERMISSIONS 与 DEFAULT_LOGGER_PERMISSIONS 口径固定', () => {
  assert.deepEqual([...ALL_PERMISSIONS], ['movements:write', 'workers:manage']);
  assert.deepEqual([...DEFAULT_LOGGER_PERMISSIONS], ['movements:write']);
  for (const permission of DEFAULT_LOGGER_PERMISSIONS) {
    assert.equal(ALL_PERMISSIONS.includes(permission), true, permission);
  }
});

test('isBossRole / isManagerRole 判定角色层级', () => {
  assert.equal(isBossRole('boss'), true);
  assert.equal(isBossRole('admin'), false);
  assert.equal(isBossRole('logger'), false);
  assert.equal(isBossRole(null), false);
  assert.equal(isBossRole(undefined), false);

  assert.equal(isManagerRole('boss'), true);
  assert.equal(isManagerRole('admin'), true);
  assert.equal(isManagerRole('logger'), false);
  assert.equal(isManagerRole(''), false);
  assert.equal(isManagerRole(null), false);
  assert.equal(isManagerRole(undefined), false);
});

test('normalizePermissions 过滤非法值、去重并按规范顺序输出', () => {
  assert.deepEqual(normalizePermissions(['workers:manage', 'movements:write']), [
    'movements:write',
    'workers:manage',
  ]);
  assert.deepEqual(normalizePermissions(['movements:write', 'movements:write']), [
    'movements:write',
  ]);
  assert.deepEqual(normalizePermissions(['workers:manage', 'bogus']), ['workers:manage']);
  assert.deepEqual(normalizePermissions([]), []);
  assert.deepEqual(normalizePermissions(null), []);
  assert.deepEqual(normalizePermissions(undefined), []);
  assert.deepEqual(normalizePermissions('movements:write'), []);
  assert.deepEqual(normalizePermissions({ 0: 'movements:write' }), []);
  assert.deepEqual(normalizePermissions([1, null, 'workers:manage']), ['workers:manage']);
});

test('validatePermissions 要求合法权限码数组', () => {
  assert.equal(validatePermissions([]), null);
  assert.equal(validatePermissions(['movements:write']), null);
  assert.equal(validatePermissions(['workers:manage', 'movements:write']), null);
  assert.equal(validatePermissions(null), '权限必须是数组。');
  assert.equal(validatePermissions(undefined), '权限必须是数组。');
  assert.equal(validatePermissions('movements:write'), '权限必须是数组。');
  assert.equal(validatePermissions(['movements:read']), '权限只能是 movements:write 或 workers:manage。');
  assert.equal(validatePermissions(['movements:write', 1]), '权限只能是 movements:write 或 workers:manage。');
});

test('hasPermission：boss / admin 拥有全部权限，logger 按授予判定', () => {
  assert.equal(hasPermission(null, 'movements:write'), false);
  assert.equal(hasPermission(undefined, 'movements:write'), false);

  for (const role of ['boss', 'admin'] as const) {
    assert.equal(hasPermission({ role }, 'movements:write'), true, role);
    assert.equal(hasPermission({ role, permissions: [] }, 'workers:manage'), true, role);
  }

  assert.equal(hasPermission({ role: 'logger', permissions: ['movements:write'] }, 'movements:write'), true);
  assert.equal(hasPermission({ role: 'logger', permissions: ['movements:write'] }, 'workers:manage'), false);
  assert.equal(hasPermission({ role: 'logger', permissions: ['workers:manage'] }, 'movements:write'), false);
  assert.equal(hasPermission({ role: 'logger', permissions: [] }, 'movements:write'), false);
  assert.equal(hasPermission({ role: 'logger' }, 'movements:write'), false);
});

test('canManageAccount：不可操作自己与 boss，boss > admin > logger', () => {
  const boss = { id: 'u-boss', role: 'boss' as const };
  const admin = { id: 'u-admin', role: 'admin' as const };
  const otherAdmin = { id: 'u-admin-2', role: 'admin' as const };
  const logger = { id: 'u-logger', role: 'logger' as const };

  assert.equal(canManageAccount(null, logger), false);
  assert.equal(canManageAccount(undefined, logger), false);

  // 任何人都不能管理自己
  assert.equal(canManageAccount(boss, boss), false);
  assert.equal(canManageAccount(admin, admin), false);
  assert.equal(canManageAccount(logger, logger), false);

  // 任何人都不能管理 boss
  assert.equal(canManageAccount(admin, boss), false);
  assert.equal(canManageAccount(logger, boss), false);

  // boss 可管理 admin / logger，包括其他 admin
  assert.equal(canManageAccount(boss, admin), true);
  assert.equal(canManageAccount(boss, otherAdmin), true);
  assert.equal(canManageAccount(boss, logger), true);

  // admin 仅可管理 logger
  assert.equal(canManageAccount(admin, logger), true);
  assert.equal(canManageAccount(admin, otherAdmin), false);

  // logger 不能管理任何人
  assert.equal(canManageAccount(logger, admin), false);
  assert.equal(canManageAccount(logger, boss), false);
});

test('canEditDisplayName：管理角色可改自己，改他人复用账号管理权', () => {
  const boss = { id: 'u-boss', role: 'boss' as const };
  const admin = { id: 'u-admin', role: 'admin' as const };
  const logger = { id: 'u-logger', role: 'logger' as const };

  assert.equal(canEditDisplayName(null, logger), false);
  assert.equal(canEditDisplayName(undefined, admin), false);
  assert.equal(canEditDisplayName(logger, logger), false);

  // 管理角色可改自己的展示名
  assert.equal(canEditDisplayName(boss, boss), true);
  assert.equal(canEditDisplayName(admin, admin), true);

  // 改他人展示名与账号管理权一致
  assert.equal(canEditDisplayName(boss, admin), true);
  assert.equal(canEditDisplayName(boss, logger), true);
  assert.equal(canEditDisplayName(admin, logger), true);
  assert.equal(canEditDisplayName(admin, boss), false);
  assert.equal(canEditDisplayName(logger, boss), false);
});

test('canResetUserPassword：boss 可重置自己/管理员/录入员，admin 可重置自己/录入员', () => {
  const boss = { id: 'u-boss', role: 'boss' as const };
  const admin = { id: 'u-admin', role: 'admin' as const };
  const otherAdmin = { id: 'u-admin-2', role: 'admin' as const };
  const logger = { id: 'u-logger', role: 'logger' as const };

  assert.equal(canResetUserPassword(null, logger), false);
  assert.equal(canResetUserPassword(undefined, boss), false);
  assert.equal(canResetUserPassword(logger, logger), false);

  assert.equal(canResetUserPassword(boss, boss), true);
  assert.equal(canResetUserPassword(boss, admin), true);
  assert.equal(canResetUserPassword(boss, logger), true);

  assert.equal(canResetUserPassword(admin, admin), true);
  assert.equal(canResetUserPassword(admin, logger), true);
  assert.equal(canResetUserPassword(admin, boss), false);
  assert.equal(canResetUserPassword(admin, otherAdmin), false);
});

test('validateMovementInput 可选校验 workerId，requireWorker 时必填', () => {
  const base = {
    direction: 'out' as const,
    occurredOn: '2026-11-28',
    materialId: '8f1b6c2e-2d6a-4f0e-9d6c-2f7a1b3c4d5e',
    quantity: '10.000',
    weightKg: '20.500',
  };
  const workerId = '1f6a2c3d-4b5e-4a7b-8c9d-0e1f2a3b4c5d';

  // 默认不要求工人，兼容一期历史流水
  assert.deepEqual(validateMovementInput(base), []);
  assert.deepEqual(validateMovementInput({ ...base, workerId: null }), []);
  assert.deepEqual(validateMovementInput({ ...base, workerId: '' }), []);
  assert.deepEqual(validateMovementInput({ ...base, workerId }), []);
  assert.deepEqual(
    validateMovementInput({ ...base, workerId: 'not-a-uuid' }).map((issue) => issue.field),
    ['workerId'],
  );

  // 第二期新增录入要求必填
  assert.deepEqual(
    validateMovementInput(base, { requireWorker: true }).map((issue) => issue.field),
    ['workerId'],
  );
  assert.deepEqual(validateMovementInput({ ...base, workerId }, { requireWorker: true }), []);
});

test('validateMovementPatch 允许仅提交 workerId，null 表示清空', () => {
  const workerId = '1f6a2c3d-4b5e-4a7b-8c9d-0e1f2a3b4c5d';
  assert.deepEqual(validateMovementPatch({ workerId }), []);
  assert.deepEqual(validateMovementPatch({ workerId: null }), []);
  assert.deepEqual(
    validateMovementPatch({ workerId: 'bad' }).map((issue) => issue.field),
    ['workerId'],
  );
});

test('validateMovementBatchInput 校验整批方向、日期、工人与逐条规格', () => {
  const workerId = '1f6a2c3d-4b5e-4a7b-8c9d-0e1f2a3b4c5d';
  const materialId = '8f1b6c2e-2d6a-4f0e-9d6c-2f7a1b3c4d5e';
  const valid = {
    direction: 'in',
    occurredOn: '2026-11-28',
    workerId,
    items: [
      { materialId, quantity: '10.000', weightKg: '20.500' },
      { materialId: '2a7b3c4d-5e6f-4a8b-9c0d-1e2f3a4b5c6d', quantity: '1.000', weightKg: '2.000' },
    ],
  };
  assert.deepEqual(validateMovementBatchInput(valid), []);

  assert.deepEqual(
    validateMovementBatchInput({}).map((issue) => issue.field),
    ['direction', 'occurredOn', 'workerId', 'items'],
  );
  assert.deepEqual(
    validateMovementBatchInput({ ...valid, items: [] }).map((issue) => issue.field),
    ['items'],
  );
  assert.deepEqual(
    validateMovementBatchInput({ ...valid, workerId: 'bad' }).map((issue) => issue.field),
    ['workerId'],
  );

  const badItems = validateMovementBatchInput({
    ...valid,
    items: [{ materialId: 'bad', quantity: '0.000', weightKg: '1.2345' }],
  });
  assert.deepEqual(
    badItems.map((issue) => issue.field),
    ['items[0].materialId', 'items[0].quantity', 'items[0].weightKg'],
  );
  assert.equal(badItems[1]?.message, '第 1 条数量必须大于 0。');
  assert.equal(badItems[2]?.message, '第 1 条重量必须是十进制字符串，最多 3 位小数。');
});

test('validatePassword 与脚本口径一致：至少 6 位、不 trim', () => {
  assert.equal(validatePassword('12345'), '密码至少 6 位。');
  assert.equal(validatePassword('123456'), null);
  assert.equal(validatePassword('      '), null);
  assert.equal(validatePassword(''), '密码至少 6 位。');
  assert.equal(validatePassword(123456), '密码必须是字符串。');
});

test('职工电话去首尾空格：null / undefined / 空串视为未填写，非空 1~30', () => {
  assert.equal(normalizeWorkerPhone('  13800138000  '), '13800138000');
  assert.equal(normalizeWorkerPhone('   '), '');
  assert.equal(validateWorkerPhone(null), null);
  assert.equal(validateWorkerPhone(undefined), null);
  assert.equal(validateWorkerPhone(''), null);
  assert.equal(validateWorkerPhone('   '), null);
  assert.equal(validateWorkerPhone('  13800138000 '), null);
  assert.equal(validateWorkerPhone('x'.repeat(31)), '职工电话号码不能超过 30 个字符。');
  assert.equal(validateWorkerPhone(123456), '职工电话号码必须是字符串。');
});

test('第三期契约常量与数据库/脚本口径一致', () => {
  assert.equal(WORKER_NAME_MAX_LENGTH, 50);
  assert.equal(WORKER_PHONE_MAX_LENGTH, 30);
  assert.equal(DESTINATION_MAX_LENGTH, 100);
  assert.equal(USERNAME_MAX_LENGTH, 50);
  assert.equal(DISPLAY_NAME_MAX_LENGTH, 50);
  assert.equal(PASSWORD_MIN_LENGTH, 6);
  assert.equal(MATERIAL_NAME_MAX_LENGTH, 100);
});

test('出库去向去首尾空格：选填可空，非空限 ≤100', () => {
  assert.equal(normalizeDestination('  XX公司  '), 'XX公司');
  assert.equal(validateDestination('  XX公司 '), null);
  assert.equal(validateDestination('   '), null);
  assert.equal(validateDestination(null), null);
  assert.equal(validateDestination(undefined), null);
  assert.equal(validateDestination('x'.repeat(101)), '出库去向不能超过 100 个字符。');
  assert.equal(validateDestination(123), '出库去向必须是字符串。');
});

test('validateMovementInput / Patch / Batch 支持 destination 选填与长度校验', () => {
  const materialId = '8f1b6c2e-2d6a-4f0e-9d6c-2f7a1b3c4d5e';
  const baseOut = {
    direction: 'out' as const,
    occurredOn: '2026-11-28',
    materialId,
    quantity: '5.000',
    weightKg: '10.000',
  };

  // 默认去向可空
  assert.deepEqual(validateMovementInput(baseOut), []);
  assert.deepEqual(validateMovementInput({ ...baseOut, destination: '' }), []);
  assert.deepEqual(validateMovementInput({ ...baseOut, destination: '   ' }), []);
  assert.deepEqual(validateMovementInput({ ...baseOut, destination: null }), []);
  assert.deepEqual(
    validateMovementInput(baseOut, { requireDestination: true }).map((issue) => issue.field),
    ['destination'],
  );
  assert.deepEqual(
    validateMovementInput({ ...baseOut, destination: '   ' }, { requireDestination: true }).map(
      (issue) => issue.field,
    ),
    ['destination'],
  );
  assert.deepEqual(
    validateMovementInput({ ...baseOut, destination: '  XX公司  ' }, { requireDestination: true }),
    [],
  );

  assert.deepEqual(validateMovementPatch({ destination: '张总' }), []);
  assert.deepEqual(validateMovementPatch({ destination: null }), []);
  assert.deepEqual(validateMovementPatch({ destination: '' }), []);
  assert.deepEqual(
    validateMovementPatch({ destination: 'x'.repeat(101) }).map((issue) => issue.field),
    ['destination'],
  );

  const batchOutValid = {
    direction: 'out',
    occurredOn: '2026-11-28',
    destination: 'XX公司',
    items: [{ materialId, quantity: '2.000', weightKg: '4.000' }],
  };
  assert.deepEqual(validateMovementBatchInput(batchOutValid), []);
  assert.deepEqual(validateMovementBatchInput({ ...batchOutValid, destination: '' }), []);
  assert.deepEqual(validateMovementBatchInput({ ...batchOutValid, destination: null }), []);
  assert.deepEqual(
    validateMovementBatchInput({ ...batchOutValid, destination: 'x'.repeat(101) }).map(
      (issue) => issue.field,
    ),
    ['destination'],
  );
});