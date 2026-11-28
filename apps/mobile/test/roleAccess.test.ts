import test from 'node:test';
import assert from 'node:assert/strict';
import { isAdminRole, MOBILE_ROLE_DENIED_MESSAGE } from '../src/lib/roleAccess';

test('手机端只允许老板角色 admin', () => {
  assert.equal(isAdminRole('admin'), true);
  assert.equal(isAdminRole('logger'), false);
  assert.equal(isAdminRole('viewer'), false);
  assert.equal(MOBILE_ROLE_DENIED_MESSAGE, '手机端仅限老板账号（admin）登录。');
});
