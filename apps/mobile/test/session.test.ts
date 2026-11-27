import test from 'node:test';
import assert from 'node:assert/strict';
import { parseStoredSession, serializeSession } from '../src/lib/session';

const SESSION = {
  token: 'jwt-token',
  user: { id: 'u1', displayName: '李海燕', role: 'viewer' as const },
};

test('解析合法会话', () => {
  assert.deepEqual(parseStoredSession(serializeSession(SESSION)), SESSION);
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

test('序列化只保留契约字段', () => {
  const raw = serializeSession({
    token: 't',
    user: { id: 'u1', displayName: '李海燕', role: 'viewer', password: 'leak' } as never,
  });
  assert.deepEqual(JSON.parse(raw), {
    token: 't',
    user: { id: 'u1', displayName: '李海燕', role: 'viewer' },
  });
});