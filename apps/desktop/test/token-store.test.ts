// @vitest-environment node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { SessionStore, type SafeStorageLike } from '../electron/token-store';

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
      user: { id: 'u-1', displayName: '王建国', role: 'editor' as const }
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
      user: { id: 'u-1', displayName: '王建国', role: 'viewer' as const }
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
      user: { id: 'u-1', displayName: '王建国', role: 'editor' as const }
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
});