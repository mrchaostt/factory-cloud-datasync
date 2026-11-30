import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isValidBusinessDate,
  shiftBusinessDate,
  todayInShanghai,
} from '../src/lib/businessDate';

test('todayInShanghai 按 UTC+8 取业务日，不受设备时区影响', () => {
  assert.equal(todayInShanghai(new Date('2026-11-30T15:59:59Z')), '2026-11-30');
  assert.equal(todayInShanghai(new Date('2026-11-30T16:00:00Z')), '2026-12-01');
  assert.equal(todayInShanghai(new Date('2026-12-31T16:00:00Z')), '2027-01-01');
});

test('isValidBusinessDate 拒绝格式错误与不存在的日期', () => {
  assert.equal(isValidBusinessDate('2026-11-30'), true);
  assert.equal(isValidBusinessDate('2024-02-29'), true);
  assert.equal(isValidBusinessDate('2026-02-29'), false);
  assert.equal(isValidBusinessDate('2026-02-30'), false);
  assert.equal(isValidBusinessDate('2026-13-01'), false);
  assert.equal(isValidBusinessDate('2026-1-01'), false);
  assert.equal(isValidBusinessDate(''), false);
});

test('shiftBusinessDate 跨月、跨年与闰日移动', () => {
  assert.equal(shiftBusinessDate('2026-11-30', 1), '2026-12-01');
  assert.equal(shiftBusinessDate('2026-12-31', 1), '2027-01-01');
  assert.equal(shiftBusinessDate('2026-03-01', -1), '2026-02-28');
  assert.equal(shiftBusinessDate('2024-03-01', -1), '2024-02-29');
  assert.equal(shiftBusinessDate('2026-01-01', -1), '2025-12-31');
});

test('shiftBusinessDate 对无效输入回落到上海当天', () => {
  assert.equal(shiftBusinessDate('2026-02-30', 1), todayInShanghai());
  assert.equal(shiftBusinessDate('not-a-date', -1), todayInShanghai());
});
