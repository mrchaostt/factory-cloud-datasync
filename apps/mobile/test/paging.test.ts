import test from 'node:test';
import assert from 'node:assert/strict';
import { ApiError } from '@factory-cloud-datasnyc/shared';
import {
  applyPage,
  beginLoad,
  createPagedState,
  failLoad,
  hasMore,
} from '../src/lib/paging';

interface Row {
  id: string;
}

const FIRST_PAGE = {
  items: [{ id: 'a' }, { id: 'b' }] as Row[],
  total: 3,
  page: 1,
  pageSize: 2,
};
const SECOND_PAGE = {
  items: [{ id: 'c' }] as Row[],
  total: 3,
  page: 2,
  pageSize: 2,
};

test('初始状态为第 1 页、无数据、无错误', () => {
  const state = createPagedState<Row>(20);
  assert.deepEqual(state.items, []);
  assert.equal(state.page, 1);
  assert.equal(state.pageSize, 20);
  assert.equal(state.loading, false);
  assert.equal(state.error, null);
  assert.equal(state.lastUpdatedAt, null);
});

test('首次加载清空旧列表并回到第 1 页', () => {
  const previous = applyPage(
    beginLoad(createPagedState<Row>(2), 'initial'),
    'initial',
    FIRST_PAGE,
    new Date(2026, 10, 27, 9, 0, 0),
  );
  const next = beginLoad(previous, 'initial');
  assert.equal(next.items.length, 0);
  assert.equal(next.total, 0);
  assert.equal(next.page, 1);
  assert.equal(next.loading, true);
  assert.equal(next.error, null);
});

test('刷新保留当前列表，成功后更新时间', () => {
  const loaded = applyPage(
    beginLoad(createPagedState<Row>(2), 'initial'),
    'initial',
    FIRST_PAGE,
    new Date(2026, 10, 27, 9, 0, 0),
  );
  const refreshing = beginLoad(loaded, 'refresh');
  assert.equal(refreshing.items.length, 2);
  assert.equal(refreshing.refreshing, true);
  assert.equal(refreshing.loading, false);

  const now = new Date(2026, 10, 27, 9, 5, 3);
  const next = applyPage(refreshing, 'refresh', SECOND_PAGE, now);
  assert.deepEqual(next.items, SECOND_PAGE.items);
  assert.equal(next.page, 2);
  assert.equal(next.total, 3);
  assert.equal(next.refreshing, false);
  assert.equal(next.lastUpdatedAt, now);
});

test('加载更多追加下一页并保留已有条目', () => {
  const loaded = applyPage(
    beginLoad(createPagedState<Row>(2), 'initial'),
    'initial',
    FIRST_PAGE,
    new Date(2026, 10, 27, 9, 0, 0),
  );
  const loadingMore = beginLoad(loaded, 'more');
  assert.equal(loadingMore.loadingMore, true);
  assert.equal(loadingMore.items.length, 2);

  const next = applyPage(loadingMore, 'more', SECOND_PAGE, new Date(2026, 10, 27, 9, 1, 0));
  assert.deepEqual(
    next.items.map((item) => item.id),
    ['a', 'b', 'c'],
  );
  assert.equal(next.page, 2);
  assert.equal(hasMore(next), false);
});

test('失败时清空加载标记、保留旧数据与错误', () => {
  const loaded = applyPage(
    beginLoad(createPagedState<Row>(2), 'initial'),
    'initial',
    FIRST_PAGE,
    new Date(2026, 10, 27, 9, 0, 0),
  );
  const failed = failLoad(loaded, new ApiError('NETWORK_ERROR', '断网'));
  assert.equal(failed.error?.code, 'NETWORK_ERROR');
  assert.equal(failed.loading, false);
  assert.equal(failed.refreshing, false);
  assert.equal(failed.loadingMore, false);
  assert.equal(failed.items.length, 2);
});

test('hasMore 按已显示条数与 total 比较', () => {
  const state = applyPage(
    beginLoad(createPagedState<Row>(2), 'initial'),
    'initial',
    FIRST_PAGE,
    new Date(2026, 10, 27, 9, 0, 0),
  );
  assert.equal(hasMore(state), true);
  assert.equal(hasMore({ ...state, items: state.items.slice(0, 3), total: 2 }), false);
});