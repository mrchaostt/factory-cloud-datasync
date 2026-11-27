import test from 'node:test';
import assert from 'node:assert/strict';
import { ApiError } from '@factory-cloud-datasnyc/shared';
import { describeError, toApiError } from '../src/lib/apiError';

test('toApiError 原样保留 ApiError', () => {
  const error = new ApiError('TIMEOUT', '超时');
  assert.equal(toApiError(error), error);
});

test('toApiError 把未知异常归一为 INTERNAL_ERROR', () => {
  const error = toApiError(new Error('boom'));
  assert.equal(error.code, 'INTERNAL_ERROR');
  assert.equal(error.message, '发生未知错误，请稍后重试。');
});

test('401 提示重新登录', () => {
  const notice = describeError(new ApiError('UNAUTHORIZED', '登录已过期'));
  assert.equal(notice.title, '登录已过期');
  assert.equal(notice.action, 'relogin');
});

test('断网与超时可重试', () => {
  assert.deepEqual(describeError(new ApiError('NETWORK_ERROR', '断网')), {
    title: '网络不可用',
    message: '请检查网络后重试；手机端不做离线缓存。',
    action: 'retry',
  });
  const timeout = describeError(new ApiError('TIMEOUT', '超时'));
  assert.equal(timeout.title, '请求超时');
  assert.equal(timeout.action, 'retry');
});

test('403 只提示无权限，不提供重试', () => {
  const notice = describeError(new ApiError('FORBIDDEN', '无权限'));
  assert.equal(notice.title, '没有查看权限');
  assert.equal(notice.action, null);
});

test('其他服务端错误不暴露原始内部信息', () => {
  const notice = describeError(new ApiError('INTERNAL_ERROR', 'SQL 堆栈细节'));
  assert.equal(notice.title, '加载失败');
  assert.equal(notice.message, '服务暂时不可用，请稍后重试。');
});