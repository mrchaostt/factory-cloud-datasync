import test from 'node:test';
import assert from 'node:assert/strict';
import { isViewerRole, MOBILE_ROLE_DENIED_MESSAGE } from '../src/lib/roleAccess';

test('手机端只允许老板角色 viewer', () => {
  assert.equal(isViewerRole('viewer'), true);
  assert.equal(isViewerRole('editor'), false);
  assert.equal(isViewerRole('owner'), false);
  assert.equal(MOBILE_ROLE_DENIED_MESSAGE, '手机端仅限老板账号（viewer）登录。');
});
