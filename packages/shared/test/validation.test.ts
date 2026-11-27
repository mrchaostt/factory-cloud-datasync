import assert from 'node:assert/strict';
import test from 'node:test';

import {
  DECIMAL_PATTERN,
  isDecimal,
  isDirection,
  isOccurredOn,
  isPositiveDecimal,
  isUuid,
  normalizeMaterialName,
  normalizePageParams,
  validateMaterialName,
  validateMovementInput,
  validateMovementPatch,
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