import fs from 'node:fs';
import path from 'node:path';
import type { SessionEnvelope, SessionPermission, SessionRole } from './bridge';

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
  /** 串行化 save / clear，保证磁盘最终状态与调用顺序一致 */
  #opChain: Promise<unknown> = Promise.resolve();
  /** 写盘代次：save / clear 都会自增，旧任务检测到代次落后即放弃落盘 */
  #writeSeq = 0;

  constructor(
    private readonly filePath: string,
    private readonly encryption: SafeStorageLike
  ) {}

  isEncryptionAvailable(): Promise<boolean> {
    return this.encryption.isAsyncEncryptionAvailable();
  }

  async load(): Promise<SessionEnvelope | null> {
    const loadSeq = this.#writeSeq;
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
      const normalized = normalizeSessionEnvelope(parsed);
      if (decrypted.shouldReEncrypt && this.#writeSeq === loadSeq) {
        // 系统密钥轮换后顺手用新密钥重写；不递增 #writeSeq，仅当自 load 开始以来未发生 save/clear 才落盘
        const reEncryptTask = this.#opChain.then(async () => {
          if (this.#writeSeq !== loadSeq) {
            return false;
          }
          if (!(await this.isEncryptionAvailable())) {
            return false;
          }
          if (this.#writeSeq !== loadSeq) {
            return false;
          }
          const reEncrypted = await this.encryption.encryptStringAsync(JSON.stringify(normalized));
          if (this.#writeSeq !== loadSeq) {
            return false;
          }
          fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
          fs.writeFileSync(this.filePath, reEncrypted, { mode: 0o600 });
          return true;
        });
        this.#opChain = reEncryptTask.catch(() => undefined);
        await reEncryptTask.catch(() => false);
      }
      return normalized;
    } catch {
      return null;
    }
  }

  save(session: SessionEnvelope): Promise<boolean> {
    // 先占用最新代次：之后任何 save / clear 都会让本次任务作废
    const seq = ++this.#writeSeq;
    const task = this.#opChain.then(async () => {
      if (seq !== this.#writeSeq) {
        // 已被更新的 save / clear 取代：绝不落盘，避免旧会话覆盖新会话
        return false;
      }
      if (!(await this.isEncryptionAvailable())) {
        return false;
      }
      const encrypted = await this.encryption.encryptStringAsync(JSON.stringify(session));
      // 加密期间可能又发生 save / clear：写文件前再确认一次代次
      if (seq !== this.#writeSeq) {
        return false;
      }
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      const tempPath = `${this.filePath}.tmp`;
      fs.writeFileSync(tempPath, encrypted, { mode: 0o600 });
      fs.renameSync(tempPath, this.filePath);
      return true;
    });
    this.#opChain = task.catch(() => undefined);
    return task;
  }

  clear(): void {
    // 自增代次：让此前尚在队列里、还没落盘的 save 作废（它们检测到代次落后会自行放弃）。
    // 但本任务绝不能被后续 save 跳过：save / clear 在 #opChain 上严格按调用顺序执行，
    // clear 必须在自己这一格真正 unlink，才能把「之前已落盘的旧会话」从磁盘擦掉；
    // 排在后面的 save(B) 成功则磁盘是 B，失败（加密不可用 / 写盘出错）也只会是干净的空盘，
    // 绝不会让旧会话 A 复活。
    this.#writeSeq += 1;
    const task = this.#opChain.then(() => {
      try {
        fs.rmSync(this.filePath, { force: true });
      } catch {
        /* 删除失败不阻塞登出 */
      }
    });
    this.#opChain = task.catch(() => undefined);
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
    (userRecord.role === 'boss' || userRecord.role === 'admin' || userRecord.role === 'logger')
  );
}

/** 权限码顺序与 shared 的 ALL_PERMISSIONS 一致；主进程不引入 shared（ESM 包），这里独立维护 */
const SESSION_PERMISSIONS: readonly SessionPermission[] = ['movements:write', 'workers:manage'];

/**
 * 旧版会话缺少 permissions 字段（或值被篡改）时归一化为合法权限数组。
 * 缺失字段（undefined）由 normalizeSessionEnvelope 按角色补默认值；
 * 显式空数组仍然表示「无附加权限」，boss / admin 本就恒有全部权限。
 */
export function normalizeSessionPermissions(value: unknown): SessionPermission[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const granted = new Set(value);
  return SESSION_PERMISSIONS.filter((permission) => granted.has(permission));
}

/** 历史会话缺少 permissions 字段时的角色默认值，需与数据库迁移回填保持一致 */
export function defaultSessionPermissions(role: SessionRole): SessionPermission[] {
  return role === 'logger' ? ['movements:write'] : [];
}

/** 读盘后统一补全 permissions，保证渲染进程拿到的会话结构完整 */
export function normalizeSessionEnvelope(session: SessionEnvelope): SessionEnvelope {
  // 只有字段真正缺失（undefined）才按角色补默认值；显式空数组或非法值保持「无附加权限」
  const permissions =
    session.user.permissions === undefined
      ? defaultSessionPermissions(session.user.role)
      : normalizeSessionPermissions(session.user.permissions);
  return {
    token: session.token,
    user: { ...session.user, permissions }
  };
}
