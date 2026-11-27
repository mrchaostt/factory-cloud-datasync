import fs from 'node:fs';
import path from 'node:path';
import type { SessionEnvelope } from './bridge';

export interface SafeStorageLike {
  isAsyncEncryptionAvailable(): Promise<boolean>;
  encryptStringAsync(plainText: string): Promise<Buffer>;
  decryptStringAsync(encrypted: Buffer): Promise<{ result: string; shouldReEncrypt: boolean }>;
}

/**
 * 登录态存储：只有 safeStorage 可用时才落盘，且只写 safeStorage 加密后的密文。
 * encryption 不可用时 save() 返回 false，调用方据此把 token 留在内存并提示重新登录，
 * 绝不退化为明文写入。
 */
export class SessionStore {
  constructor(
    private readonly filePath: string,
    private readonly encryption: SafeStorageLike
  ) {}

  isEncryptionAvailable(): Promise<boolean> {
    return this.encryption.isAsyncEncryptionAvailable();
  }

  async load(): Promise<SessionEnvelope | null> {
    if (!(await this.isEncryptionAvailable())) {
      return null;
    }
    let encrypted: Buffer;
    try {
      encrypted = fs.readFileSync(this.filePath);
    } catch {
      return null;
    }
    try {
      const decrypted = await this.encryption.decryptStringAsync(encrypted);
      const parsed: unknown = JSON.parse(decrypted.result);
      if (!isSessionEnvelope(parsed)) {
        return null;
      }
      if (decrypted.shouldReEncrypt) {
        // 系统密钥轮换后顺手用新密钥重写，失败不影响本次登录
        await this.save(parsed).catch(() => false);
      }
      return parsed;
    } catch {
      return null;
    }
  }

  async save(session: SessionEnvelope): Promise<boolean> {
    if (!(await this.isEncryptionAvailable())) {
      return false;
    }
    const encrypted = await this.encryption.encryptStringAsync(JSON.stringify(session));
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const tempPath = `${this.filePath}.tmp`;
    fs.writeFileSync(tempPath, encrypted, { mode: 0o600 });
    fs.renameSync(tempPath, this.filePath);
    return true;
  }

  clear(): void {
    try {
      fs.rmSync(this.filePath, { force: true });
    } catch {
      /* 删除失败不阻塞登出 */
    }
  }
}

export function isSessionEnvelope(value: unknown): value is SessionEnvelope {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const record = value as Record<string, unknown>;
  const user = record.user;
  if (typeof user !== 'object' || user === null) {
    return false;
  }
  const userRecord = user as Record<string, unknown>;
  return (
    typeof record.token === 'string' &&
    record.token.length > 0 &&
    typeof userRecord.id === 'string' &&
    typeof userRecord.displayName === 'string' &&
    (userRecord.role === 'editor' || userRecord.role === 'viewer')
  );
}