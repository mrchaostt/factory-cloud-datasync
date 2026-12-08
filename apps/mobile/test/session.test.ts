import test from 'node:test';
import assert from 'node:assert/strict';
import { parseStoredSession, serializeSession } from '../src/lib/session';

const SESSION = {
  token: 'jwt-token',
  user: {
    id: 'u1',
    displayName: '李海燕',
    role: 'admin' as const,
    permissions: [],
  },
};

test('解析合法会话', () => {
  assert.deepEqual(parseStoredSession(serializeSession(SESSION)), SESSION);
});

test('解析老板会话并保留权限', () => {
  const boss = {
    token: 't',
    user: { id: 'u-boss', displayName: '陈老板', role: 'boss' as const, permissions: [] },
  };
  assert.deepEqual(parseStoredSession(serializeSession(boss)), boss);
});

test('拒绝空值与非法 JSON', () => {
  assert.equal(parseStoredSession(null), null);
  assert.equal(parseStoredSession(''), null);
  assert.equal(parseStoredSession('{broken'), null);
});

test('拒绝缺 token 或用户结构不合法的数据', () => {
  assert.equal(parseStoredSession(JSON.stringify({ user: SESSION.user })), null);
  assert.equal(parseStoredSession(JSON.stringify({ token: '', user: SESSION.user })), null);
  assert.equal(parseStoredSession(JSON.stringify({ token: 't', user: { id: 'u1' } })), null);
  assert.equal(
    parseStoredSession(JSON.stringify({ token: 't', user: { ...SESSION.user, role: 'owner' } })),
    null,
  );
});

test('旧缓存缺少 permissions 时归一化为空数组，非法权限码被丢弃', () => {
  const legacy = parseStoredSession(
    JSON.stringify({ token: 't', user: { id: 'u1', displayName: '张录入', role: 'logger' } }),
  );
  assert.deepEqual(legacy?.user.permissions, []);

  const dirty = parseStoredSession(
    JSON.stringify({
      token: 't',
      user: {
        id: 'u1',
        displayName: '张录入',
        role: 'logger',
        permissions: ['workers:manage', 'unknown:perm', 'movements:write'],
      },
    }),
  );
  assert.deepEqual(dirty?.user.permissions, ['movements:write', 'workers:manage']);
});

test('序列化只保留契约字段', () => {
  const raw = serializeSession({
    token: 't',
    user: { id: 'u1', displayName: '李海燕', role: 'admin', permissions: [], password: 'leak' } as never,
  });
  assert.deepEqual(JSON.parse(raw), {
    token: 't',
    user: { id: 'u1', displayName: '李海燕', role: 'admin', permissions: [] },
  });
});
