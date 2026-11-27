import test from 'node:test';
import assert from 'node:assert/strict';
import { refreshStampText } from '../src/lib/refresh';

test('刷新中优先显示刷新中', () => {
  const at = new Date(2026, 10, 27, 9, 5, 3);
  assert.equal(refreshStampText(at, true, false), '刷新中…');
  assert.equal(refreshStampText(at, true, true), '刷新中…');
});

test('刷新失败且不在刷新中时显示刷新失败', () => {
  assert.equal(refreshStampText(new Date(2026, 10, 27, 9, 5, 3), false, true), '刷新失败');
});

test('成功时显示最后刷新时间', () => {
  assert.equal(
    refreshStampText(new Date(2026, 10, 27, 9, 5, 3), false, false),
    '最后刷新 09:05:03',
  );
});

test('从未成功过时显示占位符', () => {
  assert.equal(refreshStampText(null, false, false), '最后刷新 —');
});