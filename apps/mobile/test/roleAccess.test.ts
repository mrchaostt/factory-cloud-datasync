import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isAdminRole,
  isMobileAllowedRole,
  MOBILE_ROLE_DENIED_MESSAGE,
  MOBILE_ROLE_DENIED_TITLE,
} from '../src/lib/roleAccess';

test('手机端允许老板 boss 与管理员 admin 登录', () => {
  assert.equal(isAdminRole('boss'), true);
  assert.equal(isAdminRole('admin'), true);
  assert.equal(isAdminRole('logger'), false);
  assert.equal(isAdminRole('viewer'), false);
});

test('isMobileAllowedRole 与 isAdminRole 同口径', () => {
  assert.equal(isMobileAllowedRole, isAdminRole);
  assert.equal(isMobileAllowedRole('boss'), true);
  assert.equal(isMobileAllowedRole('admin'), true);
  assert.equal(isMobileAllowedRole('logger'), false);
});

test('拒绝登录文案明确老板与管理员两种角色', () => {
  assert.equal(MOBILE_ROLE_DENIED_TITLE, '仅限老板或管理员账号');
  assert.equal(MOBILE_ROLE_DENIED_MESSAGE, '手机端仅限老板或管理员账号（boss / admin）登录。');
});
