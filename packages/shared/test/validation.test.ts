import assert from 'node:assert/strict';
import test from 'node:test';

import {
  DECIMAL_PATTERN,
  DESTINATION_MAX_LENGTH,
  DISPLAY_NAME_MAX_LENGTH,
  MATERIAL_NAME_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  USERNAME_MAX_LENGTH,
  WORKER_NAME_MAX_LENGTH,
  WORKER_PHONE_MAX_LENGTH,
  isDecimal,
  isDirection,
  isOccurredOn,
  isPositiveDecimal,
  isRole,
  isUuid,
  normalizeDestination,
  normalizeMaterialName,
  normalizePageParams,
  normalizeWorkerName,
  normalizeWorkerPhone,
  validateDestination,
  validateMaterialName,
  validateMovementBatchInput,
  validateMovementInput,
  validateMovementPatch,
  validatePassword,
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

test('工人姓名去首尾空格并限制非空、≤50', () => {
  assert.equal(normalizeWorkerName('  张三  '), '张三');
  assert.equal(validateWorkerName('  张三 '), null);
  assert.equal(validateWorkerName('   '), '工人姓名不能为空。');
  assert.equal(validateWorkerName('x'.repeat(51)), '工人姓名不能超过 50 个字符。');
  assert.equal(validateWorkerName(123), '工人姓名必须是字符串。');
});

test('isRole 只接受 admin / logger', () => {
  assert.equal(isRole('admin'), true);
  assert.equal(isRole('logger'), true);
  assert.equal(isRole('editor'), false);
  assert.equal(isRole('viewer'), false);
  assert.equal(isRole(''), false);
  assert.equal(isRole(null), false);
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

test('工人电话去首尾空格：null / undefined / 空串视为未填写，非空 1~30', () => {
  assert.equal(normalizeWorkerPhone('  13800138000  '), '13800138000');
  assert.equal(normalizeWorkerPhone('   '), '');
  assert.equal(validateWorkerPhone(null), null);
  assert.equal(validateWorkerPhone(undefined), null);
  assert.equal(validateWorkerPhone(''), null);
  assert.equal(validateWorkerPhone('   '), null);
  assert.equal(validateWorkerPhone('  13800138000 '), null);
  assert.equal(validateWorkerPhone('x'.repeat(31)), '工人电话号码不能超过 30 个字符。');
  assert.equal(validateWorkerPhone(123456), '工人电话号码必须是字符串。');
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