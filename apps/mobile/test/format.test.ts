import test from 'node:test';
import assert from 'node:assert/strict';
import {
  formatClock,
  formatDateFullCN,
  formatIsoTime,
  formatQuantity,
  formatShortDate,
} from '../src/lib/format';

test('formatClock 固定两位补零', () => {
  assert.equal(formatClock(new Date(2026, 10, 27, 9, 5, 3)), '09:05:03');
  assert.equal(formatClock(new Date(2026, 10, 27, 23, 59, 59)), '23:59:59');
});

test('formatIsoTime 解析服务端 ISO 时间，无效值返回空串', () => {
  const iso = new Date(2026, 10, 27, 9, 5, 3).toISOString();
  assert.equal(formatIsoTime(iso), '09:05:03');
  assert.equal(formatIsoTime('not-a-date'), '');
});

test('formatShortDate 只截取 YYYY-MM-DD', () => {
  assert.equal(formatShortDate('2026-11-27'), '11-27');
  assert.equal(formatShortDate('2026/11/27'), '2026/11/27');
});

test('formatDateFullCN 输出中文完整日期与星期', () => {
  assert.equal(formatDateFullCN(new Date(2026, 10, 27)), '2026年11月27日 星期五');
});

test('formatQuantity 整数去尾零，非零小数仅去末尾多余 0', () => {
  assert.equal(formatQuantity('120.000'), '120');
  assert.equal(formatQuantity('0.000'), '0');
  assert.equal(formatQuantity('-0.000'), '0');
  assert.equal(formatQuantity('12.500'), '12.5');
  assert.equal(formatQuantity('12.050'), '12.05');
  assert.equal(formatQuantity('12.125'), '12.125');
  assert.equal(formatQuantity('42'), '42');
  assert.equal(formatQuantity('—'), '—');
});