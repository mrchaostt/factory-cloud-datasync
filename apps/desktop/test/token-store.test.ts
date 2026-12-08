// @vitest-environment node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SessionStore, normalizeSessionPermissions, type SafeStorageLike } from '../electron/token-store';

class FakeEncryption implements SafeStorageLike {
  available = true;
  reEncrypt = false;
  encryptCalls = 0;

  async isAsyncEncryptionAvailable(): Promise<boolean> {
    return this.available;
  }

  async encryptStringAsync(plainText: string): Promise<Buffer> {
    this.encryptCalls += 1;
    return Buffer.from(`${this.encryptCalls}:${Buffer.from(plainText, 'utf8').toString('base64')}`, 'utf8');
  }

  async decryptStringAsync(encrypted: Buffer): Promise<{ result: string; shouldReEncrypt: boolean }> {
    const text = encrypted.toString('utf8');
    const payload = text.slice(text.indexOf(':') + 1);
    const decoded = Buffer.from(payload, 'base64').toString('utf8');
    if (!decoded.includes('"token"')) {
      throw new Error('bad ciphertext');
    }
    return { result: decoded, shouldReEncrypt: this.reEncrypt };
  }
}

/** 可控延迟的加密：每个 encryptStringAsync 都等待用例手动放行 */
class GatedEncryption extends FakeEncryption {
  gates: Array<() => void> = [];

  override async encryptStringAsync(plainText: string): Promise<Buffer> {
    await new Promise<void>((resolve) => {
      this.gates.push(resolve);
    });
    return super.encryptStringAsync(plainText);
  }
}

const dirs: string[] = [];

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'desktop-session-'));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  while (dirs.length) {
    const dir = dirs.pop();
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('SessionStore（safeStorage）', () => {
  it('可用时加密落盘并可读回，盘上不出现明文 token', async () => {
    const file = path.join(tempDir(), 'session.bin');
    const store = new SessionStore(file, new FakeEncryption());
    const session = {
      token: 'secret-token-value',
      user: { id: 'u-1', displayName: '王建国', role: 'logger' as const, permissions: [] }
    };

    await expect(store.save(session)).resolves.toBe(true);
    const raw = fs.readFileSync(file, 'utf8');
    expect(raw).not.toContain('secret-token-value');
    expect(raw).not.toContain('王建国');

    await expect(store.load()).resolves.toEqual(session);
    store.clear();
    await expect(store.load()).resolves.toBeNull();
  });

  it('safeStorage 不可用：拒绝落盘，磁盘上不留文件，load 返回空', async () => {
    const dir = tempDir();
    const file = path.join(dir, 'session.bin');
    const encryption = new FakeEncryption();
    encryption.available = false;
    const store = new SessionStore(file, encryption);
    const session = {
      token: 'token',
      user: { id: 'u-1', displayName: '王建国', role: 'admin' as const, permissions: [] }
    };

    await expect(store.isEncryptionAvailable()).resolves.toBe(false);
    await expect(store.save(session)).resolves.toBe(false);
    expect(fs.existsSync(file)).toBe(false);
    await expect(store.load()).resolves.toBeNull();
  });

  it('密钥轮换（shouldReEncrypt）时用新密钥重写', async () => {
    const file = path.join(tempDir(), 'session.bin');
    const encryption = new FakeEncryption();
    encryption.reEncrypt = true;
    const store = new SessionStore(file, encryption);
    const session = {
      token: 'rotate-token',
      user: { id: 'u-1', displayName: '王建国', role: 'logger' as const, permissions: [] }
    };
    await store.save(session);
    await store.load();
    expect(fs.existsSync(file)).toBe(true);
    expect(encryption.encryptCalls).toBe(2);
  });

  it('密文损坏或内容非法时返回空，不抛异常', async () => {
    const file = path.join(tempDir(), 'session.bin');
    fs.writeFileSync(file, Buffer.from('not-encrypted'));
    const store = new SessionStore(file, new FakeEncryption());
    await expect(store.load()).resolves.toBeNull();

    const tampered = path.join(tempDir(), 'session.bin');
    fs.writeFileSync(tampered, Buffer.from('enc:{"token":"t"}'));
    await expect(new SessionStore(tampered, new FakeEncryption()).load()).resolves.toBeNull();
  });

  it('接受 boss 角色并可读回；旧版缺少 permissions 时按角色补默认值', async () => {
    const file = path.join(tempDir(), 'session.bin');
    const store = new SessionStore(file, new FakeEncryption());
    const boss = {
      token: 'boss-token',
      user: { id: 'u-boss', displayName: '陈老板', role: 'boss' as const, permissions: [] }
    };
    await expect(store.save(boss)).resolves.toBe(true);
    await expect(store.load()).resolves.toEqual(boss);

    // 旧版本落盘没有 permissions 字段：logger 按数据库迁移口径补默认「流水写入」
    const legacyFile = path.join(tempDir(), 'legacy.bin');
    const legacyWrite = new SessionStore(legacyFile, new FakeEncryption());
    await legacyWrite.save({
      token: 'legacy-token',
      // 模拟历史数据：绕过类型直接写入缺字段的会话
      user: { id: 'u-1', displayName: '王建国', role: 'logger' } as never
    });
    await expect(legacyWrite.load()).resolves.toEqual({
      token: 'legacy-token',
      user: {
        id: 'u-1',
        displayName: '王建国',
        role: 'logger',
        permissions: ['movements:write']
      }
    });
  });

  it('缺少 permissions 的历史会话：boss / admin 补空数组，显式空数组保持原样', async () => {
    const legacyBossFile = path.join(tempDir(), 'legacy-boss.bin');
    const legacyBoss = new SessionStore(legacyBossFile, new FakeEncryption());
    await legacyBoss.save({
      token: 'boss-token',
      user: { id: 'u-boss', displayName: '陈老板', role: 'boss' } as never
    });
    await expect(legacyBoss.load()).resolves.toEqual({
      token: 'boss-token',
      user: { id: 'u-boss', displayName: '陈老板', role: 'boss', permissions: [] }
    });

    // 显式空数组表示「仅查看」，不得被当成缺失字段补成流水写入
    const explicitFile = path.join(tempDir(), 'explicit.bin');
    const explicit = new SessionStore(explicitFile, new FakeEncryption());
    await explicit.save({
      token: 'viewer-token',
      user: {
        id: 'u-viewer',
        displayName: '只读员',
        role: 'logger' as const,
        permissions: []
      }
    });
    await expect(explicit.load()).resolves.toEqual({
      token: 'viewer-token',
      user: { id: 'u-viewer', displayName: '只读员', role: 'logger', permissions: [] }
    });

    // 值为非法类型（被篡改）时仍按「无附加权限」归一化，而不是当成缺失字段补默认值
    const tamperedFile = path.join(tempDir(), 'tampered-perms.bin');
    const tampered = new SessionStore(tamperedFile, new FakeEncryption());
    await tampered.save({
      token: 'tampered-token',
      user: {
        id: 'u-t',
        displayName: '王建国',
        role: 'logger' as const,
        permissions: 'movements:write'
      } as never
    });
    await expect(tampered.load()).resolves.toEqual({
      token: 'tampered-token',
      user: { id: 'u-t', displayName: '王建国', role: 'logger', permissions: [] }
    });
  });

  it('权限归一化：过滤非法码、去重并按规范顺序输出', () => {
    expect(normalizeSessionPermissions(['workers:manage', 'movements:write'])).toEqual([
      'movements:write',
      'workers:manage'
    ]);
    expect(normalizeSessionPermissions(['workers:manage', 'workers:manage', 'bogus'])).toEqual([
      'workers:manage'
    ]);
    expect(normalizeSessionPermissions('movements:write')).toEqual([]);
    expect(normalizeSessionPermissions(undefined)).toEqual([]);
  });

  it('并发 save(A) → clear() → save(B)：迟到的 A 绝不落盘，最终读回 B', async () => {
    const file = path.join(tempDir(), 'session.bin');
    const encryption = new GatedEncryption();
    const store = new SessionStore(file, encryption);
    const sessionA = {
      token: 'token-A',
      user: { id: 'u-a', displayName: '账号A', role: 'admin' as const, permissions: [] }
    };
    const sessionB = {
      token: 'token-B',
      user: { id: 'u-b', displayName: '账号B', role: 'logger' as const, permissions: [] }
    };

    const saveA = store.save(sessionA);
    // 等 A 进入加密阶段（此时 A 尚未写盘）
    await vi.waitFor(() => expect(encryption.gates.length).toBe(1));

    // 加密期间登出并登录 B：A 应被作废，clear 也应被 B 取代
    store.clear();
    const saveB = store.save(sessionB);

    // 放行 A 的加密：代次已落后，不得写盘
    encryption.gates.splice(0).forEach((release) => release());
    await expect(saveA).resolves.toBe(false);

    // clear 被跳过，B 开始加密
    await vi.waitFor(() => expect(encryption.gates.length).toBe(1));
    encryption.gates.splice(0).forEach((release) => release());

    await expect(saveB).resolves.toBe(true);
    await expect(store.load()).resolves.toEqual(sessionB);
  });

  it('已落盘的 A + clear() 紧接 save(B) 但 B 写盘失败：A 必被擦除，绝不复活', async () => {
    const file = path.join(tempDir(), 'session.bin');
    const encryption = new FakeEncryption();
    const store = new SessionStore(file, encryption);
    const sessionA = {
      token: 'token-A',
      user: { id: 'u-a', displayName: '账号A', role: 'admin' as const, permissions: [] }
    };
    const sessionB = {
      token: 'token-B',
      user: { id: 'u-b', displayName: '账号B', role: 'logger' as const, permissions: [] }
    };

    // A 已经正常落盘
    await expect(store.save(sessionA)).resolves.toBe(true);
    expect(fs.existsSync(file)).toBe(true);

    // 登出后立刻以 B 登录，但此时安全存储不可用（B 无法落盘）
    encryption.available = false;
    store.clear();
    await expect(store.save(sessionB)).resolves.toBe(false);

    encryption.available = true;
    // clear 必须真的执行了 unlink：磁盘上不能残留旧的 A
    expect(fs.existsSync(file)).toBe(false);
    await expect(store.load()).resolves.toBeNull();
  });

  it('load() 解密期间发生 clear()：即使 shouldReEncrypt=true 也绝不把旧会话写回磁盘', async () => {
    const file = path.join(tempDir(), 'session.bin');
    let releaseDecrypt: (() => void) | null = null;
    const encryption = new FakeEncryption();
    const baseDecrypt = encryption.decryptStringAsync.bind(encryption);
    encryption.decryptStringAsync = (encrypted: Buffer) =>
      new Promise((resolve, reject) => {
        releaseDecrypt = () => {
          baseDecrypt(encrypted)
            .then((res) => resolve({ ...res, shouldReEncrypt: true }))
            .catch(reject);
        };
      });

    const store = new SessionStore(file, encryption);
    const sessionA = {
      token: 'token-A',
      user: { id: 'u-a', displayName: '账号A', role: 'admin' as const, permissions: [] }
    };
    await expect(store.save(sessionA)).resolves.toBe(true);
    expect(fs.existsSync(file)).toBe(true);

    const loading = store.load();
    await vi.waitFor(() => expect(releaseDecrypt).not.toBeNull());

    // 解密尚未返回前发生 clear()
    const clearing = store.clear();
    releaseDecrypt!();
    await Promise.all([loading, clearing]);

    expect(fs.existsSync(file)).toBe(false);
  });
});
